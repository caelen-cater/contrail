//! What a window or a tray icon is told. The whole of it every time.

use contrail_core::message::{PlaybackState, Status};
use serde::Serialize;

use crate::capture::{Choice, Chooser};
use crate::failure::Failure;
use crate::media::Surface;

/// What a person is looking at. The same as in the web sender, and three of our own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scene {
    /// Pick a display, or type a code.
    Home,
    /// Several displays have the code that was typed.
    Several,
    /// Pick what to show.
    Ready,
    /// The system is asking what to share.
    Choosing,
    /// We are asking what to share.
    Picking,
    /// Draw a rectangle.
    Region,
    /// The display is asking about someone else.
    Queue,
    /// Someone at the display has to say yes.
    Approve,
    /// The display shows a number to type here.
    Number,
    /// Someone else is showing something.
    Replace,
    Sending,
    /// Our screen is up.
    Mirror,
    /// Something with a play button is up, ours or not.
    Remote,
    Trouble,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Screen,
    Window,
    Region,
    File,
    Link,
}

impl From<Surface> for Source {
    fn from(surface: Surface) -> Self {
        match surface {
            Surface::Screen => Self::Screen,
            Surface::Window => Self::Window,
            Surface::Region => Self::Region,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Display {
    pub id: String,
    /// `None` until it has said it.
    pub name: Option<String>,
    /// It lets us in without a code.
    pub known: bool,
    /// It is on this network.
    pub nearby: bool,
    /// The first half of its code, so that nobody has to type it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub half: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Wish {
    pub source: Source,
    /// What a file or a window is called.
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Showing {
    pub source: Source,
    pub name: Option<String>,
    /// The sound of this computer goes with it.
    pub sound: bool,
    pub held: bool,
}

/// One line about what just happened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Note {
    /// Someone else's cast took the place of ours.
    Replaced,
    Stopped,
    StoppedThere,
    TimedOut,
    /// The display cannot do that with what is on.
    NotPossible,
    NoReaction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playing {
    pub state: &'static str,
    /// `url`, `mirror` or `file`. Absent when nothing is on.
    pub mode: Option<String>,
    pub ours: bool,
    pub owner: Option<String>,
    pub title: Option<String>,
    pub mime: Option<String>,
    pub duration: Option<u64>,
    /// Milliseconds, as it was at `at`.
    pub position: u64,
    /// Unix milliseconds.
    pub at: u64,
    pub live: bool,
    pub seekable: bool,
    pub level: u8,
    pub muted: bool,
    /// Something else covers it, or the display is off.
    pub hidden: Option<String>,
}

impl Playing {
    pub(crate) fn of(status: &Status, at: u64, me: &str) -> Self {
        let session = status.session.as_ref();
        let media = status.media.as_ref();
        Self {
            state: match status.state {
                PlaybackState::Idle => "idle",
                PlaybackState::Connecting => "connecting",
                PlaybackState::Loading => "loading",
                PlaybackState::Playing => "playing",
                PlaybackState::Paused => "paused",
                PlaybackState::Buffering => "buffering",
                PlaybackState::Ended => "ended",
                PlaybackState::Error => "error",
            },
            mode: session.map(|session| session.mode.as_str().to_owned()),
            ours: session.is_some_and(|session| session.owner.as_str() == me),
            owner: session.map(|session| session.owner_name.clone()),
            title: media.and_then(|media| media.title.clone()),
            mime: media.and_then(|media| media.mime.clone()),
            duration: media.and_then(|media| media.duration),
            position: media.map_or(0, |media| media.position),
            at,
            live: media.is_some_and(|media| media.live),
            seekable: media.is_some_and(|media| media.seekable),
            level: status.volume.level,
            muted: status.volume.muted,
            hidden: status
                .hidden
                .as_ref()
                .map(|hidden| hidden.as_str().to_owned()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub scene: Scene,
    /// The site that typed codes belong to.
    pub site: String,
    /// What displays call this computer.
    pub me: String,
    /// Those that know us first, then the others on this network.
    pub displays: Vec<Display>,
    pub code_length: Option<usize>,
    pub checking_code: bool,
    pub code_failure: Option<Failure>,
    pub several: Vec<Display>,

    /// The display that we are talking to.
    pub display: Option<Display>,
    /// The code that led there, as the display shows it.
    pub code: Option<String>,
    pub found: bool,
    /// When the question on the display goes away. Unix milliseconds.
    pub asked_until: Option<u64>,
    pub checking_number: bool,
    pub number_wrong: bool,
    /// What the display can do. Empty until it has said it.
    pub modes: Vec<String>,
    pub playing: Option<Playing>,
    /// `false` while a lost connection is being made again.
    pub connected: bool,

    pub wish: Option<Wish>,
    pub showing: Option<Showing>,
    /// Who shows something that ours would replace.
    pub replace: Option<String>,
    pub choices: Vec<Choice>,
    pub chooser: Chooser,

    pub failure: Option<Failure>,
    pub note: Option<Note>,
}
