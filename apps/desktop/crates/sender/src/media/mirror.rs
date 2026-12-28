//! From the screen to the network: scale, encode, pack, and keep to what the network
//! can carry.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use anyhow::Context;
use contrail_media::peer::CONGESTION_CONTROL;
use gst::prelude::*;
use gst_webrtc::{WebRTCRTPTransceiver, WebRTCRTPTransceiverDirection};

use super::encoder::{CODED, ENCODER, Encoder, filter};
use super::{Feed, MediaEvent, Reporter, Surface, pace, sound, still};
use crate::failure::{Failure, Reason};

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

pub(super) const VIDEO_PAYLOAD: i32 = 96;
const AUDIO_PAYLOAD: i32 = 97;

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

/// The parts that a pause closes, and the encoder.
pub(super) struct Held {
    video: gst::Element,
    encode: gst::Element,
    audio: Option<gst::Element>,
    pub(super) work: Arc<Work>,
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
        if !held && let Some(pad) = self.encode.static_pad("src") {
            // What comes next has nothing before it to build on, as far as people can tell.
            // This goes in at the end of the encoder. From its front it would wait for the
            // picture before it, and that waits for the connection, which our caller makes.
            let fresh = gst_video::UpstreamForceKeyUnitEvent::builder()
                .all_headers(true)
                .build();
            pad.send_event(fresh);
        }
    }
}

pub(super) fn fill(
    pipeline: &gst::Pipeline,
    webrtc: &gst::Element,
    feed: &Feed,
    options: &MirrorOptions,
    report: &Reporter,
    stopped: &Arc<AtomicBool>,
) -> anyhow::Result<Held> {
    let encoder = Encoder::choose()?;
    let fps = options
        .limit
        .fps
        .min(if encoder.hardware { 60 } else { 30 });
    tracing::info!(encoder = encoder.name(), fps, "sharing");

    let work = Arc::new(Work::new(encoder, report));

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
    let room = Room {
        limit: options.limit,
        least: encoder.least(),
        pixels: encoder.speed() / fps,
    };
    fit(&scale, &size, room, &steer)?;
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
    let queue = newest()?;
    // It is the one to complain when the encoder gives up without a word.
    queue.set_property("name", format!("{ENCODER}-queue"));
    let (into, out) = still::bridge(fps)?;
    work.watch(&out, &video_gate, &encode)?;
    pipeline.add_many([&source, &into])?;
    source.link(&into)?;
    let chain = [
        &out,
        &scale,
        &size,
        &video_gate,
        &queue,
        &encode,
        &coded,
        &pack,
        &packed,
    ];
    pipeline.add_many(chain)?;
    gst::Element::link_many(chain)?;
    if feed.surface() != Surface::Screen {
        preview(pipeline, &size, report)?;
    }

    keep_for_repairs(webrtc);
    // Congestion control sits where the packets leave, and tells the encoder.
    let sound = if options.sound {
        sound::source(stopped)?
    } else {
        None
    };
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
        if let Some(out) = control.static_pad("src") {
            pace::spread(&out);
        }
        let steer = steer.clone();
        control.connect_notify(Some("estimated-bitrate"), move |control, _| {
            let bits = control.property::<u32>("estimated-bitrate");
            steer.change(|rates| rates.carried = bits.saturating_sub(spare).max(LEAST));
        });
        Some(control.to_value())
    });

    let offered = format!(
        "{video_caps},level-asymmetry-allowed=(string)1,\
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
        let chain = [&source, &gate, &encode, &pack, &packed];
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
        encode,
        audio: audio_gate,
        work,
    })
}

/// Whether the encoder does its work. Some say so when they cannot go on, and some only
/// stop giving anything.
pub(super) struct Work {
    encoder: Encoder,
    report: Reporter,
    /// When it was given the first and the last picture since something came out of it.
    owing: Mutex<Option<(Instant, Instant)>>,
    given: AtomicBool,
    connected: AtomicBool,
    failed: AtomicBool,
}

/// The first picture takes a driver a moment. A computer that has too much to do may need
/// longer for one, and there is nothing after OpenH264 to go to.
const PATIENCE: Duration = Duration::from_secs(3);
const PATIENCE_WITH_THE_LAST: Duration = Duration::from_secs(10);
/// There are several pictures a second, so in a longer gap the computer was asleep.
const ASLEEP: Duration = Duration::from_secs(2);

impl Work {
    fn new(encoder: Encoder, report: &Reporter) -> Self {
        Self {
            encoder,
            report: report.clone(),
            owing: Mutex::default(),
            given: AtomicBool::default(),
            connected: AtomicBool::default(),
            failed: AtomicBool::default(),
        }
    }

    /// Pictures come out of `from` several times a second, also when nothing moves.
    fn watch(
        self: &Arc<Self>,
        from: &gst::Element,
        gate: &gst::Element,
        encode: &gst::Element,
    ) -> anyhow::Result<()> {
        let (work, gate) = (self.clone(), gate.downgrade());
        let pad = from.static_pad("src").context("no pad")?;
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            let held = gate.upgrade().is_none_or(|gate| gate.property("drop"));
            work.take(held);
            gst::PadProbeReturn::Ok
        });
        let work = self.clone();
        let pad = encode.static_pad("src").context("no pad")?;
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            work.given.store(true, Ordering::Relaxed);
            *work.owing() = None;
            gst::PadProbeReturn::Ok
        });
        Ok(())
    }

    fn owing(&self) -> std::sync::MutexGuard<'_, Option<(Instant, Instant)>> {
        self.owing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take(&self, held: bool) {
        // Between the first picture and the connection it stands still: nobody takes what
        // it gives.
        let waits = self.given.load(Ordering::Relaxed) && !self.connected.load(Ordering::Relaxed);
        let mut owing = self.owing();
        if held || waits {
            *owing = None;
            return;
        }
        let now = Instant::now();
        let since = match *owing {
            Some((since, last)) if now - last < ASLEEP => since,
            _ => now,
        };
        *owing = Some((since, now));
        drop(owing);
        let patience = if self.encoder.is_last() {
            PATIENCE_WITH_THE_LAST
        } else {
            PATIENCE
        };
        if now - since > patience {
            self.failed("no picture comes out of it");
        }
    }

    pub(super) fn connected(&self, connected: bool) {
        *self.owing() = None;
        self.connected.store(connected, Ordering::Relaxed);
    }

    /// Only the first word counts: one failure leads to others.
    pub(super) fn failed(&self, why: &str) {
        if self.failed.swap(true, Ordering::Relaxed) {
            return;
        }
        tracing::warn!(encoder = self.encoder.name(), why, "the encoder failed");
        if self.encoder.strike() {
            self.report.say(MediaEvent::EncoderFailed);
        } else {
            self.report
                .fail(Failure::new(Reason::NoEncoder).because(why));
        }
    }

    pub(super) fn has_failed(&self) -> bool {
        self.failed.load(Ordering::Relaxed)
    }
}

/// What webrtcbin keeps to send again is a hundred packets, and one large picture has more.
/// A display that has lost its first packet could then never put it together.
fn keep_for_repairs(webrtc: &gst::Element) {
    const PACKETS: u32 = 2000;
    let Some(bin) = webrtc.downcast_ref::<gst::Bin>() else {
        return;
    };
    bin.connect_deep_element_added(|_, _, element| {
        if element
            .factory()
            .is_some_and(|factory| factory.name() == "rtprtxsend")
        {
            element.set_property("max-size-packets", PACKETS);
        }
    });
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

/// What a picture has to fit into.
#[derive(Clone, Copy)]
struct Room {
    limit: Limit,
    /// The encoder takes no smaller one than this,
    least: (u32, u32),
    /// and manages no larger one.
    pixels: u32,
}

/// Keeps the picture within that, whatever size a window gets.
fn fit(
    scale: &gst::Element,
    size: &gst::Element,
    room: Room,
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
            let (width, height) = fitted(video.width(), video.height(), room);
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

/// Encoders take even sizes. A picture that is too small for one is enlarged, as far as the
/// display has room for it. A narrow strip is still too low then, and `videoconvertscale`
/// puts it between black bars, which is what the display would do with it.
fn fitted(width: u32, height: u32, room: Room) -> (u32, u32) {
    let (w, h) = (f64::from(width.max(1)), f64::from(height.max(1)));
    let most = [
        f64::from(room.limit.width) / w,
        f64::from(room.limit.height) / h,
        (f64::from(room.pixels) / (w * h)).sqrt(),
    ]
    .into_iter()
    .fold(f64::INFINITY, f64::min);
    let least = (f64::from(room.least.0) / w).max(f64::from(room.least.1) / h);
    let scale = least.max(1.0).min(most);
    let even = |length: f64, least: u32| ((length * scale / 2.0).floor() as u32 * 2).max(least);
    (even(w, room.least.0), even(h, room.least.1))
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
        let fitted = |width, height, pixels| {
            let room = Room {
                limit: TV,
                least: (16, 16),
                pixels,
            };
            super::fitted(width, height, room)
        };
        let plenty = 3840 * 2160;
        assert_eq!(fitted(1920, 1080, plenty), (1920, 1080));
        assert_eq!(fitted(3840, 2160, plenty), (1920, 1080));
        // A tall window stays tall.
        assert_eq!(fitted(1000, 2000, plenty), (540, 1080));
        // Nothing is made larger, and nothing is odd.
        assert_eq!(fitted(641, 361, plenty), (640, 360));
        // A slow computer.
        assert_eq!(fitted(1920, 1080, 1280 * 720), (1280, 720));
        assert_eq!(fitted(3, 3, plenty), (16, 16));
    }

    #[test]
    fn a_picture_is_never_too_small_for_the_encoder() {
        let fitted = |width, height, least| {
            let room = Room {
                limit: TV,
                least,
                pixels: 3840 * 2160,
            };
            super::fitted(width, height, room)
        };
        // The smallest that AMF and NVENC take.
        assert_eq!(fitted(400, 100, (128, 128)), (512, 128));
        assert_eq!(fitted(100, 300, (160, 64)), (160, 480));
        assert_eq!(fitted(400, 300, (128, 128)), (400, 300));
        // There is not enough room to make these strips high or wide enough.
        assert_eq!(fitted(1900, 24, (128, 128)), (1920, 128));
        assert_eq!(fitted(24, 1000, (128, 128)), (128, 1080));
    }
}
