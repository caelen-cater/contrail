//! Mirroring, and the data channel of a file cast: webrtcbin as the side that answers.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow, bail};
use gst::glib;
use gst::prelude::*;
use gst_webrtc::{
    WebRTCDataChannel, WebRTCRTPTransceiver, WebRTCRTPTransceiverDirection, WebRTCSDPType,
    WebRTCSessionDescription,
};

use super::channel_file::ChannelFiles;
use super::playback::audio_sink;
use super::resolve::resolve_candidate;
use super::{
    Decoder, Decoders, FailureKind, MediaEvent, PlayState, Reporter, VideoCodec, VideoOutput,
    Volume,
};

const FILE_CHANNEL: &str = "contrail.file.1";
const CONGESTION_CONTROL: &str =
    "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";

/// How long to wait for a packet that is late. In-order packets go straight
/// through, so this costs nothing on a good network.
const JITTER_BUFFER: u32 = 40;

/// webrtcbin does not notice that the other side is gone. A live peer sends
/// something at least every second, so silence says it instead.
const SILENCE: Duration = Duration::from_secs(4);
/// How long video may arrive without a picture coming out before a fresh one is asked
/// for, and asked for again. Browsers ignore a request that comes less than 300 ms
/// after the last picture of that kind.
const STARVED: Duration = Duration::from_millis(500);

/// Constrained baseline, level 4.2: enough for 1080p60. webrtcbin leaves the
/// level out, and browsers then assume 3.1, which stops at 720p30.
const H264_PROFILE_LEVEL: &str = "42e02a";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IceServer {
    pub urls: Vec<String>,
    pub username: Option<String>,
    pub credential: Option<String>,
}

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
    files: Arc<ChannelFiles>,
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
        output: Arc<dyn VideoOutput>,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let offer =
            gst_sdp::SDPMessage::parse_buffer(offer.as_bytes()).context("the offer is not SDP")?;
        let lines = choose_formats(&offer, &options.decoders)?;

        let pipeline = gst::Pipeline::new();
        let webrtc = gst::ElementFactory::make("webrtcbin")
            .property_from_str("bundle-policy", "max-bundle")
            .property("latency", JITTER_BUFFER)
            .build()?;
        for uri in options.ice_servers.iter().flat_map(ice_uris) {
            if uri.starts_with("stun") {
                webrtc.set_property("stun-server", &uri);
            } else if !webrtc.emit_by_name::<bool>("add-turn-server", &[&uri]) {
                tracing::warn!("a TURN server address was refused");
            }
        }
        pipeline.add(&webrtc)?;

        let mirror = Self {
            generation: options.generation,
            pipeline,
            webrtc,
            files: Arc::new(ChannelFiles::start()?),
            volume: Arc::new(Mutex::new((options.volume, None))),
            stopped: Arc::new(AtomicBool::new(false)),
        };
        mirror.connect_signals(&report);
        mirror.watch_silence(&report);
        mirror.connect_media(options.decoders, output, &report);
        mirror.watch_bus(&report);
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
                        let sdp = answer.sdp().to_string();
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

    fn connect_signals(&self, report: &Reporter) {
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
        self.webrtc
            .connect_notify(Some("connection-state"), move |webrtc, _| {
                use gst_webrtc::WebRTCPeerConnectionState as State;
                match webrtc.property::<State>("connection-state") {
                    State::Connected => out.send(MediaEvent::Connected(true)),
                    State::Disconnected => out.send(MediaEvent::Connected(false)),
                    State::Failed => {
                        out.fail(FailureKind::Connection, "no path between the devices")
                    }
                    _ => {}
                }
            });

        let files = self.files.clone();
        self.webrtc
            .connect("on-data-channel", false, move |values| {
                let channel = values.get(1)?.get::<WebRTCDataChannel>().ok()?;
                if channel.property::<Option<String>>("label").as_deref() == Some(FILE_CHANNEL) {
                    connect_file_channel(&channel, &files);
                }
                None
            });
    }

    fn watch_silence(&self, report: &Reporter) {
        let started = Instant::now();
        let last = Arc::new(AtomicU64::new(0));
        let heard = last.clone();
        self.pipeline
            .connect_deep_element_added(move |_, _, element| {
                if element
                    .factory()
                    .is_none_or(|factory| factory.name() != "nicesrc")
                {
                    return;
                }
                let Some(pad) = element.static_pad("src") else {
                    return;
                };
                let heard = heard.clone();
                pad.add_probe(
                    gst::PadProbeType::BUFFER | gst::PadProbeType::BUFFER_LIST,
                    move |_, _| {
                        heard.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
                        gst::PadProbeReturn::Ok
                    },
                );
            });

        let (stopped, report) = (self.stopped.clone(), report.clone());
        let watch = move || {
            let mut silent = false;
            while !stopped.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(500));
                let heard = last.load(Ordering::Relaxed);
                if heard == 0 {
                    continue;
                }
                let quiet = started
                    .elapsed()
                    .saturating_sub(Duration::from_millis(heard))
                    > SILENCE;
                if quiet != silent {
                    silent = quiet;
                    report.send(MediaEvent::Connected(!quiet));
                }
            }
        };
        let _ = std::thread::Builder::new()
            .name("mirror-watch".into())
            .spawn(watch);
    }

    fn connect_media(&self, decoders: Decoders, output: Arc<dyn VideoOutput>, report: &Reporter) {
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
                    Some(decoder) => show_video(&pipeline, pad, decoder, output.as_ref(), &report),
                    None => Err(anyhow!("no decoder for {name}")),
                }
            };
            if let Err(error) = result {
                report.fail(FailureKind::Format, error.to_string());
            }
        });
    }

    fn watch_bus(&self, report: &Reporter) {
        let Some(bus) = self.pipeline.bus() else {
            return;
        };
        let report = report.clone();
        bus.set_sync_handler(move |_, message| {
            if let gst::MessageView::Error(error) = message.view() {
                let source = message.src().map(|s| s.name().to_string()).unwrap_or_default();
                tracing::warn!(%source, error = %error.error(), debug = ?error.debug(), "mirroring failed");
                report.fail(FailureKind::Connection, error.error().message());
            }
            gst::BusSyncReply::Drop
        });
    }

    pub(super) fn remote_candidate(&self, generation: u64, candidate: &str, mline: u32) {
        if generation != self.generation || candidate.is_empty() {
            return;
        }
        if !candidate.contains(".local ") {
            self.webrtc
                .emit_by_name::<()>("add-ice-candidate", &[&mline, &candidate]);
            return;
        }
        // Looking a name up can take seconds, and the caller has other things to do.
        let (webrtc, candidate, stopped) = (
            self.webrtc.downgrade(),
            candidate.to_owned(),
            self.stopped.clone(),
        );
        let look_up = move || {
            if let Some(candidate) = resolve_candidate(&candidate)
                && !stopped.load(Ordering::Relaxed)
                && let Some(webrtc) = webrtc.upgrade()
            {
                webrtc.emit_by_name::<()>("add-ice-candidate", &[&mline, &candidate]);
            }
        };
        let _ = std::thread::Builder::new()
            .name("candidate".into())
            .spawn(look_up);
    }

    /// The address that the player reads a file of the sender from.
    pub(super) fn serve_file(&self, id: u64, name: &str, size: u64, mime: Option<&str>) -> String {
        self.files.serve(id, name, size, mime)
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
        self.files.closed();
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

fn check(
    reply: Result<Option<&gst::StructureRef>, gst::PromiseError>,
) -> anyhow::Result<Option<&gst::StructureRef>> {
    let reply = reply.map_err(|error| anyhow!("{error:?}"))?;
    if let Some(error) = reply.and_then(|reply| reply.get::<glib::Error>("error").ok()) {
        bail!("{error}");
    }
    Ok(reply)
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

fn raise_h264_level(sdp: &str, payload: i32) -> String {
    let prefix = format!("a=fmtp:{payload} ");
    let mut found = false;
    let mut lines: Vec<String> = Vec::new();
    for line in sdp.lines() {
        if line.starts_with(&prefix) {
            found = true;
            let kept = line
                .split(';')
                .filter(|part| !part.contains("profile-level-id"))
                .collect::<Vec<_>>()
                .join(";");
            lines.push(format!("{kept};profile-level-id={H264_PROFILE_LEVEL}"));
        } else {
            lines.push(line.to_owned());
        }
    }
    if !found
        && let Some(at) = lines
            .iter()
            .position(|line| line.starts_with(&format!("a=rtpmap:{payload} ")))
    {
        lines.insert(at + 1, format!("{prefix}packetization-mode=1;level-asymmetry-allowed=1;profile-level-id={H264_PROFILE_LEVEL}"));
    }
    lines.join("\r\n") + "\r\n"
}

/// Addresses in the form webrtcbin wants, with user and password percent-encoded:
/// TURN user names contain colons.
fn ice_uris(server: &IceServer) -> Vec<String> {
    let encode = |text: &Option<String>| {
        text.as_deref()
            .unwrap_or_default()
            .bytes()
            .fold(String::new(), |mut out, byte| {
                if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
                    out.push(byte as char);
                } else {
                    out += &format!("%{byte:02X}");
                }
                out
            })
    };
    let uris = server.urls.iter().filter_map(|url| {
        let (scheme, rest) = url.split_once(':')?;
        match scheme {
            "stun" => Some(format!("stun://{}", rest.split('?').next()?)),
            "turn" | "turns" => {
                let (host, query) = rest.split_once('?').unwrap_or((rest, ""));
                let transport = query
                    .split('&')
                    .find(|part| part.starts_with("transport="))
                    .map(|t| format!("?{t}"))
                    .unwrap_or_default();
                Some(format!(
                    "{scheme}://{}:{}@{host}{transport}",
                    encode(&server.username),
                    encode(&server.credential)
                ))
            }
            _ => None,
        }
    });
    uris.collect()
}

fn connect_file_channel(channel: &WebRTCDataChannel, files: &Arc<ChannelFiles>) {
    let incoming = Arc::downgrade(files);
    channel.connect("on-message-data", false, move |values| {
        let bytes = values.get(1)?.get::<Option<glib::Bytes>>().ok()??;
        incoming.upgrade()?.message(&bytes);
        None
    });
    let closing = Arc::downgrade(files);
    channel.connect("on-close", false, move |_| {
        closing.upgrade()?.closed();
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

/// Knows when to ask the sender for a picture that stands on its own.
///
/// The depayloader and the decoder ask too, but once for every loss, and then throw
/// everything away until such a picture comes. When two packets are lost shortly after
/// each other the second request reaches the browser too soon and is ignored, and the
/// display would keep the picture it has for as long as nothing else is lost.
#[derive(Default)]
struct Hunger {
    /// When the first packet came that no picture has followed yet.
    since: Option<Duration>,
    asked: Option<Duration>,
}

impl Hunger {
    /// A packet has come in. True when it is time to ask.
    fn packet(&mut self, now: Duration) -> bool {
        let since = *self.since.get_or_insert(now);
        let from = self.asked.map_or(since, |asked| asked.max(since));
        let ask = now.saturating_sub(from) >= STARVED;
        if ask {
            self.asked = Some(now);
        }
        ask
    }

    fn picture(&mut self) {
        *self = Self::default();
    }
}

/// Asks for a fresh picture for as long as packets go into `packets` and nothing comes
/// out of `pictures`. It goes by the packets, so a screen on which nothing moves, and
/// for which nothing is sent, asks for nothing.
fn keep_fed(packets: &gst::Pad, pictures: &gst::Pad) {
    let hunger = Arc::new(Mutex::new(Hunger::default()));
    let fed = hunger.clone();
    pictures.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
        if let Ok(mut hunger) = fed.lock() {
            hunger.picture();
        }
        gst::PadProbeReturn::Ok
    });
    let started = Instant::now();
    packets.add_probe(
        gst::PadProbeType::BUFFER | gst::PadProbeType::BUFFER_LIST,
        move |pad, _| {
            let ask = hunger
                .lock()
                .is_ok_and(|mut hunger| hunger.packet(started.elapsed()));
            if ask {
                tracing::debug!("no picture from what arrives, asking for a fresh one");
                pad.push_event(gst_video::UpstreamForceKeyUnitEvent::builder().build());
            }
            gst::PadProbeReturn::Ok
        },
    );
}

fn show_video(
    pipeline: &gst::Pipeline,
    pad: &gst::Pad,
    decoder: &Decoder,
    output: &dyn VideoOutput,
    report: &Reporter,
) -> anyhow::Result<()> {
    let set = |element: &gst::Element, name: &str, value: bool| {
        if element.has_property(name) {
            element.set_property(name, value);
        }
    };
    let depay = make(decoder.codec.depayloader())?;
    set(&depay, "request-keyframe", true);
    set(&depay, "wait-for-keyframe", true);
    let decode = make(decoder.element)?;
    set(&decode, "automatic-request-sync-points", true);
    set(&decode, "discard-corrupted-frames", true);

    // The newest picture is the only one worth showing.
    let queue = gst::ElementFactory::make("queue")
        .property("max-size-buffers", 1u32)
        .property("max-size-bytes", 0u32)
        .property("max-size-time", 0u64)
        .property_from_str("leaky", "downstream")
        .build()?;
    let sink = output.sink()?;
    set(&sink, "sync", false);
    set(&sink, "async", false);
    // Some outputs are a bin around the element that shows the picture.
    if let Some(bin) = sink.downcast_ref::<gst::Bin>() {
        for inside in bin.iterate_recurse().into_iter().flatten() {
            set(&inside, "sync", false);
            set(&inside, "async", false);
        }
    }

    if let Some(pad) = sink.static_pad("sink") {
        let report = report.clone();
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            report.send(MediaEvent::FirstFrame);
            report.send(MediaEvent::State(PlayState::Playing));
            gst::PadProbeReturn::Remove
        });
    }

    if let (Some(packets), Some(pictures)) = (depay.static_pad("sink"), decode.static_pad("src")) {
        keep_fed(&packets, &pictures);
    }

    let mut chain = vec![depay];
    if let Some(parser) = decoder.codec.parser() {
        chain.push(make(parser)?);
    }
    chain.extend([decode, queue, sink]);
    attach(pipeline, pad, &chain)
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

    const CHROME: &str = include_str!("../../tests/fixtures/chrome-offer.sdp");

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

    #[test]
    fn asks_again_for_as_long_as_no_picture_comes() {
        let at = Duration::from_millis;
        let mut hunger = Hunger::default();
        // Thirty packets a second and none of them makes a picture: asked every half second.
        let asked: Vec<u64> = (0..60)
            .map(|n| n * 33)
            .filter(|&now| hunger.packet(at(now)))
            .collect();
        assert_eq!(asked, [528, 1056, 1584]);

        // A picture, and it is well again.
        hunger.picture();
        assert!((2000..12_000).step_by(33).all(|now| {
            let ask = hunger.packet(at(now));
            hunger.picture();
            !ask
        }));

        // Nothing arrives while nothing moves on the screen. The first packet after that is no reason to ask.
        assert!(!hunger.packet(at(60_000)));
        assert!(!hunger.packet(at(60_400)));
        assert!(hunger.packet(at(60_500)));
    }

    #[test]
    fn the_request_goes_back_to_where_the_packets_come_from() {
        gst::init().unwrap();
        // The valve stands for a decoder that waits for a picture it can begin with.
        let pipeline = gst::parse::launch(
            "fakesrc name=network is-live=true do-timestamp=true sizetype=fixed sizemax=100 datarate=5000 \
             ! valve name=decoder drop=true ! fakesink sync=false async=false",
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
        std::thread::sleep(Duration::from_millis(1800));
        let starved = asked.load(Ordering::Relaxed);
        assert!((2..=3).contains(&starved), "{starved} requests in 1.8 s");

        decoder.set_property("drop", false);
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(asked.load(Ordering::Relaxed), starved);
        pipeline.set_state(gst::State::Null).unwrap();
    }

    #[test]
    fn picks_constrained_baseline_with_congestion_control() {
        gst::init().unwrap();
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

    #[test]
    fn refuses_an_offer_without_a_codec_in_common() {
        gst::init().unwrap();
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

    #[test]
    fn writes_turn_addresses_the_way_webrtcbin_reads_them() {
        let server = IceServer {
            urls: vec![
                "turn:turn.example.org:3478?transport=udp".into(),
                "stun:stun.example.org:3478".into(),
            ],
            username: Some("1735000000:abc".into()),
            credential: Some("a/b=".into()),
        };
        assert_eq!(
            ice_uris(&server),
            [
                "turn://1735000000%3Aabc:a%2Fb%3D@turn.example.org:3478?transport=udp",
                "stun://stun.example.org:3478"
            ]
        );
    }
}
