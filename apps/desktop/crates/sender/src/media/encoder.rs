//! H.264 out of whatever this machine has for it, hardware first.
//!
//! x264 is not in the list. It is under the GPL, so nothing that we ship may need it.

use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Context;
use gst::glib;
use gst::prelude::*;

/// What a hardware encoder calls the things that all of them have.
struct Kind {
    element: &'static str,
    /// Bits a second for one step of its `bitrate`.
    unit: u32,
    /// Tried one by one. Versions of GStreamer differ in what they know.
    set: &'static [(&'static str, &'static str)],
}

/// The largest distance between two pictures that stand on their own. The display asks
/// for one when it needs it, and each costs as much as many others.
const FAR: &str = "1024";

const HARDWARE: [Kind; 7] = [
    Kind {
        element: "nvh264enc",
        unit: 1000,
        set: &[
            ("preset", "p2"),
            ("tune", "ultra-low-latency"),
            ("rc-mode", "cbr"),
            ("zerolatency", "true"),
            ("bframes", "0"),
            ("gop-size", "-1"),
        ],
    },
    Kind {
        element: "nvd3d11h264enc",
        unit: 1000,
        set: &[
            ("preset", "p2"),
            ("tune", "ultra-low-latency"),
            ("rc-mode", "cbr"),
            ("zero-reorder-delay", "true"),
            ("b-frames", "0"),
            ("gop-size", "-1"),
        ],
    },
    Kind {
        element: "vah264enc",
        unit: 1000,
        set: VA,
    },
    Kind {
        element: "vah264lpenc",
        unit: 1000,
        set: VA,
    },
    Kind {
        element: "qsvh264enc",
        unit: 1000,
        set: &[
            ("low-latency", "true"),
            ("rate-control", "cbr"),
            ("b-frames", "0"),
            ("gop-size", FAR),
            ("target-usage", "7"),
        ],
    },
    Kind {
        element: "amfh264enc",
        unit: 1000,
        set: &[
            ("usage", "ultra-low-latency"),
            ("rate-control", "cbr"),
            ("b-frames", "0"),
            ("gop-size", FAR),
        ],
    },
    Kind {
        element: "mfh264enc",
        unit: 1000,
        set: &[
            ("low-latency", "true"),
            ("rc-mode", "cbr"),
            ("bframes", "0"),
            ("gop-size", FAR),
        ],
    },
];

const VA: &[(&str, &str)] = &[
    ("rate-control", "cbr"),
    ("target-usage", "6"),
    ("b-frames", "0"),
    ("ref-frames", "1"),
    ("key-int-max", FAR),
    ("cabac", "false"),
    ("dct8x8", "false"),
];

const SOFTWARE: Kind = Kind {
    element: "openh264enc",
    unit: 1,
    set: &[
        ("usage-type", "screen"),
        ("complexity", "low"),
        ("rate-control", "bitrate"),
        ("gop-size", FAR),
        ("enable-frame-skip", "false"),
        // The picture is cut into as many slices as there are threads.
        ("slice-mode", "auto"),
        ("multi-thread", "0"),
    ],
};

/// The encoder of this machine.
#[derive(Clone, Copy)]
pub struct Encoder {
    kind: &'static Kind,
    pub hardware: bool,
}

impl Encoder {
    /// The best one that works. Being installed is not enough: the driver may be missing,
    /// or too old for the card. So each has to encode a few pictures first.
    pub fn choose() -> anyhow::Result<Self> {
        static CHOSEN: OnceLock<Option<Encoder>> = OnceLock::new();
        (*CHOSEN.get_or_init(|| {
            let hardware = HARDWARE.iter().map(|kind| Encoder {
                kind,
                hardware: is_hardware(kind.element),
            });
            let software = Encoder {
                kind: &SOFTWARE,
                hardware: false,
            };
            hardware.chain([software]).find(Encoder::works)
        }))
        .context("no H.264 encoder works here")
    }

    pub fn name(&self) -> &'static str {
        self.kind.element
    }

    /// The most pixels a second that it keeps up with, and leaves room for other programs.
    pub fn speed(&self) -> u32 {
        if self.hardware {
            return 3840 * 2160 * 60;
        }
        let cores = std::thread::available_parallelism().map_or(1, usize::from) as u32;
        (1920 * 1080 * 30 / 4 * cores).clamp(1280 * 720 * 30, 1920 * 1080 * 60)
    }

    pub fn make(&self, bits: u32) -> anyhow::Result<gst::Element> {
        let element = gst::ElementFactory::make(self.kind.element).build()?;
        for (name, value) in self.kind.set {
            set(&element, name, value);
        }
        self.set_bitrate(&element, bits);
        Ok(element)
    }

    pub fn set_bitrate(&self, element: &gst::Element, bits: u32) {
        let value = (bits / self.kind.unit).max(1);
        set(element, "max-bitrate", &(value + value / 4).to_string());
        set(element, "bitrate", &value.to_string());
    }

    fn works(&self) -> bool {
        if gst::ElementFactory::find(self.kind.element).is_none() {
            return false;
        }
        let tried = self.try_it();
        if let Err(error) = &tried {
            tracing::debug!(encoder = self.kind.element, %error, "an encoder does not work here");
        }
        tried.is_ok()
    }

    fn try_it(&self) -> anyhow::Result<()> {
        let pipeline = gst::Pipeline::new();
        let source = gst::ElementFactory::make("videotestsrc")
            .property("num-buffers", 3)
            .build()?;
        let convert = gst::ElementFactory::make("videoconvert").build()?;
        let raw = filter("video/x-raw,width=640,height=360,framerate=30/1")?;
        let encoder = self.make(1_000_000)?;
        let coded = filter(CODED)?;
        let describe = describe()?;
        let pack = gst::ElementFactory::make("rtph264pay").build()?;
        let sink = gst::ElementFactory::make("fakesink").build()?;
        let chain = [
            &source, &convert, &raw, &encoder, &coded, &describe, &pack, &sink,
        ];
        pipeline.add_many(chain)?;
        gst::Element::link_many(chain)?;
        let ended = (|| {
            pipeline.set_state(gst::State::Playing)?;
            let bus = pipeline.bus().context("no bus")?;
            let message = bus.timed_pop_filtered(
                gst::ClockTime::from_mseconds(TRIAL.as_millis() as u64),
                &[gst::MessageType::Eos, gst::MessageType::Error],
            );
            match message.as_ref().map(|message| message.view()) {
                Some(gst::MessageView::Eos(_)) => Ok(()),
                Some(gst::MessageView::Error(error)) => anyhow::bail!("{}", error.error()),
                _ => anyhow::bail!("it took too long"),
            }
        })();
        let _ = pipeline.set_state(gst::State::Null);
        ended
    }
}

/// Media Foundation has one that needs no hardware as well, under the same name.
fn is_hardware(element: &str) -> bool {
    gst::ElementFactory::find(element)
        .and_then(|factory| {
            factory
                .metadata("klass")
                .map(|kinds| kinds.contains("Hardware"))
        })
        .unwrap_or_default()
}

const TRIAL: Duration = Duration::from_secs(3);

/// What a display always takes: constrained baseline, one picture at a time.
pub const CODED: &str =
    "video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au";

/// Reads the level out of the stream. Some encoders do not say it, and then nothing fits
/// to what we have offered.
pub fn describe() -> anyhow::Result<gst::Element> {
    Ok(gst::ElementFactory::make("h264parse").build()?)
}

pub fn filter(caps: &str) -> anyhow::Result<gst::Element> {
    Ok(gst::ElementFactory::make("capsfilter")
        .property("caps", caps.parse::<gst::Caps>()?)
        .build()?)
}

/// Sets a property if this version of the element has it and takes the value.
pub fn set(element: &gst::Element, name: &str, value: &str) {
    let Some(property) = element.find_property(name) else {
        return;
    };
    match glib::Value::deserialize_with_pspec(value, &property) {
        Ok(value) => element.set_property_from_value(name, &value),
        Err(_) => tracing::debug!(element = %element.name(), name, value, "not known here"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_machine_can_encode() {
        gst::init().unwrap();
        let encoder = Encoder::choose().unwrap();
        let element = encoder.make(4_000_000).unwrap();
        encoder.set_bitrate(&element, 2_000_000);
        if encoder.kind.element == SOFTWARE.element {
            assert_eq!(element.property::<u32>("bitrate"), 2_000_000);
        }
    }

    #[test]
    fn what_an_element_does_not_know_is_left_alone() {
        gst::init().unwrap();
        let element = gst::ElementFactory::make("videoconvert").build().unwrap();
        set(&element, "no-such-thing", "1");
        set(&element, "dither", "no-such-value");
        set(&element, "n-threads", "3");
        assert_eq!(element.property::<u32>("n-threads"), 3);
    }
}
