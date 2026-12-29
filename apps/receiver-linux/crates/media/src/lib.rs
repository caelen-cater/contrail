//! Everything that decodes and plays. It knows nothing about the protocol: it
//! takes orders and reports events, and the app translates.

mod beside;
mod caps;
mod channel_file;
mod gaps;
mod mirror;
pub mod peer;
mod playback;
mod resolve;
mod setup;
#[cfg(target_os = "linux")]
mod soup;
mod upright;

pub use caps::{Decoder, Decoders, VideoCodec, probe};
pub use peer::IceServer;
pub use setup::{give_back_memory, init};

use std::path::Path;
use std::sync::{Arc, Mutex};

use tokio::sync::mpsc::UnboundedSender;

use beside::Beside;
use channel_file::ChannelFiles;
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
    Answer {
        generation: u64,
        sdp: String,
    },
    /// A local candidate. Empty when there are no more.
    Candidate {
        generation: u64,
        candidate: String,
        mline: u32,
    },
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

/// An event with the run it belongs to, so that the last words of something that
/// was just replaced are not taken for its successor's. What plays and the
/// connection it may come over are runs of their own.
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
        let _ = self.sender.send(RunEvent {
            run: self.run,
            event,
        });
    }

    fn fail(&self, kind: FailureKind, detail: impl Into<String>) {
        self.send(MediaEvent::Failed(Failure {
            kind,
            detail: detail.into(),
        }));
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
    File {
        id: u64,
        name: String,
        size: u64,
        mime: Option<String>,
    },
}

/// Plays one thing at a time.
pub struct Player {
    output: Arc<dyn VideoOutput>,
    decoders: Decoders,
    events: UnboundedSender<RunEvent>,
    inner: Mutex<Inner>,
}

struct Inner {
    last_run: u64,
    volume: Volume,
    playback: Option<Running<Playback>>,
    mirror: Option<Running<Mirror>>,
    beside: Option<Running<Beside>>,
    /// The sender's files, for the whole cast: its connection may change under a film.
    files: Option<ChannelFiles>,
    /// A file that was asked for before there was a connection to read it from.
    waiting: Option<LoadRequest>,
    /// The last cast, whose last picture may still be on the display. Nothing that it
    /// says counts any more.
    old: (
        Option<Playback>,
        Option<Mirror>,
        Option<Beside>,
        Option<ChannelFiles>,
    ),
}

impl Inner {
    /// Where files come over from now on.
    fn channel(&mut self) -> anyhow::Result<channel_file::Channel> {
        let files = match self.files.take() {
            Some(files) => files,
            None => ChannelFiles::start()?,
        };
        Ok(self.files.insert(files).channel())
    }
}

struct Running<T> {
    run: u64,
    /// Absent when it failed to start. Its last words still count.
    what: Option<T>,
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
    pub fn new(
        output: Arc<dyn VideoOutput>,
        decoders: Decoders,
        volume: Volume,
        events: UnboundedSender<RunEvent>,
    ) -> Self {
        Self {
            output,
            decoders,
            events,
            inner: Mutex::new(Inner {
                last_run: 0,
                volume,
                playback: None,
                mirror: None,
                beside: None,
                files: None,
                waiting: None,
                old: (None, None, None, None),
            }),
        }
    }

    /// Whether an event is about something that is still there.
    pub fn is_current(&self, run: u64) -> bool {
        let inner = self.lock();
        inner
            .playback
            .as_ref()
            .is_some_and(|playback| playback.run == run)
            || inner
                .mirror
                .as_ref()
                .is_some_and(|mirror| mirror.run == run)
            || Self::is_beside(&inner, run)
    }

    /// Whether an event is about the pictures of the program that `watch` was told of.
    pub fn is_watched(&self, run: u64) -> bool {
        Self::is_beside(&self.lock(), run)
    }

    fn is_beside(inner: &Inner, run: u64) -> bool {
        inner
            .beside
            .as_ref()
            .is_some_and(|beside| beside.run == run)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn reporter(&self, inner: &mut Inner) -> Reporter {
        inner.last_run += 1;
        Reporter {
            run: inner.last_run,
            sender: self.events.clone(),
        }
    }

    /// Loads a URL, or a file over the data channel that `offer` sets up. A file
    /// may be asked for before the offer has come.
    pub fn load(&self, request: LoadRequest) {
        let mut inner = self.lock();
        inner.playback = None;
        inner.waiting = None;
        let uri = match &request.source {
            Source::Url(url) => {
                inner.mirror = None;
                inner.files = None;
                url.clone()
            }
            Source::File {
                id,
                name,
                size,
                mime,
            } => match &inner.files {
                Some(files) => files.serve(*id, name, *size, mime.as_deref()),
                None => {
                    inner.waiting = Some(request);
                    return;
                }
            },
        };
        let reporter = self.reporter(&mut inner);
        let started = Playback::start(
            &uri,
            &request,
            inner.volume,
            self.output.as_ref(),
            reporter.clone(),
        );
        let started =
            started.inspect_err(|error| reporter.fail(FailureKind::Load, error.to_string()));
        inner.playback = Some(Running {
            run: reporter.run,
            what: started.ok(),
        });
    }

    fn playing(&self, act: impl FnOnce(&Playback)) {
        if let Some(playback) = self
            .lock()
            .playback
            .as_ref()
            .and_then(|playback| playback.what.as_ref())
        {
            act(playback);
        }
    }

    pub fn play(&self) {
        self.playing(|playback| playback.set_paused(false));
    }

    pub fn pause(&self) {
        self.playing(|playback| playback.set_paused(true));
    }

    pub fn seek(&self, position: u64) {
        self.playing(|playback| playback.seek(position));
    }

    pub fn set_volume(&self, volume: Volume) {
        self.lock().volume = volume;
        self.playing(|playback| playback.set_volume(volume));
        if let Some(mirror) = self
            .lock()
            .mirror
            .as_ref()
            .and_then(|mirror| mirror.what.as_ref())
        {
            mirror.set_volume(volume);
        }
    }

    /// Answers an offer, for a mirror or for the data channel of a file cast.
    pub fn offer(&self, generation: u64, sdp: &str, ice_servers: Vec<IceServer>) {
        let mut inner = self.lock();
        inner.mirror = None;
        let reporter = self.reporter(&mut inner);
        let options = MirrorOptions {
            generation,
            ice_servers,
            decoders: self.decoders.clone(),
            volume: inner.volume,
        };
        let started = inner.channel().and_then(|channel| {
            let output = self.output.clone();
            Mirror::start(options, sdp, channel, output, reporter.clone())
        });
        let started =
            started.inspect_err(|error| reporter.fail(FailureKind::Connection, error.to_string()));
        inner.mirror = Some(Running {
            run: reporter.run,
            what: started.ok(),
        });
        let waiting = inner.waiting.take();
        drop(inner);
        if let Some(request) = waiting {
            self.load(request);
        }
    }

    /// Shows what another program on this computer puts into this socket, from its first
    /// picture on. [`MediaEvent::FirstFrame`] says when, and [`MediaEvent::Ended`] that
    /// there will be no more. The sound is that program's own.
    pub fn watch(&self, socket: &Path) -> anyhow::Result<()> {
        let mut inner = self.lock();
        inner.beside = None;
        let reporter = self.reporter(&mut inner);
        let run = reporter.run;
        let started = Beside::start(socket, self.output.as_ref(), reporter)?;
        inner.beside = Some(Running {
            run,
            what: Some(started),
        });
        Ok(())
    }

    pub fn remote_candidate(&self, generation: u64, candidate: &str, mline: u32) {
        if let Some(mirror) = self
            .lock()
            .mirror
            .as_ref()
            .and_then(|mirror| mirror.what.as_ref())
        {
            mirror.remote_candidate(generation, candidate, mline);
        }
    }

    /// Another cast is about to begin. The last picture stays until `forget_last`.
    pub fn next(&self) {
        let mut inner = self.lock();
        let playback = inner.playback.take().and_then(|playback| playback.what);
        if let Some(playback) = &playback {
            playback.set_paused(true);
        }
        let mirror = inner.mirror.take().and_then(|mirror| mirror.what);
        if let Some(mirror) = &mirror {
            mirror.set_volume(Volume {
                level: 0,
                muted: true,
            });
        }
        let beside = inner.beside.take().and_then(|beside| beside.what);
        inner.old = (playback, mirror, beside, inner.files.take());
        inner.waiting = None;
    }

    pub fn forget_last(&self) {
        self.lock().old = (None, None, None, None);
    }

    /// Stops whatever is playing and lets go of the display.
    pub fn stop(&self) {
        let mut inner = self.lock();
        inner.playback = None;
        inner.mirror = None;
        inner.beside = None;
        inner.files = None;
        inner.waiting = None;
        inner.old = (None, None, None, None);
    }
}
