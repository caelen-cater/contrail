//! What both ends of a media connection need to know about webrtcbin. The display
//! answers with it (`mirror.rs`), and the desktop app makes the offer.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail};
use gst::glib;
use gst::prelude::*;

use crate::resolve::resolve_candidate;

/// webrtcbin leaves this header extension out of what it writes unless it is told. Without
/// it the sender hears nothing about the network, and browsers then stay at 300 kbit/s.
pub const CONGESTION_CONTROL: &str =
    "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";

/// Constrained baseline, level 4.2: enough for 1080p60. webrtcbin leaves the
/// level out, and browsers then assume 3.1, which stops at 720p30.
const H264_PROFILE_LEVEL: &str = "42e02a";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IceServer {
    pub urls: Vec<String>,
    pub username: Option<String>,
    pub credential: Option<String>,
}

/// `latency` is how long to wait for a packet that is late, in milliseconds.
pub fn webrtcbin(ice_servers: &[IceServer], latency: u32) -> anyhow::Result<gst::Element> {
    let webrtc = gst::ElementFactory::make("webrtcbin")
        .property_from_str("bundle-policy", "max-bundle")
        .property("latency", latency)
        .build()?;
    for uri in ice_servers.iter().flat_map(ice_uris) {
        if uri.starts_with("stun") {
            webrtc.set_property("stun-server", &uri);
        } else if !webrtc.emit_by_name::<bool>("add-turn-server", &[&uri]) {
            tracing::warn!("a TURN server address was refused");
        }
    }
    Ok(webrtc)
}

/// What a promise came back with.
pub fn check(
    reply: Result<Option<&gst::StructureRef>, gst::PromiseError>,
) -> anyhow::Result<Option<&gst::StructureRef>> {
    let reply = reply.map_err(|error| anyhow!("{error:?}"))?;
    if let Some(error) = reply.and_then(|reply| reply.get::<glib::Error>("error").ok()) {
        bail!("{error}");
    }
    Ok(reply)
}

/// Writes it into what goes to the other side. webrtcbin itself is not told: it would hold
/// the encoder to a level, and some of them take the lowest that they are allowed.
pub fn raise_h264_level(sdp: &str, payload: i32) -> String {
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

/// Gives webrtcbin a candidate of the other side. A name such as `3f0c.local` is looked up
/// first, which can take seconds, and the caller has other things to do.
pub fn add_candidate(
    webrtc: &gst::Element,
    candidate: &str,
    mline: u32,
    stopped: &Arc<AtomicBool>,
) {
    if candidate.is_empty() {
        return;
    }
    if !candidate.contains(".local ") {
        webrtc.emit_by_name::<()>("add-ice-candidate", &[&mline, &candidate]);
        return;
    }
    let (webrtc, candidate, stopped) = (webrtc.downgrade(), candidate.to_owned(), stopped.clone());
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

/// webrtcbin does not notice that the other side is gone, so silence says it instead.
/// `heard` is told `true` when nothing has come for longer than `limit`, and `false` when
/// something comes again. Silence only counts while something is `due`: a peer that shares
/// a screen always sends something now and then, and one that reads a file may have it all.
pub fn watch_silence(
    pipeline: &gst::Pipeline,
    stopped: Arc<AtomicBool>,
    limit: Duration,
    due: impl Fn() -> bool + Send + 'static,
    heard: impl Fn(bool) + Send + 'static,
) {
    let started = Instant::now();
    let last = Arc::new(AtomicU64::new(0));
    let packet = last.clone();
    pipeline.connect_deep_element_added(move |_, _, element| {
        if element
            .factory()
            .is_none_or(|factory| factory.name() != "nicesrc")
        {
            return;
        }
        let Some(pad) = element.static_pad("src") else {
            return;
        };
        let packet = packet.clone();
        pad.add_probe(
            gst::PadProbeType::BUFFER | gst::PadProbeType::BUFFER_LIST,
            move |_, _| {
                packet.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
                gst::PadProbeReturn::Ok
            },
        );
    });

    let watch = move || {
        let mut silent = false;
        while !stopped.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(500));
            let last = last.load(Ordering::Relaxed);
            if last == 0 {
                continue;
            }
            let quiet = started
                .elapsed()
                .saturating_sub(Duration::from_millis(last))
                > limit;
            if quiet != silent && (!quiet || due()) {
                silent = quiet;
                heard(quiet);
            }
        }
    };
    let _ = std::thread::Builder::new()
        .name("mirror-watch".into())
        .spawn(watch);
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

#[cfg(test)]
mod tests {
    use super::*;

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
