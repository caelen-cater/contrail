//! CPACE-RISTR255-SHA512 of draft-irtf-cfrg-cpace-21, initiator-responder setting.
//!
//! Each step takes the state before it by value, so that a share is used once and
//! an exchange can be finished once.

use core::fmt;

use curve25519_dalek::{
    ristretto::{CompressedRistretto, RistrettoPoint},
    scalar::Scalar,
    traits::IsIdentity,
};
use sha2::{Digest, Sha512};
use thiserror::Error;
use zeroize::{Zeroize, Zeroizing};

use crate::{cbor::labelled, ids::DeviceId, rng::Rng};

const DSI: &[u8] = b"CPaceRistretto255";
const DSI_ISK: &[u8] = b"CPaceRistretto255_ISK";
/// The input block size of SHA-512.
const BLOCK: usize = 128;

/// What both sides have to agree on. A difference in any of them gives different keys.
pub struct Inputs {
    /// `PRS`: the secret half of a typed code.
    pub password: Zeroizing<Vec<u8>>,
    /// `sid`: the channel ID.
    pub session: Vec<u8>,
    /// `CI`, from [`channel_input`].
    pub channel: Vec<u8>,
    /// `ADa` and `ADb`. Contrail leaves them empty, and the vectors of the draft do not.
    pub associated: [Vec<u8>; 2],
}

/// The intermediate session key, `ISK`.
pub struct SessionKey(Zeroizing<[u8; 64]>);

impl SessionKey {
    /// The 64 bytes.
    pub fn as_bytes(&self) -> &[u8; 64] {
        &self.0
    }
}

impl fmt::Debug for SessionKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SessionKey")
    }
}

/// The peer's share is not one that CPace accepts. The exchange is over.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
#[error("the other side's key share is invalid")]
pub struct BadShare;

/// `CI`: ties an exchange to two devices and a public half.
pub fn channel_input(sender: &DeviceId, receiver: &DeviceId, public_half: &str) -> Vec<u8> {
    labelled(
        "contrail cpace v1",
        &[
            sender.as_str().into(),
            receiver.as_str().into(),
            public_half.into(),
        ],
    )
}

/// The initiator, waiting for the responder's share.
pub struct Initiator {
    scalar: Zeroizing<Scalar>,
    session: Vec<u8>,
    associated: [Vec<u8>; 2],
    share: [u8; 32],
}

impl Initiator {
    /// Starts an exchange. The second value is the share to send.
    pub fn start(inputs: &Inputs, rng: &mut Rng) -> (Self, [u8; 32]) {
        Self::with_scalar(inputs, sample_scalar(rng))
    }

    /// [`Initiator::start`] with a known scalar, to reproduce a test vector.
    pub fn with_scalar_for_tests(inputs: &Inputs, scalar: &[u8; 32]) -> Option<(Self, [u8; 32])> {
        Some(Self::with_scalar(inputs, parse_scalar(scalar)?))
    }

    fn with_scalar(inputs: &Inputs, scalar: Zeroizing<Scalar>) -> (Self, [u8; 32]) {
        let share = (generator(inputs) * *scalar).compress().to_bytes();
        (
            Self {
                scalar,
                session: inputs.session.clone(),
                associated: inputs.associated.clone(),
                share,
            },
            share,
        )
    }

    /// Ends the exchange with the responder's share.
    pub fn finish(self, peer: &[u8]) -> Result<SessionKey, BadShare> {
        let shared = multiply_checked(&self.scalar, peer)?;
        Ok(session_key(
            &self.session,
            &shared,
            [&self.share, peer],
            &self.associated,
        ))
    }
}

/// Answers an initiator: the share to send, and the key.
pub fn respond(
    inputs: &Inputs,
    peer: &[u8],
    rng: &mut Rng,
) -> Result<([u8; 32], SessionKey), BadShare> {
    respond_with(inputs, peer, &sample_scalar(rng))
}

/// [`respond`] with a known scalar, to reproduce a test vector. `None` when the
/// scalar is not one.
pub fn respond_with_scalar_for_tests(
    inputs: &Inputs,
    peer: &[u8],
    scalar: &[u8; 32],
) -> Option<Result<([u8; 32], SessionKey), BadShare>> {
    Some(respond_with(inputs, peer, &*parse_scalar(scalar)?))
}

fn respond_with(
    inputs: &Inputs,
    peer: &[u8],
    scalar: &Scalar,
) -> Result<([u8; 32], SessionKey), BadShare> {
    let share = (generator(inputs) * scalar).compress().to_bytes();
    let shared = multiply_checked(scalar, peer)?;
    let key = session_key(&inputs.session, &shared, [peer, &share], &inputs.associated);
    Ok((share, key))
}

fn sample_scalar(rng: &mut Rng) -> Zeroizing<Scalar> {
    let wide = Zeroizing::new(rng.bytes::<64>());
    Zeroizing::new(Scalar::from_bytes_mod_order_wide(&wide))
}

fn parse_scalar(bytes: &[u8; 32]) -> Option<Zeroizing<Scalar>> {
    Option::from(Scalar::from_canonical_bytes(*bytes)).map(Zeroizing::new)
}

/// `scalar_mult_vfy`: refuses what does not decode, and the identity as a result.
fn multiply_checked(scalar: &Scalar, peer: &[u8]) -> Result<Zeroizing<[u8; 32]>, BadShare> {
    let point = CompressedRistretto::from_slice(peer)
        .ok()
        .and_then(|share| share.decompress())
        .ok_or(BadShare)?;
    let mut shared = point * scalar;
    if shared.is_identity() {
        return Err(BadShare);
    }
    let encoded = Zeroizing::new(shared.compress().to_bytes());
    shared.zeroize();
    Ok(encoded)
}

fn generator(inputs: &Inputs) -> RistrettoPoint {
    let padding = (BLOCK - 1)
        .saturating_sub(prefixed_len(inputs.password.len()))
        .saturating_sub(prefixed_len(DSI.len()));
    let mut text = Zeroizing::new(Vec::with_capacity(2 * BLOCK + inputs.channel.len()));
    for part in [
        DSI,
        &inputs.password,
        &vec![0; padding],
        &inputs.channel,
        &inputs.session,
    ] {
        put_prefixed(&mut text, part);
    }
    let digest = Zeroizing::new(<[u8; 64]>::from(Sha512::digest(&*text)));
    RistrettoPoint::from_uniform_bytes(&digest)
}

fn session_key(
    session: &[u8],
    shared: &[u8; 32],
    [share_a, share_b]: [&[u8]; 2],
    [data_a, data_b]: &[Vec<u8>; 2],
) -> SessionKey {
    let mut text = Zeroizing::new(Vec::with_capacity(160));
    for part in [DSI_ISK, session, shared, share_a, data_a, share_b, data_b] {
        put_prefixed(&mut text, part);
    }
    SessionKey(Zeroizing::new(Sha512::digest(&*text).into()))
}

/// `prepend_len`: the length in LEB128, then the data.
fn put_prefixed(out: &mut Vec<u8>, data: &[u8]) {
    let mut len = data.len();
    while len >= 0x80 {
        out.push((len & 0x7f) as u8 | 0x80);
        len >>= 7;
    }
    out.push(len as u8);
    out.extend_from_slice(data);
}

fn prefixed_len(len: usize) -> usize {
    len + 1 + usize::from(len >= 0x80)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn inputs(password: &[u8], session: u8, public_half: &str) -> Inputs {
        let device = |c: &str| DeviceId::parse(&c.repeat(20)).unwrap();
        Inputs {
            password: Zeroizing::new(password.to_vec()),
            session: vec![session; 16],
            channel: channel_input(&device("a"), &device("b"), public_half),
            associated: Default::default(),
        }
    }

    fn exchange(sender: &Inputs, receiver: &Inputs) -> (SessionKey, SessionKey) {
        let mut rng = Rng::system();
        let (initiator, share) = Initiator::start(sender, &mut rng);
        let (answer, theirs) = respond(receiver, &share, &mut rng).unwrap();
        (initiator.finish(&answer).unwrap(), theirs)
    }

    #[test]
    fn keys_match_only_when_every_input_does() {
        let right = inputs(b"4M9X", 1, "K7");
        let (a, b) = exchange(&right, &inputs(b"4M9X", 1, "K7"));
        assert_eq!(a.as_bytes(), b.as_bytes());
        for other in [
            inputs(b"4M9Y", 1, "K7"),
            inputs(b"4M9X", 2, "K7"),
            inputs(b"4M9X", 1, "K8"),
        ] {
            let (a, b) = exchange(&right, &other);
            assert_ne!(a.as_bytes(), b.as_bytes());
        }
    }

    #[test]
    fn length_prefixes_follow_the_draft() {
        let prefixed = |len: usize| {
            let mut out = Vec::new();
            put_prefixed(&mut out, &vec![0; len]);
            out
        };
        assert_eq!(prefixed(0), [0]);
        assert_eq!(prefixed(127)[..1], [0x7f]);
        assert_eq!(prefixed(128)[..2], [0x80, 0x01]);
        assert_eq!(prefixed(300).len(), prefixed_len(300));
    }
}
