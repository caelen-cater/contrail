//! X11 without a portal. Every program may look at everything there, and nobody asks
//! the person, so we do.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::Context;
use x11rb::connection::Connection;
use x11rb::protocol::Event;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ChangeWindowAttributesAux, ConnectionExt as _, EventMask, MapState, Window,
};
use x11rb::rust_connection::RustConnection;

use super::Choice;
use crate::media::Surface;

const LOOK_EVERY: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Window(Window),
    /// A screen, by its place among all of them.
    Screen {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
}

impl Target {
    pub(crate) fn element(&self, fps: u32) -> anyhow::Result<gst::Element> {
        let source = gst::ElementFactory::make("ximagesrc")
            // It would leave out what has not changed, and the display could not be
            // given a fresh picture when it asks for one.
            .property("use-damage", false)
            .property("show-pointer", true)
            .property("do-timestamp", true);
        let source = match *self {
            Self::Window(id) => source.property("xid", u64::from(id)),
            Self::Screen {
                x,
                y,
                width,
                height,
            } => source
                .property("startx", x)
                .property("starty", y)
                .property("endx", x + width - 1)
                .property("endy", y + height - 1),
        };
        let source = source
            .build()
            .context("GStreamer's plugin for X11 is missing")?;
        let pace = crate::media::filter(&format!("video/x-raw,framerate={fps}/1"))?;
        crate::media::chain(gst::Bin::new(), &[source, pace])
    }
}

/// Tells when a window has closed. `ximagesrc` goes on with its last picture for ever.
pub(crate) fn watch(window: Window, stopped: Arc<AtomicBool>, closed: impl Fn() + Send + 'static) {
    let look = move || -> anyhow::Result<()> {
        let (connection, _) = RustConnection::connect(None)?;
        let interest = ChangeWindowAttributesAux::new().event_mask(EventMask::STRUCTURE_NOTIFY);
        connection
            .change_window_attributes(window, &interest)?
            .check()?;
        while !stopped.load(Ordering::Relaxed) {
            while let Some(event) = connection.poll_for_event()? {
                if matches!(event, Event::DestroyNotify(gone) if gone.window == window) {
                    return Ok(());
                }
            }
            std::thread::sleep(LOOK_EVERY);
        }
        Ok(())
    };
    let _ = std::thread::Builder::new()
        .name("window-watch".into())
        .spawn(move || {
            if let Err(error) = look() {
                tracing::debug!(%error, "the window cannot be watched");
            }
            closed();
        });
}

pub fn is_there() -> bool {
    RustConnection::connect(None).is_ok() && gst::ElementFactory::find("ximagesrc").is_some()
}

struct Desktop {
    connection: RustConnection,
    root: Window,
}

impl Desktop {
    fn open() -> anyhow::Result<Self> {
        let (connection, screen) = RustConnection::connect(None)?;
        let root = connection.setup().roots[screen].root;
        Ok(Self { connection, root })
    }

    fn atom(&self, name: &str) -> anyhow::Result<Atom> {
        let asked = self.connection.intern_atom(false, name.as_bytes())?;
        Ok(asked.reply()?.atom)
    }

    fn property(&self, window: Window, name: &str) -> anyhow::Result<Vec<u8>> {
        let name = self.atom(name)?;
        let asked = self
            .connection
            .get_property(false, window, name, AtomEnum::ANY, 0, 1024)?;
        Ok(asked.reply()?.value)
    }

    fn numbers(&self, window: Window, name: &str) -> anyhow::Result<Vec<u32>> {
        let bytes = self.property(window, name)?;
        let (numbers, _) = bytes.as_chunks::<4>();
        Ok(numbers
            .iter()
            .map(|four| u32::from_ne_bytes(*four))
            .collect())
    }

    fn screens(&self) -> anyhow::Result<Vec<(Choice, Target)>> {
        let monitors = self
            .connection
            .randr_get_monitors(self.root, true)?
            .reply()?
            .monitors;
        let mut screens = Vec::new();
        for monitor in monitors {
            let name = self.connection.get_atom_name(monitor.name)?.reply()?.name;
            let (width, height) = (u32::from(monitor.width), u32::from(monitor.height));
            let target = Target::Screen {
                x: u32::try_from(monitor.x).unwrap_or_default(),
                y: u32::try_from(monitor.y).unwrap_or_default(),
                width,
                height,
            };
            screens.push((
                Choice {
                    id: monitor.name,
                    name: String::from_utf8_lossy(&name).into_owned(),
                    surface: Surface::Screen,
                    width,
                    height,
                },
                target,
            ));
        }
        Ok(screens)
    }

    /// The windows that a person would call windows, the one in front first.
    fn windows(&self) -> anyhow::Result<Vec<Choice>> {
        let mut found = Vec::new();
        for window in self
            .numbers(self.root, "_NET_CLIENT_LIST_STACKING")?
            .into_iter()
            .rev()
        {
            // One that closes while we look is no reason to show none.
            if let Ok(Some(choice)) = self.window(window) {
                found.push(choice);
            }
        }
        Ok(found)
    }

    fn window(&self, window: Window) -> anyhow::Result<Option<Choice>> {
        if self.numbers(window, "_NET_WM_PID")?.first() == Some(&std::process::id()) {
            return Ok(None);
        }
        let shown = self
            .connection
            .get_window_attributes(window)?
            .reply()?
            .map_state
            == MapState::VIEWABLE;
        let kind = self.numbers(window, "_NET_WM_WINDOW_TYPE")?;
        let ordinary = kind.is_empty()
            || kind.contains(&self.atom("_NET_WM_WINDOW_TYPE_NORMAL")?)
            || kind.contains(&self.atom("_NET_WM_WINDOW_TYPE_DIALOG")?);
        if !shown || !ordinary {
            return Ok(None);
        }
        let mut name = self.property(window, "_NET_WM_NAME")?;
        if name.is_empty() {
            name = self.property(window, "WM_NAME")?;
        }
        let name = String::from_utf8_lossy(&name).trim().to_owned();
        let size = self.connection.get_geometry(window)?.reply()?;
        Ok((!name.is_empty()).then_some(Choice {
            id: window,
            name,
            surface: Surface::Window,
            width: size.width.into(),
            height: size.height.into(),
        }))
    }
}

pub fn choices() -> anyhow::Result<Vec<Choice>> {
    let desktop = Desktop::open()?;
    let mut choices: Vec<Choice> = desktop
        .screens()?
        .into_iter()
        .map(|(choice, _)| choice)
        .collect();
    // A desktop without a window manager has no list. Its screen can be shared all the same.
    choices.extend(desktop.windows().unwrap_or_default());
    Ok(choices)
}

pub fn target(choice: &Choice) -> anyhow::Result<Target> {
    if choice.surface == Surface::Window {
        return Ok(Target::Window(choice.id));
    }
    let screens = Desktop::open()?.screens()?;
    let found = screens
        .into_iter()
        .find(|(screen, _)| screen.id == choice.id);
    Ok(found.context("that screen is not connected any more")?.1)
}
