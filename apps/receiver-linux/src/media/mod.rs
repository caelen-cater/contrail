//! Everything that decodes and plays. It knows nothing about the protocol: it
//! takes orders and reports events, and the app translates.

mod caps;
mod channel_file;
mod mirror;
mod playback;
mod resolve;

pub use caps::{Decoder, Decoders, VideoCodec, probe};
pub use mirror::IceServer;

use std::sync::{Arc, Mutex};

use tokio::sync::mpsc::UnboundedSender;

use mirror::{Mirror, MirrorOptions};
use playback::Playback;

/// Where decoded video goes. The stage provides one.
pub trait VideoOutput: Send + Sync {
    /// A new sink for one pipeline. Called again for every load and every offer.
    fn sink(&self) -> anyhow::Result<gst::Element>;
}

#[derive(Debug, Clone, PartialEq)]
pub enum MediaEvent {
    /// The first picture is on its way to the display.
    FirstFrame,
    /// It plays, but there is only sound.
    NoPicture,
    /// Data is coming in. Said about once a second while there is nothing to see.
    Data,
    State(PlayState),
    Progress(Progress),
    Ended,
    Failed(Failure),
    /// The local answer to the offer with this generation.
    Answer { generation: u64, sdp: String },
    /// A local candidate. Empty when there are no more.
    Candidate { generation: u64, candidate: String, mline: u32 },
    /// The media connection came up or went down.
    Connected(bool),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayState {
    Loading,
    Buffering,
    Playing,
    Paused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Progress {
    pub position: u64,
    pub duration: Option<u64>,
    pub live: bool,
    pub seekable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub kind: FailureKind,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureKind {
    Load,
    Format,
    Drm,
    Connection,
}

/// An event with the run it belongs to, so that the last words of a player that
/// was just replaced are not taken for the new one's.
#[derive(Debug, Clone, PartialEq)]
pub struct RunEvent {
    pub run: u64,
    pub event: MediaEvent,
}

#[derive(Clone)]
pub(crate) struct Reporter {
    run: u64,
    sender: UnboundedSender<RunEvent>,
}

impl Reporter {
    fn send(&self, event: MediaEvent) {
        let _ = self.sender.send(RunEvent { run: self.run, event });
    }

    fn fail(&self, kind: FailureKind, detail: impl Into<String>) {
        self.send(MediaEvent::Failed(Failure { kind, detail: detail.into() }));
    }
}

#[derive(Debug, Clone)]
pub struct LoadRequest {
    pub source: Source,
    pub start_at: u64,
    pub paused: bool,
    /// A picture that does not move. It stays until something else comes.
    pub still: bool,
}

#[derive(Debug, Clone)]
pub enum Source {
    Url(String),
    /// A file on the sender, read over the data channel of the current connection.
    File { id: u64, name: String, size: u64, mime: Option<String> },
}

/// Plays one thing at a time.
pub struct Player {
    output: Arc<dyn VideoOutput>,
    decoders: Decoders,
    events: UnboundedSender<RunEvent>,
    inner: Mutex<Inner>,
}

struct Inner {
    run: u64,
    volume: Volume,
    playback: Option<Playback>,
    mirror: Option<Mirror>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Volume {
    /// 0 to 100, as people hear it.
    pub level: u8,
    pub muted: bool,
}

impl Volume {
    /// Loudness is roughly the cube of amplitude, which makes a slider feel even.
    fn amplitude(self) -> f64 {
        (f64::from(self.level.min(100)) / 100.0).powi(3)
    }
}

impl Player {
    pub fn new(output: Arc<dyn VideoOutput>, decoders: Decoders, volume: Volume, events: UnboundedSender<RunEvent>) -> Self {
        Self { output, decoders, events, inner: Mutex::new(Inner { run: 0, volume, playback: None, mirror: None }) }
    }

    /// The run that events must carry to be about what is playing now.
    pub fn run(&self) -> u64 {
        self.lock().run
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn reporter(&self, inner: &mut Inner) -> Reporter {
        inner.run += 1;
        Reporter { run: inner.run, sender: self.events.clone() }
    }

    /// Loads a URL, or a file over the data channel that `offer` set up.
    pub fn load(&self, request: LoadRequest) {
        let mut inner = self.lock();
        inner.playback = None;
        let reporter = self.reporter(&mut inner);
        if matches!(request.source, Source::Url(_)) {
            inner.mirror = None;
        }
        let uri = match &request.source {
            Source::Url(url) => Ok(url.clone()),
            Source::File { id, name, size, mime } => match &inner.mirror {
                Some(mirror) => mirror.serve_file(*id, name, *size, mime.as_deref()),
                None => Err(anyhow::anyhow!("there is no connection to read the file from")),
            },
        };
        let started = uri.and_then(|uri| Playback::start(&uri, &request, inner.volume, self.output.as_ref(), reporter.clone()));
        match started {
            Ok(playback) => inner.playback = Some(playback),
            Err(error) => reporter.fail(FailureKind::Load, error.to_string()),
        }
    }

    pub fn play(&self) {
        if let Some(playback) = &self.lock().playback {
            playback.set_paused(false);
        }
    }

    pub fn pause(&self) {
        if let Some(playback) = &self.lock().playback {
            playback.set_paused(true);
        }
    }

    pub fn seek(&self, position: u64) {
        if let Some(playback) = &self.lock().playback {
            playback.seek(position);
        }
    }

    pub fn set_volume(&self, volume: Volume) {
        let mut inner = self.lock();
        inner.volume = volume;
        if let Some(playback) = &inner.playback {
            playback.set_volume(volume);
        }
        if let Some(mirror) = &inner.mirror {
            mirror.set_volume(volume);
        }
    }

    /// Answers an offer, for a mirror or for the data channel of a file cast.
    pub fn offer(&self, generation: u64, sdp: &str, ice_servers: Vec<IceServer>) {
        let mut inner = self.lock();
        let reporter = self.reporter(&mut inner);
        let options = MirrorOptions { generation, ice_servers, decoders: self.decoders.clone(), volume: inner.volume };
        inner.mirror = None;
        match Mirror::start(options, sdp, self.output.clone(), reporter.clone()) {
            Ok(mirror) => inner.mirror = Some(mirror),
            Err(error) => reporter.fail(FailureKind::Connection, error.to_string()),
        }
    }

    pub fn remote_candidate(&self, generation: u64, candidate: &str, mline: u32) {
        if let Some(mirror) = &self.lock().mirror {
            mirror.remote_candidate(generation, candidate, mline);
        }
    }

    /// Stops whatever is playing and lets go of the display.
    pub fn stop(&self) {
        let mut inner = self.lock();
        inner.run += 1;
        inner.playback = None;
        inner.mirror = None;
    }
}
