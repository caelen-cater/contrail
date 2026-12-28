//! What this machine can really decode.

use gst::prelude::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VideoCodec {
    H264,
    H265,
    Vp8,
    Vp9,
    Av1,
}

impl VideoCodec {
    pub const ALL: [Self; 5] = [Self::Av1, Self::H265, Self::Vp9, Self::H264, Self::Vp8];

    /// The name used on the wire and in configuration.
    pub fn name(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::H265 => "h265",
            Self::Vp8 => "vp8",
            Self::Vp9 => "vp9",
            Self::Av1 => "av1",
        }
    }

    /// The name in SDP and RTP caps.
    pub fn rtp_name(self) -> &'static str {
        match self {
            Self::H264 => "H264",
            Self::H265 => "H265",
            Self::Vp8 => "VP8",
            Self::Vp9 => "VP9",
            Self::Av1 => "AV1",
        }
    }

    pub(super) fn depayloader(self) -> &'static str {
        match self {
            Self::H264 => "rtph264depay",
            Self::H265 => "rtph265depay",
            Self::Vp8 => "rtpvp8depay",
            Self::Vp9 => "rtpvp9depay",
            Self::Av1 => "rtpav1depay",
        }
    }

    pub(super) fn parser(self) -> Option<&'static str> {
        match self {
            Self::H264 => Some("h264parse"),
            Self::H265 => Some("h265parse"),
            Self::Vp8 => None,
            Self::Vp9 => Some("vp9parse"),
            Self::Av1 => Some("av1parse"),
        }
    }

    /// Hardware first. Each list ends with software that any machine has.
    fn decoders(self) -> (&'static [&'static str], &'static [&'static str]) {
        match self {
            Self::H264 => (
                &[
                    "d3d11h264dec",
                    "v4l2h264dec",
                    "v4l2slh264dec",
                    "vah264dec",
                    "nvh264dec",
                ],
                &["avdec_h264", "openh264dec"],
            ),
            Self::H265 => (
                &[
                    "d3d11h265dec",
                    "v4l2h265dec",
                    "v4l2slh265dec",
                    "vah265dec",
                    "nvh265dec",
                ],
                &[],
            ),
            Self::Vp8 => (
                &[
                    "d3d11vp8dec",
                    "v4l2vp8dec",
                    "v4l2slvp8dec",
                    "vavp8dec",
                    "nvvp8dec",
                ],
                &["vp8dec"],
            ),
            Self::Vp9 => (
                &[
                    "d3d11vp9dec",
                    "v4l2vp9dec",
                    "v4l2slvp9dec",
                    "vavp9dec",
                    "nvvp9dec",
                ],
                &["vp9dec"],
            ),
            Self::Av1 => (
                &["d3d11av1dec", "v4l2slav1dec", "vaav1dec", "nvav1dec"],
                &["dav1ddec", "av1dec"],
            ),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decoder {
    pub codec: VideoCodec,
    pub element: &'static str,
    pub hardware: bool,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

/// The decoders to use, best codec first.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Decoders(pub Vec<Decoder>);

impl Decoders {
    pub fn get(&self, codec: VideoCodec) -> Option<&Decoder> {
        self.0.iter().find(|decoder| decoder.codec == codec)
    }
}

/// Looks at the machine and at which plugins are installed.
pub fn probe() -> Decoders {
    // It takes a whole core and never gives a picture. Without it a GIF is refused at once.
    if let Some(gif) = gst::ElementFactory::find("avdemux_gif") {
        gif.set_rank(gst::Rank::NONE);
    }
    let installed = |name: &&&'static str| {
        gst::ElementFactory::find(name).is_some_and(|factory| factory.load().is_ok())
    };
    let machine = Machine::detect();
    let found = VideoCodec::ALL.into_iter().filter_map(|codec| {
        let (hardware, software) = codec.decoders();
        let hardware = hardware.iter().find(installed).copied();
        let software = software.iter().find(installed).copied();
        machine.choose(codec, hardware, software)
    });
    Decoders(found.collect())
}

struct Machine {
    cores: usize,
    model: String,
    x86: bool,
}

impl Machine {
    fn detect() -> Self {
        Self {
            cores: std::thread::available_parallelism().map_or(1, usize::from),
            model: std::fs::read_to_string("/proc/device-tree/model").unwrap_or_default(),
            x86: cfg!(target_arch = "x86_64"),
        }
    }

    /// Software decoding is only offered where it keeps up. A device that says it
    /// can play something and then stutters is worse than one that says no.
    fn choose(
        &self,
        codec: VideoCodec,
        hardware: Option<&'static str>,
        software: Option<&'static str>,
    ) -> Option<Decoder> {
        if self.model.contains("Raspberry Pi Zero 2") || self.model.contains("Raspberry Pi 3") {
            // The VideoCore IV decodes H.264 up to 1080p30, and the CPU is too slow for the rest.
            return (codec == VideoCodec::H264).then_some(Decoder {
                codec,
                element: hardware.or(software)?,
                hardware: hardware.is_some(),
                width: 1920,
                height: 1080,
                fps: 30,
            });
        }
        if let Some(element) = hardware {
            let (width, height, fps) = if self.x86 {
                (3840, 2160, 60)
            } else {
                (1920, 1080, 60)
            };
            return Some(Decoder {
                codec,
                element,
                hardware: true,
                width,
                height,
                fps,
            });
        }
        let element = software?;
        let strong = self.x86 && self.cores >= 4;
        let (width, height, fps) = match codec {
            VideoCodec::H264 | VideoCodec::Vp8 if strong => (1920, 1080, 60),
            VideoCodec::H264 | VideoCodec::Vp8 => (1920, 1080, 30),
            VideoCodec::Vp9 | VideoCodec::Av1 if strong && self.cores >= 8 => (1920, 1080, 60),
            _ => return None,
        };
        Some(Decoder {
            codec,
            element,
            hardware: false,
            width,
            height,
            fps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(model: &str, cores: usize, x86: bool) -> Machine {
        Machine {
            cores,
            model: model.into(),
            x86,
        }
    }

    #[test]
    fn a_pi_zero_2_offers_h264_at_1080p30_and_nothing_else() {
        let pi = machine("Raspberry Pi Zero 2 W Rev 1.0", 4, false);
        let h264 = pi
            .choose(VideoCodec::H264, Some("v4l2h264dec"), Some("avdec_h264"))
            .unwrap();
        assert_eq!(
            (h264.width, h264.height, h264.fps, h264.hardware),
            (1920, 1080, 30, true)
        );
        for codec in [
            VideoCodec::H265,
            VideoCodec::Vp8,
            VideoCodec::Vp9,
            VideoCodec::Av1,
        ] {
            assert_eq!(pi.choose(codec, Some("anything"), Some("vp9dec")), None);
        }
    }

    #[test]
    fn a_small_laptop_does_not_offer_av1_in_software() {
        let laptop = machine("", 4, true);
        assert!(
            laptop
                .choose(VideoCodec::H264, None, Some("avdec_h264"))
                .is_some()
        );
        assert_eq!(laptop.choose(VideoCodec::Av1, None, Some("av1dec")), None);
        assert!(
            laptop
                .choose(VideoCodec::Av1, Some("vaav1dec"), None)
                .is_some()
        );
    }
}
