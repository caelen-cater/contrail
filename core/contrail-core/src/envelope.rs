//! Envelopes, and the bodies that are not sealed (PROTOCOL.md sections 4, 8 and 9).

use thiserror::Error;

use crate::{
    cbor::{BadField, CborError, Map},
    ids::ChannelId,
};

/// The protocol version this crate speaks.
pub const VERSION: u64 = 1;
/// The largest encoded envelope.
pub const MAX_ENVELOPE: usize = 65_536;
/// The writer of a `relay.*` envelope.
pub const RELAY: &str = "relay";

/// Envelope types.
pub mod kind {
    #![allow(missing_docs)]
    pub const PAKE_A: &str = "pake.a";
    pub const PAKE_B: &str = "pake.b";
    pub const HS_1: &str = "hs.1";
    pub const HS_2: &str = "hs.2";
    pub const HS_3: &str = "hs.3";
    pub const MSG: &str = "msg";
    pub const BYE: &str = "bye";
}

/// One binary frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Envelope {
    /// Protocol version.
    pub v: u64,
    /// Device ID of the writer, or `relay`.
    pub from: String,
    /// Device ID of the reader, or `relay`.
    pub to: String,
    /// What `body` is.
    pub kind: String,
    /// The Noise nonce on a `msg`, `0` on a handshake, a counter elsewhere.
    pub seq: u64,
    /// The channel. Absent on `relay.*`.
    pub ch: Option<ChannelId>,
    /// Depends on `kind`.
    pub body: Vec<u8>,
}

/// Why bytes are not an envelope, or an envelope cannot be sent.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
pub enum EnvelopeError {
    /// Not CBOR.
    #[error(transparent)]
    Cbor(#[from] CborError),
    /// A field is missing or malformed.
    #[error(transparent)]
    Field(#[from] BadField),
    /// Larger than 65,536 bytes.
    #[error("the envelope is larger than 65,536 bytes")]
    TooLarge,
}

impl Envelope {
    /// The frame to send.
    pub fn encode(&self) -> Result<Vec<u8>, EnvelopeError> {
        let bytes = Map::new()
            .with("v", self.v)
            .with("from", &self.from)
            .with("to", &self.to)
            .with("type", &self.kind)
            .with("seq", self.seq)
            .with_some("ch", self.ch.as_ref().map(|ch| &ch.0))
            .with("body", self.body.as_slice())
            .encode();
        if bytes.len() > MAX_ENVELOPE {
            Err(EnvelopeError::TooLarge)
        } else {
            Ok(bytes)
        }
    }

    /// Reads a frame. Unknown fields are ignored, and so is what `v` says: the shape
    /// is the same in every version.
    pub fn decode(bytes: &[u8]) -> Result<Self, EnvelopeError> {
        if bytes.len() > MAX_ENVELOPE {
            return Err(EnvelopeError::TooLarge);
        }
        let map = Map::decode(bytes)?;
        Ok(Self {
            v: map.uint("v")?,
            from: map.text("from")?.to_owned(),
            to: map.text("to")?.to_owned(),
            kind: map.text("type")?.to_owned(),
            seq: map.uint("seq")?,
            ch: match map.opt_bytes("ch")? {
                Some(ch) => Some(ChannelId(ch.try_into().map_err(|_| BadField::new("ch"))?)),
                None => None,
            },
            body: map.bytes("body")?.to_vec(),
        })
    }
}

/// Why a channel is gone, or was never made (section 9.6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HintReason {
    /// The receiver does not know this sender's keys.
    Unpaired,
    /// The receiver has no such channel.
    UnknownChannel,
    /// The code or link was wrong or has changed.
    BadCode,
    /// Too many wrong codes.
    RateLimited,
    /// Too many channels at once.
    Busy,
    /// No common handshake or version.
    Unsupported,
    /// A reason from a later version.
    Other,
}

/// The body of a `bye` envelope. It is not authenticated, so it is only a hint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hint {
    /// Why.
    pub reason: HintReason,
    /// How long to wait, in seconds.
    pub retry_after: Option<u64>,
}

impl Hint {
    pub(crate) fn new(reason: HintReason) -> Self {
        Self {
            reason,
            retry_after: None,
        }
    }

    pub(crate) fn encode(self) -> Vec<u8> {
        let reason = match self.reason {
            HintReason::Unpaired => "unpaired",
            HintReason::UnknownChannel => "unknown_channel",
            HintReason::BadCode => "bad_code",
            HintReason::RateLimited => "rate_limited",
            HintReason::Busy => "busy",
            HintReason::Unsupported | HintReason::Other => "unsupported",
        };
        let proto = (self.reason == HintReason::Unsupported).then_some([VERSION].as_slice());
        Map::new()
            .with("reason", reason)
            .with_some("retryAfter", self.retry_after)
            .with_some("proto", proto)
            .encode()
    }

    pub(crate) fn decode(body: &[u8]) -> Result<Self, EnvelopeError> {
        let map = Map::decode(body)?;
        let reason = match map.text("reason")? {
            "unpaired" => HintReason::Unpaired,
            "unknown_channel" => HintReason::UnknownChannel,
            "bad_code" => HintReason::BadCode,
            "rate_limited" => HintReason::RateLimited,
            "busy" => HintReason::Busy,
            "unsupported" => HintReason::Unsupported,
            _ => HintReason::Other,
        };
        Ok(Self {
            reason,
            retry_after: map.opt_uint("retryAfter").unwrap_or_default(),
        })
    }
}

/// The body of a `pake.a` or `pake.b`.
pub(crate) struct PakeBody {
    pub share: [u8; 32],
    /// The public half, in `pake.a`.
    pub code: Option<String>,
}

impl PakeBody {
    pub fn encode(&self) -> Vec<u8> {
        Map::new()
            .with("y", &self.share)
            .with_some("code", self.code.as_ref())
            .encode()
    }

    pub fn decode(body: &[u8]) -> Result<Self, EnvelopeError> {
        let map = Map::decode(body)?;
        Ok(Self {
            share: map.array("y")?,
            code: map.opt_text("code")?.map(str::to_owned),
        })
    }
}

/// The body of an `hs.*`.
pub(crate) struct HandshakeBody {
    pub noise: Vec<u8>,
    /// Which handshake, in `hs.1`.
    pub pattern: Option<String>,
}

impl HandshakeBody {
    pub fn encode(&self) -> Vec<u8> {
        Map::new()
            .with("n", self.noise.as_slice())
            .with_some("p", self.pattern.as_ref())
            .encode()
    }

    pub fn decode(body: &[u8]) -> Result<Self, EnvelopeError> {
        let map = Map::decode(body)?;
        Ok(Self {
            noise: map.bytes("n")?.to_vec(),
            pattern: map.opt_text("p")?.map(str::to_owned),
        })
    }
}
