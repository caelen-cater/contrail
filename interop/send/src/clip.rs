//! Reads the short clips in `assets/` as an encoder would give them. `assets/make.sh` has
//! made them, and says what is in them.

use std::time::Duration;

#[derive(Clone)]
pub struct Frame {
    pub data: Vec<u8>,
    pub is_key: bool,
    pub time: Duration,
}

/// Pictures a second.
const RATE: u64 = 30;
#[cfg(feature = "google-cast")]
const SOUND: Duration = Duration::from_millis(20);

#[cfg(feature = "google-cast")]
pub fn picture_in_vp8() -> Vec<Frame> {
    vp8(include_bytes!("../assets/screen.ivf"))
}

pub fn picture_in_h264() -> Vec<Frame> {
    h264(include_bytes!("../assets/screen.h264"))
}

#[cfg(feature = "google-cast")]
pub fn sound_in_opus() -> Vec<Frame> {
    opus(include_bytes!("../assets/screen.opus"))
}

/// The beep of the clips without a codec, 44,100 samples a second, for both sides.
#[cfg(feature = "airplay")]
pub fn beep(from: usize, count: usize) -> Vec<i16> {
    const RATE: usize = 44_100;
    let sample = |at: usize| {
        let second = (at % RATE) as f64 / RATE as f64;
        let wave = (880.0 * std::f64::consts::TAU * second).sin();
        let loud = if second < 0.08 { 0.2 } else { 0.0 };
        (wave * loud * f64::from(i16::MAX)) as i16
    };
    (from..from + count)
        .flat_map(|at| [sample(at); 2])
        .collect()
}

fn at(number: usize) -> Duration {
    Duration::from_micros(number as u64 * 1_000_000 / RATE)
}

#[cfg(feature = "google-cast")]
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

#[cfg(feature = "google-cast")]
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

    fn is_whole(frames: &[Frame]) {
        let keys = frames.iter().map(|frame| frame.is_key);
        let keys: Vec<_> = keys.zip(0..).filter(|(key, _)| *key).collect();
        assert_eq!(frames.len(), 120);
        assert_eq!(keys, [(true, 0), (true, 60)]);
        assert!(frames.iter().all(|frame| !frame.data.is_empty()));
    }

    #[test]
    fn four_seconds_of_everything() {
        is_whole(&picture_in_h264());
        #[cfg(feature = "google-cast")]
        {
            is_whole(&picture_in_vp8());
            let sound = sound_in_opus();
            assert!((200..=202).contains(&sound.len()), "{}", sound.len());
        }
    }

    #[cfg(feature = "airplay")]
    #[test]
    fn a_beep_once_a_second() {
        let second = beep(0, 44_100);
        assert_eq!(second.len(), 88_200);
        assert!(second[..7_000].iter().any(|sample| *sample > 6_000));
        assert!(second[7_100..].iter().all(|sample| *sample == 0));
        assert_eq!(beep(44_100, 100), second[..200]);
    }
}
