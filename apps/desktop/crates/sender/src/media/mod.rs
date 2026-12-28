//! The media connection of a mirror or a file cast, from the side that makes the offer
//! (PROTOCOL.md, sections 12 and 13). It knows nothing about the protocol.

mod encoder;
mod files;
mod mirror;
mod pattern;
mod peer;
mod shot;
mod sound;

pub use encoder::Encoder;
pub use files::Files;
pub use mirror::{Limit, MirrorOptions};
pub use peer::Peer;
pub use shot::{Area, Feed, Shot, Source, Surface};

pub(crate) use encoder::filter;
pub(crate) use shot::chain;

use tokio::sync::mpsc::UnboundedSender;

use crate::failure::Failure;

#[derive(Debug, Clone, PartialEq)]
pub enum MediaEvent {
    Offer(String),
    /// Empty when there are no more.
    Candidate {
        candidate: String,
        mline: u32,
    },
    /// The connection came up or went down.
    Connected(bool),
    Failed(Failure),
    /// The window was closed, or the person used the desktop's own button to stop.
    SourceEnded,
    /// A small JPEG of what is shared, about once a second.
    Preview(Vec<u8>),
    /// A file that the display is reading cannot be read any more.
    FileGone,
}

/// An event with the offer it belongs to, so that the last words of a connection are not
/// taken for those of the one after it.
#[derive(Debug, Clone, PartialEq)]
pub struct Said {
    pub run: u64,
    pub event: MediaEvent,
}

#[derive(Clone)]
pub struct Reporter {
    run: u64,
    sender: UnboundedSender<Said>,
}

impl Reporter {
    pub fn new(run: u64, sender: UnboundedSender<Said>) -> Self {
        Self { run, sender }
    }

    pub(crate) fn say(&self, event: MediaEvent) {
        let _ = self.sender.send(Said {
            run: self.run,
            event,
        });
    }

    pub(crate) fn fail(&self, failure: impl Into<Failure>) {
        self.say(MediaEvent::Failed(failure.into()));
    }
}
