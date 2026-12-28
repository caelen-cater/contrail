//! Mirroring with Cast Streaming, which is RTP over UDP with rules of its own and not
//! WebRTC. Feature `mirror`.
//!
//! The app or a bridge puts in encoded frames, and they go to the device encrypted. The
//! specification and the reference are `cast/protocol` and `cast/streaming` of Open Screen.

use std::{
    net::{IpAddr, SocketAddr},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio::{
    net::UdpSocket,
    sync::mpsc,
    time::{Instant, sleep_until},
};

pub mod offer;
mod rtp;
mod track;

use offer::Agreed;
use rtp::MAX_PACKET;
use track::Track;

/// Packets go out in small bunches, so that a large picture does not flood the Wi-Fi: this
/// many each time, which is 24 megabits a second at most, as in Open Screen.
const BUNCH: usize = 20;
const BUNCH_EVERY: Duration = Duration::from_millis(10);
const REPORT_EVERY: Duration = Duration::from_millis(500);
/// A device that says nothing for this long is gone.
const SILENCE: Duration = Duration::from_secs(15);
const LEAST_BITRATE: u32 = 300_000;
/// Room for a second of sound and pictures.
const QUEUE: usize = 128;

/// A video codec.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Codec {
    /// H.264. Every device with a hardware decoder has it.
    H264,
    /// VP8, which every device must have.
    Vp8,
    /// VP9.
    Vp9,
    /// H.265.
    H265,
    /// AV1.
    Av1,
}

/// What an encoder can make. The default is H.264 or VP8 with sound, at 1080p and 30
/// pictures a second.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MirrorOffer {
    /// The codecs there are encoders for, the best first.
    pub video: Vec<Codec>,
    /// Whether there is sound: Opus with 48,000 samples a second, in stereo.
    pub sound: bool,
    /// The widest picture.
    pub width: u32,
    /// The highest picture.
    pub height: u32,
    /// Pictures a second.
    pub fps: u32,
    /// Bits a second.
    pub bitrate: u32,
    /// How long after a picture is taken the device shows it. Less than this leaves less
    /// time to send again what the network has lost.
    pub delay: Duration,
}

/// What the device takes. An encoder has to keep to it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limits {
    /// The codec it has chosen. `None` when it only takes sound.
    pub codec: Option<Codec>,
    /// Whether it takes sound.
    pub sound: bool,
    /// The widest picture.
    pub width: u32,
    /// The highest picture.
    pub height: u32,
    /// Pictures a second.
    pub fps: u32,
    /// Bits a second.
    pub bitrate: u32,
}

/// One encoded picture, or one packet of sound.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    /// A whole access unit. H.264 and H.265 with start codes, and with the parameter sets
    /// in front of every key frame.
    pub data: Vec<u8>,
    /// Whether it can be decoded without any other. Sound always can.
    pub is_key: bool,
    /// When it was recorded, on any clock that sound and picture share.
    pub time: Duration,
}

/// What a mirror asks of the encoder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MirrorEvent {
    /// The device is ready. Frames that are put in before are thrown away.
    Ready(Limits),
    /// The next picture has to be a key frame.
    KeyFrame,
    /// The network takes this many bits a second for the picture, and no more.
    Bitrate(u32),
}

/// Where frames go in. When it is dropped, the mirror ends.
pub struct Mirror {
    pub(crate) frames: mpsc::Sender<(Kind, Frame)>,
    pub(crate) events: mpsc::UnboundedReceiver<MirrorEvent>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Sound,
    Picture,
}

/// The other end of a [`Mirror`].
pub struct Feed {
    frames: mpsc::Receiver<(Kind, Frame)>,
    events: mpsc::UnboundedSender<MirrorEvent>,
}

impl Mirror {
    pub(crate) fn new() -> (Self, Feed) {
        let (send_frames, frames) = mpsc::channel(QUEUE);
        let (send_events, events) = mpsc::unbounded_channel();
        let mirror = Self {
            frames: send_frames,
            events,
        };
        let feed = Feed {
            frames,
            events: send_events,
        };
        (mirror, feed)
    }

    /// Sends a picture. False when the mirror has ended.
    pub fn picture(&self, frame: Frame) -> bool {
        self.put(Kind::Picture, frame)
    }

    /// Sends a packet of sound. False when the mirror has ended.
    pub fn sound(&self, frame: Frame) -> bool {
        self.put(Kind::Sound, frame)
    }

    fn put(&self, kind: Kind, frame: Frame) -> bool {
        // A full queue is a task that gets no time. What is lost there is noticed like
        // anything else that is lost.
        !matches!(
            self.frames.try_send((kind, frame)),
            Err(mpsc::error::TrySendError::Closed(_))
        )
    }

    /// What the encoder has to do next. `None` when the mirror has ended.
    pub async fn next(&mut self) -> Option<MirrorEvent> {
        self.events.recv().await
    }
}

/// The time on the wall, as NTP writes it: seconds since 1900 with 32 bits of fraction.
fn ntp() -> u64 {
    const UNTIL_1970: u64 = 2_208_988_800;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let fraction = (u64::from(time.subsec_nanos()) << 32) / 1_000_000_000;
    (time.as_secs() + UNTIL_1970) << 32 | fraction
}

/// Finds out how much the network takes, from what gets lost and what gets stuck.
struct Meter {
    bitrate: u32,
    most: u32,
    told: u32,
    sent: u32,
    resent: u32,
}

impl Meter {
    fn new(most: u32) -> Self {
        Self {
            bitrate: most,
            most,
            told: most,
            sent: 0,
            resent: 0,
        }
    }

    /// Called twice a second. Gives a bitrate that is worth telling.
    fn measure(&mut self, now: Duration, track: &Track, delay: Duration) -> Option<u32> {
        let sent = track.sent - self.sent;
        let resent = track.resent - self.resent;
        (self.sent, self.resent) = (track.sent, track.resent);
        let is_stuck = track.waiting(now) > delay / 2;
        let next = if is_stuck || resent * 10 > sent {
            self.bitrate / 5 * 4
        } else {
            self.bitrate / 20 * 21
        };
        self.bitrate = next.clamp(LEAST_BITRATE.min(self.most), self.most);
        let is_news = self.bitrate.abs_diff(self.told) * 10 > self.told
            || self.bitrate == self.most && self.told != self.most;
        is_news.then(|| {
            self.told = self.bitrate;
            self.bitrate
        })
    }
}

/// Sends what is put in until nobody puts anything in any more, or the device has gone.
/// That is the difference between true and false.
pub async fn run(device: IpAddr, agreed: Agreed, delay: Duration, mut feed: Feed) -> bool {
    let Ok(socket) = open(device, agreed.port).await else {
        return false;
    };
    // What was put in while the device was making up its mind is too old to show.
    while feed.frames.try_recv().is_ok() {}
    let _ = feed.events.send(MirrorEvent::Ready(agreed.limits.clone()));

    let start = Instant::now();
    let mut meter = Meter::new(agreed.limits.bitrate);
    let (mut sound, mut picture) = (agreed.sound, agreed.picture);
    // From the clock of the frames to this one.
    let mut offset = None;
    let (mut heard, mut has_begun) = (start, false);
    let mut next_bunch = start;
    let mut next_report = start;
    let mut has_asked = false;
    let mut packet = [0; MAX_PACKET];
    loop {
        let now = start.elapsed();
        let tracks = || [&sound, &picture].into_iter().flatten();
        let due = tracks().filter_map(|track| track.due(now)).min();
        let due = due.map(|at| (start + at).max(next_bunch));
        let mut wake = start + now + SILENCE;
        for at in due.into_iter().chain(has_begun.then_some(next_report)) {
            wake = wake.min(at);
        }
        tokio::select! {
            fed = feed.frames.recv() => {
                let Some((kind, mut frame)) = fed else { return true };
                let now = start.elapsed();
                let from = *offset.get_or_insert(now.as_micros() as i64 - frame.time.as_micros() as i64);
                let time = frame.time.as_micros() as i64 + from;
                frame.time = Duration::from_micros(u64::try_from(time).unwrap_or(0));
                let track = match kind {
                    Kind::Sound => &mut sound,
                    Kind::Picture => &mut picture,
                };
                if let Some(track) = track {
                    track.push(now, frame);
                }
                if !has_begun {
                    (heard, next_report) = (Instant::now(), Instant::now());
                    has_begun = true;
                }
            }
            got = socket.recv(&mut packet) => {
                // An error is a port that nobody listens on yet, or no more.
                let Ok(length) = got else {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                    continue;
                };
                let (now, ntp) = (start.elapsed(), ntp());
                for track in [&mut sound, &mut picture].into_iter().flatten() {
                    if track.hear(now, ntp, &packet[..length]) {
                        heard = Instant::now();
                    }
                }
            }
            () = sleep_until(wake) => {}
        }
        if has_begun && heard.elapsed() > SILENCE {
            return false;
        }
        let now = start.elapsed();
        if has_begun && next_report <= Instant::now() {
            next_report = Instant::now() + REPORT_EVERY;
            for track in [&sound, &picture].into_iter().flatten() {
                if let Some(report) = track.report(now, ntp()) {
                    let _ = socket.send(&report).await;
                }
            }
            if let Some(bitrate) = picture.as_ref().and_then(|t| meter.measure(now, t, delay)) {
                let _ = feed.events.send(MirrorEvent::Bitrate(bitrate));
            }
        }
        if next_bunch <= Instant::now() {
            // Sound first: it is small, and a gap in it is heard at once.
            let mut left = BUNCH;
            for track in [&mut sound, &mut picture].into_iter().flatten() {
                while left > 0
                    && let Some(packet) = track.next(now)
                {
                    let _ = socket.send(&packet).await;
                    left -= 1;
                }
            }
            if left < BUNCH {
                next_bunch = Instant::now() + BUNCH_EVERY;
            }
        }
        let wants_key = picture.as_ref().is_some_and(Track::wants_key);
        if wants_key && !has_asked {
            let _ = feed.events.send(MirrorEvent::KeyFrame);
        }
        has_asked = wants_key;
    }
}

async fn open(device: IpAddr, port: u16) -> std::io::Result<UdpSocket> {
    let any: IpAddr = match device {
        IpAddr::V4(_) => [0, 0, 0, 0].into(),
        IpAddr::V6(_) => [0_u16; 8].into(),
    };
    let socket = UdpSocket::bind(SocketAddr::new(any, 0)).await?;
    socket.connect(SocketAddr::new(device, port)).await?;
    Ok(socket)
}
