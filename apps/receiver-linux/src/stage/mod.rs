//! The display: where pages, video and the receiver's own UI are put on top of
//! each other. The app decides what is shown, the stage only shows it.

#[cfg(feature = "desktop")]
mod desktop;
mod headless;

use std::sync::Arc;

use tokio::sync::mpsc::UnboundedSender;

use crate::media::VideoOutput;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Order {
    /// Someone else's page as the home screen, under everything. `None` for our own.
    Home(Option<String>),
    ReloadHome,
    /// A page from the local API, over the cast.
    Show(Option<String>),
    /// Whether the video is on. Only changed while the UI covers the display.
    Video(bool),
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageEvent {
    /// A key press or a touch.
    Input,
    Closed,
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
    Headless,
}

/// Runs the display on this thread until it is told to quit.
pub fn run(kind: Kind, options: StageOptions) -> anyhow::Result<()> {
    match kind {
        #[cfg(feature = "desktop")]
        Kind::Desktop => desktop::run(options),
        #[cfg(not(feature = "desktop"))]
        Kind::Desktop => anyhow::bail!("this build has no desktop window. Build it with the `desktop` feature"),
        Kind::Headless => headless::run(options),
    }
}
