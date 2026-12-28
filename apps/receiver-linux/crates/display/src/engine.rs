//! Sets the protocol engine up from the settings and from what this machine can do.

use std::net::IpAddr;

use anyhow::Context;
use contrail_core::address::RelayAddress;
use contrail_core::message::{Caps, DeviceKind, Mode, Profile, VideoCap, Volume};
use contrail_core::receiver::{Approval, AskBy, Policy, Settings};

use crate::config;
use crate::media::Decoders;

/// Elements that have to be there, and the types that then play.
const TYPES: [(&[&str], &[&str]); 10] = [
    (
        &["qtdemux", "avdec_aac"],
        &["video/mp4", "video/quicktime", "audio/mp4", "audio/aac"],
    ),
    (
        &["hlsdemux2"],
        &[
            "application/vnd.apple.mpegurl",
            "application/x-mpegurl",
            "audio/mpegurl",
        ],
    ),
    (&["dashdemux2"], &["application/dash+xml"]),
    (&["tsdemux"], &["video/mp2t"]),
    (
        &["matroskademux"],
        &["video/webm", "video/x-matroska", "audio/webm"],
    ),
    (&["mpegaudioparse"], &["audio/mpeg"]),
    (&["oggdemux"], &["audio/ogg", "video/ogg"]),
    (&["wavparse"], &["audio/wav", "audio/x-wav"]),
    (&["jpegdec"], &["image/jpeg"]),
    (&["pngdec"], &["image/png"]),
];

pub fn policy(policy: &config::Policy) -> Policy {
    Policy {
        approval: match policy.approval {
            config::Approval::Open => Approval::Open,
            config::Approval::Onscreen => Approval::Onscreen,
            config::Approval::Allowlist => Approval::Allowlist,
        },
        rotate_code: policy.rotate_code,
        remember: policy.remember,
        ask_by: match policy.approval_method {
            config::ApprovalMethod::Auto => AskBy::Auto,
            config::ApprovalMethod::Screen => AskBy::Screen,
            config::ApprovalMethod::Number => AskBy::Number,
        },
    }
}

pub fn settings(settings: &config::Settings, addresses: Vec<String>) -> anyhow::Result<Settings> {
    let relay = match settings.relay.trim() {
        "" => None,
        relay => Some(
            RelayAddress::parse(relay)
                .with_context(|| format!("the relay setting {relay:?} is not an address"))?,
        ),
    };
    Ok(Settings {
        relay,
        policy: policy(&settings.policy),
        addresses,
        volume: Volume {
            level: settings.volume,
            muted: false,
        },
        ..Settings::default()
    })
}

pub fn profile(name: &str, decoders: &Decoders, size: (u32, u32)) -> Profile {
    let installed = |name: &&str| gst::ElementFactory::find(name).is_some();
    let video = decoders.0.iter().map(|decoder| VideoCap {
        codec: decoder.codec.name().to_owned(),
        width: decoder.width.into(),
        height: decoder.height.into(),
        fps: decoder.fps.into(),
    });
    let mime = TYPES
        .iter()
        .filter(|(needs, _)| needs.iter().all(installed))
        .flat_map(|(_, types)| *types);
    Profile {
        name: name.to_owned(),
        kind: DeviceKind::Display,
        app: concat!("contrail-receiver/", env!("CARGO_PKG_VERSION")).to_owned(),
        caps: Caps {
            modes: vec![Mode::Url, Mode::Mirror, Mode::File],
            video: video.collect(),
            audio: vec!["opus".to_owned()],
            mime: mime.map(|&mime| mime.to_owned()).collect(),
            screen: Some((size.0.into(), size.1.into())),
            volume: true,
            features: Vec::new(),
        },
    }
}

/// Where apps on the same network find this receiver.
pub fn addresses(port: u16) -> Vec<String> {
    let interfaces = if_addrs::get_if_addrs().unwrap_or_default();
    let usable = interfaces.iter().filter(|interface| {
        let virtual_one = ["docker", "br-", "veth", "virbr"]
            .iter()
            .any(|prefix| interface.name.starts_with(prefix));
        !interface.is_loopback() && !virtual_one
    });
    usable
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(ip) if !ip.is_link_local() => Some(format!("{ip}:{port}")),
            _ => None,
        })
        .collect()
}
