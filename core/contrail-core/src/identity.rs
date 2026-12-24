//! Who a device is (PROTOCOL.md section 3).

use core::fmt;
use std::sync::Arc;

use curve25519_dalek::MontgomeryPoint;
use data_encoding::BASE64URL_NOPAD;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};
use thiserror::Error;
use zeroize::Zeroizing;

use crate::{
    cbor::{Map, labelled},
    ids::DeviceId,
    rng::Rng,
};

/// The two key pairs of one install. Cheap to clone.
#[derive(Clone)]
pub struct Identity(Arc<Keys>);

struct Keys {
    signing: SigningKey,
    static_key: Zeroizing<[u8; 32]>,
    public: PeerKeys,
    proof: [u8; 64],
    id: DeviceId,
}

/// The public keys of a device. Once paired, trust rests on these.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct PeerKeys {
    /// The Ed25519 identity key.
    pub idk: [u8; 32],
    /// The X25519 static key.
    pub xpk: [u8; 32],
}

/// Stored bytes are not an identity.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
#[error("the stored identity is damaged or from a newer version")]
pub struct BadIdentity;

/// The length of a stored identity.
const STORED_LEN: usize = 65;

impl Identity {
    /// Makes a new identity, on first launch.
    pub fn generate() -> Self {
        Self::generate_with(&mut Rng::system())
    }

    /// [`Identity::generate`] with a chosen source of randomness.
    pub fn generate_with(rng: &mut Rng) -> Self {
        let seed = Zeroizing::new(rng.bytes());
        let static_key = Zeroizing::new(rng.bytes());
        Self::from_keys(&seed, &static_key)
    }

    /// The identity of two known private keys: an Ed25519 seed and an X25519 key.
    pub fn from_keys(id_seed: &[u8; 32], static_key: &[u8; 32]) -> Self {
        let signing = SigningKey::from_bytes(id_seed);
        let idk = signing.verifying_key().to_bytes();
        let xpk = MontgomeryPoint::mul_base_clamped(*static_key).to_bytes();
        let proof = signing.sign(&proof_input(&xpk)).to_bytes();
        Self(Arc::new(Keys {
            signing,
            static_key: Zeroizing::new(*static_key),
            public: PeerKeys { idk, xpk },
            proof,
            id: DeviceId::of(&idk),
        }))
    }

    /// What to store. It holds the private keys, so it belongs in the most private
    /// place the platform has.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        let mut out = Zeroizing::new(Vec::with_capacity(STORED_LEN));
        out.push(1);
        out.extend_from_slice(self.0.signing.as_bytes());
        out.extend_from_slice(&*self.0.static_key);
        out
    }

    /// Reads what [`Identity::to_bytes`] wrote.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, BadIdentity> {
        let Some((1, keys)) = bytes.split_first().map(|(version, keys)| (*version, keys)) else {
            return Err(BadIdentity);
        };
        let keys: &[u8; 64] = keys.try_into().map_err(|_| BadIdentity)?;
        let (mut seed, mut static_key) = (Zeroizing::new([0; 32]), Zeroizing::new([0; 32]));
        seed.copy_from_slice(&keys[..32]);
        static_key.copy_from_slice(&keys[32..]);
        Ok(Self::from_keys(&seed, &static_key))
    }

    /// The device ID.
    pub fn id(&self) -> &DeviceId {
        &self.0.id
    }

    /// The public keys.
    pub fn public(&self) -> PeerKeys {
        self.0.public
    }

    /// The signature by which the identity key vouches for the static key.
    pub fn proof(&self) -> [u8; 64] {
        self.0.proof
    }

    pub(crate) fn static_key(&self) -> &[u8; 32] {
        &self.0.static_key
    }

    /// The signature in `relay.auth` (PROTOCOL.md section 5.2). `host` is the host
    /// value of the address this device dialled.
    pub fn sign_relay_auth(
        &self,
        host: &str,
        room: &DeviceId,
        role: &str,
        nonce: &[u8; 32],
    ) -> [u8; 64] {
        let input = labelled(
            "contrail relay auth v1",
            &[host.into(), room.as_str().into(), role.into(), nonce.into()],
        );
        self.0.signing.sign(&input).to_bytes()
    }

    /// The handshake payload that proves who this device is (section 9.2).
    pub(crate) fn payload(&self) -> Vec<u8> {
        Map::new()
            .with("key", &self.0.public.idk)
            .with("proof", &self.0.proof)
            .encode()
    }
}

impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Identity({})", self.0.id)
    }
}

impl PeerKeys {
    /// The device ID.
    pub fn id(&self) -> DeviceId {
        DeviceId::of(&self.idk)
    }

    /// The key fingerprint.
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.idk)
    }
}

impl fmt::Debug for PeerKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "PeerKeys({})", self.id())
    }
}

/// `base64url(SHA-256(idk))`.
pub fn fingerprint(idk: &[u8; 32]) -> String {
    BASE64URL_NOPAD.encode(&Sha256::digest(idk))
}

fn proof_input(xpk: &[u8; 32]) -> Vec<u8> {
    labelled("contrail static key v1", &[xpk.into()])
}

/// Whether `idk` vouches for `xpk`.
pub fn verify_proof(idk: &[u8; 32], xpk: &[u8; 32], proof: &[u8; 64]) -> bool {
    verify(idk, &proof_input(xpk), proof)
}

/// Ed25519 verification that takes canonical encodings only, and no key or `R` of
/// small order.
pub fn verify(idk: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let Ok(key) = VerifyingKey::from_bytes(idk) else {
        return false;
    };
    // Decoding takes a few encodings that no point has when it is encoded again.
    let canonical = key.to_edwards().compress().as_bytes() == idk;
    canonical
        && key
            .verify_strict(message, &Signature::from_bytes(signature))
            .is_ok()
}

/// Why a peer's proof of identity was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum PayloadError {
    /// The payload is malformed or its signature is wrong.
    #[error("the peer's identity proof is malformed or wrong")]
    BadProof,
    /// The keys are sound but belong to another device.
    #[error("the peer is another device than expected")]
    WrongDevice,
}

/// The checks of PROTOCOL.md section 9.2 on a handshake payload.
pub(crate) fn check_payload(
    payload: &[u8],
    xpk: [u8; 32],
    from: &DeviceId,
    stored: Option<&PeerKeys>,
) -> Result<PeerKeys, PayloadError> {
    let map = Map::decode(payload).map_err(|_| PayloadError::BadProof)?;
    let idk = map.array("key").map_err(|_| PayloadError::BadProof)?;
    let proof = map.array("proof").map_err(|_| PayloadError::BadProof)?;
    if !verify_proof(&idk, &xpk, &proof) {
        return Err(PayloadError::BadProof);
    }
    let keys = PeerKeys { idk, xpk };
    if keys.id() != *from || stored.is_some_and(|stored| *stored != keys) {
        return Err(PayloadError::WrongDevice);
    }
    Ok(keys)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn stored_identities_come_back() {
        let identity = Identity::generate();
        let back = Identity::from_bytes(&identity.to_bytes()).unwrap();
        assert_eq!(back.id(), identity.id());
        assert_eq!(back.public(), identity.public());
        assert!(Identity::from_bytes(&[]).is_err());
        assert!(Identity::from_bytes(&[2; 65]).is_err());
        assert!(Identity::from_bytes(&[1; 64]).is_err());
    }

    #[test]
    fn debug_output_has_no_private_key() {
        let identity = Identity::from_keys(&[7; 32], &[9; 32]);
        let shown = format!("{identity:?} {:?}", identity.public());
        assert!(!shown.contains("07") && !shown.contains("9, 9"), "{shown}");
    }

    #[test]
    fn a_payload_binds_the_keys_to_the_sender_of_the_envelope() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let check = |payload: &[u8], xpk, from: &Identity, stored: Option<PeerKeys>| {
            check_payload(payload, xpk, from.id(), stored.as_ref())
        };
        assert_eq!(
            check(&a.payload(), a.public().xpk, &a, None),
            Ok(a.public())
        );
        assert_eq!(
            check(&a.payload(), b.public().xpk, &a, None),
            Err(PayloadError::BadProof)
        );
        assert_eq!(
            check(&a.payload(), a.public().xpk, &b, None),
            Err(PayloadError::WrongDevice)
        );
        let renewed = PeerKeys {
            xpk: [1; 32],
            ..a.public()
        };
        assert_eq!(
            check(&a.payload(), a.public().xpk, &a, Some(renewed)),
            Err(PayloadError::WrongDevice)
        );
        assert_eq!(
            check(b"", a.public().xpk, &a, None),
            Err(PayloadError::BadProof)
        );
    }
}
