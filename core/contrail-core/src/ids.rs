//! Names of devices, channels and sessions.

use core::fmt;

use data_encoding::{BASE32_NOPAD, HEXLOWER};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::{cbor::labelled, rng::Rng};

/// A text is not a valid device or session ID.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum IdError {
    /// Not 20 characters of lower case base32.
    #[error("this is not a device ID")]
    Device,
    /// Not 8 to 32 characters of `A`-`Z`, `a`-`z`, `0`-`9`, `-` and `_`.
    #[error("this is not a session ID")]
    Session,
}

/// The 20 characters that route envelopes to a device (PROTOCOL.md section 3).
///
/// It is a label, not proof of who is there: only the keys behind it are.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct DeviceId(String);

impl DeviceId {
    /// The ID that belongs to an identity key.
    pub fn of(idk: &[u8; 32]) -> Self {
        let digest = Sha256::digest(labelled("contrail device id v1", &[idk.into()]));
        let mut id = BASE32_NOPAD.encode(&digest).to_ascii_lowercase();
        id.truncate(20);
        Self(id)
    }

    /// Checks the form of an ID.
    pub fn parse(text: &str) -> Result<Self, IdError> {
        let valid =
            text.len() == 20 && text.bytes().all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7'));
        if valid {
            Ok(Self(text.to_owned()))
        } else {
            Err(IdError::Device)
        }
    }

    /// The text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for DeviceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for DeviceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// The 16 random bytes that name one channel.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ChannelId(pub [u8; 16]);

impl ChannelId {
    /// A new random ID.
    pub fn random(rng: &mut Rng) -> Self {
        Self(rng.bytes())
    }
}

impl fmt::Debug for ChannelId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&HEXLOWER.encode(&self.0))
    }
}

/// The name a sender gives a session (`sid`).
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SessionId(String);

impl SessionId {
    /// A new random ID.
    pub fn random(rng: &mut Rng) -> Self {
        Self(data_encoding::BASE64URL_NOPAD.encode(&rng.bytes::<12>()))
    }

    /// Checks the form of an ID.
    pub fn parse(text: &str) -> Result<Self, IdError> {
        let valid = (8..=32).contains(&text.len())
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if valid {
            Ok(Self(text.to_owned()))
        } else {
            Err(IdError::Session)
        }
    }

    /// The text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
