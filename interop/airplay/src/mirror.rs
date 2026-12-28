//! A live screen, which goes over a connection of its own.
//!
//! What Apple's own senders do for it includes FairPlay, and the only free
//! implementations of that are LGPL and GPL. But a device that has paired with HomeKit
//! gets everything encrypted with keys from that, and Apple TVs and televisions with
//! AirPlay built in then do without FairPlay. This is what `tvpipe` (Apache-2.0) does when
//! it is built without its `fairplay` feature, which must stay off here.

use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel},
    },
    time::Duration,
};

use contrail_core::rng::Rng;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tvpipe::{Event, H264, Options, SessionState, Storage, Stream};

use crate::{pairing::Pairing, wire::uuid};

/// How often to look for news while no frames come.
const PAUSE: Duration = Duration::from_millis(20);
/// More than a second of both. What does not fit is better forgotten than late.
const QUEUE: usize = 200;

/// How long the device may take to say goodbye. It is told in any case.
const GOODBYE: Duration = Duration::from_secs(5);

/// What the app is going to send.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MirrorOffer {
    /// Of the pictures, which the device fits to its screen.
    pub width: u32,
    /// See `width`.
    pub height: u32,
    /// Pictures a second, at most.
    pub fps: u32,
    /// Whether there is sound, with [`Frames::sound`].
    pub sound: bool,
}

impl Default for MirrorOffer {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 60,
            sound: true,
        }
    }
}

/// An encoded picture: H.264 without B-frames, one whole access unit with start codes, and
/// with SPS and PPS in front of every key frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    /// The access unit.
    pub data: Vec<u8>,
    /// Whether it stands by itself.
    pub is_key: bool,
    /// When it was recorded, on the same clock as the sound.
    pub time: Duration,
}

/// What the device wants of the encoder. There are no more when it is over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MirrorEvent {
    /// The device takes pictures from here on. What came before was thrown away.
    Ready,
    /// The next picture has to stand by itself.
    KeyFrame,
}

enum Part {
    Picture(Frame),
    Sound(Vec<i16>, Duration),
}

/// Takes the frames, from any thread. The live screen ends with its last clone.
#[derive(Clone, Debug)]
pub struct Frames(SyncSender<Part>);

impl Frames {
    fn send(&self, part: Part) -> bool {
        !matches!(self.0.try_send(part), Err(TrySendError::Disconnected(_)))
    }

    /// Whether anybody still wants them.
    pub fn picture(&self, frame: Frame) -> bool {
        self.send(Part::Picture(frame))
    }

    /// 44,100 samples of 16 bits a second, left and right in turn. AirPlay takes no other
    /// rate, and takes sound without loss.
    pub fn sound(&self, samples: &[i16], time: Duration) -> bool {
        self.send(Part::Sound(samples.to_vec(), time))
    }
}

/// The other end of both.
pub struct Feed {
    offer: MirrorOffer,
    frames: Receiver<Part>,
    events: UnboundedSender<MirrorEvent>,
}

pub fn feed(offer: MirrorOffer) -> (Frames, UnboundedReceiver<MirrorEvent>, Feed) {
    let (frames, queue) = sync_channel(QUEUE);
    let (events, receiver) = unbounded_channel();
    let feed = Feed {
        offer,
        frames: queue,
        events,
    };
    (Frames(frames), receiver, feed)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum News {
    On,
    Over(Why),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// The app has no more frames, or was told to stop.
    Asked,
    /// The device cannot do it, or not without FairPlay.
    NotSupported,
    Failed,
}

/// A live screen that is on, or on its way. It ends when this is dropped, and `news` says
/// when the device knows.
pub struct Screen {
    pub news: UnboundedReceiver<News>,
    stop: Arc<AtomicBool>,
}

impl Screen {
    pub fn start(device: SocketAddr, pairing: Option<&Pairing>, name: &str, feed: Feed) -> Self {
        let (tell, news) = unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let options = options(device, pairing, &feed.offer);
        let should_stop = stop.clone();
        let thread = std::thread::Builder::new().name(format!("AirPlay to {name}"));
        let started = thread.spawn({
            let tell = tell.clone();
            move || {
                let why = options.map_or(Why::Failed, |options| {
                    show(options, &feed, &should_stop, &tell)
                });
                let _ = tell.send(News::Over(why));
            }
        });
        if started.is_err() {
            let _ = tell.send(News::Over(Why::Failed));
        }
        Self { news, stop }
    }

    /// Ends it, and waits until the device has been told.
    pub async fn stop(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        while let Some(News::On) = self.news.recv().await {}
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn options(device: SocketAddr, pairing: Option<&Pairing>, offer: &MirrorOffer) -> Option<Options> {
    let mut rng = Rng::system();
    // What it would keep in a file: who this end is, and whom it knows.
    let known = match pairing {
        Some(pairing) => format!(
            "[credentials]\ncontroller = {}\nseed = {}\n\nreceiver = {}\npk = {}\nname = display\naddr = {device}\n",
            pairing.me,
            hex(&pairing.secret),
            hex(&pairing.identifier),
            hex(&pairing.key),
        ),
        None => format!(
            "[credentials]\ncontroller = {}\nseed = {}\n",
            uuid(&mut rng),
            hex(&rng.bytes::<32>()),
        ),
    };
    let options = Options::new()
        .to(format!("airplay:{device}"))
        .h264(offer.width, offer.height, offer.fps)
        .storage(Storage::memory_from(&known).ok()?)
        // The connection to the display would be back, but not what the app shows of it.
        .reconnect(Duration::ZERO);
    Some(if offer.sound {
        options.audio(44_100, 2)
    } else {
        options.no_audio()
    })
}

fn show(options: Options, feed: &Feed, stop: &AtomicBool, tell: &UnboundedSender<News>) -> Why {
    let Ok(mut stream) = Stream::start(options) else {
        return Why::Failed;
    };
    let (mut is_on, mut why) = (false, None);
    // The first time of the app's clock, and what the other clock said then.
    let mut start = None;
    while !stop.load(Ordering::Relaxed) {
        let part = feed.frames.recv_timeout(PAUSE);
        let now = stream.elapsed();
        let mut at = |time: Duration| {
            let (first, then) = *start.get_or_insert((time, now));
            (then + time).saturating_sub(first)
        };
        // An error here means that it is over, which the state says as well.
        match part {
            Ok(Part::Picture(frame)) => {
                let _ =
                    stream.write_h264(&frame.data, H264::new(at(frame.time), frame.is_key, true));
            }
            Ok(Part::Sound(samples, time)) => {
                let _ = stream.write_audio(&samples, at(time));
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        for event in stream.poll_events() {
            match event {
                Event::Connected(_) if !is_on => {
                    is_on = true;
                    let _ = tell.send(News::On);
                    let _ = feed.events.send(MirrorEvent::Ready);
                }
                Event::Receiver(news) => {
                    let code = news.code.as_deref();
                    why = why.or(code.map(|code| match code {
                        "fairplay-required" | "unsupported" | "password-unsupported" => {
                            Why::NotSupported
                        }
                        _ => Why::Failed,
                    }));
                }
                _ => {}
            }
        }
        if stream.take_keyframe_request() {
            let _ = feed.events.send(MirrorEvent::KeyFrame);
        }
        if stream.state() == SessionState::Ended {
            return why.unwrap_or(Why::Failed);
        }
    }
    // Whoever stops sharing sees it stop, even where a connection does not want to close.
    let (done, is_done) = sync_channel(1);
    let ended = std::thread::Builder::new().spawn(move || {
        let _ = stream.stop();
        let _ = done.send(());
    });
    if ended.is_ok() {
        let _ = is_done.recv_timeout(GOODBYE);
    }
    Why::Asked
}
