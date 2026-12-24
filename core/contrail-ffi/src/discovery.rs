//! Finding receivers on the local network, and being found. The platform has the
//! sockets: `NWBrowser` and `NWListener`, or `NsdManager`.

use std::collections::HashMap;

use contrail_core::discovery;

use crate::{message::CastMode, number::signed};

/// The Bonjour service type of receivers: `_contrail._tcp`.
#[uniffi::export]
pub fn service_type() -> String {
    discovery::SERVICE.trim_end_matches(".local.").to_owned()
}

/// The port a receiver listens on, unless something else has it.
#[uniffi::export]
pub fn default_port() -> i32 {
    discovery::DEFAULT_PORT.into()
}

/// What a receiver advertises on the local network.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Advertisement {
    /// The name of the service instance.
    pub instance: String,
    /// The TXT record.
    pub txt: HashMap<String, String>,
}

impl From<discovery::Advertisement> for Advertisement {
    fn from(advertisement: discovery::Advertisement) -> Self {
        Self {
            instance: advertisement.instance().to_owned(),
            txt: advertisement.txt().into_iter().collect(),
        }
    }
}

/// A receiver on the local network. Nothing in it is proven: connecting shows who is
/// really there.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct DiscoveredReceiver {
    /// Its device ID.
    pub receiver: String,
    /// Its name, fit to show.
    pub name: String,
    /// The fingerprint of its key.
    pub fingerprint: Option<String>,
    /// The protocol versions it speaks.
    pub protocols: Vec<i64>,
    /// Whether this library can talk to it. If not, one of the two needs an update.
    pub compatible: bool,
    /// The kinds of cast it takes.
    pub modes: Vec<CastMode>,
    /// Its relay.
    pub relay: Option<String>,
    /// The public half of the code on its screen.
    pub public_half: Option<String>,
    /// Where it listens, as `<address>:<port>`.
    pub addresses: Vec<String>,
}

/// Reads the TXT record of a service that was found. `addresses` are where it listens,
/// as `<address>:<port>`, with an IPv6 address in square brackets. Nothing when the
/// record names no device.
#[uniffi::export]
pub fn read_discovered(
    instance: String,
    txt: HashMap<String, String>,
    addresses: Vec<String>,
) -> Option<DiscoveredReceiver> {
    let txt: Vec<(String, String)> = txt.into_iter().collect();
    let found = discovery::Discovered::from_txt(&instance, &txt, &addresses)?;
    Some(DiscoveredReceiver {
        compatible: found.is_compatible(),
        receiver: found.id.to_string(),
        name: found.name,
        fingerprint: found.fingerprint,
        protocols: found.protocol.into_iter().map(signed).collect(),
        modes: found.modes.into_iter().map(Into::into).collect(),
        relay: found.relay.map(|relay| relay.to_string()),
        public_half: found.public_half,
        addresses: found.direct,
    })
}
