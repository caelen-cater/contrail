//! An encoder that stands in for one of a graphics card, under its name: OpenH264, with the
//! limits and the failures of such a chip. `CONTRAIL_STAND_IN=nvh264enc,128,60,quiet` is one
//! that takes no picture smaller than 128 by 128, and gives nothing any more after 60 of
//! them. With `error` at the end it says so, and without the last two it goes on working.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU32, Ordering};

use anyhow::Context;
use gst::glib;
use gst::prelude::*;
use gst::subclass::prelude::*;

pub const NAME: &str = "CONTRAIL_STAND_IN";

struct Limits {
    least: i32,
    pictures: u32,
    quiet: bool,
}

static LIMITS: OnceLock<Limits> = OnceLock::new();

pub fn register() -> anyhow::Result<()> {
    let Ok(wanted) = std::env::var(NAME) else {
        return Ok(());
    };
    let mut words = wanted.split(',');
    let name = words.next().context("say whose name it has")?;
    let limits = Limits {
        least: words.next().unwrap_or("16").parse()?,
        pictures: words.next().unwrap_or("0").parse()?,
        quiet: words.next() == Some("quiet"),
    };
    let _ = LIMITS.set(limits);
    gst::Element::register(None, name, gst::Rank::NONE, StandIn::static_type())?;
    Ok(())
}

glib::wrapper! {
    pub struct StandIn(ObjectSubclass<Inside>) @extends gst::Bin, gst::Element, gst::Object;
}

#[derive(Default)]
pub struct Inside;

fn raw() -> gst::Caps {
    let sides = gst::IntRange::new(LIMITS.get().map_or(16, |limits| limits.least), 4096);
    gst::Caps::builder("video/x-raw")
        .field("format", "I420")
        .field("width", sides)
        .field("height", sides)
        .build()
}

#[glib::object_subclass]
impl ObjectSubclass for Inside {
    const NAME: &'static str = "ContrailStandIn";
    type Type = StandIn;
    type ParentType = gst::Bin;
}

impl ObjectImpl for Inside {
    fn constructed(&self) {
        self.parent_constructed();
        let make = |name: &str| gst::ElementFactory::make(name).build().expect("an element");
        let limit = make("capsfilter");
        limit.set_property("caps", raw());
        let encoder = make("openh264enc");
        encoder.set_property("gop-size", 1024u32);
        encoder.set_property_from_str("usage-type", "screen");
        let coded = encoder.static_pad("src").expect("a pad");
        let bin = self.obj();
        bin.add_many([&limit, &encoder]).expect("two elements");
        limit.link(&encoder).expect("they fit");

        let (seen, element) = (AtomicU32::new(0), bin.downgrade());
        coded.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            let Some(limits) = LIMITS.get().filter(|limits| limits.pictures > 0) else {
                return gst::PadProbeReturn::Ok;
            };
            if seen.fetch_add(1, Ordering::Relaxed) < limits.pictures {
                return gst::PadProbeReturn::Ok;
            }
            if !limits.quiet
                && let Some(element) = element.upgrade()
            {
                gst::element_error!(element, gst::StreamError::Encode, ["the card is lost"]);
            }
            gst::PadProbeReturn::Drop
        });
        for (name, inner) in [("sink", limit.static_pad("sink")), ("src", Some(coded))] {
            let inner = inner.expect("a pad");
            let pad = gst::GhostPad::builder_with_target(&inner)
                .expect("a pad to stand for")
                .name(name)
                .build();
            bin.add_pad(&pad).expect("a name that is free");
        }
    }
}

impl GstObjectImpl for Inside {}

impl ElementImpl for Inside {
    fn metadata() -> Option<&'static gst::subclass::ElementMetadata> {
        static ABOUT: OnceLock<gst::subclass::ElementMetadata> = OnceLock::new();
        Some(ABOUT.get_or_init(|| {
            gst::subclass::ElementMetadata::new(
                "A stand-in for an encoder",
                "Codec/Encoder/Video",
                "OpenH264 with the limits of a chip",
                "Contrail",
            )
        }))
    }

    fn pad_templates() -> &'static [gst::PadTemplate] {
        static PADS: OnceLock<Vec<gst::PadTemplate>> = OnceLock::new();
        PADS.get_or_init(|| {
            let pad = |name, direction, caps: &gst::Caps| {
                gst::PadTemplate::new(name, direction, gst::PadPresence::Always, caps)
                    .expect("a template")
            };
            let coded = gst::Caps::new_empty_simple("video/x-h264");
            vec![
                pad("sink", gst::PadDirection::Sink, &raw()),
                pad("src", gst::PadDirection::Src, &coded),
            ]
        })
    }
}

impl BinImpl for Inside {}
