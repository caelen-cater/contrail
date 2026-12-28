//! Shows the clips as a live screen, in each way that a system knows.

use std::time::Duration;

use contrail_core::backend::{BackendError, Connection};
#[cfg(feature = "airplay")]
use contrail_interop_airplay as airplay;
#[cfg(feature = "google-cast")]
use contrail_interop_cast as cast;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::{
    clip::{self, Frame},
    displays::Displays,
};

#[derive(Clone, Copy)]
pub enum Way {
    #[cfg(feature = "google-cast")]
    CastH264,
    #[cfg(feature = "google-cast")]
    CastVp8,
    #[cfg(feature = "airplay")]
    AirPlay,
}

pub fn ways(system: &str) -> &'static [Way] {
    match system {
        #[cfg(feature = "google-cast")]
        cast::SYSTEM => &[Way::CastH264, Way::CastVp8],
        #[cfg(feature = "airplay")]
        airplay::SYSTEM => &[Way::AirPlay],
        _ => &[],
    }
}

impl Way {
    pub fn name(self) -> &'static str {
        match self {
            #[cfg(feature = "google-cast")]
            Self::CastH264 => "a live screen in H.264",
            #[cfg(feature = "google-cast")]
            Self::CastVp8 => "a live screen in VP8",
            #[cfg(feature = "airplay")]
            Self::AirPlay => "a live screen",
        }
    }
}

pub enum News {
    /// What it takes, in words.
    Ready(String),
    /// The next picture has to stand by itself.
    NewStart,
    #[cfg_attr(not(feature = "google-cast"), allow(dead_code))]
    Bitrate(u32),
}

/// A clip that is played over and over.
struct Reel {
    frames: Vec<Frame>,
    next: usize,
}

impl Reel {
    fn new(frames: Vec<Frame>) -> Self {
        Self { frames, next: 0 }
    }

    /// The next one, if its time has come.
    fn due(&mut self, now: Duration) -> Option<Frame> {
        let step = self.frames.get(1)?.time;
        let time = step * u32::try_from(self.next).ok()?;
        if time > now {
            return None;
        }
        let frame = self.frames[self.next % self.frames.len()].clone();
        self.next += 1;
        Some(Frame { time, ..frame })
    }
}

enum End {
    #[cfg(feature = "google-cast")]
    Cast {
        frames: cast::Frames,
        events: UnboundedReceiver<cast::MirrorEvent>,
        sound: Reel,
    },
    #[cfg(feature = "airplay")]
    AirPlay {
        frames: airplay::Frames,
        events: UnboundedReceiver<airplay::MirrorEvent>,
        /// How many samples are sent.
        samples: usize,
    },
}

pub struct Live {
    picture: Reel,
    end: End,
}

impl Live {
    pub fn new(displays: &Displays, on: &Connection, way: Way) -> Result<Self, BackendError> {
        Ok(match way {
            #[cfg(feature = "google-cast")]
            Way::CastH264 | Way::CastVp8 => {
                let (codec, picture) = match way {
                    Way::CastVp8 => (cast::Codec::Vp8, clip::picture_in_vp8()),
                    _ => (cast::Codec::H264, clip::picture_in_h264()),
                };
                let what = cast::MirrorOffer {
                    video: vec![codec],
                    width: 1280,
                    height: 720,
                    ..cast::MirrorOffer::default()
                };
                let (frames, events) = displays.mirror_cast(on, what)?;
                Self {
                    picture: Reel::new(picture),
                    end: End::Cast {
                        frames,
                        events,
                        sound: Reel::new(clip::sound_in_opus()),
                    },
                }
            }
            #[cfg(feature = "airplay")]
            Way::AirPlay => {
                let what = airplay::MirrorOffer {
                    width: 1280,
                    height: 720,
                    fps: 30,
                    sound: true,
                };
                let (frames, events) = displays.mirror_airplay(on, what)?;
                Self {
                    picture: Reel::new(clip::picture_in_h264()),
                    end: End::AirPlay {
                        frames,
                        events,
                        samples: 0,
                    },
                }
            }
        })
    }

    /// Sends everything whose time has come, and says whether anybody still wants it.
    pub fn send(&mut self, now: Duration) -> bool {
        let mut is_wanted = true;
        match &mut self.end {
            #[cfg(feature = "google-cast")]
            End::Cast { frames, sound, .. } => {
                let frame = |frame: Frame| cast::Frame {
                    data: frame.data,
                    is_key: frame.is_key,
                    time: frame.time,
                };
                while let Some(due) = self.picture.due(now) {
                    is_wanted &= frames.picture(frame(due));
                }
                while let Some(due) = sound.due(now) {
                    is_wanted &= frames.sound(frame(due));
                }
            }
            #[cfg(feature = "airplay")]
            End::AirPlay {
                frames, samples, ..
            } => {
                while let Some(due) = self.picture.due(now) {
                    is_wanted &= frames.picture(airplay::Frame {
                        data: due.data,
                        is_key: due.is_key,
                        time: due.time,
                    });
                }
                /// A hundredth of a second.
                const STEP: usize = 441;
                while Duration::from_millis((*samples / STEP * 10) as u64) <= now {
                    let time = Duration::from_millis((*samples / STEP * 10) as u64);
                    is_wanted &= frames.sound(&clip::beep(*samples, STEP), time);
                    *samples += STEP;
                }
            }
        }
        is_wanted
    }

    pub async fn next(&mut self) -> Option<News> {
        match &mut self.end {
            #[cfg(feature = "google-cast")]
            End::Cast { events, .. } => events.recv().await.map(|event| match event {
                cast::MirrorEvent::Ready(limits) => News::Ready(format!(
                    "{}x{} at {}, {} kbit/s, {}",
                    limits.width,
                    limits.height,
                    limits.fps,
                    limits.bitrate / 1000,
                    if limits.sound {
                        "with sound"
                    } else {
                        "no sound"
                    },
                )),
                cast::MirrorEvent::KeyFrame => News::NewStart,
                cast::MirrorEvent::Bitrate(rate) => News::Bitrate(rate),
            }),
            #[cfg(feature = "airplay")]
            End::AirPlay { events, .. } => events.recv().await.map(|event| match event {
                airplay::MirrorEvent::Ready => News::Ready("1280x720 at 30, with sound".to_owned()),
                airplay::MirrorEvent::KeyFrame => News::NewStart,
            }),
        }
    }
}
