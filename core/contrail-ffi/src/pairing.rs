//! Keys, links, codes and what is stored about a receiver.

use contrail_core::{
    address,
    api::{self, ResolveError},
    identity::Identity,
    pairing::{Pairing, PairingLink, TypedCode},
};

use crate::{
    error::ContrailError,
    message::DeviceKind,
    number::signed,
    wire::{HttpRequest, HttpResponse},
};

/// Makes the keys of this device, on first launch. The bytes hold the private keys:
/// keep them in the keychain, or encrypted with a key from the Android Keystore, and
/// out of every backup and log.
#[uniffi::export]
pub fn new_identity() -> Vec<u8> {
    Identity::generate().to_bytes().to_vec()
}

/// The device ID that belongs to stored keys.
#[uniffi::export]
pub fn device_id(identity: Vec<u8>) -> Result<String, ContrailError> {
    Ok(Identity::from_bytes(&identity)?.id().to_string())
}

/// What a scanned link says. The link itself holds a secret, so do not log it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct LinkInfo {
    /// The device ID of the receiver.
    pub receiver: String,
    /// Its relay. Absent when it has none and is on the local network only.
    pub relay: Option<String>,
    /// Where it listens on the local network, as `<address>:<port>`.
    pub addresses: Vec<String>,
}

/// Reads an `https`, `http` or `contrail` link from a QR code or from another app.
#[uniffi::export]
pub fn read_link(link: String) -> Result<LinkInfo, ContrailError> {
    let link = PairingLink::parse(&link)?;
    Ok(LinkInfo {
        receiver: link.receiver.to_string(),
        relay: link.relay.map(|relay| relay.to_string()),
        addresses: link.direct,
    })
}

/// The same link in the `contrail://` form, which opens an installed app.
#[uniffi::export]
pub fn app_link(link: String) -> Result<String, ContrailError> {
    Ok(PairingLink::parse(&link)?.to_app_url())
}

/// What a person typed, understood.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct CodeInfo {
    /// The half that finds the receiver. Compare it with the `public_half` of the
    /// receivers nearby, and ask a relay with `code_lookup`.
    pub public_half: String,
    /// The whole code as receivers show it: `K7 4M9X`.
    pub display: String,
    /// How many characters it has. A relay may say how long its codes are, and then a
    /// code of that length is complete.
    pub length: i32,
}

/// Reads a typed code. Case, spaces and dashes do not matter. A code that is too
/// short may only be unfinished.
#[uniffi::export]
pub fn read_code(code: String) -> Result<CodeInfo, ContrailError> {
    let code = TypedCode::parse(&code)?;
    let length = code.public_half().len() + code.secret_half().len();
    Ok(CodeInfo {
        public_half: code.public_half().to_owned(),
        display: code.grouped(),
        length: i32::try_from(length).unwrap_or(i32::MAX),
    })
}

/// The address of a relay, in the forms that an app needs.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct RelayAddress {
    /// What to store, and to pass to everything here that takes a relay.
    pub address: String,
    /// What to show: `contrail.sh`.
    pub host: String,
    /// Where its web pages are: `https://contrail.sh`.
    pub origin: String,
    /// Whether it uses `https` and `wss`.
    pub secure: bool,
}

/// Reads the address of a relay, as a person types it: a host, or a full `http://` or
/// `https://` origin.
#[uniffi::export]
pub fn read_relay_address(text: String) -> Result<RelayAddress, ContrailError> {
    let relay = address::RelayAddress::parse(&text)?;
    Ok(RelayAddress {
        address: relay.to_string(),
        host: relay.host_value(),
        origin: relay.origin(),
        secure: relay.is_secure(),
    })
}

/// The request that asks a relay which receiver has a typed code. It holds only the
/// half of the code that a relay may know. Read the answer with `read_code_lookup`.
#[uniffi::export]
pub fn code_lookup(code: String, relay: String) -> Result<HttpRequest, ContrailError> {
    let code = TypedCode::parse(&code)?;
    let relay = address::RelayAddress::parse(&relay)?;
    Ok(api::resolve_code(&relay, code.public_half()).into())
}

/// Why a relay did not say which receiver has a code.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum LookupError {
    /// The relay knows no such code. Say which relay was asked.
    #[error("no receiver has this code")]
    NoSuchCode,
    /// Too many tries.
    #[error("too many tries, wait before the next one")]
    RateLimited {
        /// How long to wait, in seconds.
        retry_after: Option<i64>,
    },
    /// The relay did not answer, or not with sense.
    #[error("the relay did not answer")]
    Failed,
}

/// The device ID of the receiver, from the answer to `code_lookup`. Pass nothing
/// when there was no answer.
#[uniffi::export]
pub fn read_code_lookup(response: Option<HttpResponse>) -> Result<String, LookupError> {
    let response = response.ok_or(LookupError::Failed)?;
    match api::resolved_code(&response.into()) {
        Ok(receiver) => Ok(receiver.to_string()),
        Err(ResolveError::NoSuchCode) => Err(LookupError::NoSuchCode),
        Err(ResolveError::RateLimited { retry_after }) => Err(LookupError::RateLimited {
            retry_after: retry_after.map(signed),
        }),
        Err(ResolveError::Failed) => Err(LookupError::Failed),
    }
}

/// What a relay says about itself.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct RelayInfo {
    /// Name and version of its software.
    pub software: String,
    /// The protocol versions it speaks.
    pub protocols: Vec<i64>,
    /// Its host.
    pub host: String,
    /// `pair-code`, `turn`, `web`, or something from a later version.
    pub features: Vec<String>,
    /// How many characters the longest code here has. An app may connect as soon as
    /// that many are typed. Without it, wait until the person says that the code is
    /// complete, because a wrong guess is not free.
    pub code_length: Option<i32>,
}

/// The request that asks a relay what it is. Read the answer with `read_relay_info`.
#[uniffi::export]
pub fn relay_info_request(relay: String) -> Result<HttpRequest, ContrailError> {
    Ok(api::relay_info(&address::RelayAddress::parse(&relay)?).into())
}

/// Reads the answer to `relay_info_request`. Nothing when this is not a relay.
#[uniffi::export]
pub fn read_relay_info(response: HttpResponse) -> Option<RelayInfo> {
    api::read_relay_info(&response.into()).map(|info| RelayInfo {
        software: info.software,
        protocols: info.protocol.into_iter().map(signed).collect(),
        host: info.host,
        features: info.features,
        code_length: info
            .code_length
            .and_then(|length| i32::try_from(length).ok()),
    })
}

/// What a sender keeps about a receiver, so that it can connect again without a code.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct StoredPairing {
    /// What to store, and to pass to `LinkTarget.Paired`.
    pub data: Vec<u8>,
    /// The device ID of the receiver. Store one pairing for each.
    pub receiver: String,
    /// Its name, fit to show.
    pub name: String,
    /// What it is.
    pub kind: DeviceKind,
    /// Its relay. Absent when it has none.
    pub relay: Option<String>,
    /// Whether this device is only a guest there. Then keep the pairing in memory, and
    /// no longer than the app runs.
    pub guest: bool,
}

impl From<&Pairing> for StoredPairing {
    fn from(pairing: &Pairing) -> Self {
        Self {
            data: pairing.to_bytes(),
            receiver: pairing.receiver.to_string(),
            name: pairing.name.clone(),
            kind: pairing.kind.clone().into(),
            relay: pairing.relay.as_ref().map(ToString::to_string),
            guest: pairing.guest,
        }
    }
}

/// Reads the `data` of a stored pairing.
#[uniffi::export]
pub fn read_pairing(data: Vec<u8>) -> Result<StoredPairing, ContrailError> {
    Ok((&Pairing::from_bytes(&data)?).into())
}
