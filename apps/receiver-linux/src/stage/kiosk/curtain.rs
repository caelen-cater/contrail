//! The black that comes and goes over someone else's page, like the panel in
//! ui/lib/runtime.js. It is one stretched pixel that is moved, with a slanted
//! edge that is drawn once. The compositor only repaints what the edge passes.

use std::time::{Duration, Instant};

use resvg::tiny_skia::Pixmap;
use smithay_client_toolkit::compositor::FrameCallbackData;
use smithay_client_toolkit::reexports::client::QueueHandle;
use smithay_client_toolkit::reexports::client::protocol::{
    wl_shm, wl_subsurface::WlSubsurface, wl_surface::WlSurface,
};
use smithay_client_toolkit::shm::slot::SlotPool;

use super::Kiosk;
use super::draw::{Ink, Painter, Sheet};
use super::globals::Globals;
use super::layer::{Layer, Place};
use super::panels::View;

const CLOSING: Duration = Duration::from_millis(520);
const OPENING: Duration = Duration::from_millis(620);
/// tan(8 degrees), the slant of the panel on the page.
const SLANT: f32 = 0.1405;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Open,
    Closing(Instant),
    Closed,
    Opening(Instant),
}

pub(super) struct Curtain {
    pub layer: Layer,
    state: State,
    edges: Option<Edges>,
    size: (u32, u32),
}

/// The two slanted ends. They hang on the panel and move with it.
struct Edges {
    width: i32,
    front: WlSurface,
    back: WlSurface,
    parts: [WlSubsurface; 2],
    _pool: SlotPool,
}

impl Drop for Edges {
    fn drop(&mut self) {
        for part in &self.parts {
            part.destroy();
        }
        self.front.destroy();
        self.back.destroy();
    }
}

impl Curtain {
    pub fn new(layer: Layer) -> Self {
        Self {
            layer,
            state: State::Open,
            edges: None,
            size: (0, 0),
        }
    }

    pub fn is_open(&self) -> bool {
        self.state == State::Open
    }

    pub fn is_closed(&self) -> bool {
        self.state == State::Closed
    }

    pub fn is_closing(&self) -> bool {
        matches!(self.state, State::Closing(_))
    }

    pub fn is_moving(&self) -> bool {
        matches!(self.state, State::Closing(_) | State::Opening(_))
    }

    /// Black comes in from the left.
    pub fn close(&mut self, now: Instant) {
        if matches!(self.state, State::Open | State::Opening(_)) {
            self.state = State::Closing(now);
        }
    }

    /// Black leaves to the right.
    pub fn open(&mut self, now: Instant) {
        if matches!(self.state, State::Closed | State::Closing(_)) {
            self.state = State::Opening(now);
        }
    }

    /// Black at once.
    pub fn cut(&mut self, view: View, globals: &Globals) {
        self.state = State::Closed;
        self.size = (view.width, view.height);
        self.edges = None;
        self.place(0, globals);
    }

    /// Gone at once.
    pub fn clear(&mut self) {
        self.state = State::Open;
        self.edges = None;
        self.layer.hide();
    }

    /// Moves it to where it should be now. Returns true when it has arrived.
    pub fn step(
        &mut self,
        now: Instant,
        view: View,
        painter: &mut Painter,
        globals: &Globals,
        queue: &QueueHandle<Kiosk>,
    ) -> bool {
        let (since, length, closing) = match self.state {
            State::Closing(since) => (since, CLOSING, true),
            State::Opening(since) => (since, OPENING, false),
            State::Open | State::Closed => return false,
        };
        let along = now.saturating_duration_since(since).as_secs_f32() / length.as_secs_f32();
        if along >= 1.0 {
            if closing {
                self.cut(view, globals)
            } else {
                self.clear()
            }
            return true;
        }
        self.size = (view.width, view.height);
        if self.edges.is_none() {
            self.edges = Edges::new(&self.layer.surface, view, painter, globals, queue)
                .inspect_err(|error| tracing::warn!(%error, "no edge for the curtain"))
                .ok();
        }
        let edge = self.edges.as_ref().map_or(0, |edges| edges.width);
        let way = (view.width as i32 + edge) as f32 * ease_both(along);
        let x = way as i32 - if closing { view.width as i32 + edge } else { 0 };
        if let Some(edges) = &self.edges {
            // The end that is on the display is the one that tells when the next step is due.
            let seen = if closing { &edges.front } else { &edges.back };
            seen.frame(queue, FrameCallbackData(seen.clone()));
            seen.commit();
        }
        self.place(x, globals);
        false
    }

    fn place(&mut self, x: i32, globals: &Globals) {
        let (width, height) = self.size;
        self.layer.set_place(Place {
            margin: [0, 0, 0, x],
            ..Place::whole(width, height)
        });
        if self.layer.is_mapped() {
            self.layer.surface.commit();
        } else {
            self.layer
                .show_solid(globals.black.pixel(), &globals.viewporter);
        }
    }

    /// After the display came back or changed its size.
    pub fn restore(&mut self, view: View, globals: &Globals) {
        if self.is_closed() && (!self.layer.is_mapped() || self.size != (view.width, view.height)) {
            self.layer.hide();
            self.cut(view, globals);
        }
    }
}

impl Edges {
    fn new(
        parent: &WlSurface,
        view: View,
        painter: &mut Painter,
        globals: &Globals,
        queue: &QueueHandle<Kiosk>,
    ) -> anyhow::Result<Self> {
        let pictures = ends(painter, view)?;
        let width = pictures[0].width() / view.scale;
        let mut pool = SlotPool::new(
            pictures.iter().map(|picture| picture.data().len()).sum(),
            &globals.shm,
        )?;
        let mut make = |picture: &Pixmap, x: i32| -> anyhow::Result<(WlSubsurface, WlSurface)> {
            let (part, surface) = globals
                .subcompositor
                .create_subsurface(parent.clone(), queue);
            part.set_position(x, 0);
            let (width, height) = (picture.width() as i32, picture.height() as i32);
            let (buffer, canvas) =
                pool.create_buffer(width, height, width * 4, wl_shm::Format::Argb8888)?;
            super::layer::copy(picture.data(), canvas, 1.0);
            surface.set_buffer_scale(view.scale as i32);
            buffer.attach_to(&surface)?;
            surface.damage_buffer(0, 0, width, height);
            surface.commit();
            part.set_desync();
            Ok((part, surface))
        };
        let (front_part, front) = make(&pictures[0], view.width as i32)?;
        let (back_part, back) = make(&pictures[1], -(width as i32))?;
        Ok(Self {
            width: width as i32,
            front,
            back,
            parts: [front_part, back_part],
            _pool: pool,
        })
    }
}

/// The front, which leads at the top and has the line of the signal on it, and
/// the back, which is what is left of the panel behind it.
fn ends(painter: &mut Painter, view: View) -> anyhow::Result<[Pixmap; 2]> {
    let height = view.height as f32;
    let slant = height * SLANT;
    let line = 0.8 * view.width.min(view.height) as f32 / 100.0;
    let width = (slant + line).ceil();
    let (black, signal) = (Ink::of("black"), Ink::of("signal"));
    let mut front = Sheet::default();
    front.path(&format!("M0 0H{}L{line} {height}H0z", slant + line), signal);
    front.path(&format!("M0 0H{slant}L0 {height}z"), black);
    let mut back = Sheet::default();
    back.path(&format!("M{width} 0V{height}H0L{slant} 0z"), black);
    Ok([
        painter.draw(&front, width as u32, view.height, view.scale)?,
        painter.draw(&back, width as u32, view.height, view.scale)?,
    ])
}

/// The curtain half way in, for the pictures of the overlay.
#[cfg(test)]
pub(super) fn half_way(
    painter: &mut Painter,
    view: View,
) -> anyhow::Result<Vec<super::panels::Panel>> {
    use super::layer::Edge;
    use anyhow::Context;
    let [front, _] = ends(painter, view)?;
    let edge = (front.width() / view.scale) as i32;
    let mut black = Pixmap::new(view.width * view.scale, view.height * view.scale)
        .context("the display has no size")?;
    black.fill(resvg::tiny_skia::Color::BLACK);
    let x = ((view.width as i32 + edge) as f32 * ease_both(0.5)) as i32 - view.width as i32 - edge;
    let at = |x: i32, width: u32| Place {
        edges: [Edge::Top, Edge::Left],
        width,
        height: view.height,
        margin: [0, 0, 0, x],
    };
    Ok(vec![
        super::panels::Panel {
            picture: black,
            place: at(x, view.width),
        },
        super::panels::Panel {
            place: at(x + view.width as i32, edge as u32),
            picture: front,
        },
    ])
}

/// `cubic-bezier(0.65, 0, 0.35, 1)`, the design's `ease-both`.
fn ease_both(along: f32) -> f32 {
    bezier(along, (0.65, 0.0), (0.35, 1.0))
}

/// `cubic-bezier(0.16, 1, 0.3, 1)`, the design's `ease-out`.
pub(super) fn ease_out(along: f32) -> f32 {
    bezier(along, (0.16, 1.0), (0.3, 1.0))
}

fn bezier(along: f32, first: (f32, f32), second: (f32, f32)) -> f32 {
    let at = |t: f32, a: f32, b: f32| {
        3.0 * (1.0 - t).powi(2) * t * a + 3.0 * (1.0 - t) * t * t * b + t.powi(3)
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..16 {
        let middle = (low + high) / 2.0;
        if at(middle, first.0, second.0) < along {
            low = middle
        } else {
            high = middle
        }
    }
    at((low + high) / 2.0, first.1, second.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_curves_are_those_of_the_design() {
        for (curve, name) in [
            (ease_both as fn(f32) -> f32, "ease-both"),
            (ease_out, "ease-out"),
        ] {
            assert!(curve(0.0) < 0.001 && curve(1.0) > 0.999, "{name}");
        }
        assert!((ease_both(0.5) - 0.5).abs() < 0.001);
        assert!(ease_both(0.2) < 0.1);
        assert!(ease_out(0.3) > 0.8);
        let tokens: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/ui/design/tokens.json"
        )))
        .unwrap();
        assert_eq!(
            tokens["motion"]["ease-both"],
            "cubic-bezier(0.65, 0, 0.35, 1)"
        );
        assert_eq!(
            tokens["motion"]["ease-out"],
            "cubic-bezier(0.16, 1, 0.3, 1)"
        );
        assert_eq!(
            tokens["motion"]["depart"],
            format!("{}ms", CLOSING.as_millis())
        );
        assert_eq!(
            tokens["motion"]["arrive"],
            format!("{}ms", OPENING.as_millis())
        );
    }
}
