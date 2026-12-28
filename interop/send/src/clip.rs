//! Reads the short clips in `assets/` as an encoder would give them. `assets/make.sh` has
//! made them, and says what is in them.

use std::time::Duration;

use contrail_interop_cast::{Codec, Frame};

/// Pictures a second.
const RATE: u64 = 30;
const SOUND: Duration = Duration::from_millis(20);

pub fn picture(codec: Codec) -> Vec<Frame> {
    match codec {
        Codec::Vp8 => vp8(include_bytes!("../assets/screen.ivf")),
        _ => h264(include_bytes!("../assets/screen.h264")),
    }
}

pub fn sound() -> Vec<Frame> {
    opus(include_bytes!("../assets/screen.opus"))
}

fn at(number: usize) -> Duration {
    Duration::from_micros(number as u64 * 1_000_000 / RATE)
}

/// An IVF file: a header of 32 bytes, and in front of each frame its length and time.
fn vp8(file: &[u8]) -> Vec<Frame> {
    let mut rest = file.get(32..).unwrap_or_default();
    let mut frames = Vec::new();
    while let Some((head, after)) = rest.split_at_checked(12) {
        let length = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let Some((data, after)) = after.split_at_checked(length) else {
            break;
        };
        frames.push(Frame {
            data: data.to_vec(),
            is_key: data.first().is_some_and(|first| first & 1 == 0),
            time: at(frames.len()),
        });
        rest = after;
    }
    frames
}

/// H.264 with a delimiter in front of every picture.
fn h264(file: &[u8]) -> Vec<Frame> {
    const START: &[u8] = &[0, 0, 0, 1, 9];
    let starts = file.windows(START.len()).enumerate();
    let mut starts: Vec<usize> = starts
        .filter(|(_, bytes)| *bytes == START)
        .map(|(at, _)| at)
        .collect();
    starts.push(file.len());
    let frames = starts.windows(2).enumerate().map(|(number, ends)| {
        let data = &file[ends[0]..ends[1]];
        Frame {
            data: data.to_vec(),
            is_key: data
                .windows(4)
                .any(|bytes| bytes[..3] == [0, 0, 1] && bytes[3] & 0x1f == 5),
            time: at(number),
        }
    });
    frames.collect()
}

/// Opus in Ogg, without the two packets that say what it is.
fn opus(file: &[u8]) -> Vec<Frame> {
    let mut packets = vec![Vec::new()];
    let mut rest = file;
    while rest.starts_with(b"OggS") {
        let Some(count) = rest.get(26) else { break };
        let table = 27..27 + usize::from(*count);
        let Some(lengths) = rest.get(table.clone()) else {
            break;
        };
        let mut at = table.end;
        for length in lengths {
            let end = at + usize::from(*length);
            let packet = packets.last_mut().expect("there is always one");
            packet.extend(rest.get(at..end).unwrap_or_default());
            at = end;
            // A full segment goes on in the next one.
            if *length < 255 {
                packets.push(Vec::new());
            }
        }
        rest = rest.get(at..).unwrap_or_default();
    }
    packets.pop();
    let packets = packets.into_iter().skip(2).zip(0..);
    let packets = packets.map(|(data, number)| Frame {
        data,
        is_key: true,
        time: SOUND * number,
    });
    packets.collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_seconds_of_everything() {
        for codec in [Codec::Vp8, Codec::H264] {
            let frames = picture(codec);
            let keys = frames.iter().map(|frame| frame.is_key);
            let keys: Vec<_> = keys.zip(0..).filter(|(key, _)| *key).collect();
            assert_eq!(frames.len(), 120, "{codec:?}");
            assert_eq!(keys, [(true, 0), (true, 60)], "{codec:?}");
            assert!(frames.iter().all(|frame| !frame.data.is_empty()));
        }
        let sound = sound();
        assert!((200..=202).contains(&sound.len()), "{}", sound.len());
    }
}
