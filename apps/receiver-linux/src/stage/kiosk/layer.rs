//! Surfaces above every window, through wlr-layer-shell.
//!
//! They are made once, bottom to top, and kept: within a layer, compositors stack
//! surfaces in the order they came. To show one it gets a picture, to hide it the
//! picture is taken away.

use resvg::tiny_skia::Pixmap;
use smithay_client_toolkit::compositor::{CompositorState, FrameCallbackData};
use smithay_client_toolkit::dispatch2::Dispatch2;
use smithay_client_toolkit::reexports::client::protocol::{wl_buffer::WlBuffer, wl_callback::WlCallback, wl_output::WlOutput, wl_shm, wl_surface::WlSurface};
use smithay_client_toolkit::reexports::client::{Connection, Proxy, QueueHandle};
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::wp_viewport::WpViewport;
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::wp_viewporter::WpViewporter;
use smithay_client_toolkit::reexports::protocols_wlr::layer_shell::v1::client::zwlr_layer_shell_v1::{self, ZwlrLayerShellV1};
use smithay_client_toolkit::reexports::protocols_wlr::layer_shell::v1::client::zwlr_layer_surface_v1::{self, Anchor, KeyboardInteractivity, ZwlrLayerSurfaceV1};
use smithay_client_toolkit::shm::{Shm, slot::SlotPool};

use super::Kiosk;
use super::globals::NoEvents;

/// What a surface is for, from the bottom to the top.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Role {
    Video,
    Corner,
    Curtain,
    Label,
    Approval,
    Notice,
}

impl Role {
    pub const ALL: [Self; 6] = [
        Self::Video,
        Self::Corner,
        Self::Curtain,
        Self::Label,
        Self::Approval,
        Self::Notice,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Edge {
    None,
    Top,
    Bottom,
    Left,
    Right,
}

impl Edge {
    fn anchor(self) -> Anchor {
        match self {
            Self::None => Anchor::empty(),
            Self::Top => Anchor::Top,
            Self::Bottom => Anchor::Bottom,
            Self::Left => Anchor::Left,
            Self::Right => Anchor::Right,
        }
    }
}

/// Where a surface is, in logical pixels. The margins are top, right, bottom, left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Place {
    pub edges: [Edge; 2],
    pub width: u32,
    pub height: u32,
    pub margin: [i32; 4],
}

impl Place {
    pub fn whole(width: u32, height: u32) -> Self {
        Self {
            edges: [Edge::Top, Edge::Left],
            width,
            height,
            margin: [0; 4],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Not on a display.
    Closed,
    /// Its picture was taken away, and the compositor may not know yet. A configure
    /// that arrives now is for the time before, and answering it is an error.
    Leaving,
    /// Waiting for a configure.
    Asked,
    /// It may have a picture.
    Ready,
    Mapped,
}

pub(super) struct Layer {
    role: Role,
    pub surface: WlSurface,
    connection: Connection,
    queue: QueueHandle<Kiosk>,
    viewport: Option<WpViewport>,
    shell: Option<ZwlrLayerSurfaceV1>,
    state: State,
    place: Place,
    keys: bool,
    pool: Option<SlotPool>,
}

impl Layer {
    pub fn new(
        role: Role,
        compositor: &CompositorState,
        connection: &Connection,
        queue: &QueueHandle<Kiosk>,
    ) -> Self {
        Self {
            role,
            surface: compositor.create_surface(queue),
            connection: connection.clone(),
            queue: queue.clone(),
            viewport: None,
            shell: None,
            state: State::Closed,
            place: Place::whole(1, 1),
            keys: false,
            pool: None,
        }
    }

    /// Puts it on a display. The compositor answers with a configure event.
    pub fn open(&mut self, shell: &ZwlrLayerShellV1, output: &WlOutput) {
        if self.shell.is_some() {
            return;
        }
        let name = format!("contrail-{:?}", self.role).to_lowercase();
        let layer = shell.get_layer_surface(
            &self.surface,
            Some(output),
            zwlr_layer_shell_v1::Layer::Overlay,
            name,
            &self.queue,
            self.role,
        );
        // Over the whole display, whatever others have reserved.
        layer.set_exclusive_zone(-1);
        self.shell = Some(layer);
        self.ask();
    }

    /// The first commit without a picture. The compositor answers with a configure.
    fn ask(&mut self) {
        self.state = State::Asked;
        self.send_place();
        self.send_keys();
        self.surface.commit();
    }

    /// The display is gone. The surface stays, with everything that hangs on it.
    pub fn close(&mut self) {
        if let Some(shell) = self.shell.take() {
            shell.destroy();
        }
        self.state = State::Closed;
        self.pool = None;
        self.surface.attach(None, 0, 0);
        self.surface.commit();
    }

    fn configured(&mut self, serial: u32) {
        let Some(shell) = self.shell.as_ref().filter(|_| self.state != State::Leaving) else {
            return;
        };
        shell.ack_configure(serial);
        if self.state == State::Asked {
            self.state = State::Ready;
        }
    }

    /// The compositor knows that the picture is gone. The surface is as good as new,
    /// and asking at once means that it can be shown again without a wait.
    fn left(&mut self) {
        if self.state == State::Leaving {
            self.ask();
        }
    }

    pub fn can_show(&self) -> bool {
        matches!(self.state, State::Ready | State::Mapped)
    }

    pub fn is_mapped(&self) -> bool {
        self.state == State::Mapped
    }

    pub fn place(&self) -> Place {
        self.place
    }

    /// Takes effect with the next picture or `commit`.
    pub fn set_place(&mut self, place: Place) {
        if self.place != place {
            self.place = place;
            self.send_place();
        }
    }

    pub fn set_margin(&mut self, margin: [i32; 4]) {
        self.set_place(Place {
            margin,
            ..self.place
        });
    }

    /// Whether every key press comes here while it is up.
    pub fn set_keys(&mut self, keys: bool) {
        if self.keys != keys {
            self.keys = keys;
            self.send_keys();
        }
    }

    fn send_place(&self) {
        let Some(shell) = &self.shell else { return };
        let [top, right, bottom, left] = self.place.margin;
        shell.set_size(self.place.width, self.place.height);
        shell.set_anchor(self.place.edges[0].anchor() | self.place.edges[1].anchor());
        shell.set_margin(top, right, bottom, left);
    }

    fn send_keys(&self) {
        if let Some(shell) = &self.shell {
            shell.set_keyboard_interactivity(if self.keys {
                KeyboardInteractivity::Exclusive
            } else {
                KeyboardInteractivity::None
            });
        }
    }

    /// One pixel, stretched over the whole of it. Costs next to nothing.
    pub fn show_solid(&mut self, pixel: &WlBuffer, viewporter: &WpViewporter) {
        if !self.can_show() {
            return;
        }
        let viewport = self
            .viewport
            .get_or_insert_with(|| viewporter.get_viewport(&self.surface, &self.queue, NoEvents));
        viewport.set_destination(self.place.width as i32, self.place.height as i32);
        self.surface.attach(Some(pixel), 0, 0);
        self.surface.damage_buffer(0, 0, 1, 1);
        self.surface.commit();
        self.state = State::Mapped;
    }

    /// `opacity` goes from 0 to 1. `changed` is the part that differs from the last picture.
    pub fn show(
        &mut self,
        shm: &Shm,
        picture: &Pixmap,
        scale: u32,
        opacity: f32,
        changed: Option<(i32, i32, i32, i32)>,
    ) -> anyhow::Result<()> {
        if !self.can_show() {
            return Ok(());
        }
        let (width, height) = (picture.width() as i32, picture.height() as i32);
        let pool = match &mut self.pool {
            Some(pool) => pool,
            None => self.pool.insert(SlotPool::new(picture.data().len(), shm)?),
        };
        let (buffer, canvas) =
            pool.create_buffer(width, height, width * 4, wl_shm::Format::Argb8888)?;
        copy(picture.data(), canvas, opacity);
        self.surface.set_buffer_scale(scale as i32);
        buffer.attach_to(&self.surface)?;
        let (x, y, w, h) = changed.unwrap_or((0, 0, width, height));
        self.surface.damage_buffer(x, y, w, h);
        self.surface.commit();
        self.state = State::Mapped;
        Ok(())
    }

    pub fn hide(&mut self) {
        if self.state != State::Mapped {
            return;
        }
        self.pool = None;
        self.surface.attach(None, 0, 0);
        self.surface.commit();
        self.state = State::Leaving;
        self.connection.display().sync(&self.queue, Left(self.role));
    }

    /// The next step of an animation is due when the display has shown this one.
    /// Goes with the next picture or `commit`.
    pub fn ask_for_frame(&self) {
        self.surface
            .frame(&self.queue, FrameCallbackData(self.surface.clone()));
    }
}

/// From the red, green, blue, alpha of the drawing to what `Argb8888` means in
/// memory. The colours have the alpha in them already, so fading scales all four.
pub(super) fn copy(from: &[u8], to: &mut [u8], opacity: f32) {
    let opacity = (opacity.clamp(0.0, 1.0) * 256.0) as u16;
    let (from, to) = (from.as_chunks::<4>().0, to.as_chunks_mut::<4>().0);
    for (from, to) in from.iter().zip(to) {
        let scaled = |channel: u8| ((u16::from(channel) * opacity) >> 8) as u8;
        *to = [
            scaled(from[2]),
            scaled(from[1]),
            scaled(from[0]),
            scaled(from[3]),
        ];
    }
}

impl Dispatch2<ZwlrLayerSurfaceV1, Kiosk> for Role {
    fn event(
        &self,
        kiosk: &mut Kiosk,
        _: &ZwlrLayerSurfaceV1,
        event: <ZwlrLayerSurfaceV1 as Proxy>::Event,
        _: &Connection,
        _: &QueueHandle<Kiosk>,
    ) {
        match event {
            zwlr_layer_surface_v1::Event::Configure { serial, .. } => {
                kiosk.change_layer(*self, |layer| layer.configured(serial));
                kiosk.layer_changed(*self);
            }
            zwlr_layer_surface_v1::Event::Closed => kiosk.layer_closed(*self),
            _ => {}
        }
    }
}

/// Everything the compositor said before it took the picture off has arrived.
struct Left(Role);

impl Dispatch2<WlCallback, Kiosk> for Left {
    fn event(
        &self,
        kiosk: &mut Kiosk,
        _: &WlCallback,
        _: <WlCallback as Proxy>::Event,
        _: &Connection,
        _: &QueueHandle<Kiosk>,
    ) {
        kiosk.change_layer(self.0, Layer::left);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_are_copied_and_faded() {
        let mut out = [0; 8];
        copy(&[10, 20, 30, 255, 1, 2, 3, 4], &mut out, 1.0);
        assert_eq!(out, [30, 20, 10, 255, 3, 2, 1, 4]);
        copy(&[10, 20, 30, 255, 1, 2, 3, 4], &mut out, 0.5);
        assert_eq!(out, [15, 10, 5, 127, 1, 1, 0, 2]);
    }
}
