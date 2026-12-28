//! Spreads the packets of a large picture out over a moment.
//!
//! A picture that stands on its own can be hundreds of packets, on a desktop full of text.
//! `rtpgccbwe` lets them all go at once, and the other end only has room for so many until it
//! gets around to reading them: Windows keeps 64 KB for a socket. With some of them lost there
//! is no picture, so the display asks for another, and that one goes the same way.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use gst::prelude::*;

/// Bytes that may go together, and as many a second as a home network carries easily.
const AT_ONCE: f64 = 24_000.0;
const PER_SECOND: f64 = 8_000_000.0;

struct Bucket {
    room: f64,
    at: Instant,
}

impl Bucket {
    /// How long to wait before so many bytes go out.
    fn take(&mut self, bytes: usize, now: Instant) -> Duration {
        let since = now.saturating_duration_since(self.at).as_secs_f64();
        self.room = (self.room + since * PER_SECOND).min(AT_ONCE);
        self.at = now;
        self.room -= bytes as f64;
        if self.room >= 0.0 {
            return Duration::ZERO;
        }
        // Long enough for several, because a system does not keep to the microsecond.
        Duration::from_secs_f64((AT_ONCE / 2.0 - self.room) / PER_SECOND)
    }
}

/// Whoever pushes into this pad waits where there is too much of it.
pub(super) fn spread(pad: &gst::Pad) {
    let bucket = Mutex::new(Bucket {
        room: AT_ONCE,
        at: Instant::now(),
    });
    pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        if let Some(gst::PadProbeData::Buffer(packet)) = &info.data
            && let Ok(mut bucket) = bucket.lock()
        {
            let wait = bucket.take(packet.size(), Instant::now());
            if !wait.is_zero() {
                std::thread::sleep(wait);
            }
        }
        gst::PadProbeReturn::Ok
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How long it takes until so many packets are out.
    fn time_for(packets: u32, mut bucket: Bucket) -> Duration {
        let start = bucket.at;
        let mut now = start;
        for _ in 0..packets {
            now += bucket.take(1200, now);
        }
        now - start
    }

    #[test]
    fn a_large_picture_takes_a_moment_and_a_small_one_none() {
        let full = || Bucket {
            room: AT_ONCE,
            at: Instant::now(),
        };
        assert_eq!(time_for(20, full()), Duration::ZERO);
        // 360 KB, which is a full desktop at the size of a television.
        let large = time_for(300, full());
        assert!((40..50).contains(&large.as_millis()), "{large:?}");
    }

    #[test]
    fn it_is_never_more_than_the_other_end_has_room_for() {
        let mut bucket = Bucket {
            room: AT_ONCE,
            at: Instant::now(),
        };
        let (mut now, mut together) = (bucket.at, 0);
        for _ in 0..1000 {
            let wait = bucket.take(1200, now);
            now += wait;
            together = if wait.is_zero() {
                together + 1200
            } else {
                1200
            };
            assert!(together <= 24_000);
        }
    }
}
