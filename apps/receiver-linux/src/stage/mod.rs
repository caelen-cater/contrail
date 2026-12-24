//! The display: where pages, video and the receiver's own UI are put on top of
//! each other. The app decides what is shown, the stage only shows it.

#[cfg(feature = "desktop")]
mod desktop;
mod headless;
#[cfg(feature = "kiosk")]
mod kiosk;
#[cfg(feature = "desktop")]
mod sandbox;

use std::sync::Arc;

use tokio::sync::mpsc::UnboundedSender;

use crate::config::{Corner, Size};
use crate::director::Phase;
use crate::media::VideoOutput;
use crate::web::Shown;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Order {
    /// Someone else's page as the home screen, under everything. `None` for our own.
    Home(Option<String>),
    ReloadHome,
    /// A page from the local API, over the cast.
    Show(Option<String>),
    /// Whether the video is on. Only changed while the UI covers the display.
    Video(bool),
    /// What the stage itself has to draw where the UI page cannot. The whole of it
    /// every time. Only the kiosk does something with it: elsewhere the UI page is
    /// on top of everything.
    Overlay(Box<Overlay>),
    Quit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StageEvent {
    /// A key press or a touch.
    Input,
    /// Someone answered the prompt that the stage drew.
    Answer {
        id: String,
        allow: bool,
        remember: bool,
    },
    /// The same as the UI page's `shown`, while someone else's page is up and the
    /// stage does the transitions.
    Shown(Shown),
    Closed,
}

/// For the kiosk, where the UI page is under the video and is gone while someone
/// else's page is up. The app can always send all of it. The stage leaves out what
/// the UI page is showing already.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Overlay {
    pub phase: Phase,
    /// The code for the corner, while it should be there.
    pub corner: Option<CornerCode>,
    pub approval: Option<Prompt>,
    pub notice: Option<Notice>,
    /// Who is casting. Shown on the black before the first picture.
    pub by: Option<String>,
    /// Whether a key press or a touch has ever reached the receiver.
    pub input: bool,
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            phase: Phase::Home,
            corner: None,
            approval: None,
            notice: None,
            by: None,
            input: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CornerCode {
    /// The public and the secret half. `None` while typed codes are off.
    pub code: Option<[String; 2]>,
    pub site: Option<String>,
    /// The rows of the QR code, `1` for dark.
    pub qr: Option<Vec<String>>,
    pub corner: Corner,
    pub size: Size,
}

/// Someone new wants to cast.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt {
    pub id: String,
    pub name: String,
    pub ask: Ask,
    /// Unix milliseconds, as in the UI page's state.
    pub expires_at: u64,
    /// How many more are in the queue.
    pub waiting: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// Three buttons on this display.
    Buttons,
    /// A number to type on the other device.
    Number(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub problem: bool,
    pub text: String,
}

/// Whether the UI page is drawn over the video, or the video over the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Layering {
    VideoBelowUi,
    VideoAboveUi,
}

/// Tells the stage what to do, from any thread.
pub type Control = Arc<dyn Fn(Order) + Send + Sync>;

pub struct Started {
    pub control: Control,
    pub output: Arc<dyn VideoOutput>,
    pub layering: Layering,
    pub size: (u32, u32),
    /// Whether pages from elsewhere can be shown safely.
    pub other_pages: bool,
}

pub struct StageOptions {
    pub ui_url: String,
    pub fullscreen: bool,
    pub events: UnboundedSender<StageEvent>,
    /// Called once the stage can take orders. Runs on the stage's thread.
    pub ready: Box<dyn FnOnce(Started) + Send>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Desktop,
    /// Full screen on a small computer that runs nothing else.
    Kiosk,
    Headless,
}

/// To be called before anything else. May start the program again.
pub fn prepare(kind: Kind) -> anyhow::Result<()> {
    match kind {
        #[cfg(feature = "desktop")]
        Kind::Desktop => sandbox::prepare(),
        _ => Ok(()),
    }
}

/// Runs the display on this thread until it is told to quit.
pub fn run(kind: Kind, options: StageOptions) -> anyhow::Result<()> {
    match kind {
        #[cfg(feature = "desktop")]
        Kind::Desktop => desktop::run(options),
        #[cfg(not(feature = "desktop"))]
        Kind::Desktop => {
            anyhow::bail!("this build has no desktop window. Build it with the `desktop` feature")
        }
        #[cfg(feature = "kiosk")]
        Kind::Kiosk => kiosk::run(options),
        #[cfg(not(feature = "kiosk"))]
        Kind::Kiosk => anyhow::bail!("this build has no kiosk. Build it with the `kiosk` feature"),
        Kind::Headless => headless::run(options),
    }
}
