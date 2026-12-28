//! webrtcbin as the side that makes the offer.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, anyhow};
use contrail_media::IceServer;
use contrail_media::peer::{self, add_candidate, check, raise_h264_level, watch_silence};
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCSDPType, WebRTCSessionDescription};

use super::encoder::ENCODER;
use super::files::{self, Files};
use super::mirror::{self, Held, MirrorOptions, VIDEO_PAYLOAD};
use super::{Feed, MediaEvent, Reporter};
use crate::failure::{Failure, Reason};

/// The display answers what it gets several times a second, and at least every five
/// seconds when it gets nothing. One that reads a file has nothing to say once it has all
/// of it, see `files::Reads::is_due`.
const SILENCE: Duration = Duration::from_secs(9);
/// It takes us for gone after four seconds without a packet, and with nothing moving on
/// the screen these reports are all there is.
const REPORT_EVERY: Duration = Duration::from_millis(600);

/// Set by a test of the TURN server, which nothing would go through otherwise, to how many
/// seconds its credentials are said to last.
const ONLY_RELAYED: &str = "CONTRAIL_ONLY_RELAYED";

pub(crate) fn only_relayed() -> Option<u64> {
    std::env::var(ONLY_RELAYED).ok()?.parse().ok()
}

/// Nothing came of a connection because its encoder does not work after all. The next one
/// takes another.
#[derive(Debug)]
pub struct EncoderFailed;

impl std::fmt::Display for EncoderFailed {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("the encoder does not work after all")
    }
}

pub struct Peer {
    report: Reporter,
    pipeline: gst::Pipeline,
    webrtc: gst::Element,
    held: Option<Held>,
    stopped: Arc<AtomicBool>,
    /// What the pipeline reads from has to last as long as it does.
    _feed: Option<Feed>,
    _channel: Option<WebRTCDataChannel>,
}

impl Peer {
    /// Shares a screen. The offer comes as an event.
    pub fn mirror(
        ice_servers: &[IceServer],
        feed: Feed,
        options: &MirrorOptions,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let (pipeline, webrtc) = parts(ice_servers)?;
        let stopped = Arc::default();
        let held = mirror::fill(&pipeline, &webrtc, &feed, options, &report, &stopped)?;
        let out = report.clone();
        feed.watch(&stopped, move || out.say(MediaEvent::SourceEnded));
        let peer = Self {
            report: report.clone(),
            pipeline,
            webrtc,
            held: Some(held),
            stopped,
            _feed: Some(feed),
            _channel: None,
        };
        let begun = peer.begin(report, || true);
        if peer
            .held
            .as_ref()
            .is_some_and(|held| held.work.has_failed())
        {
            begun.context(EncoderFailed)?;
        } else {
            begun?;
        }
        Ok(peer)
    }

    /// Lets the display read files.
    pub fn files(
        ice_servers: &[IceServer],
        files: Arc<Files>,
        report: Reporter,
    ) -> anyhow::Result<Self> {
        let (pipeline, webrtc) = parts(ice_servers)?;
        // There are no channels before this.
        pipeline.set_state(gst::State::Ready)?;
        let (channel, reads) = files::channel(&webrtc, files, &report)?;
        let peer = Self {
            report: report.clone(),
            pipeline,
            webrtc,
            held: None,
            stopped: Arc::default(),
            _feed: None,
            _channel: Some(channel),
        };
        peer.begin(report, move || reads.is_due())?;
        Ok(peer)
    }

    fn begin(
        &self,
        report: Reporter,
        due: impl Fn() -> bool + Send + 'static,
    ) -> anyhow::Result<()> {
        self.connect_signals(&report);
        let out = report.clone();
        watch_silence(
            &self.pipeline,
            self.stopped.clone(),
            SILENCE,
            due,
            move |quiet| {
                out.say(MediaEvent::Connected(!quiet));
            },
        );
        self.watch_bus(&report);
        self.pipeline.set_state(gst::State::Playing)?;

        let webrtc = self.webrtc.clone();
        let made = gst::Promise::with_change_func(move |reply| {
            let offer = check(reply).and_then(|reply| {
                let reply = reply.ok_or_else(|| anyhow!("no offer was made"))?;
                Ok(reply.value("offer")?.get::<WebRTCSessionDescription>()?)
            });
            match offer {
                Ok(offer) => {
                    // Before the candidates, which begin with the next line.
                    let sdp = offer.sdp().to_string();
                    report.say(MediaEvent::Offer(raise_h264_level(&sdp, VIDEO_PAYLOAD)));
                    webrtc.emit_by_name::<()>(
                        "set-local-description",
                        &[&offer, &None::<gst::Promise>],
                    );
                }
                Err(error) => report.fail(Failure::new(Reason::Unexpected).because(error)),
            }
        });
        self.webrtc
            .emit_by_name::<()>("create-offer", &[&None::<gst::Structure>, &made]);
        Ok(())
    }

    fn connect_signals(&self, report: &Reporter) {
        let out = report.clone();
        self.webrtc
            .connect("on-ice-candidate", false, move |values| {
                let mline = values.get(1)?.get::<u32>().ok()?;
                let candidate = values.get(2)?.get::<String>().ok()?;
                out.say(MediaEvent::Candidate { candidate, mline });
                None
            });

        let out = report.clone();
        self.webrtc
            .connect_notify(Some("ice-gathering-state"), move |webrtc, _| {
                use gst_webrtc::WebRTCICEGatheringState as State;
                if webrtc.property::<State>("ice-gathering-state") == State::Complete {
                    out.say(MediaEvent::Candidate {
                        candidate: String::new(),
                        mline: 0,
                    });
                }
            });

        let out = report.clone();
        let work = self.held.as_ref().map(|held| held.work.clone());
        self.webrtc
            .connect_notify(Some("connection-state"), move |webrtc, _| {
                use gst_webrtc::WebRTCPeerConnectionState as State;
                let state = webrtc.property::<State>("connection-state");
                if let Some(work) = &work {
                    work.connected(state == State::Connected);
                }
                match state {
                    State::Connected => {
                        report_often(webrtc);
                        out.say(MediaEvent::Connected(true));
                    }
                    State::Disconnected => out.say(MediaEvent::Connected(false)),
                    State::Failed => out.fail(Reason::NoPath),
                    _ => {}
                }
            });
    }

    fn watch_bus(&self, report: &Reporter) {
        let Some(bus) = self.pipeline.bus() else {
            return;
        };
        let report = report.clone();
        let work = self.held.as_ref().map(|held| held.work.clone());
        let pipeline = self.pipeline.downgrade();
        bus.set_sync_handler(move |_, message| {
            match message.view() {
                gst::MessageView::Error(error) => {
                    let source = message.src().map(|s| s.path_string());
                    tracing::warn!(?source, error = %error.error(), debug = ?error.debug(), "sending failed");
                    // Everything before the encoder is the screen, and the only thing
                    // that goes wrong there is that it is not there any more.
                    let is_from = |name| source.as_ref().is_some_and(|path| path.contains(name));
                    if is_from(mirror::SOURCE) {
                        report.say(MediaEvent::SourceEnded);
                    } else if is_from(ENCODER)
                        && let Some(work) = &work
                    {
                        work.failed(&error.error().to_string());
                    } else {
                        report.fail(Failure::new(Reason::Unexpected).because(error.error()));
                    }
                }
                gst::MessageView::Eos(_) => report.say(MediaEvent::SourceEnded),
                // An element has another delay than before. Until the others know of it, the
                // session cannot tell the display which time belongs to what it sends.
                gst::MessageView::Latency(_) => {
                    if let Some(pipeline) = pipeline.upgrade() {
                        pipeline.call_async(|pipeline| {
                            let _ = pipeline.recalculate_latency();
                        });
                    }
                }
                _ => {}
            }
            gst::BusSyncReply::Drop
        });
    }

    /// Whether the sound of this computer goes with the picture. There may be none.
    pub fn has_sound(&self) -> bool {
        self.held.as_ref().is_some_and(Held::has_sound)
    }

    pub fn answer(&self, sdp: &str) -> anyhow::Result<()> {
        let sdp =
            gst_sdp::SDPMessage::parse_buffer(sdp.as_bytes()).context("the answer is not SDP")?;
        let answer = WebRTCSessionDescription::new(WebRTCSDPType::Answer, sdp);
        self.webrtc
            .emit_by_name::<()>("set-remote-description", &[&answer, &None::<gst::Promise>]);
        Ok(())
    }

    pub fn remote_candidate(&self, candidate: &str, mline: u32) {
        add_candidate(&self.webrtc, candidate, mline, &self.stopped);
    }

    /// Finds out which way the packets go. The answer comes as an event.
    pub fn ask_for_path(&self) {
        let report = self.report.clone();
        let told = gst::Promise::with_change_func(move |reply| {
            let relayed = check(reply).ok().flatten().is_some_and(is_relayed);
            report.say(MediaEvent::Relayed(relayed));
        });
        self.webrtc
            .emit_by_name::<()>("get-stats", &[&None::<gst::Pad>, &told]);
    }

    /// The display keeps the last picture, and nobody sees what happens here.
    pub fn hold(&self, held: bool) {
        if let Some(parts) = &self.held {
            parts.set(held);
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        if let Some(bus) = self.pipeline.bus() {
            bus.unset_sync_handler();
        }
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

fn parts(ice_servers: &[IceServer]) -> anyhow::Result<(gst::Pipeline, gst::Element)> {
    let pipeline = gst::Pipeline::new();
    let webrtc = peer::webrtcbin(ice_servers, 0)?;
    if only_relayed().is_some() {
        webrtc.set_property_from_str("ice-transport-policy", "relay");
    }
    pipeline.add(&webrtc)?;
    Ok((pipeline, webrtc))
}

/// The statistics hold the pair of candidates that is in use, and no others.
fn is_relayed(stats: &gst::StructureRef) -> bool {
    stats.iter().any(|(_, value)| {
        value.get::<gst::Structure>().is_ok_and(|entry| {
            entry.get::<gst_webrtc::WebRTCStatsType>("type")
                == Ok(gst_webrtc::WebRTCStatsType::LocalCandidate)
                && entry.get::<&str>("candidate-type") == Ok("relay")
        })
    })
}

/// webrtcbin has no property for this, and its usual five seconds are too long.
fn report_often(webrtc: &gst::Element) {
    let Some(rtpbin) = webrtc
        .downcast_ref::<gst::Bin>()
        .and_then(|bin| bin.by_name("rtpbin"))
    else {
        return;
    };
    let session =
        rtpbin.emit_by_name::<Option<gst::glib::Object>>("get-internal-session", &[&0u32]);
    if let Some(session) = session {
        session.set_property("rtcp-min-interval", REPORT_EVERY.as_nanos() as u64);
    }
}
