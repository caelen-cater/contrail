//! URL and file casts: playbin3 and its state.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gst::glib;
use gst::prelude::*;

use super::upright;
use super::{
    Failure, FailureKind, LoadRequest, MediaEvent, PlayState, Progress, Reporter, VideoOutput,
    Volume,
};

const PROGRESS_EVERY: Duration = Duration::from_millis(500);
/// Nothing that is well takes this long.
const TIME_TO_STOP: Duration = Duration::from_secs(3);
/// What a thread needs to begin, on a busy computer.
const TIME_TO_BEGIN: Duration = Duration::from_millis(30);
const USER_AGENT: &str = concat!("Contrail/", env!("CARGO_PKG_VERSION"));
/// From here on decodebin3 can take streams that were parsed where they came from. Before, it
/// goes through a null pointer when it stops and one of them had ended before another one
/// began: a film that is cut off after its head, for example, took the display with it.
const PARSED_STREAMS_ARE_SAFE: (u32, u32, u32, u32) = (1, 24, 9, 0);

pub(super) struct Playback {
    playbin: gst::Element,
    shared: Arc<Shared>,
    gate: Arc<Gate>,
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
        if gst::version() < PARSED_STREAMS_ARE_SAFE {
            parse_late(&playbin);
        }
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
        let gate = Arc::new(Gate::default());
        let held = gate.clone();
        playbin.connect("source-setup", false, move |values| {
            let source = values.get(1)?.get::<gst::Element>().ok()?;
            #[cfg(target_os = "linux")]
            super::soup::mend(&source);
            if source.has_property("user-agent") {
                source.set_property("user-agent", USER_AGENT);
            }
            let seen = seen.clone();
            let data = source.static_pad("src")?;
            held.hold(&source, &data);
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
            gate: gate.clone(),
            still: request.still,
        };
        let worker = std::thread::Builder::new()
            .name("playback".into())
            .spawn(move || worker.run())?;
        Ok(Self {
            playbin,
            shared,
            gate,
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
        let (playbin, gate) = (self.playbin.clone(), self.gate.clone());
        let (done, stopped) = std::sync::mpsc::channel::<()>();
        let stopping = std::thread::Builder::new()
            .name("stopping".into())
            .spawn(move || {
                let _done = done;
                stop(&playbin, &gate);
            });
        match stopping {
            // It hangs up when it is through.
            Ok(_) if stopped.recv_timeout(TIME_TO_STOP) == Err(RecvTimeoutError::Timeout) => {
                tracing::error!("a film does not stop, and is left behind");
            }
            Ok(_) => {}
            Err(_) => stop(&self.playbin, &self.gate),
        }
    }
}

/// Lets decodebin3 parse what comes, as GStreamer did up to 1.22.
fn parse_late(playbin: &gst::Element) {
    let Some(playbin) = playbin.downcast_ref::<gst::Bin>() else {
        return;
    };
    playbin.connect_deep_element_added(|_, _, element| {
        if element
            .factory()
            .is_some_and(|factory| factory.name() == "urisourcebin")
            && element.has_property("parse-streams")
        {
            element.set_property("parse-streams", false);
        }
    });
}

/// Stops a film from the beginning to the end. GStreamer does it the other way round, and goes
/// through a null pointer when something comes in the wrong moment: the first picture, before
/// 1.24.9, or the list of parts of a stream.
fn stop(playbin: &gst::Element, gate: &Gate) {
    let is_in_parts = || {
        ["hlsdemux2", "dashdemux2", "mssdemux2"]
            .iter()
            .any(|demuxer| !named(playbin, demuxer).is_empty())
    };
    if gst::version() < PARSED_STREAMS_ARE_SAFE {
        dry_up(playbin);
        gate.shut();
    } else {
        // A newer decodebin3 can hold a stream where no flush comes by, and a flush waits for it.
        // A source that cannot get rid of a long film does no harm, and is not waited for.
        let patience = if is_in_parts() { 500 } else { 50 };
        gate.calm(Duration::from_millis(patience));
    }
    if is_in_parts() {
        // Its thread for the parts waits for ever if it is told to end before it has begun.
        std::thread::sleep(TIME_TO_BEGIN);
    }
    let _ = playbin.set_state(gst::State::Null);
}

/// All elements in there that are of one kind.
fn named(playbin: &gst::Element, factory: &str) -> Vec<gst::Element> {
    playbin
        .downcast_ref::<gst::Bin>()
        .into_iter()
        .flat_map(|bin| bin.iterate_all_by_element_factory_name(factory))
        .flatten()
        .collect()
}

/// Lets nothing more flow into decodebin3, and waits for what is on its way.
fn dry_up(playbin: &gst::Element) {
    const PATIENCE: Duration = Duration::from_millis(500);
    for source in named(playbin, "urisourcebin") {
        for pad in source.src_pads() {
            pad.push_event(gst::event::FlushStart::new());
        }
    }
    let until = Instant::now() + PATIENCE;
    for pad in named(playbin, "decodebin3")
        .iter()
        .flat_map(|bin| bin.sink_pads())
    {
        // Whoever pushes something through a pad holds this lock until it is through.
        // SAFETY: the pad is there for as long as it is in hand here.
        let lock = unsafe { &raw mut (*pad.as_ptr()).stream_rec_lock };
        while unsafe { glib::ffi::g_rec_mutex_trylock(lock) } == glib::ffi::GFALSE {
            if Instant::now() > until {
                return tracing::warn!("a film takes long to stop");
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        unsafe { glib::ffi::g_rec_mutex_unlock(lock) };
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

/// Holds back what the source has until everything behind it is ready, and stops it before
/// everything behind it. playbin3 starts its source first, and what comes at once is lost if
/// it comes too soon: a small photo from this computer or its network would never appear. It
/// stops it last, and a stream whose list of parts came in that moment ended the program.
#[derive(Default)]
struct Gate(Mutex<Held>);

#[derive(Default)]
struct Held {
    is_open: bool,
    sources: Vec<glib::WeakRef<gst::Element>>,
    pads: Vec<(gst::Pad, Option<gst::PadProbeId>)>,
}

impl Gate {
    fn held(&self) -> std::sync::MutexGuard<'_, Held> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn hold(&self, source: &gst::Element, pad: &gst::Pad) {
        let mut held = self.held();
        held.sources.push(source.downgrade());
        if !held.is_open {
            let block = gst::PadProbeType::BLOCK | gst::PadProbeType::BUFFER;
            let probe = pad.add_probe(block, |_, _| gst::PadProbeReturn::Ok);
            held.pads.push((pad.clone(), probe));
        }
    }

    fn open(&self) {
        let mut held = self.held();
        held.is_open = true;
        for (pad, probe) in held.pads.drain(..) {
            if let Some(probe) = probe {
                pad.remove_probe(probe);
            }
        }
    }

    /// Lets nothing new out of the sources, and waits for what is on its way.
    fn calm(&self, patience: Duration) {
        let quiet =
            gst::PadProbeType::IDLE | gst::PadProbeType::BLOCK | gst::PadProbeType::DATA_DOWNSTREAM;
        let sources = std::mem::take(&mut self.held().sources);
        let pads = sources
            .iter()
            .filter_map(|source| source.upgrade()?.static_pad("src"));
        let calm: Vec<_> = pads
            .map(|pad| {
                let (tell, told) = std::sync::mpsc::channel();
                pad.add_probe(quiet, move |_, _| {
                    let _ = tell.send(());
                    gst::PadProbeReturn::Ok
                });
                told
            })
            .collect();
        let until = Instant::now() + patience;
        for calm in calm {
            let _ = calm.recv_timeout(until.saturating_duration_since(Instant::now()));
        }
    }

    /// Stops the sources. Something that a flush has let go of cannot hold them up.
    fn shut(&self) {
        let sources = std::mem::take(&mut self.held().sources);
        for source in sources.iter().filter_map(glib::WeakRef::upgrade) {
            source.set_locked_state(true);
            let _ = source.set_state(gst::State::Null);
        }
    }
}

struct Worker {
    playbin: gst::Element,
    shared: Arc<Shared>,
    report: Reporter,
    traffic: Arc<Traffic>,
    gate: Arc<Gate>,
    still: bool,
}

impl Worker {
    fn run(self) {
        let Some(bus) = self.playbin.bus() else {
            return;
        };
        let started = self.playbin.set_state(gst::State::Paused);
        self.gate.open();
        match started {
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
        let (_playback, mut events) = play(uri);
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

    /// A second of a picture and of a sound, with everything that says so at the beginning.
    fn film() -> Vec<u8> {
        crate::init().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let film = folder.path().join("film.mov");
        let make = gst::parse::launch(
            "qtmux name=film faststart=true ! filesink name=file \
             videotestsrc num-buffers=30 ! video/x-raw,width=64,height=48 ! jpegenc ! film. \
             audiotestsrc num-buffers=43 ! alawenc ! film.",
        );
        let make = make.unwrap().downcast::<gst::Pipeline>().unwrap();
        // In the words above, the path of another system could mean something else.
        make.by_name("file")
            .unwrap()
            .set_property("location", film.to_str());
        make.set_state(gst::State::Playing).unwrap();
        let done = make.bus().unwrap().timed_pop_filtered(
            gst::ClockTime::from_seconds(20),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        assert!(matches!(done.unwrap().type_(), gst::MessageType::Eos));
        make.set_state(gst::State::Null).unwrap();
        std::fs::read(film).unwrap()
    }

    fn play(uri: &str) -> (Playback, tokio::sync::mpsc::UnboundedReceiver<RunEvent>) {
        crate::init().unwrap();
        let (sender, events) = unbounded_channel();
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
        let playback = Playback::start(uri, &request, volume, &Nowhere, report).unwrap();
        (playback, events)
    }

    #[test]
    fn a_film_that_is_cut_off_does_no_harm() {
        let film = film();
        let head = film.windows(4).position(|name| name == b"mdat").unwrap();
        // The beginning of one of the two tracks, and nothing of the other.
        let film = server(answer(
            "200 OK\r\nContent-Type: video/quicktime",
            &film[..head + 6000],
        ));
        for _ in 0..10 {
            let (playback, mut events) = play(&film);
            let long = Instant::now() + Duration::from_millis(500);
            while Instant::now() < long {
                match events.try_recv().map(|event| event.event) {
                    Ok(MediaEvent::Ended | MediaEvent::Failed(_)) => break,
                    _ => std::thread::sleep(Duration::from_millis(5)),
                }
            }
            drop(playback);
        }
    }

    /// Not a proof: one in some thousand of these ended the program before.
    #[test]
    fn a_film_can_be_stopped_as_it_begins() {
        let list = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n\
                    #EXTINF:4,\npart.ts\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST\n";
        let mut left_behind = 0;
        for (kind, body) in [
            ("video/quicktime", film()),
            ("application/vnd.apple.mpegurl", list.into()),
        ] {
            let kind = format!("200 OK\r\nContent-Type: {kind}");
            let film = server(answer(&kind, &body));
            for wait in 0..60 {
                let (playback, _events) = play(&film);
                std::thread::sleep(Duration::from_millis(wait / 2));
                let asked = Instant::now();
                drop(playback);
                let took = asked.elapsed();
                assert!(took < TIME_TO_STOP + Duration::from_secs(1), "it hangs");
                left_behind += usize::from(took >= TIME_TO_STOP);
            }
        }
        // GStreamer 1.28 stands still by itself in one stop out of some thousand.
        assert!(left_behind < 2, "{left_behind} films did not stop");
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
