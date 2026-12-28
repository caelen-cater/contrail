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
/// How long an encoder may take to make a key frame before it is asked again.
const KEY_FRAME: Duration = Duration::from_secs(1);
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

/// Where frames go in, from any thread. When the last one is dropped, the mirror ends.
#[derive(Clone)]
pub struct Frames(mpsc::Sender<(Kind, Frame)>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Sound,
    Picture,
}

/// The other end of [`Frames`] and of the events.
pub struct Feed {
    frames: mpsc::Receiver<(Kind, Frame)>,
    events: mpsc::UnboundedSender<MirrorEvent>,
}

/// The app's ends of a mirror, and the one that sends it.
pub fn feed() -> (Frames, mpsc::UnboundedReceiver<MirrorEvent>, Feed) {
    let (send_frames, frames) = mpsc::channel(QUEUE);
    let (events, receive_events) = mpsc::unbounded_channel();
    (Frames(send_frames), receive_events, Feed { frames, events })
}

impl Frames {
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
            self.0.try_send((kind, frame)),
            Err(mpsc::error::TrySendError::Closed(_))
        )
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

/// Puts the times of the frames on the clock of the session. Sound and picture share a
/// clock, and so they stay together. If one of them turns out to be on another clock, or
/// jumps, it is taken to be recorded when it came.
#[derive(Default)]
struct Clocks([Option<i64>; 2]);

impl Clocks {
    /// Further from now than this, a time cannot be right.
    const ODD: i64 = 2_000_000;

    fn place(&mut self, now: Duration, kind: Kind, time: Duration) -> Duration {
        let (now, time) = (now.as_micros() as i64, time.as_micros() as i64);
        let this = usize::from(kind == Kind::Picture);
        let offset = self.0[this].or(self.0[1 - this]);
        let offset = offset.filter(|offset| (time + offset).abs_diff(now) < Self::ODD as u64);
        let offset = offset.unwrap_or(now - time);
        self.0[this] = Some(offset);
        Duration::from_micros(u64::try_from(time + offset).unwrap_or(0))
    }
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
    let mut clocks = Clocks::default();
    let (mut heard, mut has_begun) = (start, false);
    let mut next_bunch = start;
    let mut next_report = start;
    let mut asked = None;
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
                frame.time = clocks.place(now, kind, frame.time);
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
        let is_time = has_begun && next_report <= Instant::now();
        for track in [&mut sound, &mut picture].into_iter().flatten() {
            if (is_time || track.wants_report())
                && let Some(report) = track.report(now, ntp())
            {
                let _ = socket.send(&report).await;
            }
        }
        if is_time {
            next_report = Instant::now() + REPORT_EVERY;
            if let Some(bitrate) = picture
                .as_ref()
                .and_then(|track| meter.measure(now, track, delay))
            {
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
        // An encoder may miss the question, or be between two pictures.
        let wants_key = picture.as_ref().is_some_and(Track::wants_key);
        if !wants_key {
            asked = None;
        } else if asked.is_none_or(|asked: Instant| asked.elapsed() > KEY_FRAME) {
            asked = Some(Instant::now());
            let _ = feed.events.send(MirrorEvent::KeyFrame);
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(time: u64) -> Duration {
        Duration::from_millis(time)
    }

    #[test]
    fn sound_and_picture_stay_together_when_they_can() {
        let mut clocks = Clocks::default();
        assert_eq!(clocks.place(ms(100), Kind::Sound, ms(5_000)), ms(100));
        // This picture was recorded with that sound, and took longer.
        assert_eq!(clocks.place(ms(130), Kind::Picture, ms(5_000)), ms(100));
        assert_eq!(clocks.place(ms(140), Kind::Sound, ms(5_020)), ms(120));
        // An encoder that adds a thousand hours of its own.
        let hours = ms(3_600_000_000);
        let mut clocks = Clocks::default();
        clocks.place(ms(100), Kind::Sound, ms(5_000));
        assert_eq!(clocks.place(ms(130), Kind::Picture, hours), ms(130));
        assert_eq!(
            clocks.place(ms(163), Kind::Picture, hours + ms(33)),
            ms(163)
        );
        assert_eq!(clocks.place(ms(165), Kind::Sound, ms(5_060)), ms(160));
        // Recorded before the session began.
        assert_eq!(clocks.place(ms(1), Kind::Sound, ms(4_800)), ms(0));
    }

    #[test]
    fn a_bitrate_goes_down_at_once_and_up_again_slowly() {
        let mut meter = Meter::new(5_000_000);
        let setup = track::Setup {
            payload_type: 96,
            ours: 1,
            theirs: 2,
            rate: 90_000,
            keys: rtp::Keys {
                key: [0; 16],
                mask: [0; 16],
            },
            delay: ms(200),
            is_sound: false,
        };
        let mut track = Track::new(setup, 0);
        (track.sent, track.resent) = (100, 5);
        assert_eq!(meter.measure(ms(500), &track, ms(200)), None);
        (track.sent, track.resent) = (200, 40);
        assert_eq!(meter.measure(ms(1_000), &track, ms(200)), Some(4_000_000));
        let mut told = Vec::new();
        for time in (1_500..10_000).step_by(500) {
            track.sent += 100;
            told.extend(meter.measure(ms(time), &track, ms(200)));
        }
        assert_eq!(told.last(), Some(&5_000_000));
        assert!(told.is_sorted(), "{told:?}");
    }
}
