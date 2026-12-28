//! What this end can send and what the device takes of it: `OFFER` and `ANSWER`, as in
//! `cast/protocol/streaming_session_protocol.md` of Open Screen.

use std::time::Duration;

use contrail_core::rng::Rng;
use serde_json::{Value, json};

use super::{
    Codec, Limits, MirrorOffer,
    rtp::Keys,
    track::{Setup, Track},
};

/// Sound at this many samples a second, as Opus always is.
const SOUND_RATE: u32 = 48_000;
const PICTURE_RATE: u32 = 90_000;
/// The numbers of a codec's own would be the right ones. Senders have always written
/// these, and some televisions know no others.
const SOUND_TYPE: u8 = 127;
const PICTURE_TYPE: u8 = 96;
const SOUND_BITRATE: u32 = 128_000;

impl Codec {
    fn name(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::Vp8 => "vp8",
            Self::Vp9 => "vp9",
            Self::H265 => "hevc",
            Self::Av1 => "av1",
        }
    }
}

/// One stream in the offer.
struct Line {
    codec: Option<Codec>,
    ssrc: u32,
    keys: Keys,
}

/// An offer, with the keys in it.
pub struct Offer {
    lines: Vec<Line>,
    what: MirrorOffer,
}

/// What came of it.
pub struct Agreed {
    pub port: u16,
    pub sound: Option<Track>,
    pub picture: Option<Track>,
    pub limits: Limits,
}

impl Offer {
    pub fn new(what: MirrorOffer, rng: &mut Rng) -> Self {
        let sound = what.sound.then_some(None);
        let codecs = sound
            .into_iter()
            .chain(what.video.iter().copied().map(Some));
        let lines = codecs.enumerate().map(|(index, codec)| Line {
            codec,
            // Lower numbers go first where a receiver has to choose. All are different,
            // and so is the number after each, which is the receiver's.
            ssrc: 1 + index as u32 * 5_000 + 2 * rng.below(2_400),
            keys: Keys {
                key: rng.bytes(),
                mask: rng.bytes(),
            },
        });
        Self {
            lines: lines.collect(),
            what,
        }
    }

    pub fn write(&self) -> Value {
        let what = &self.what;
        let streams = self.lines.iter().enumerate().map(|(index, line)| {
            let mut stream = json!({
                "index": index,
                "rtpProfile": "cast",
                "ssrc": line.ssrc,
                "targetDelay": what.delay.as_millis() as u64,
                "aesKey": hex(&line.keys.key),
                "aesIvMask": hex(&line.keys.mask),
                "codecParameter": "",
                "receiverRtcpEventLog": false,
            });
            let more = match line.codec {
                None => json!({
                    "type": "audio_source",
                    "codecName": "opus",
                    "rtpPayloadType": SOUND_TYPE,
                    "timeBase": format!("1/{SOUND_RATE}"),
                    "channels": 2,
                    "bitRate": SOUND_BITRATE,
                }),
                Some(codec) => json!({
                    "type": "video_source",
                    "codecName": codec.name(),
                    "rtpPayloadType": PICTURE_TYPE,
                    "timeBase": format!("1/{PICTURE_RATE}"),
                    "channels": 1,
                    "maxFrameRate": what.fps.to_string(),
                    "maxBitRate": what.bitrate,
                    "protection": "",
                    "profile": "",
                    "level": "",
                    "errorRecoveryMode": "castv2",
                    "resolutions": [{ "width": what.width, "height": what.height }],
                }),
            };
            if let (Value::Object(stream), Value::Object(more)) = (&mut stream, more) {
                stream.extend(more);
            }
            stream
        });
        json!({
            "castMode": "mirroring",
            "supportedStreams": streams.collect::<Vec<_>>(),
        })
    }

    /// Reads the `answer` of an `ANSWER`. `None` when it fits nothing that was offered.
    pub fn read(self, answer: &Value, rng: &mut Rng) -> Option<Agreed> {
        let port = answer.get("udpPort")?.as_u64()?;
        let numbers = |name: &str| {
            let list = answer.get(name)?.as_array()?;
            list.iter().map(Value::as_u64).collect::<Option<Vec<_>>>()
        };
        let chosen = numbers("sendIndexes")?;
        let theirs = numbers("ssrcs")?;
        let mut agreed = Agreed {
            port: u16::try_from(port).ok().filter(|port| *port > 0)?,
            sound: None,
            picture: None,
            limits: self.limits(answer),
        };
        for (index, theirs) in chosen.into_iter().zip(theirs) {
            let line = self.lines.get(usize::try_from(index).ok()?)?;
            let setup = Setup {
                payload_type: line.codec.map_or(SOUND_TYPE, |_| PICTURE_TYPE),
                ours: line.ssrc,
                theirs: u32::try_from(theirs).ok()?,
                rate: line.codec.map_or(SOUND_RATE, |_| PICTURE_RATE),
                keys: line.keys.clone(),
                delay: self.what.delay,
                is_sound: line.codec.is_none(),
            };
            let track = Track::new(setup, rng.below(0x1_0000) as u16);
            if line.codec.is_some() {
                agreed.limits.codec = line.codec;
                agreed.picture = Some(track);
            } else {
                agreed.limits.sound = true;
                agreed.sound = Some(track);
            }
        }
        (agreed.picture.is_some() || agreed.sound.is_some()).then_some(agreed)
    }

    fn limits(&self, answer: &Value) -> Limits {
        let what = &self.what;
        let video = answer.pointer("/constraints/video");
        let number = |at: &str| video?.pointer(at)?.as_u64()?.try_into().ok();
        let rate = video.and_then(|video| video.pointer("/maxDimensions/frameRate"));
        let at_most =
            |limit: Option<u32>, own: u32| limit.filter(|n| *n > 0).unwrap_or(own).min(own);
        Limits {
            codec: None,
            sound: false,
            width: at_most(number("/maxDimensions/width"), what.width),
            height: at_most(number("/maxDimensions/height"), what.height),
            fps: at_most(rate.and_then(frame_rate), what.fps),
            bitrate: at_most(number("/maxBitRate"), what.bitrate),
        }
    }
}

/// `30`, `"30"` or `"30000/1001"`.
fn frame_rate(value: &Value) -> Option<u32> {
    let text = match value {
        Value::String(text) => text.clone(),
        number => number.to_string(),
    };
    let (up, down) = text.split_once('/').unwrap_or((&text, "1"));
    let rate = up.parse::<f64>().ok()? / down.parse::<f64>().ok()?;
    (rate.is_finite() && rate >= 1.0).then(|| rate.round() as u32)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What an encoder is asked for when nobody has said anything else.
impl Default for MirrorOffer {
    fn default() -> Self {
        Self {
            video: vec![Codec::H264, Codec::Vp8],
            sound: true,
            width: 1920,
            height: 1080,
            fps: 30,
            // Both are Chromium's.
            bitrate: 5_000_000,
            delay: Duration::from_millis(200),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn offer() -> Offer {
        Offer::new(MirrorOffer::default(), &mut Rng::seeded_for_tests(1))
    }

    #[test]
    fn an_offer_has_a_line_for_everything_that_can_be_sent() {
        let written = offer().write();
        let streams = written["supportedStreams"].as_array().unwrap();
        let codecs: Vec<_> = streams.iter().map(|line| &line["codecName"]).collect();
        assert_eq!(codecs, ["opus", "h264", "vp8"]);
        let mut numbers: Vec<_> = streams.iter().map(|line| line["ssrc"].as_u64()).collect();
        numbers.dedup();
        assert_eq!(numbers.len(), 3);
        for (index, line) in streams.iter().enumerate() {
            assert_eq!(line["index"], index);
            assert_eq!(line["aesKey"].as_str().unwrap().len(), 32);
            assert_ne!(line["aesKey"], line["aesIvMask"]);
        }
    }

    #[test]
    fn the_device_chooses_and_limits() {
        let mut rng = Rng::seeded_for_tests(2);
        let answer = json!({
            "udpPort": 2344,
            "sendIndexes": [0, 2],
            "ssrcs": [11, 12],
            "constraints": { "video": {
                "maxDimensions": { "width": 1280, "height": 720, "frameRate": "60000/1001" },
                "maxBitRate": 3_000_000,
            } },
        });
        let agreed = offer().read(&answer, &mut rng).unwrap();
        assert!(agreed.sound.is_some() && agreed.picture.is_some());
        let expected = Limits {
            codec: Some(Codec::Vp8),
            sound: true,
            width: 1280,
            height: 720,
            fps: 30,
            bitrate: 3_000_000,
        };
        assert_eq!((agreed.port, agreed.limits), (2344, expected));

        for nonsense in [
            json!({}),
            json!({ "udpPort": 0, "sendIndexes": [0], "ssrcs": [1] }),
            json!({ "udpPort": 1, "sendIndexes": [9], "ssrcs": [1] }),
            json!({ "udpPort": 1, "sendIndexes": [], "ssrcs": [] }),
            json!({ "udpPort": 1, "sendIndexes": [-1], "ssrcs": [1] }),
        ] {
            assert!(offer().read(&nonsense, &mut rng).is_none(), "{nonsense}");
        }
    }

    #[test]
    fn frame_rates_come_in_three_ways() {
        for (text, rate) in [
            (json!("30"), Some(30)),
            (json!("30000/1001"), Some(30)),
            (json!(60), Some(60)),
            (json!("0"), None),
            (json!("1/0"), None),
            (json!("fast"), None),
        ] {
            assert_eq!(frame_rate(&text), rate, "{text}");
        }
    }
}
