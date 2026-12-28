//! URL and file casts: playbin3 and its state.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use gst::glib;
use gst::prelude::*;

use super::upright;
use super::{
    Failure, FailureKind, LoadRequest, MediaEvent, PlayState, Progress, Reporter, VideoOutput,
    Volume,
};

const PROGRESS_EVERY: Duration = Duration::from_millis(500);
const USER_AGENT: &str = concat!("Contrail/", env!("CARGO_PKG_VERSION"));

pub(super) struct Playback {
    playbin: gst::Element,
    shared: Arc<Shared>,
    worker: Option<std::thread::JoinHandle<()>>,
}

struct Shared {
    want: Mutex<Want>,
}

/// What people asked for, as opposed to what the pipeline is doing.
#[derive(Debug, Clone, Copy)]
struct Want {
    paused: bool,
    seek: Option<u64>,
    prerolled: bool,
    buffering: bool,
    live: bool,
    picture: bool,
}

impl Shared {
    fn want(&self) -> std::sync::MutexGuard<'_, Want> {
        self.want
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Playback {
    pub(super) fn start(
        uri: &str,
        request: &LoadRequest,
        volume: Volume,
        output: &dyn VideoOutput,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let playbin = gst::ElementFactory::make("playbin3")
            .property("uri", uri)
            .property("video-sink", output.sink()?)
            .property("audio-sink", audio_sink()?)
            .build()?;
        let turn = request
            .still
            .then(|| {
                gst::ElementFactory::make("videoflip")
                    .property_from_str("video-direction", "auto")
                    .build()
            })
            .transpose()?;
        if let Some(turn) = &turn {
            playbin.set_property("video-filter", turn);
        }
        let turn = turn.map(|turn| turn.downgrade());
        let traffic = Arc::new(Traffic::default());
        let seen = traffic.clone();
        playbin.connect("source-setup", false, move |values| {
            let source = values.get(1)?.get::<gst::Element>().ok()?;
            if source.has_property("user-agent") {
                source.set_property("user-agent", USER_AGENT);
            }
            let seen = seen.clone();
            let data = source.static_pad("src")?;
            if let Some(turn) = turn.as_ref().and_then(glib::WeakRef::upgrade) {
                upright::by_the_file(&data, &turn);
            }
            data.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
                seen.seen();
                gst::PadProbeReturn::Ok
            });
            None
        });

        let shared = Arc::new(Shared {
            want: Mutex::new(Want {
                paused: request.paused,
                seek: (request.start_at > 0).then_some(request.start_at),
                prerolled: false,
                buffering: false,
                live: false,
                picture: true,
            }),
        });
        set_volume(&playbin, volume);
        watch_first_frame(&playbin, &report);
        report.send(MediaEvent::State(PlayState::Loading));

        let worker = Worker {
            playbin: playbin.clone(),
            shared: shared.clone(),
            report,
            traffic,
            still: request.still,
        };
        let worker = std::thread::Builder::new()
            .name("playback".into())
            .spawn(move || worker.run())?;
        Ok(Self {
            playbin,
            shared,
            worker: Some(worker),
        })
    }

    pub(super) fn set_volume(&self, volume: Volume) {
        set_volume(&self.playbin, volume);
    }

    pub(super) fn set_paused(&self, paused: bool) {
        let mut want = self.shared.want();
        want.paused = paused;
        if want.prerolled && !want.buffering {
            let target = if paused {
                gst::State::Paused
            } else {
                gst::State::Playing
            };
            let _ = self.playbin.set_state(target);
        }
    }

    pub(super) fn seek(&self, position: u64) {
        let mut want = self.shared.want();
        if want.prerolled {
            seek_to(&self.playbin, position);
        } else {
            want.seek = Some(position);
        }
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        // The worker goes first, so that it cannot start what is being stopped.
        if let Some(bus) = self.playbin.bus() {
            let _ = bus.post(gst::message::Application::new(gst::Structure::new_empty(
                "contrail-stop",
            )));
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        let _ = self.playbin.set_state(gst::State::Null);
    }
}

fn set_volume(playbin: &gst::Element, volume: Volume) {
    playbin.set_property("volume", volume.amplitude());
    playbin.set_property("mute", volume.muted);
}

fn watch_first_frame(playbin: &gst::Element, report: &Reporter) {
    let Some(pad) = playbin
        .property::<gst::Element>("video-sink")
        .static_pad("sink")
    else {
        return;
    };
    let report = report.clone();
    pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
        report.send(MediaEvent::FirstFrame);
        gst::PadProbeReturn::Remove
    });
}

fn seek_to(playbin: &gst::Element, position: u64) {
    let flags = gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_NEAREST;
    let _ = playbin.seek_simple(flags, gst::ClockTime::from_mseconds(position));
}

/// Set to a path, the sound goes there, as plain samples, and not to the speakers. Tests on
/// Windows need that: this computer would hear itself, and send that on.
const SOUND_TO: &str = "CONTRAIL_SOUND_TO";

/// The sound output. Falls back to silence on a machine without one, because a
/// missing sound card is no reason not to show the picture.
pub(super) fn audio_sink() -> anyhow::Result<gst::Element> {
    let Some(path) = std::env::var_os(SOUND_TO) else {
        return Ok(gst::ElementFactory::make("autoaudiosink").build()?);
    };
    let bin = gst::parse::bin_from_description(
        "audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=1 \
         ! filesink name=out buffer-mode=unbuffered",
        true,
    )?;
    if let Some(out) = bin.by_name("out") {
        out.set_property("location", path.to_string_lossy().as_ref());
    }
    Ok(bin.upcast())
}

/// What has come from where the media is.
#[derive(Default)]
struct Traffic {
    ever: AtomicBool,
    lately: AtomicBool,
}

impl Traffic {
    fn seen(&self) {
        self.ever.store(true, Ordering::Relaxed);
        self.lately.store(true, Ordering::Relaxed);
    }
}

struct Worker {
    playbin: gst::Element,
    shared: Arc<Shared>,
    report: Reporter,
    traffic: Arc<Traffic>,
    still: bool,
}

impl Worker {
    fn run(self) {
        let Some(bus) = self.playbin.bus() else {
            return;
        };
        match self.playbin.set_state(gst::State::Paused) {
            Ok(gst::StateChangeSuccess::NoPreroll) => self.shared.want().live = true,
            Ok(_) => {}
            Err(_) => {
                // The bus has the reason. If it does not, say something anyway.
                if let Some(message) = bus.timed_pop_filtered(
                    gst::ClockTime::from_mseconds(200),
                    &[gst::MessageType::Error],
                ) {
                    self.handle(&message);
                } else {
                    self.report
                        .fail(FailureKind::Load, "the pipeline did not start");
                }
                return;
            }
        }
        if self.shared.want().live {
            self.prerolled();
        }

        let mut last = None;
        let tick = gst::ClockTime::from_nseconds(PROGRESS_EVERY.as_nanos() as u64);
        loop {
            match bus.timed_pop(tick) {
                Some(message) => {
                    if self.handle(&message) {
                        return;
                    }
                }
                None => {
                    if self.traffic.lately.swap(false, Ordering::Relaxed) && self.waiting() {
                        self.report.send(MediaEvent::Data);
                    }
                    let progress = self.progress();
                    if progress != last {
                        if let Some(progress) = progress {
                            self.report.send(MediaEvent::Progress(progress));
                        }
                        last = progress;
                    }
                }
            }
        }
    }

    /// Returns true when there is nothing left to do.
    fn handle(&self, message: &gst::Message) -> bool {
        use gst::MessageView;
        match message.view() {
            MessageView::Application(message) => message
                .structure()
                .is_some_and(|s| s.name() == "contrail-stop"),
            MessageView::Eos(_) if self.still => false,
            MessageView::StreamsSelected(selected) => {
                self.shared.want().picture = selected
                    .streams()
                    .any(|stream| stream.stream_type().contains(gst::StreamType::VIDEO));
                false
            }
            MessageView::Eos(_) => {
                if let Some(progress) = self.progress() {
                    self.report.send(MediaEvent::Progress(progress));
                }
                self.report.send(MediaEvent::Ended);
                false
            }
            MessageView::Error(error) => {
                let mut failure = classify(&error.error(), error.debug().as_deref());
                // A source that gets no connection calls that a broken stream.
                let is_from_the_source = message
                    .src()
                    .and_then(|source| source.downcast_ref::<gst::Element>())
                    .is_some_and(|source| {
                        source.element_flags().contains(gst::ElementFlags::SOURCE)
                    });
                if failure.kind == FailureKind::Format
                    && (is_from_the_source || !self.traffic.ever.load(Ordering::Relaxed))
                {
                    failure.kind = FailureKind::Load;
                }
                tracing::warn!(detail = %failure.detail, kind = ?failure.kind, "playback failed");
                self.report.send(MediaEvent::Failed(failure));
                true
            }
            MessageView::Buffering(buffering) => {
                self.traffic.lately.store(true, Ordering::Relaxed);
                self.buffering(buffering.percent());
                false
            }
            MessageView::AsyncDone(_) => {
                if !self.shared.want().prerolled {
                    self.prerolled();
                }
                if let Some(progress) = self.progress() {
                    self.report.send(MediaEvent::Progress(progress));
                }
                false
            }
            MessageView::StateChanged(change)
                if message.src() == Some(self.playbin.upcast_ref()) =>
            {
                self.state_changed(change.current(), change.pending());
                false
            }
            MessageView::DurationChanged(_) => {
                if let Some(progress) = self.progress() {
                    self.report.send(MediaEvent::Progress(progress));
                }
                false
            }
            MessageView::ClockLost(_) => {
                let _ = self.playbin.set_state(gst::State::Paused);
                if !self.shared.want().paused {
                    let _ = self.playbin.set_state(gst::State::Playing);
                }
                false
            }
            MessageView::Latency(_) => {
                if let Some(bin) = self.playbin.downcast_ref::<gst::Bin>() {
                    let _ = bin.recalculate_latency();
                }
                false
            }
            _ => false,
        }
    }

    fn waiting(&self) -> bool {
        let want = self.shared.want();
        !want.prerolled || want.buffering
    }

    fn prerolled(&self) {
        let mut want = self.shared.want();
        want.prerolled = true;
        if !want.picture {
            self.report.send(MediaEvent::NoPicture);
        }
        if let Some(position) = want.seek.take()
            && !want.live
        {
            seek_to(&self.playbin, position);
        }
        if !want.paused && !want.buffering {
            let _ = self.playbin.set_state(gst::State::Playing);
        } else if want.paused {
            self.report.send(MediaEvent::State(PlayState::Paused));
        }
    }

    fn buffering(&self, percent: i32) {
        let mut want = self.shared.want();
        if want.live {
            return;
        }
        if percent < 100 && !want.buffering {
            want.buffering = true;
            if want.prerolled && !want.paused {
                let _ = self.playbin.set_state(gst::State::Paused);
                self.report.send(MediaEvent::State(PlayState::Buffering));
            }
        } else if percent >= 100 && want.buffering {
            want.buffering = false;
            if want.prerolled && !want.paused {
                let _ = self.playbin.set_state(gst::State::Playing);
            }
        }
    }

    fn state_changed(&self, current: gst::State, pending: gst::State) {
        if pending != gst::State::VoidPending {
            return;
        }
        let want = *self.shared.want();
        match current {
            gst::State::Playing => self.report.send(MediaEvent::State(PlayState::Playing)),
            gst::State::Paused if want.prerolled && want.paused => {
                self.report.send(MediaEvent::State(PlayState::Paused))
            }
            _ => {}
        }
    }

    fn progress(&self) -> Option<Progress> {
        let position = self.playbin.query_position::<gst::ClockTime>()?;
        let duration = self
            .playbin
            .query_duration::<gst::ClockTime>()
            .filter(|d| !d.is_zero());
        let mut query = gst::query::Seeking::new(gst::Format::Time);
        let seekable = self.playbin.query(&mut query) && query.result().0;
        let live = self.shared.want().live || duration.is_none() && !seekable;
        Some(Progress {
            position: position.mseconds(),
            duration: duration.map(gst::ClockTime::mseconds),
            live,
            seekable,
        })
    }
}

fn classify(error: &glib::Error, debug: Option<&str>) -> Failure {
    let kind = if let Some(error) = error.kind::<gst::StreamError>() {
        match error {
            gst::StreamError::Decrypt | gst::StreamError::DecryptNokey => FailureKind::Drm,
            _ => FailureKind::Format,
        }
    } else if error.matches(gst::CoreError::MissingPlugin) {
        FailureKind::Format
    } else {
        FailureKind::Load
    };
    let detail = match debug {
        Some(debug) => format!("{} ({debug})", error.message()),
        None => error.message().to_owned(),
    };
    // Encrypted HLS and DASH fail in the demuxer with an ordinary error.
    let encrypted = ["SAMPLE-AES", "ContentProtection", "encrypted", "decrypt"]
        .iter()
        .any(|word| detail.contains(word));
    Failure {
        kind: if encrypted { FailureKind::Drm } else { kind },
        detail,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RunEvent, Source};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use tokio::sync::mpsc::unbounded_channel;

    struct Nowhere;

    impl VideoOutput for Nowhere {
        fn sink(&self) -> anyhow::Result<gst::Element> {
            Ok(gst::ElementFactory::make("fakesink").build()?)
        }
    }

    /// Why an address cannot be played.
    fn failure(uri: &str) -> FailureKind {
        gst::init().unwrap();
        let (sender, mut events) = unbounded_channel();
        let request = LoadRequest {
            source: Source::Url(uri.to_owned()),
            start_at: 0,
            paused: false,
            still: false,
        };
        let volume = Volume {
            level: 0,
            muted: true,
        };
        let report = Reporter { run: 1, sender };
        let _playback = Playback::start(uri, &request, volume, &Nowhere, report).unwrap();
        while let Some(RunEvent { event, .. }) = events.blocking_recv() {
            if let MediaEvent::Failed(failure) = event {
                return failure.kind;
            }
        }
        panic!("it ended without a word")
    }

    /// A web server that has one answer for everything.
    fn server(answer: Vec<u8>) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(&answer);
            }
        });
        format!("http://{address}/film.mp4")
    }

    fn answer(head: &str, body: &[u8]) -> Vec<u8> {
        let head = format!(
            "HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        [head.as_bytes(), body].concat()
    }

    #[test]
    fn an_address_that_cannot_be_reached_is_no_matter_of_the_format() {
        // Nobody has this port any more.
        let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr();
        let closed = format!("http://{}/film.mp4", closed.unwrap());
        assert_eq!(failure(&closed), FailureKind::Load);
        assert_eq!(
            failure("http://does-not-exist.invalid/film.mp4"),
            FailureKind::Load
        );
        let missing = server(answer("404 Not Found", b"<h1>Not here</h1>"));
        assert_eq!(failure(&missing), FailureKind::Load);
        // It hangs up without a word.
        assert_eq!(failure(&server(Vec::new())), FailureKind::Load);
    }

    #[test]
    fn what_is_not_media_is_a_matter_of_the_format() {
        let page = b"<!doctype html><title>Films</title><p>Here is one.";
        let page = answer("200 OK\r\nContent-Type: text/html", page);
        assert_eq!(failure(&server(page)), FailureKind::Format);
        let noise: Vec<u8> = (0..200_000u32).map(|n| ((n * 7919) >> 3) as u8).collect();
        let noise = answer("200 OK\r\nContent-Type: video/mp4", &noise);
        assert_eq!(failure(&server(noise)), FailureKind::Format);
    }
}
