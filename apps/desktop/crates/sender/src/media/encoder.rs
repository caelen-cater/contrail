//! H.264 out of whatever this machine has for it, hardware first.
//!
//! x264 is not in the list. It is under the GPL, so nothing that we ship may need it.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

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

/// The name of the encoder in a pipeline, to tell where an error comes from.
pub(super) const ENCODER: &str = "contrail-encoder";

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

/// How long one that has failed at its work is left alone. A graphics card can have been
/// busy with something else.
const REST: Duration = Duration::from_secs(600);

struct Known {
    chosen: Option<Encoder>,
    struck: Vec<(&'static str, Instant)>,
}

static KNOWN: Mutex<Known> = Mutex::new(Known {
    chosen: None,
    struck: Vec::new(),
});

impl Encoder {
    /// The best one that works. Being installed is not enough: the driver may be missing,
    /// or too old for the card. So each has to encode a few pictures first.
    pub fn choose() -> anyhow::Result<Self> {
        let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
        let struck = known.struck.len();
        known.struck.retain(|(_, at)| at.elapsed() < REST);
        if known.struck.len() < struck {
            known.chosen = None;
        }
        if known.chosen.is_none() {
            let hardware = HARDWARE.iter().map(|kind| Encoder {
                kind,
                hardware: is_hardware(kind.element),
            });
            let software = Encoder {
                kind: &SOFTWARE,
                hardware: false,
            };
            known.chosen = hardware
                .chain([software])
                .filter(|one| !known.struck.iter().any(|(name, _)| *name == one.name()))
                .find(Encoder::works);
        }
        known.chosen.context("no H.264 encoder works here")
    }

    /// Passes this one over the next time. `false` when nothing comes after it.
    pub fn strike(&self) -> bool {
        if self.is_last() {
            return false;
        }
        let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
        known.chosen = None;
        known.struck.push((self.name(), Instant::now()));
        true
    }

    pub fn is_last(&self) -> bool {
        self.name() == SOFTWARE.element
    }

    pub fn name(&self) -> &'static str {
        self.kind.element
    }

    /// The smallest picture that it takes. For chips that is up to 160 pixels.
    pub fn least(&self) -> (u32, u32) {
        let smallest = |side: &str| {
            let templates = gst::ElementFactory::find(self.name())?.static_pad_templates();
            let sink = templates
                .iter()
                .find(|template| template.direction() == gst::PadDirection::Sink)?
                .caps();
            let sides = sink.iter().filter_map(|kind| {
                let range = kind
                    .get::<gst::IntRange<i32>>(side)
                    .map(|range| range.min());
                range.or_else(|_| kind.get::<i32>(side)).ok()
            });
            sides.min()
        };
        let side =
            |name: &str| (smallest(name).unwrap_or_default().max(16) as u32).next_multiple_of(2);
        (side("width"), side("height"))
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
        let element = gst::ElementFactory::make(self.kind.element)
            .name(ENCODER)
            .build()?;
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
        let sink = gst::ElementFactory::make("fakesink").build()?;
        let chain = [&source, &convert, &raw, &encoder, &coded, &sink];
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
    fn one_that_has_failed_is_passed_over_but_never_the_last() {
        gst::init().unwrap();
        let last = Encoder {
            kind: &SOFTWARE,
            hardware: false,
        };
        assert!(!last.strike());
        let first = Encoder {
            kind: &HARDWARE[0],
            hardware: true,
        };
        assert!(first.strike());
        assert_ne!(Encoder::choose().unwrap().name(), first.name());
    }

    #[test]
    fn the_smallest_picture_is_what_the_encoder_says() {
        gst::init().unwrap();
        let of = |kind: &'static Kind| {
            let encoder = Encoder {
                kind,
                hardware: false,
            };
            encoder.least()
        };
        assert_eq!(of(&SOFTWARE), (16, 16));
        // It is not installed, so nobody can say.
        const NONE: Kind = Kind {
            element: "no-such-encoder",
            unit: 1,
            set: &[],
        };
        assert_eq!(of(&NONE), (16, 16));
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
