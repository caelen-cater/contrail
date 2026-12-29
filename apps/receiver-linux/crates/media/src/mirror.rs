//! Mirroring, and the data channel of a file cast: webrtcbin as the side that answers.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow};
use contrail_core::rng::Rng;
use gst::glib;
use gst::prelude::*;
use gst_webrtc::{
    WebRTCDataChannel, WebRTCRTPTransceiver, WebRTCRTPTransceiverDirection, WebRTCSDPType,
    WebRTCSessionDescription,
};

use super::channel_file::Channel;
use super::gaps::mend_gaps;
use super::peer::{
    CONGESTION_CONTROL, IceServer, add_candidate, check, raise_h264_level, watch_silence, webrtcbin,
};
use super::playback::audio_sink;
use super::{
    Decoder, Decoders, FailureKind, MediaEvent, PlayState, Reporter, VideoCodec, VideoOutput,
    Volume,
};

const FILE_CHANNEL: &str = "contrail.file.1";

/// How long to wait for a packet of the sound that is late. In-order packets go straight
/// through, so this costs nothing on a good network.
const JITTER_BUFFER: u32 = 40;

/// A browser that shares its screen sends something at least every second.
const SILENCE: Duration = Duration::from_secs(4);
/// How long whole pictures may be there without one coming out before a fresh one is asked
/// for, and how long the first request has before the next. Browsers ignore one that comes
/// less than 300 ms after the last picture of that kind.
const STARVED: Duration = Duration::from_millis(500);
/// A picture that takes this long to arrive, or that is in more packets than this, may be the
/// one that was asked for.
const SLOW: Duration = Duration::from_millis(100);
const LARGE: u32 = 10;

pub(super) struct MirrorOptions {
    pub generation: u64,
    pub ice_servers: Vec<IceServer>,
    pub decoders: Decoders,
    pub volume: Volume,
}

pub(super) struct Mirror {
    generation: u64,
    pipeline: gst::Pipeline,
    webrtc: gst::Element,
    channel: Channel,
    volume: Arc<Mutex<(Volume, Option<gst::Element>)>>,
    stopped: Arc<AtomicBool>,
}

struct Line {
    payload: i32,
    codec: Option<VideoCodec>,
    caps: gst::Caps,
}

impl Mirror {
    pub(super) fn start(
        options: MirrorOptions,
        offer: &str,
        channel: Channel,
        output: Arc<dyn VideoOutput>,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let offer =
            gst_sdp::SDPMessage::parse_buffer(offer.as_bytes()).context("the offer is not SDP")?;
        let lines = choose_formats(&offer, &options.decoders)?;

        let pipeline = gst::Pipeline::new();
        let webrtc = webrtcbin(&options.ice_servers, JITTER_BUFFER)?;
        let video = lines.iter().filter(|line| line.codec.is_some());
        let way = mend_gaps(&webrtc, video.map(|line| line.payload as u8).collect());
        pipeline.add(&webrtc)?;

        let mirror = Self {
            generation: options.generation,
            pipeline,
            webrtc,
            channel,
            volume: Arc::new(Mutex::new((options.volume, None))),
            stopped: Arc::new(AtomicBool::new(false)),
        };
        let has_media = !lines.is_empty();
        mirror.connect_signals(&report, has_media);
        let out = report.clone();
        if !has_media {
            mirror
                .channel
                .watch(move |here| out.send(MediaEvent::Connected(here)));
        } else {
            watch_silence(
                &mirror.pipeline,
                mirror.stopped.clone(),
                SILENCE,
                || true,
                move |quiet| out.send(MediaEvent::Connected(!quiet)),
            );
        }
        mirror.connect_media(options.decoders, output, way, &report);
        mirror.watch_bus(&report, has_media);
        mirror.pipeline.set_state(gst::State::Playing)?;

        // The transceivers come before the offer is applied: that is the only way
        // to say which format and which header extensions the answer should have.
        for line in &lines {
            let transceiver = mirror.webrtc.emit_by_name::<WebRTCRTPTransceiver>(
                "add-transceiver",
                &[&WebRTCRTPTransceiverDirection::Recvonly, &line.caps],
            );
            transceiver.set_property("do-nack", true);
        }
        let h264 = lines
            .iter()
            .find(|line| line.codec == Some(VideoCodec::H264))
            .map(|line| line.payload);
        mirror.negotiate(offer, h264, report);
        Ok(mirror)
    }

    fn negotiate(&self, offer: gst_sdp::SDPMessage, h264: Option<i32>, report: Reporter) {
        let generation = self.generation;
        let webrtc = self.webrtc.clone();
        let offer = WebRTCSessionDescription::new(WebRTCSDPType::Offer, offer);
        let applied = gst::Promise::with_change_func(move |reply| {
            if let Err(error) = check(reply) {
                return report.fail(
                    FailureKind::Connection,
                    format!("the offer was refused: {error}"),
                );
            }
            let element = webrtc.clone();
            let answered = gst::Promise::with_change_func(move |reply| {
                let answer = check(reply).and_then(|reply| {
                    let reply = reply.ok_or_else(|| anyhow!("no answer was made"))?;
                    Ok(reply.value("answer")?.get::<WebRTCSessionDescription>()?)
                });
                match answer {
                    Ok(answer) => {
                        element.emit_by_name::<()>(
                            "set-local-description",
                            &[&answer, &None::<gst::Promise>],
                        );
                        let mut sdp = answer.sdp().to_owned();
                        // webrtcbin takes the number of the session from the offer. The engine
                        // knows by it that this is another connection than the last.
                        let session = u64::from_be_bytes(Rng::system().bytes()) >> 2;
                        sdp.set_origin("-", &session.to_string(), "1", "IN", "IP4", "0.0.0.0");
                        let sdp = sdp.to_string();
                        let sdp =
                            h264.map_or(sdp.clone(), |payload| raise_h264_level(&sdp, payload));
                        report.send(MediaEvent::Answer { generation, sdp });
                    }
                    Err(error) => report.fail(FailureKind::Connection, error.to_string()),
                }
            });
            webrtc.emit_by_name::<()>("create-answer", &[&None::<gst::Structure>, &answered]);
        });
        self.webrtc
            .emit_by_name::<()>("set-remote-description", &[&offer, &applied]);
    }

    fn connect_signals(&self, report: &Reporter, has_media: bool) {
        let generation = self.generation;

        let out = report.clone();
        self.webrtc
            .connect("on-ice-candidate", false, move |values| {
                let mline = values.get(1)?.get::<u32>().ok()?;
                let candidate = values.get(2)?.get::<String>().ok()?;
                out.send(MediaEvent::Candidate {
                    generation,
                    candidate,
                    mline,
                });
                None
            });

        let out = report.clone();
        self.webrtc
            .connect_notify(Some("ice-gathering-state"), move |webrtc, _| {
                if webrtc.property::<gst_webrtc::WebRTCICEGatheringState>("ice-gathering-state")
                    == gst_webrtc::WebRTCICEGatheringState::Complete
                {
                    out.send(MediaEvent::Candidate {
                        generation,
                        candidate: String::new(),
                        mline: 0,
                    });
                }
            });

        let out = report.clone();
        let was_up = AtomicBool::new(false);
        self.webrtc
            .connect_notify(Some("connection-state"), move |webrtc, _| {
                use gst_webrtc::WebRTCPeerConnectionState as State;
                match webrtc.property::<State>("connection-state") {
                    State::Connected => {
                        was_up.store(true, Ordering::Relaxed);
                        out.send(MediaEvent::Connected(true));
                    }
                    State::Disconnected => out.send(MediaEvent::Connected(false)),
                    // The sender of a file may be making the next one.
                    State::Failed if !has_media && was_up.load(Ordering::Relaxed) => {
                        out.send(MediaEvent::Connected(false));
                    }
                    State::Failed => {
                        out.fail(FailureKind::Connection, "no path between the devices")
                    }
                    _ => {}
                }
            });

        let files = self.channel.clone();
        self.webrtc
            .connect("on-data-channel", false, move |values| {
                let channel = values.get(1)?.get::<WebRTCDataChannel>().ok()?;
                if channel.property::<Option<String>>("label").as_deref() == Some(FILE_CHANNEL) {
                    connect_file_channel(&channel, &files);
                }
                None
            });
    }

    fn connect_media(
        &self,
        decoders: Decoders,
        output: Arc<dyn VideoOutput>,
        way: Arc<AtomicU64>,
        report: &Reporter,
    ) {
        let pipeline = self.pipeline.downgrade();
        let volume = self.volume.clone();
        let report = report.clone();
        self.webrtc.connect_pad_added(move |_, pad| {
            let Some(pipeline) = pipeline.upgrade() else {
                return;
            };
            if pad.direction() != gst::PadDirection::Src {
                return;
            }
            let caps = pad.current_caps().unwrap_or_else(|| pad.query_caps(None));
            let Some(rtp) = caps.structure(0) else { return };
            let name = rtp.get::<String>("encoding-name").unwrap_or_default();
            let result = if rtp.get::<&str>("media") == Ok("audio") {
                play_audio(&pipeline, pad, &volume)
            } else {
                let decoder = decoders.0.iter().find(|d| d.codec.rtp_name() == name);
                match decoder {
                    Some(decoder) => {
                        show_video(&pipeline, pad, decoder, output.as_ref(), &way, &report)
                    }
                    None => Err(anyhow!("no decoder for {name}")),
                }
            };
            if let Err(error) = result {
                report.fail(FailureKind::Format, error.to_string());
            }
        });
    }

    /// Without media there is nothing in the pipeline but the connection. Its sender closes
    /// it before the next one, and what is lost for good is for the engine to say.
    fn watch_bus(&self, report: &Reporter, has_media: bool) {
        let Some(bus) = self.pipeline.bus() else {
            return;
        };
        let report = report.clone();
        bus.set_sync_handler(move |_, message| {
            if let gst::MessageView::Error(error) = message.view() {
                let source = message.src().map(|s| s.name().to_string()).unwrap_or_default();
                tracing::warn!(%source, error = %error.error(), debug = ?error.debug(), "mirroring failed");
                if has_media {
                    report.fail(FailureKind::Connection, error.error().message());
                } else {
                    report.send(MediaEvent::Connected(false));
                }
            }
            gst::BusSyncReply::Drop
        });
    }

    pub(super) fn remote_candidate(&self, generation: u64, candidate: &str, mline: u32) {
        if generation == self.generation {
            add_candidate(&self.webrtc, candidate, mline, &self.stopped);
        }
    }

    pub(super) fn set_volume(&self, volume: Volume) {
        let mut state = self
            .volume
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.0 = volume;
        if let Some(element) = &state.1 {
            apply_volume(element, volume);
        }
    }
}

impl Drop for Mirror {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.channel.closed();
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

/// One payload type for each audio and video line of the offer. For video that is
/// the first codec in the offer that this machine decodes.
fn choose_formats(
    offer: &gst_sdp::SDPMessageRef,
    decoders: &Decoders,
) -> anyhow::Result<Vec<Line>> {
    let mut lines = Vec::new();
    for media in offer.medias() {
        let kind = media.media().unwrap_or_default();
        if kind == "application" {
            continue;
        }
        let formats = media.formats().filter_map(|format| {
            let payload: i32 = format.parse().ok()?;
            let caps = media.caps_from_media(payload)?;
            let rtp = caps.structure(0)?;
            let name = rtp.get::<String>("encoding-name").ok()?;
            let rate = rtp.get::<i32>("clock-rate").ok()?;
            let codec = if kind == "audio" {
                (name == "OPUS").then_some(None)?
            } else {
                let decoder = decoders
                    .0
                    .iter()
                    .find(|decoder| decoder.codec.rtp_name() == name)?;
                if decoder.codec == VideoCodec::H264 && !suits_h264(media, payload) {
                    return None;
                }
                Some(decoder.codec)
            };
            Some((payload, name, rate, codec))
        });
        let chosen = formats.into_iter().next();
        let (payload, name, rate, codec) =
            chosen.with_context(|| format!("no {kind} format in common"))?;
        let mut caps = gst::Caps::builder("application/x-rtp")
            .field("media", kind)
            .field("payload", payload)
            .field("clock-rate", rate)
            .field("encoding-name", name);
        // Without this header extension in the answer the sender gets no feedback
        // on the network, and browsers then stay at 300 kbit/s.
        if let Some(id) = extension_id(media, CONGESTION_CONTROL) {
            caps = caps.field(format!("extmap-{id}"), CONGESTION_CONTROL);
        }
        lines.push(Line {
            payload,
            codec,
            caps: caps.build(),
        });
    }
    Ok(lines)
}

/// Constrained baseline in packetisation mode 1. Read from the SDP itself, because
/// GStreamer leaves some profiles out of the caps it makes.
fn suits_h264(media: &gst_sdp::SDPMediaRef, payload: i32) -> bool {
    let format = media
        .attributes()
        .filter(|attribute| attribute.key() == "fmtp")
        .find_map(|attribute| {
            let (id, parameters) = attribute.value()?.split_once(' ')?;
            (id == payload.to_string()).then(|| parameters.to_lowercase())
        });
    let format = format.unwrap_or_default();
    let get = |key: &str| {
        format
            .split(';')
            .find_map(|part| part.trim().strip_prefix(key)?.strip_prefix('='))
    };
    get("packetization-mode") == Some("1")
        && get("profile-level-id").is_none_or(|profile| profile.starts_with("42e0"))
}

fn extension_id(media: &gst_sdp::SDPMediaRef, uri: &str) -> Option<String> {
    media
        .attributes()
        .filter(|attribute| attribute.key() == "extmap")
        .find_map(|attribute| {
            let (id, rest) = attribute.value()?.split_once(' ')?;
            (rest.split(' ').next() == Some(uri))
                .then(|| id.split('/').next().unwrap_or(id).to_owned())
        })
}

fn connect_file_channel(channel: &WebRTCDataChannel, files: &Channel) {
    let incoming = files.clone();
    channel.connect("on-message-data", false, move |values| {
        let bytes = values.get(1)?.get::<Option<glib::Bytes>>().ok()??;
        incoming.message(&bytes);
        None
    });
    let closing = files.clone();
    channel.connect("on-close", false, move |_| {
        closing.closed();
        None
    });
    let outgoing = channel.downgrade();
    files.opened(Box::new(move |bytes| {
        if let Some(channel) = outgoing.upgrade() {
            channel.emit_by_name::<()>("send-data", &[&Some(glib::Bytes::from(bytes))]);
        }
    }));
}

fn make(name: &str) -> anyhow::Result<gst::Element> {
    gst::ElementFactory::make(name)
        .build()
        .with_context(|| format!("the GStreamer element {name} is missing"))
}

/// Adds a chain of elements behind a pad and starts it.
fn attach(pipeline: &gst::Pipeline, pad: &gst::Pad, chain: &[gst::Element]) -> anyhow::Result<()> {
    pipeline.add_many(chain)?;
    gst::Element::link_many(chain)?;
    for element in chain {
        element.sync_state_with_parent()?;
    }
    let first = chain
        .first()
        .and_then(|element| element.static_pad("sink"))
        .context("nothing to link to")?;
    pad.link(&first)?;
    Ok(())
}

/// Decides when to ask the sender for a picture that stands on its own.
///
/// The depayloader and the decoder ask for one after every loss, and then throw everything away
/// until it comes. A request that is lost, or that reaches the browser too soon after the last,
/// would leave the display with the picture it has, so this asks again.
///
/// A picture that stands on its own is large, and on a slow link it takes seconds to arrive.
/// Every request in that time sends for another, and then none of them is ever there in time. So
/// nobody may ask while the answer to the last request can still be on its way.
#[derive(Default)]
struct Hunger {
    /// How long a request and its answer are on their way.
    way: Duration,
    /// The time on the picture that is arriving, or was the last to arrive.
    stamp: Option<u32>,
    began: Duration,
    packets: u32,
    /// Whether that picture is all there.
    ended: bool,
    /// Whether the decoder has given something since it began.
    fed: bool,
    /// Since when there is a whole picture that nothing has come of.
    since: Option<Duration>,
    asked: Option<Duration>,
    /// How many requests there were since the decoder last gave something.
    times: u32,
    /// Whether a picture that may be the answer has come since the last of them.
    answered: bool,
}

impl Hunger {
    /// A packet has come in. `stamp` is the time on its picture. True when it is time to ask,
    /// although nobody has noticed a loss: a picture is over, and nothing has come of it.
    fn packet(&mut self, now: Duration, stamp: u32, is_last: bool) -> bool {
        let mut is_due = false;
        if self.stamp != Some(stamp) {
            // The last packet of the one before may be missing.
            is_due = self.stamp.is_some() && self.over(now);
            self.stamp = Some(stamp);
            self.began = now;
            self.packets = 0;
            self.ended = false;
            self.fed = false;
        }
        self.packets += 1;
        is_due | (is_last && self.over(now))
    }

    /// The picture that was arriving is over. Nobody asks when the next one begins, because that
    /// can be the answer.
    fn over(&mut self, now: Duration) -> bool {
        if self.fed || self.ended {
            return false;
        }
        self.ended = true;
        // The first large one is taken for the answer. The decoder gets it only now.
        let is_large = self.packets > LARGE || now.saturating_sub(self.began) >= SLOW;
        if is_large && !self.answered {
            self.answered = true;
            self.since = Some(now);
            return false;
        }
        let since = *self.since.get_or_insert(now);
        now.saturating_sub(since) >= STARVED && self.ask(now)
    }

    /// Somebody wants to ask. True when the request may go out.
    fn ask(&mut self, now: Duration) -> bool {
        if let Some(asked) = self.asked {
            let is_arriving = self.began > asked && !self.ended;
            // It is there, and the decoder has hardly had time for it.
            let is_new = |since| now.saturating_sub(since) < STARVED;
            let is_decoding = self.answered && self.since.is_some_and(is_new);
            let patience = self.way + STARVED * (1 << (self.times - 1).min(3));
            if is_arriving || is_decoding || now.saturating_sub(asked) < patience {
                return false;
            }
        }
        self.asked = Some(now);
        self.times += 1;
        self.answered = false;
        true
    }

    fn picture(&mut self) {
        self.fed = true;
        self.since = None;
        self.asked = None;
        self.times = 0;
        self.answered = false;
    }
}

/// Asks for a fresh picture for as long as whole ones go into `packets` and nothing comes out of
/// `pictures`, and holds back what others ask for too soon. It goes by the packets, so a screen
/// on which nothing moves, and for which nothing is sent, asks for nothing.
fn keep_fed(packets: &gst::Pad, pictures: &gst::Pad, way: &Arc<AtomicU64>) {
    let started = Instant::now();
    let hunger = Arc::new(Mutex::new(Hunger::default()));
    let fed = hunger.clone();
    pictures.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
        if let Ok(mut hunger) = fed.lock() {
            hunger.picture();
        }
        gst::PadProbeReturn::Ok
    });

    let gate = hunger.clone();
    let way = way.clone();
    packets.add_probe(gst::PadProbeType::EVENT_UPSTREAM, move |_, info| {
        let is_request = matches!(
            &info.data,
            Some(gst::PadProbeData::Event(event)) if gst_video::ForceKeyUnitEvent::is(event)
        );
        let may_pass = || {
            gate.lock()
                .is_ok_and(|mut hunger| hunger.ask(started.elapsed()))
        };
        if is_request && !may_pass() {
            gst::PadProbeReturn::Handled
        } else {
            gst::PadProbeReturn::Ok
        }
    });

    packets.add_probe(
        gst::PadProbeType::BUFFER | gst::PadProbeType::BUFFER_LIST,
        move |pad, info| {
            let now = started.elapsed();
            let is_due = hunger.lock().is_ok_and(|mut hunger| {
                hunger.way = Duration::from_millis(way.load(Ordering::Relaxed));
                let mut is_due = false;
                let packet = |packet: &gst::BufferRef| {
                    if let Some((stamp, is_last)) = read_packet(packet) {
                        is_due |= hunger.packet(now, stamp, is_last);
                    }
                };
                match &info.data {
                    Some(gst::PadProbeData::Buffer(buffer)) => {
                        [&**buffer].into_iter().for_each(packet)
                    }
                    Some(gst::PadProbeData::BufferList(list)) => list.iter().for_each(packet),
                    _ => {}
                }
                is_due
            });
            if is_due {
                tracing::debug!("no picture from what arrives, asking for a fresh one");
                // Not from this pad, where it would be held back as a second one.
                if let Some(sender) = pad.peer() {
                    sender.send_event(gst_video::UpstreamForceKeyUnitEvent::builder().build());
                }
            }
            gst::PadProbeReturn::Ok
        },
    );
}

/// From the header of an RTP packet: the time on its picture, and whether it is the last of it.
fn read_packet(packet: &gst::BufferRef) -> Option<(u32, bool)> {
    let mut head = [0; 8];
    packet.copy_to_slice(0, &mut head).ok()?;
    let [_, marker, _, _, stamp @ ..] = head;
    Some((u32::from_be_bytes(stamp), marker & 0x80 != 0))
}

fn show_video(
    pipeline: &gst::Pipeline,
    pad: &gst::Pad,
    decoder: &Decoder,
    output: &dyn VideoOutput,
    way: &Arc<AtomicU64>,
    report: &Reporter,
) -> anyhow::Result<()> {
    let depay = make(decoder.codec.depayloader())?;
    set(&depay, "request-keyframe", true);
    set(&depay, "wait-for-keyframe", true);
    let decode = make(decoder.element)?;
    set(&decode, "automatic-request-sync-points", true);
    // It would also call damaged what comes out until then, and in that it counts the whole
    // picture that it has asked for. Only the next one was seen, which can take seconds.
    if decode.has_property("automatic-request-sync-point-flags") {
        decode.set_property_from_str("automatic-request-sync-point-flags", "discard-input");
    }
    set(&decode, "discard-corrupted-frames", true);

    // The newest picture is the only one worth showing.
    let queue = gst::ElementFactory::make("queue")
        .property("max-size-buffers", 1u32)
        .property("max-size-bytes", 0u32)
        .property("max-size-time", 0u64)
        .property_from_str("leaky", "downstream")
        .build()?;
    let sink = output.sink()?;
    show_at_once(&sink);

    if let Some(pad) = sink.static_pad("sink") {
        let report = report.clone();
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            report.send(MediaEvent::FirstFrame);
            report.send(MediaEvent::State(PlayState::Playing));
            gst::PadProbeReturn::Remove
        });
    }

    if let (Some(packets), Some(pictures)) = (depay.static_pad("sink"), decode.static_pad("src")) {
        keep_fed(&packets, &pictures, way);
    }

    let mut chain = vec![depay];
    if let Some(parser) = decoder.codec.parser() {
        chain.push(make(parser)?);
    }
    chain.extend([decode, queue, sink]);
    attach(pipeline, pad, &chain)
}

/// Has a sink show each picture when it comes, whatever the time on it.
pub(super) fn show_at_once(sink: &gst::Element) {
    let mut elements = vec![sink.clone()];
    // Some outputs are a bin around the element that shows the picture.
    if let Some(bin) = sink.downcast_ref::<gst::Bin>() {
        elements.extend(bin.iterate_recurse().into_iter().flatten());
    }
    for element in &elements {
        set(element, "sync", false);
        set(element, "async", false);
    }
}

fn set(element: &gst::Element, name: &str, value: bool) {
    if element.has_property(name) {
        element.set_property(name, value);
    }
}

fn play_audio(
    pipeline: &gst::Pipeline,
    pad: &gst::Pad,
    volume: &Mutex<(Volume, Option<gst::Element>)>,
) -> anyhow::Result<()> {
    let decode = gst::ElementFactory::make("opusdec")
        .property("plc", true)
        .property("use-inband-fec", true)
        .build()?;
    let level = make("volume")?;
    let sink = audio_sink()?;
    if let Some(sink) = sink.dynamic_cast_ref::<gst::ChildProxy>() {
        // The usual 200 ms of sound in the pipe would put it behind the picture.
        sink.connect_child_added(|_, child, _| {
            if child.has_property("buffer-time") {
                child.set_property("buffer-time", 40_000i64);
                child.set_property("latency-time", 10_000i64);
            }
        });
    }
    {
        let mut state = volume
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_volume(&level, state.0);
        state.1 = Some(level.clone());
    }
    attach(
        pipeline,
        pad,
        &[
            make("rtpopusdepay")?,
            decode,
            make("audioconvert")?,
            make("audioresample")?,
            level,
            sink,
        ],
    )
}

fn apply_volume(element: &gst::Element, volume: Volume) {
    element.set_property("volume", volume.amplitude());
    element.set_property("mute", volume.muted);
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHROME: &str = include_str!("../tests/fixtures/chrome-offer.sdp");

    fn decoder(codec: VideoCodec) -> Decoder {
        Decoder {
            codec,
            element: "fakesink",
            hardware: false,
            width: 1920,
            height: 1080,
            fps: 60,
        }
    }

    const fn at(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    /// One picture a frame of the video, each in one packet, and when it asks.
    fn small_pictures(hunger: &mut Hunger, times: impl Iterator<Item = u64>) -> Vec<u64> {
        times
            .filter(|&now| hunger.packet(at(now), now as u32, true))
            .collect()
    }

    #[test]
    fn asks_again_for_as_long_as_no_picture_comes() {
        let mut hunger = Hunger::default();
        // Thirty pictures a second and nothing comes of them. Each time it waits for longer.
        let asked = small_pictures(&mut hunger, (0..20_000).step_by(100));
        assert_eq!(asked, [500, 1000, 2000, 4000, 8000, 12_000, 16_000]);

        // A picture, and it is well again.
        hunger.picture();
        assert!((20_000..30_000).step_by(33).all(|now| {
            let ask = hunger.packet(at(now), now as u32, true);
            hunger.picture();
            !ask
        }));

        // Nothing arrives while nothing moves on the screen. The first packet after that is no reason to ask.
        let asked = small_pictures(&mut hunger, [60_000, 60_400, 60_500].into_iter());
        assert_eq!(asked, [60_500]);
    }

    /// A picture in many packets. Nobody may ask for another before it is all there. Gives
    /// whether it is time to ask when it is.
    fn large_picture(hunger: &mut Hunger, from: u64, to: u64) -> bool {
        assert!(!hunger.packet(at(from), from as u32, false));
        for now in (from + 10..to).step_by(10) {
            assert!(!hunger.packet(at(now), from as u32, false), "{now}");
            assert!(hunger.asked.is_none() || !hunger.ask(at(now)), "{now}");
        }
        hunger.packet(at(to), from as u32, true)
    }

    #[test]
    fn a_picture_that_takes_seconds_to_arrive_is_waited_for() {
        let mut hunger = Hunger::default();
        assert!(!large_picture(&mut hunger, 0, 1500));
        hunger.picture();

        // Something is lost, which the depayloader notices at once.
        assert!(hunger.ask(at(2000)));
        assert!(small_pictures(&mut hunger, (2000..2400).step_by(100)).is_empty());
        assert!(!large_picture(&mut hunger, 2400, 3900));
        hunger.picture();
        assert!(small_pictures(&mut hunger, 3950..3951).is_empty());
        hunger.picture();

        // This time the answer is damaged as well, and nothing comes of it.
        assert!(hunger.ask(at(5000)));
        assert!(!large_picture(&mut hunger, 5100, 6600));
        let asked = small_pictures(&mut hunger, (6700..7300).step_by(100));
        assert_eq!(asked, [7100]);
    }

    #[test]
    fn nobody_asks_while_the_answer_is_being_decoded() {
        let mut hunger = Hunger::default();
        assert!(hunger.ask(at(0)));
        assert!(!large_picture(&mut hunger, 100, 1500));
        assert!(!hunger.ask(at(1510)));
        assert!(!hunger.ask(at(1900)));
        // Nothing has come of it after all.
        assert!(hunger.ask(at(2000)));
    }

    #[test]
    fn asks_again_when_every_picture_takes_a_while() {
        let mut hunger = Hunger::default();
        assert!(hunger.ask(at(0)));
        // A slow link, and a request that got lost: each picture needs the one before.
        let begins = (100..20_000).step_by(200);
        let asked: Vec<u64> = begins
            .filter(|&now| large_picture(&mut hunger, now, now + 180))
            .collect();
        assert_eq!(asked, [700, 1700, 3700, 7700, 11_700, 15_700, 19_700]);
    }

    #[test]
    fn does_not_ask_when_the_answer_begins_to_arrive() {
        let mut hunger = Hunger::default();
        assert!(hunger.ask(at(0)));
        assert!(small_pictures(&mut hunger, (0..500).step_by(100)).is_empty());
        assert!(!large_picture(&mut hunger, 600, 1900));
        // On its way it waited for one packet, and the rest comes all at once.
        hunger = Hunger::default();
        assert!(hunger.ask(at(0)));
        assert!(small_pictures(&mut hunger, (0..500).step_by(100)).is_empty());
        for _ in 0..50 {
            assert!(!hunger.packet(at(600), 600, false));
        }
        assert!(!hunger.packet(at(600), 600, true));
        assert!(!hunger.ask(at(1050)));
        // Nothing has come of it after all.
        assert!(hunger.ask(at(1100)));
    }

    #[test]
    fn waits_for_longer_where_an_answer_takes_longer() {
        let mut hunger = Hunger {
            way: at(900),
            ..Default::default()
        };
        assert!(hunger.ask(at(0)));
        let asked = small_pictures(&mut hunger, (0..5000).step_by(100));
        assert_eq!(asked, [1400, 3300]);
    }

    #[test]
    fn the_request_goes_back_to_where_the_packets_come_from() {
        crate::init().unwrap();
        // The valve stands for a decoder that waits for a picture it can begin with. The packets
        // are of sound, but have a time on them like those of a picture.
        let pipeline = gst::parse::launch(
            "audiotestsrc is-live=true samplesperbuffer=1470 ! audio/x-raw,rate=44100,channels=1 \
             ! rtpL16pay name=network max-ptime=40000000 ! valve name=decoder drop=true ! fakesink sync=false async=false",
        )
        .unwrap()
        .downcast::<gst::Pipeline>()
        .unwrap();
        let (network, decoder) = (
            pipeline.by_name("network").unwrap(),
            pipeline.by_name("decoder").unwrap(),
        );
        keep_fed(
            &decoder.static_pad("sink").unwrap(),
            &decoder.static_pad("src").unwrap(),
            &Arc::default(),
        );
        let asked = Arc::new(AtomicU64::new(0));
        let count = asked.clone();
        network.static_pad("src").unwrap().add_probe(
            gst::PadProbeType::EVENT_UPSTREAM,
            move |_, info| {
                if let Some(gst::PadProbeData::Event(event)) = &info.data
                    && gst_video::ForceKeyUnitEvent::is(event)
                {
                    count.fetch_add(1, Ordering::Relaxed);
                }
                gst::PadProbeReturn::Ok
            },
        );
        pipeline.set_state(gst::State::Playing).unwrap();
        std::thread::sleep(Duration::from_millis(1700));
        assert_eq!(asked.load(Ordering::Relaxed), 2, "requests in 1.7 s");
        // What the decoder asks for itself does not get past it so soon after that.
        let packets = decoder.static_pad("sink").unwrap();
        packets.push_event(gst_video::UpstreamForceKeyUnitEvent::builder().build());
        assert_eq!(asked.load(Ordering::Relaxed), 2);

        decoder.set_property("drop", false);
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(asked.load(Ordering::Relaxed), 2);
        // All is well, so whoever notices a loss may ask at once.
        packets.push_event(gst_video::UpstreamForceKeyUnitEvent::builder().build());
        assert_eq!(asked.load(Ordering::Relaxed), 3);
        pipeline.set_state(gst::State::Null).unwrap();
    }

    #[test]
    fn the_first_whole_picture_after_a_loss_is_shown() {
        struct Nowhere;
        impl VideoOutput for Nowhere {
            fn sink(&self) -> anyhow::Result<gst::Element> {
                make("fakesink")
            }
        }
        crate::init().unwrap();
        let pipeline = gst::parse::launch(
            "videotestsrc num-buffers=30 is-live=true ! video/x-raw,width=160,height=120,framerate=30/1 \
             ! vp8enc name=encoder deadline=1 keyframe-max-dist=1000 ! rtpvp8pay name=network",
        )
        .unwrap()
        .downcast::<gst::Pipeline>()
        .unwrap();
        let out = |name: &str| pipeline.by_name(name).unwrap().static_pad("src").unwrap();
        let network = out("network");
        let (sender, _inbox) = tokio::sync::mpsc::unbounded_channel();
        let decoder = Decoder {
            element: "vp8dec",
            ..decoder(VideoCodec::Vp8)
        };
        let report = Reporter { run: 1, sender };
        show_video(
            &pipeline,
            &network,
            &decoder,
            &Nowhere,
            &Arc::default(),
            &report,
        )
        .unwrap();

        // The tenth picture is lost. Each is a list of packets here.
        let number = AtomicU64::new(0);
        network.add_probe(gst::PadProbeType::BUFFER_LIST, move |pad, info| {
            let Some(gst::PadProbeData::BufferList(packets)) = &info.data else {
                return gst::PadProbeReturn::Ok;
            };
            if number.fetch_add(1, Ordering::Relaxed) != 9 {
                return gst::PadProbeReturn::Ok;
            }
            let time = packets.get(0).and_then(|packet| packet.pts());
            let gap = gst::Structure::builder("GstRTPPacketLost")
                .field("seqnum", 10u32)
                .field("timestamp", time.unwrap().nseconds())
                .field("duration", 0u64)
                .field("retry", 1u32)
                .build();
            pad.push_event(gst::event::CustomDownstream::new(gap));
            gst::PadProbeReturn::Drop
        });
        let times = |pad: &gst::Pad, only_whole: bool| {
            let times = Arc::new(Mutex::new(Vec::new()));
            let seen = times.clone();
            pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                if let Some(gst::PadProbeData::Buffer(picture)) = &info.data
                    && !(only_whole && picture.flags().contains(gst::BufferFlags::DELTA_UNIT))
                {
                    seen.lock().unwrap().push(picture.pts());
                }
                gst::PadProbeReturn::Ok
            });
            times
        };
        let whole = times(&out("encoder"), true);
        let decode = pipeline
            .iterate_elements()
            .find(|element| element.factory().is_some_and(|f| f.name() == "vp8dec"))
            .unwrap();
        let shown = times(&decode.static_pad("src").unwrap(), false);
        pipeline.set_state(gst::State::Playing).unwrap();
        std::thread::sleep(at(1500));
        pipeline.set_state(gst::State::Null).unwrap();
        let (whole, shown) = (whole.lock().unwrap(), shown.lock().unwrap());
        assert_eq!(whole.len(), 2, "the display did not ask, or more than once");
        assert_eq!(shown[9], whole[1]);
    }

    #[test]
    fn picks_constrained_baseline_with_congestion_control() {
        crate::init().unwrap();
        let offer = gst_sdp::SDPMessage::parse_buffer(CHROME.as_bytes()).unwrap();
        let lines = choose_formats(&offer, &Decoders(vec![decoder(VideoCodec::H264)])).unwrap();
        let video = lines.iter().find(|line| line.codec.is_some()).unwrap();
        assert_eq!(video.codec, Some(VideoCodec::H264));
        let expected = format!(
            "a=fmtp:{} level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
            video.payload
        );
        assert!(
            CHROME.contains(&expected),
            "chose payload {}",
            video.payload
        );
        for line in &lines {
            assert!(
                line.caps.to_string().contains("transport-wide-cc"),
                "{}",
                line.caps
            );
        }
    }

    struct Nowhere;

    impl VideoOutput for Nowhere {
        fn sink(&self) -> anyhow::Result<gst::Element> {
            make("fakesink")
        }
    }

    /// The engine knows by the number of the session that the player has thrown the last
    /// connection away.
    #[test]
    fn every_connection_has_a_session_of_its_own() {
        crate::init().unwrap();
        let (events, mut inbox) = tokio::sync::mpsc::unbounded_channel();
        let volume = Volume {
            level: 50,
            muted: false,
        };
        let decoders = Decoders(vec![decoder(VideoCodec::H264)]);
        let player = crate::Player::new(Arc::new(Nowhere), decoders, volume, events);
        let session = |sdp: &str| {
            let origin = sdp.lines().find_map(|line| line.strip_prefix("o="));
            origin.unwrap().split(' ').nth(1).unwrap().to_owned()
        };
        let mut seen = vec![session(CHROME)];
        for generation in [1, 2] {
            player.offer(generation, CHROME, Vec::new());
            let sdp = loop {
                match inbox.blocking_recv().unwrap().event {
                    MediaEvent::Answer { sdp, .. } => break sdp,
                    MediaEvent::Failed(failure) => panic!("{failure:?}"),
                    _ => {}
                }
            };
            let own = session(&sdp);
            assert!(!seen.contains(&own), "{own} is there already");
            seen.push(own);
        }
    }

    #[test]
    fn refuses_an_offer_without_a_codec_in_common() {
        crate::init().unwrap();
        let offer = gst_sdp::SDPMessage::parse_buffer(CHROME.as_bytes()).unwrap();
        assert!(choose_formats(&offer, &Decoders(vec![decoder(VideoCodec::H265)])).is_err());
    }

    #[test]
    fn raises_the_level_whether_or_not_there_is_an_fmtp_line() {
        let with = raise_h264_level(
            "v=0\r\na=rtpmap:102 H264/90000\r\na=fmtp:102 packetization-mode=1;profile-level-id=42e01f\r\n",
            102,
        );
        assert!(
            with.contains("a=fmtp:102 packetization-mode=1;profile-level-id=42e02a\r\n"),
            "{with}"
        );
        let without = raise_h264_level("v=0\r\na=rtpmap:102 H264/90000\r\n", 102);
        assert!(without.contains(
            "a=fmtp:102 packetization-mode=1;level-asymmetry-allowed=1;profile-level-id=42e02a"
        ));
    }
}
