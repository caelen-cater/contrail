//! The packets of Cast Streaming: RTP with a header of its own, and RTCP with what a
//! receiver has and lacks. The definitions are in `cast/streaming/impl/rtp_defines.h` of
//! Open Screen.

use aes::Aes128;
use ctr::{
    Ctr128BE,
    cipher::{KeyIvInit, StreamCipher},
};

/// What fits into one Ethernet frame, behind the headers of IPv6 and UDP.
pub const MAX_PACKET: usize = 1500 - 40 - 8;
const HEADER: usize = 19;
const MAX_PAYLOAD: usize = MAX_PACKET - HEADER;
/// Stands for every packet of a frame.
const ALL: u16 = 0xffff;

/// The key of one stream, and what is mixed into the counter of each frame.
#[derive(Clone)]
pub struct Keys {
    pub key: [u8; 16],
    pub mask: [u8; 16],
}

impl Keys {
    /// Encrypts one frame, or decrypts it.
    pub fn apply(&self, frame: i64, data: &mut [u8]) {
        let mut counter = self.mask;
        for (byte, number) in counter[8..12].iter_mut().zip((frame as u32).to_be_bytes()) {
            *byte ^= number;
        }
        Ctr128BE::<Aes128>::new(&self.key.into(), &counter.into()).apply_keystream(data);
    }
}

/// How many packets a frame takes. An empty one takes one too.
pub fn packets(length: usize) -> Option<u16> {
    let count = length.div_ceil(MAX_PAYLOAD).max(1);
    u16::try_from(count).ok().filter(|count| *count < ALL)
}

/// What the header of a packet says.
pub struct Header {
    pub payload_type: u8,
    pub sequence: u16,
    pub timestamp: u32,
    pub ssrc: u32,
    pub is_key: bool,
    pub frame: i64,
    /// The frame that this one needs, or itself.
    pub needs: i64,
    pub packet: u16,
    pub count: u16,
}

impl Header {
    /// The packet, with its part of the frame.
    pub fn write(&self, frame: &[u8]) -> Vec<u8> {
        let start = usize::from(self.packet) * MAX_PAYLOAD;
        let end = (start + MAX_PAYLOAD).min(frame.len());
        let is_last = self.packet + 1 == self.count;
        let mut out = Vec::with_capacity(HEADER + end - start);
        out.push(0x80);
        out.push(u8::from(is_last) << 7 | self.payload_type);
        out.extend(self.sequence.to_be_bytes());
        out.extend(self.timestamp.to_be_bytes());
        out.extend(self.ssrc.to_be_bytes());
        out.push(u8::from(self.is_key) << 7 | 0x40);
        out.push(self.frame as u8);
        out.extend(self.packet.to_be_bytes());
        out.extend((self.count - 1).to_be_bytes());
        out.push(self.needs as u8);
        out.extend(&frame[start..end]);
        out
    }
}

/// Tells the receiver which moment on the wall is which one in the stream.
pub fn sender_report(ssrc: u32, ntp: u64, timestamp: u32, packets: u32, bytes: u32) -> Vec<u8> {
    let mut out = vec![0x80, 200, 0, 6];
    out.extend(ssrc.to_be_bytes());
    out.extend(ntp.to_be_bytes());
    for number in [timestamp, packets, bytes] {
        out.extend(number.to_be_bytes());
    }
    out
}

/// What a receiver has to say about one stream.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Feedback {
    /// It has this frame and all before it, or wants them no more.
    pub checkpoint: Option<i64>,
    /// Frames after that which it has too.
    pub has: Vec<i64>,
    /// Packets that it lacks. Without a number, all of the frame.
    pub lacks: Vec<(i64, Option<u16>)>,
    /// It cannot go on without a key frame.
    pub is_lost: bool,
    /// The middle of the time in the last sender report it got, and how long it has had
    /// it, in 65,536ths of a second.
    pub report: Option<(u32, u32)>,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(length)?;
        self.0 = rest;
        Some(taken)
    }

    fn number(&mut self, bytes: usize) -> Option<u32> {
        let taken = self.take(bytes)?;
        Some(
            taken
                .iter()
                .fold(0, |sum, byte| sum << 8 | u32::from(*byte)),
        )
    }
}

/// The highest frame up to `limit` whose last eight bits are these.
fn up_to(limit: i64, bits: u32) -> i64 {
    limit - i64::from((limit as u8).wrapping_sub(bits as u8))
}

/// The lowest frame after `limit` whose last eight bits are these.
fn after(limit: i64, bits: u32) -> i64 {
    limit + 1 + i64::from((bits as u8).wrapping_sub((limit + 1) as u8))
}

/// Reads a packet of RTCP that is about the stream from `ours` to `theirs`. `newest` is
/// the last frame that has been sent. `None` when it makes no sense.
pub fn read_feedback(packet: &[u8], ours: u32, theirs: u32, newest: i64) -> Option<Feedback> {
    let mut feedback = Feedback::default();
    let mut packet = Reader(packet);
    while !packet.0.is_empty() {
        let first = packet.number(1)?;
        if first >> 5 != 0b100 {
            return None;
        }
        let (count, kind) = (first & 0x1f, packet.number(1)?);
        let words = packet.number(2)? as usize;
        let mut body = Reader(packet.take(words * 4)?);
        match (kind, count) {
            (201, _) if body.number(4)? == theirs => {
                for _ in 0..count {
                    let to = body.number(4)?;
                    let [_, _, _, last, delay] = [(); 5].map(|()| body.number(4));
                    if to == ours && last? != 0 {
                        feedback.report = Some((last?, delay?));
                    }
                }
            }
            (206, 1) if body.number(4)? == theirs && body.number(4)? == ours => {
                feedback.is_lost = true;
            }
            (206, 15) if body.number(4)? == theirs && body.number(4)? == ours => {
                read_frames(&mut body, newest, &mut feedback)?;
            }
            _ => {}
        }
    }
    Some(feedback)
}

fn read_frames(body: &mut Reader<'_>, newest: i64, feedback: &mut Feedback) -> Option<()> {
    if body.take(4)? != b"CAST" {
        return None;
    }
    let checkpoint = up_to(newest, body.number(1)?);
    let losses = body.number(1)?;
    let _delay = body.number(2)?;
    feedback.checkpoint = Some(checkpoint);
    for _ in 0..losses {
        let frame = after(checkpoint, body.number(1)?);
        let packet = body.number(2)? as u16;
        let next = body.number(1)?;
        if packet == ALL {
            feedback.lacks.push((frame, None));
            continue;
        }
        feedback.lacks.push((frame, Some(packet)));
        let more = (0..8).filter(|bit| next >> bit & 1 == 1);
        let more = more.map(|bit| (frame, packet.checked_add(bit + 1)));
        feedback
            .lacks
            .extend(more.filter(|(_, packet)| packet.is_some()));
    }
    // Later receivers add a list of the frames that they have. Anything else is padding.
    if body.0.len() < 6 || body.take(4)? != b"CST2" {
        return Some(());
    }
    let _count = body.number(1)?;
    let bytes = body.number(1)? as usize;
    let bits = body.take(bytes)?;
    for (index, bits) in (0..).zip(bits) {
        let has = (0..8).filter(|bit| bits >> bit & 1 == 1);
        // The one right after the checkpoint is missing, or it would be the checkpoint.
        feedback
            .has
            .extend(has.map(|bit| checkpoint + 2 + index * 8 + bit));
    }
    Some(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_is_encrypted_with_its_own_counter() {
        // The key and mask of `frame_crypto_unittest.cc` are random, so this only checks
        // against AES itself: the first block is the counter, encrypted.
        let keys = Keys {
            key: *b"\x2b\x7e\x15\x16\x28\xae\xd2\xa6\xab\xf7\x15\x88\x09\xcf\x4f\x3c",
            mask: *b"\xf0\xf1\xf2\xf3\xf4\xf5\xf6\xf7\xf8\xf9\xfa\xfb\xfc\xfd\xfe\xff",
        };
        // NIST SP 800-38A, F.5.1.
        let mut block = *b"\x6b\xc1\xbe\xe2\x2e\x40\x9f\x96\xe9\x3d\x7e\x11\x73\x93\x17\x2a";
        keys.apply(0, &mut block);
        assert_eq!(
            block,
            *b"\x87\x4d\x61\x91\xb6\x20\xe3\x26\x1b\xef\x68\x64\x99\x0d\xb6\xce"
        );
        let mut other = [0; 16];
        keys.apply(1, &mut other);
        let mut same = [0; 16];
        let mut mask = keys.mask;
        mask[11] ^= 1;
        Keys { mask, ..keys }.apply(0, &mut same);
        assert_eq!(other, same);
    }

    #[test]
    fn a_frame_in_packets() {
        let frame = vec![7; MAX_PAYLOAD + 1];
        assert_eq!(packets(frame.len()), Some(2));
        assert_eq!((packets(0), packets(MAX_PAYLOAD)), (Some(1), Some(1)));
        assert_eq!(packets(MAX_PAYLOAD * 0xffff), None);
        let header = |packet| Header {
            payload_type: 96,
            sequence: 0x0102,
            timestamp: 0x0304_0506,
            ssrc: 0x0708_090a,
            is_key: packet == 0,
            frame: 0x1ff,
            needs: 0x1fe,
            packet,
            count: 2,
        };
        let first = header(0).write(&frame);
        assert_eq!(first.len(), MAX_PACKET);
        assert_eq!(
            first[..HEADER],
            [
                0x80, 96, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xc0, 0xff, 0, 0, 0, 1, 0xfe
            ]
        );
        let last = header(1).write(&frame);
        assert_eq!((last.len(), last[1], last[12]), (HEADER + 1, 0xe0, 0x40));
    }

    #[test]
    fn numbers_that_were_cut_off_are_made_whole() {
        assert_eq!(up_to(300, 44), 300);
        assert_eq!(up_to(300, 45), 45);
        assert_eq!(up_to(300, 255), 255);
        assert_eq!(up_to(5, 255), -1);
        assert_eq!(after(300, 45), 301);
        assert_eq!(after(300, 44), 556);
    }

    #[test]
    fn what_a_receiver_says() {
        const OURS: u32 = 1;
        const THEIRS: u32 = 2;
        // A report on the last sender report, which this is a part of.
        let mut packet = vec![0x81, 201, 0, 7, 0, 0, 0, 2, 0, 0, 0, 1];
        packet.extend([0; 12]);
        packet.extend([0xaa, 0xbb, 0xcc, 0xdd, 0, 1, 0, 0]);
        // It has frame 260 and all before. It lacks two packets of 261 and all of 263.
        packet.extend([0x8f, 206, 0, 8, 0, 0, 0, 2, 0, 0, 0, 1]);
        packet.extend(b"CAST");
        packet.extend([4, 2, 1, 0x90]);
        packet.extend([5, 0, 3, 0b10]);
        packet.extend([7, 0xff, 0xff, 0]);
        packet.extend(b"CST2");
        packet.extend([9, 2, 0b1, 0b1]);
        let feedback = read_feedback(&packet, OURS, THEIRS, 270).unwrap();
        assert_eq!(
            feedback,
            Feedback {
                checkpoint: Some(260),
                has: vec![262, 270],
                lacks: vec![(261, Some(3)), (261, Some(5)), (263, None)],
                is_lost: false,
                report: Some((0xaabb_ccdd, 0x1_0000)),
            }
        );
        let lost = [0x81, 206, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1];
        assert!(read_feedback(&lost, OURS, THEIRS, 0).unwrap().is_lost);
        assert_eq!(
            read_feedback(&lost, OURS, 3, 0),
            Some(Feedback::default()),
            "that was for someone else"
        );
        for length in 1..packet.len() {
            let _ = read_feedback(&packet[..length], OURS, THEIRS, 270);
        }
        assert_eq!(read_feedback(b"hello", OURS, THEIRS, 0), None);
    }
}
