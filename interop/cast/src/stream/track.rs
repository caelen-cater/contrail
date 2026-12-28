//! One stream of frames on its way to a device: what has been sent, what has arrived, and
//! what has to be sent again. Without sockets or a clock, like the engines of the core.
//!
//! The rules follow `cast/streaming/impl/sender_impl.cc` of Open Screen.

use std::{collections::VecDeque, time::Duration};

use super::{
    Frame,
    rtp::{Feedback, Header, Keys, packets, read_feedback, sender_report},
};

/// Frames are named with eight bits, so no more than this can be on their way.
const MOST_FRAMES: i64 = 110;
/// The smallest round trip that a measurement is believed to be.
const SHORTEST: Duration = Duration::from_micros(75);

/// What a track is made of.
pub struct Setup {
    pub payload_type: u8,
    pub ours: u32,
    pub theirs: u32,
    /// Ticks per second.
    pub rate: u32,
    pub keys: Keys,
    /// How long after a picture is taken it is shown.
    pub delay: Duration,
    /// Whether every frame stands by itself, as those of sound do.
    pub is_sound: bool,
}

struct Packet {
    is_due: bool,
    sent: Option<Duration>,
}

struct Sent {
    number: i64,
    timestamp: u32,
    is_key: bool,
    /// When it was handed over.
    at: Duration,
    /// Encrypted. Empty once the receiver has it.
    data: Vec<u8>,
    packets: Vec<Packet>,
    has_arrived: bool,
}

/// See the [module](self). All times are from the same clock, which starts at 0.
pub struct Track {
    setup: Setup,
    sequence: u16,
    /// Everything after the checkpoint, in order.
    frames: VecDeque<Sent>,
    checkpoint: i64,
    newest: i64,
    /// The last frame that the receiver knows of.
    known: i64,
    timestamp: Option<u64>,
    round_trip: Duration,
    /// Set while frames are thrown away until one stands by itself.
    is_skipping: bool,
    wants_key: bool,
    key: i64,
    /// The newest frame at the time of the last report.
    reported: i64,
    count: u32,
    bytes: u32,
    pub sent: u32,
    pub resent: u32,
}

impl Track {
    pub fn new(setup: Setup, sequence: u16) -> Self {
        Self {
            setup,
            sequence,
            frames: VecDeque::new(),
            checkpoint: -1,
            newest: -1,
            known: -1,
            timestamp: None,
            round_trip: Duration::ZERO,
            is_skipping: false,
            wants_key: false,
            key: -1,
            reported: -1,
            count: 0,
            bytes: 0,
            sent: 0,
            resent: 0,
        }
    }

    /// Takes a frame. When too much is on its way already, it is thrown away, and with a
    /// picture so are all that follow, up to the next one that stands by itself.
    pub fn push(&mut self, now: Duration, frame: Frame) {
        let is_key = frame.is_key || self.setup.is_sound;
        let is_late = self.waiting(now) > self.setup.delay;
        let is_full = self.newest - self.checkpoint >= MOST_FRAMES;
        if is_full || is_late && !self.setup.is_sound || self.is_skipping || self.newest < 0 {
            if !is_key || is_full {
                self.is_skipping = !self.setup.is_sound;
                self.wants_key |= self.is_skipping;
                return;
            }
            self.forget_late();
        }
        self.is_skipping = false;
        let Some(count) = packets(frame.data.len()) else {
            self.wants_key = !self.setup.is_sound;
            return;
        };
        self.newest += 1;
        let number = self.newest;
        let ticks = frame.time.as_micros() * u128::from(self.setup.rate) / 1_000_000;
        let ticks = ticks as u64;
        let ticks = self.timestamp.map_or(ticks, |last| ticks.max(last + 1));
        self.timestamp = Some(ticks);
        if is_key {
            (self.key, self.wants_key) = (number, false);
        }
        let mut data = frame.data;
        self.setup.keys.apply(number, &mut data);
        let packets = (0..count).map(|_| Packet {
            is_due: true,
            sent: None,
        });
        self.frames.push_back(Sent {
            number,
            timestamp: ticks as u32,
            is_key,
            at: now,
            data,
            packets: packets.collect(),
            has_arrived: false,
        });
    }

    /// Stops sending what a key frame makes useless.
    fn forget_late(&mut self) {
        for frame in &mut self.frames {
            for packet in &mut frame.packets {
                packet.is_due = false;
            }
            frame.data.clear();
            frame.has_arrived = true;
        }
    }

    /// How long the oldest frame has been on its way.
    pub fn waiting(&self, now: Duration) -> Duration {
        let mut frames = self.frames.iter();
        let oldest = frames.find(|frame| !frame.has_arrived);
        oldest.map_or(Duration::ZERO, |frame| now.saturating_sub(frame.at))
    }

    /// Whether the encoder has to make a frame that stands by itself.
    pub fn wants_key(&self) -> bool {
        self.wants_key
    }

    /// The next packet to send now, the oldest frame first.
    pub fn next(&mut self, now: Duration) -> Option<Vec<u8>> {
        let due = self.frames.iter().enumerate().find_map(|(index, frame)| {
            let packet = frame.packets.iter().position(|packet| packet.is_due)?;
            Some((index, packet))
        });
        // Reminders are no sign of a bad network.
        let is_asked_for = due.is_some();
        let (index, number) = match due {
            Some(due) => due,
            None if self.reminder().is_some_and(|at| at <= now) => {
                let last = self.frames.len() - 1;
                (last, self.frames[last].packets.len() - 1)
            }
            None => return None,
        };
        let frame = &mut self.frames[index];
        let count = frame.packets.len() as u16;
        let packet = &mut frame.packets[number];
        self.resent += u32::from(is_asked_for && packet.sent.is_some());
        self.sent += 1;
        *packet = Packet {
            is_due: false,
            sent: Some(now),
        };
        let header = Header {
            payload_type: self.setup.payload_type,
            sequence: self.sequence,
            timestamp: frame.timestamp,
            ssrc: self.setup.ours,
            is_key: frame.is_key,
            frame: frame.number,
            needs: if frame.is_key {
                frame.number
            } else {
                frame.number - 1
            },
            packet: number as u16,
            count,
        };
        self.sequence = self.sequence.wrapping_add(1);
        let packet = header.write(&frame.data);
        self.count = self.count.wrapping_add(1);
        self.bytes = self.bytes.wrapping_add(packet.len() as u32);
        Some(packet)
    }

    /// When to send something. `None` when there is nothing to do but listen.
    pub fn due(&self, now: Duration) -> Option<Duration> {
        let has_due = |frame: &Sent| frame.packets.iter().any(|packet| packet.is_due);
        if self.frames.iter().any(has_due) {
            Some(now)
        } else {
            self.reminder()
        }
    }

    /// A receiver that has lost the last frames whole does not know that there are any.
    /// So the last packet is sent again until it says that it does.
    fn reminder(&self) -> Option<Duration> {
        let frame = self.frames.back()?;
        if self.known >= self.newest || frame.has_arrived {
            return None;
        }
        let wait = (self.setup.delay / 20).max(self.round_trip * 2);
        Some(frame.packets.last()?.sent? + wait)
    }

    /// Whether the receiver may not have had a report yet. Until it has, it throws away
    /// everything else, so there is one in front of each frame.
    pub fn wants_report(&self) -> bool {
        self.round_trip.is_zero() && self.reported < self.newest
    }

    /// `ntp` is the time on the wall. Nothing before the first frame.
    pub fn report(&mut self, now: Duration, ntp: u64) -> Option<Vec<u8>> {
        self.timestamp?;
        self.reported = self.newest;
        let ticks = now.as_micros() * u128::from(self.setup.rate) / 1_000_000;
        let (ours, count, bytes) = (self.setup.ours, self.count, self.bytes);
        Some(sender_report(ours, ntp, ticks as u32, count, bytes))
    }

    /// Reads what the receiver says. `ntp` is the time on the wall. False when it is not
    /// about this track.
    pub fn hear(&mut self, now: Duration, ntp: u64, packet: &[u8]) -> bool {
        let (ours, theirs) = (self.setup.ours, self.setup.theirs);
        let Some(feedback) = read_feedback(packet, ours, theirs, self.newest) else {
            return false;
        };
        if feedback == Feedback::default() {
            return false;
        }
        if let Some((sent, held)) = feedback.report {
            let gone = ((ntp >> 16) as u32).wrapping_sub(sent).wrapping_sub(held);
            // Less than nothing is only two clocks that do not quite agree.
            let gone = if gone > u32::MAX / 2 { 0 } else { gone };
            let trip = Duration::from_micros(u64::from(gone) * 1_000_000 / 65_536);
            let trip = trip.clamp(SHORTEST, self.setup.delay);
            self.round_trip = match self.round_trip {
                Duration::ZERO => trip,
                last if trip > last => (last + trip) / 2,
                last => (last * 7 + trip) / 8,
            };
        }
        if let Some(checkpoint) = feedback.checkpoint {
            self.known = self.known.max(checkpoint);
            while self.checkpoint < checkpoint {
                self.checkpoint += 1;
                self.frames.pop_front();
            }
        }
        for number in feedback.has {
            self.known = self.known.max(number.min(self.newest));
            if let Some(frame) = self.frame(number) {
                frame.has_arrived = true;
                frame.data = Vec::new();
                frame
                    .packets
                    .iter_mut()
                    .for_each(|packet| packet.is_due = false);
            }
        }
        // It may have asked before the packet got there.
        let too_new = now.saturating_sub(self.round_trip);
        for (number, packet) in feedback.lacks {
            self.known = self.known.max(number.min(self.newest));
            let Some(frame) = self.frame(number).filter(|frame| !frame.has_arrived) else {
                continue;
            };
            let packets = frame.packets.iter_mut().enumerate();
            for (index, lost) in packets {
                let is_asked = packet.is_none_or(|packet| usize::from(packet) == index);
                if is_asked && lost.sent.is_some_and(|sent| sent <= too_new) {
                    lost.is_due = true;
                }
            }
        }
        // It goes on complaining until a key frame has arrived. One on its way is enough.
        self.wants_key |= feedback.is_lost && self.checkpoint >= self.key;
        true
    }

    fn frame(&mut self, number: i64) -> Option<&mut Sent> {
        let index = usize::try_from(number - self.checkpoint - 1).ok()?;
        self.frames.get_mut(index)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const fn ms(time: u64) -> Duration {
        Duration::from_millis(time)
    }

    fn track(is_sound: bool) -> Track {
        let setup = Setup {
            payload_type: 96,
            ours: 1,
            theirs: 2,
            rate: 90_000,
            keys: Keys {
                key: [1; 16],
                mask: [2; 16],
            },
            delay: ms(200),
            is_sound,
        };
        Track::new(setup, 0)
    }

    fn frame(time: u64, is_key: bool, length: usize) -> Frame {
        Frame {
            data: vec![0; length],
            is_key,
            time: ms(time),
        }
    }

    /// The frame, the packet and the number of packets, from the header.
    fn seen(packet: &[u8]) -> (u8, u8, u8) {
        (packet[13], packet[15], packet[17] + 1)
    }

    fn says(checkpoint: u8, losses: &[[u8; 4]]) -> Vec<u8> {
        let words = 4 + losses.len() as u8;
        let mut packet = vec![0x8f, 206, 0, words, 0, 0, 0, 2, 0, 0, 0, 1];
        packet.extend(b"CAST");
        packet.extend([checkpoint, losses.len() as u8, 0, 200]);
        packet.extend(losses.concat());
        packet
    }

    #[test]
    fn a_stream_begins_with_a_key_frame() {
        let mut track = track(false);
        track.push(ms(0), frame(0, false, 10));
        assert!(track.wants_key() && track.next(ms(0)).is_none());
        assert_eq!(track.report(ms(0), 0), None);
        track.push(ms(33), frame(33, true, 3_000));
        assert!(!track.wants_key());
        track.push(ms(66), frame(66, false, 10));
        let sent: Vec<_> = std::iter::from_fn(|| track.next(ms(66))).collect();
        let sent: Vec<_> = sent.iter().map(|packet| seen(packet)).collect();
        assert_eq!(sent, [(0, 0, 3), (0, 1, 3), (0, 2, 3), (1, 0, 1)]);
        assert!(track.wants_report());
        assert!(track.report(ms(66), 0).is_some());
        assert!(!track.wants_report());
    }

    #[test]
    fn what_is_lost_is_sent_again_and_only_that() {
        let mut track = track(false);
        track.push(ms(0), frame(0, true, 3_000));
        track.push(ms(33), frame(33, false, 10));
        while track.next(ms(33)).is_some() {}
        // Everything is gone. Nobody would ever know without a reminder.
        assert_eq!(track.due(ms(34)), Some(ms(43)));
        assert_eq!(track.next(ms(42)), None);
        assert_eq!(seen(&track.next(ms(43)).unwrap()), (1, 0, 1));

        // The first frame lacks its last two packets.
        assert!(track.hear(ms(50), 0, &says(255, &[[0, 0, 1, 1]])));
        assert_eq!(seen(&track.next(ms(50)).unwrap()), (0, 1, 3));
        assert_eq!(seen(&track.next(ms(50)).unwrap()), (0, 2, 3));
        assert_eq!(track.resent, 2);
        track.hear(ms(60), 0, &says(1, &[]));
        assert_eq!((track.due(ms(60)), track.waiting(ms(60))), (None, ms(0)));
        let other = says(1, &[]).iter().map(|byte| byte ^ 1).collect::<Vec<_>>();
        assert!(!track.hear(ms(60), 0, &other));
    }

    #[test]
    fn a_receiver_that_has_lost_the_picture_gets_one_key_frame() {
        let mut track = track(false);
        track.push(ms(0), frame(0, true, 10));
        track.hear(ms(10), 0, &says(0, &[]));
        let lost = [0x81, 206, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1];
        track.hear(ms(20), 0, &lost);
        assert!(track.wants_key());
        track.push(ms(33), frame(33, true, 10));
        assert!(!track.wants_key());
        track.hear(ms(40), 0, &lost);
        assert!(!track.wants_key(), "it is on its way");
    }

    #[test]
    fn a_network_that_is_stuck_gets_no_more_until_a_new_start() {
        let mut track = track(false);
        track.push(ms(0), frame(0, true, 10));
        for time in (33..=198).step_by(33) {
            track.push(ms(time), frame(time, false, 10));
        }
        while track.next(ms(198)).is_some() {}
        assert!(!track.wants_key());
        track.push(ms(231), frame(231, false, 10));
        assert!(track.wants_key());
        track.push(ms(264), frame(264, false, 10));
        track.push(ms(297), frame(297, true, 10));
        assert_eq!(seen(&track.next(ms(297)).unwrap()), (7, 0, 1));
        // Nobody needs the old ones any more.
        track.hear(ms(300), 0, &says(255, &[[0, 0xff, 0xff, 0]]));
        assert_eq!(track.next(ms(300)), None);
        // Sound has no such thing. It goes on until there are no numbers left.
        let mut track = self::track(true);
        for time in 0..200 {
            track.push(ms(time * 20), frame(time * 20, false, 10));
        }
        assert_eq!(track.frames.len(), 110);
        assert!(!track.wants_key());
    }

    #[test]
    fn a_round_trip_is_measured_without_the_time_that_the_receiver_took() {
        let mut track = track(false);
        track.push(ms(0), frame(0, true, 10));
        let mut packet = vec![0x81, 201, 0, 7, 0, 0, 0, 2, 0, 0, 0, 1];
        packet.extend([0; 12]);
        packet.extend(0x0001_0000_u32.to_be_bytes());
        packet.extend(0x4000_u32.to_be_bytes());
        // A second and 0.35 after that report, of which it held it for 0.25.
        track.hear(ms(1350), 0x0001_5999_0000, &packet);
        assert!(
            track.round_trip.abs_diff(ms(100)) < ms(1),
            "{:?}",
            track.round_trip
        );
    }

    #[test]
    fn timestamps_never_stand_still() {
        let mut track = track(false);
        for time in [0, 0, 10, 9] {
            track.push(ms(0), frame(time, true, 1));
        }
        let times: Vec<_> = track.frames.iter().map(|frame| frame.timestamp).collect();
        assert_eq!(times, [0, 1, 900, 901]);
    }
}
