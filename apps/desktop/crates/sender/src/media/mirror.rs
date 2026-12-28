//! From the screen to the network: scale, encode, pack, and keep to what the network
//! can carry.

use std::sync::{Arc, Mutex};

use anyhow::Context;
use contrail_media::peer::CONGESTION_CONTROL;
use gst::prelude::*;
use gst_webrtc::{WebRTCRTPTransceiver, WebRTCRTPTransceiverDirection};

use super::encoder::{CODED, Encoder, describe, filter};
use super::{Feed, MediaEvent, Reporter, Surface, sound, still};

/// The name of everything before the encoder, to tell where an error comes from.
pub(super) const SOURCE: &str = "contrail-source";

/// Bits a second. The estimate begins in the middle, because on a home network it is
/// right and from below it would take seconds to get there.
const START: u32 = 6_000_000;
const LEAST: u32 = 300_000;
const MOST: u32 = 20_000_000;
const SOUND: u32 = 128_000;
/// Bits for each pixel in a second that make a screen full of text look right.
const BITS_FOR_A_PIXEL: f64 = 6.0;

const VIDEO_PAYLOAD: i32 = 96;
const AUDIO_PAYLOAD: i32 = 97;
/// Constrained baseline, level 4.2: 1080p60.
const PROFILE_LEVEL: &str = "42e02a";

/// The most that the display takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limit {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct MirrorOptions {
    pub limit: Limit,
    pub sound: bool,
    pub held: bool,
}

/// The parts that a pause closes.
pub(super) struct Held {
    video: gst::Element,
    audio: Option<gst::Element>,
}

impl Held {
    pub(super) fn has_sound(&self) -> bool {
        self.audio.is_some()
    }

    pub(super) fn set(&self, held: bool) {
        self.video.set_property("drop", held);
        if let Some(audio) = &self.audio {
            audio.set_property("mute", held);
        }
        if !held && let Some(pad) = self.video.static_pad("src") {
            // What comes next has nothing before it to build on, as far as people can tell.
            pad.push_event(gst_video::DownstreamForceKeyUnitEvent::builder().build());
        }
    }
}

pub(super) fn fill(
    pipeline: &gst::Pipeline,
    webrtc: &gst::Element,
    feed: &Feed,
    options: &MirrorOptions,
    report: &Reporter,
) -> anyhow::Result<Held> {
    let encoder = Encoder::choose()?;
    let fps = options
        .limit
        .fps
        .min(if encoder.hardware { 60 } else { 30 });
    tracing::info!(encoder = encoder.name(), fps, "sharing");

    let source = feed.element(fps)?;
    let inside = gst::Bin::with_name(SOURCE);
    let source = super::chain(inside, &[source])?;

    let scale = gst::ElementFactory::make("videoconvertscale")
        .property("n-threads", 2u32)
        .build()?;
    let size = filter("video/x-raw")?;
    let video_gate = gst::ElementFactory::make("valve")
        .property("drop", options.held)
        .property_from_str("drop-mode", "forward-sticky-events")
        .build()?;
    let encode = encoder.make(START)?;
    let steer = Arc::new(Steer {
        encoder,
        encode: encode.downgrade(),
        inner: Mutex::new(Rates {
            carried: START,
            worth: MOST,
            set: START,
        }),
    });
    fit(&scale, &size, options.limit, encoder.speed() / fps, &steer)?;
    let coded = filter(CODED)?;
    let pack = gst::ElementFactory::make("rtph264pay")
        .property("pt", VIDEO_PAYLOAD as u32)
        .property("config-interval", -1)
        .property_from_str("aggregate-mode", "zero-latency")
        .build()?;
    let video_caps = format!(
        "application/x-rtp,media=video,encoding-name=H264,payload={VIDEO_PAYLOAD},clock-rate=90000,\
         packetization-mode=(string)1,extmap-1=(string){CONGESTION_CONTROL}"
    );
    let packed = filter(&video_caps)?;
    let (into, out) = still::bridge(fps)?;
    pipeline.add_many([&source, &into])?;
    source.link(&into)?;
    let chain = [
        &out,
        &scale,
        &size,
        &video_gate,
        &newest()?,
        &encode,
        &coded,
        &describe()?,
        &pack,
        &packed,
    ];
    pipeline.add_many(chain)?;
    gst::Element::link_many(chain)?;
    if feed.surface() != Surface::Screen {
        preview(pipeline, &size, report)?;
    }

    // Congestion control sits where the packets leave, and tells the encoder.
    let sound = if options.sound { sound::source() } else { None };
    let spare = if sound.is_some() { SOUND } else { 0 };
    webrtc.connect("request-aux-sender", false, move |_| {
        let control = gst::ElementFactory::make("rtpgccbwe")
            .property("min-bitrate", LEAST)
            .property("max-bitrate", MOST)
            .property("estimated-bitrate", START)
            .build();
        let control = match control {
            Ok(control) => control,
            Err(error) => {
                tracing::warn!(%error, "no congestion control: the bitrate stays as it is");
                return None;
            }
        };
        let steer = steer.clone();
        control.connect_notify(Some("estimated-bitrate"), move |control, _| {
            let bits = control.property::<u32>("estimated-bitrate");
            steer.change(|rates| rates.carried = bits.saturating_sub(spare).max(LEAST));
        });
        Some(control.to_value())
    });

    let offered = format!(
        "{video_caps},profile-level-id=(string){PROFILE_LEVEL},level-asymmetry-allowed=(string)1,\
         rtcp-fb-nack=(boolean)true,rtcp-fb-nack-pli=(boolean)true,rtcp-fb-ccm-fir=(boolean)true,\
         rtcp-fb-transport-cc=(boolean)true"
    );
    offer(webrtc, &packed, &offered)?;

    let mut audio_gate = None;
    if let Some(source) = sound {
        let gate = gst::ElementFactory::make("volume")
            .property("mute", options.held)
            .build()?;
        let encode = gst::ElementFactory::make("opusenc")
            .property("bitrate", SOUND as i32)
            .property_from_str("frame-size", "10")
            .property_from_str("audio-type", "restricted-lowdelay")
            .build()?;
        let pack = gst::ElementFactory::make("rtpopuspay")
            .property("pt", AUDIO_PAYLOAD as u32)
            .build()?;
        let caps = format!(
            "application/x-rtp,media=audio,encoding-name=OPUS,payload={AUDIO_PAYLOAD},clock-rate=48000,\
             encoding-params=(string)2,extmap-1=(string){CONGESTION_CONTROL}"
        );
        let packed = filter(&caps)?;
        let make = |name: &str| gst::ElementFactory::make(name).build();
        let (convert, resample) = (make("audioconvert")?, make("audioresample")?);
        let raw = filter("audio/x-raw,rate=48000,channels=2")?;
        let queue = gst::ElementFactory::make("queue")
            .property_from_str("leaky", "downstream")
            // What waited for the connection to come up is old by then.
            .property("max-size-time", 30_000_000u64)
            .build()?;
        let chain = [
            &source, &queue, &convert, &resample, &raw, &gate, &encode, &pack, &packed,
        ];
        pipeline.add_many(chain)?;
        gst::Element::link_many(chain)?;
        offer(
            webrtc,
            &packed,
            &format!("{caps},rtcp-fb-transport-cc=(boolean)true"),
        )?;
        audio_gate = Some(gate);
    }
    Ok(Held {
        video: video_gate,
        audio: audio_gate,
    })
}

/// Sets the encoder's bitrate, from what the network carries and what the picture is worth.
struct Steer {
    encoder: Encoder,
    encode: gst::glib::WeakRef<gst::Element>,
    inner: Mutex<Rates>,
}

struct Rates {
    carried: u32,
    worth: u32,
    set: u32,
}

impl Steer {
    fn change(&self, change: impl FnOnce(&mut Rates)) {
        let Ok(mut rates) = self.inner.lock() else {
            return;
        };
        change(&mut rates);
        let bits = rates.carried.min(rates.worth);
        // An encoder starts its sums again at each change, so small ones are left out.
        if bits.abs_diff(rates.set) * 20 < rates.set {
            return;
        }
        rates.set = bits;
        tracing::debug!(kbps = bits / 1000, "bitrate");
        if let Some(encode) = self.encode.upgrade() {
            self.encoder.set_bitrate(&encode, bits);
        }
    }
}

/// Only the newest picture is worth sending.
fn newest() -> anyhow::Result<gst::Element> {
    Ok(gst::ElementFactory::make("queue")
        .property("max-size-buffers", 1u32)
        .property("max-size-bytes", 0u32)
        .property("max-size-time", 0u64)
        .property_from_str("leaky", "downstream")
        .build()?)
}

/// Gives webrtcbin a stream, and says what to write about it. The preferences come before
/// the offer: without them it waits for the first packet to see what there is.
fn offer(webrtc: &gst::Element, packed: &gst::Element, caps: &str) -> anyhow::Result<()> {
    let pad = webrtc
        .request_pad_simple("sink_%u")
        .context("webrtcbin takes no more streams")?;
    let transceiver = pad.property::<WebRTCRTPTransceiver>("transceiver");
    transceiver.set_property("direction", WebRTCRTPTransceiverDirection::Sendonly);
    transceiver.set_property("codec-preferences", caps.parse::<gst::Caps>()?);
    transceiver.set_property("do-nack", caps.contains("media=video"));
    let out = packed.static_pad("src").context("nothing to send")?;
    out.link(&pad)?;
    Ok(())
}

/// Keeps the picture within what the display takes and the encoder manages, whatever size
/// a window gets.
fn fit(
    scale: &gst::Element,
    size: &gst::Element,
    limit: Limit,
    pixels: u32,
    steer: &Arc<Steer>,
) -> anyhow::Result<()> {
    let (size, steer) = (size.downgrade(), steer.clone());
    let pad = scale.static_pad("sink").context("no pad")?;
    pad.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |_, info| {
        if let Some(gst::PadProbeData::Event(event)) = &info.data
            && let gst::EventView::Caps(caps) = event.view()
            && let Ok(video) = gst_video::VideoInfo::from_caps(caps.caps())
            && let Some(size) = size.upgrade()
        {
            let (width, height) = fitted(video.width(), video.height(), limit, pixels);
            let caps = gst::Caps::builder("video/x-raw")
                .field("format", gst::List::new(["NV12", "I420"]))
                .field("width", width as i32)
                .field("height", height as i32)
                .field("pixel-aspect-ratio", gst::Fraction::new(1, 1))
                .build();
            size.set_property("caps", caps);
            steer.change(|rates| rates.worth = worth(width, height));
        }
        gst::PadProbeReturn::Ok
    });
    Ok(())
}

/// Encoders take even sizes, and this one nothing below 16.
fn fitted(width: u32, height: u32, limit: Limit, pixels: u32) -> (u32, u32) {
    let (w, h) = (f64::from(width.max(1)), f64::from(height.max(1)));
    let shrink = [
        f64::from(limit.width) / w,
        f64::from(limit.height) / h,
        (f64::from(pixels) / (w * h)).sqrt(),
    ]
    .into_iter()
    .fold(1.0, f64::min);
    let even = |length: f64| ((length * shrink / 2.0).floor() as u32 * 2).max(16);
    (even(w), even(h))
}

/// The most bits that a picture of this size is worth.
fn worth(width: u32, height: u32) -> u32 {
    let bits = f64::from(width) * f64::from(height) * BITS_FOR_A_PIXEL;
    (bits as u32).clamp(2_500_000, MOST)
}

/// A small picture for our own window, so that people see what they are showing.
fn preview(
    pipeline: &gst::Pipeline,
    after: &gst::Element,
    report: &Reporter,
) -> anyhow::Result<()> {
    let next = after
        .static_pad("src")
        .and_then(|pad| pad.peer())
        .context("nothing to look at")?;
    let out = after.static_pad("src").context("no pad")?;
    out.unlink(&next)?;
    let tee = gst::ElementFactory::make("tee").build()?;
    let pace = gst::ElementFactory::make("videorate")
        .property("drop-only", true)
        .property("max-rate", 1)
        .build()?;
    let scale = gst::ElementFactory::make("videoconvertscale")
        .property("add-borders", false)
        .build()?;
    let small = filter("video/x-raw,format=I420,width=640,pixel-aspect-ratio=1/1")?;
    let code = gst::ElementFactory::make("jpegenc")
        .property("quality", 80)
        .build()?;
    let report = report.clone();
    let sink = gst_app::AppSink::builder()
        .sync(false)
        .max_buffers(1)
        .drop(true)
        .callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(move |sink| {
                    let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                    let picture = sample.buffer().and_then(|b| b.map_readable().ok());
                    if let Some(picture) = picture {
                        report.say(MediaEvent::Preview(picture.to_vec()));
                    }
                    Ok(gst::FlowSuccess::Ok)
                })
                .build(),
        )
        .build();
    // It must not hold up the real thing at the start.
    sink.set_property("async", false);
    let queue = newest()?;
    let chain = [&queue, &pace, &scale, &small, &code, sink.upcast_ref()];
    pipeline.add(&tee)?;
    pipeline.add_many(chain)?;
    after.link(&tee)?;
    let on = tee.request_pad_simple("src_%u").context("no pad")?;
    on.link(&next)?;
    gst::Element::link_many(chain)?;
    tee.link(&queue)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TV: Limit = Limit {
        width: 1920,
        height: 1080,
        fps: 30,
    };

    #[test]
    fn a_picture_keeps_its_shape_within_the_limits() {
        let plenty = 3840 * 2160;
        assert_eq!(fitted(1920, 1080, TV, plenty), (1920, 1080));
        assert_eq!(fitted(3840, 2160, TV, plenty), (1920, 1080));
        // A tall window stays tall.
        assert_eq!(fitted(1000, 2000, TV, plenty), (540, 1080));
        // Nothing is made larger, and nothing is odd.
        assert_eq!(fitted(641, 361, TV, plenty), (640, 360));
        // A slow computer.
        assert_eq!(fitted(1920, 1080, TV, 1280 * 720), (1280, 720));
        assert_eq!(fitted(3, 3, TV, plenty), (16, 16));
    }
}
