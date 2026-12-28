//! HomeKit pairing as AirPlay uses it, without sockets: messages in, messages out.
//!
//! With a code that the device shows, both sides come to know each other's keys, and from
//! then on prove who they are each time. A device that takes everybody does only the
//! first half, with a code that everybody knows, to get an encrypted connection.

use contrail_core::rng::Rng;
use curve25519_dalek::MontgomeryPoint;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use thiserror::Error;

use crate::{
    crypto::{derive, open, seal},
    srp::{self, Agreed},
    tlv::{self, Tlv},
    wire::uuid,
};

/// The code of a device that takes everybody.
pub const NO_CODE: &str = "3939";
const TRANSIENT: u8 = 0x10;

/// What was agreed on when this computer was paired with a device. It is as good as the
/// code: keep it where only this person can read it.
#[derive(Clone, PartialEq, Eq)]
pub struct Pairing {
    /// The device's name for itself in the list of devices.
    pub device: String,
    /// The device's key.
    pub(crate) key: [u8; 32],
    /// What the device calls itself when it proves who it is.
    pub(crate) identifier: Vec<u8>,
    /// The same two for this end, new ones for every device.
    pub(crate) me: String,
    pub(crate) secret: [u8; 32],
}

const VERSION: u8 = 1;

impl Pairing {
    /// For storage.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = vec![VERSION];
        for part in [
            self.device.as_bytes(),
            &self.key,
            &self.identifier,
            self.me.as_bytes(),
            &self.secret,
        ] {
            // Nothing in it is longer than a pairing message lets it be.
            bytes.extend((part.len() as u16).to_be_bytes());
            bytes.extend(part);
        }
        bytes
    }

    /// Reads what [`Pairing::to_bytes`] wrote.
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut rest = bytes.strip_prefix(&[VERSION])?;
        let mut part = || {
            let (length, after) = rest.split_first_chunk::<2>()?;
            let (part, after) = after.split_at_checked(u16::from_be_bytes(*length).into())?;
            rest = after;
            Some(part.to_vec())
        };
        Some(Self {
            device: String::from_utf8(part()?).ok()?,
            key: part()?.try_into().ok()?,
            identifier: part()?,
            me: String::from_utf8(part()?).ok()?,
            secret: part()?.try_into().ok()?,
        })
    }
}

impl std::fmt::Debug for Pairing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pairing")
            .field("device", &self.device)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum PairingError {
    /// The code is wrong, or the device does not know this computer any more.
    #[error("the device does not accept this computer")]
    Rejected,
    #[error("the device lets nobody try for now")]
    TooMany,
    #[error("the device is not the one it was")]
    Imposter,
    #[error("the device answered with something else")]
    Nonsense,
}

fn answer(bytes: &[u8], state: u8) -> Result<Tlv, PairingError> {
    let answer = Tlv::read(bytes).ok_or(PairingError::Nonsense)?;
    match answer.get(tlv::ERROR) {
        None => {}
        // Wait, too many devices, too many tries, and busy.
        Some([3 | 4 | 5 | 7]) => return Err(PairingError::TooMany),
        Some(_) => return Err(PairingError::Rejected),
    }
    match answer.get(tlv::STATE) {
        Some([found]) if *found == state => Ok(answer),
        _ => Err(PairingError::Nonsense),
    }
}

/// The start of both ways.
pub fn hello(has_code: bool) -> Vec<u8> {
    let mut message = vec![(tlv::METHOD, &[0][..]), (tlv::STATE, &[1])];
    if !has_code {
        message.push((tlv::FLAGS, &[TRANSIENT]));
    }
    tlv::write(&message)
}

/// Pairing, after the device has answered [`hello`].
pub struct Setup(Agreed);

impl Setup {
    /// Gives the message that proves that this end knows the code.
    pub fn new(bytes: &[u8], code: &str, rng: &mut Rng) -> Result<(Self, Vec<u8>), PairingError> {
        let answer = answer(bytes, 2)?;
        let part = |kind| answer.get(kind).ok_or(PairingError::Nonsense);
        let agreed = srp::agree(part(tlv::SALT)?, part(tlv::PUBLIC_KEY)?, code, rng)
            .ok_or(PairingError::Nonsense)?;
        let message = tlv::write(&[
            (tlv::STATE, &[3]),
            (tlv::PUBLIC_KEY, &agreed.public),
            (tlv::PROOF, &agreed.proof),
        ]);
        Ok((Self(agreed), message))
    }

    /// Whether the device knows the code too. If it does, this is a secret of both.
    pub fn secret(&self, bytes: &[u8]) -> Result<&[u8], PairingError> {
        match answer(bytes, 4)?.get(tlv::PROOF) {
            // Devices that take everybody do not always bother.
            None => Ok(&self.0.key),
            Some(proof) if *proof == self.0.answer => Ok(&self.0.key),
            Some(_) => Err(PairingError::Imposter),
        }
    }

    /// Tells the device this end's key, which is a new one. `name` is what the device
    /// lists it as.
    pub fn introduce(&self, name: &str, rng: &mut Rng) -> (Introduced, Vec<u8>) {
        let me = uuid(rng);
        let secret: [u8; 32] = rng.bytes();
        let key = SigningKey::from_bytes(&secret);
        let public = key.verifying_key().to_bytes();
        let signed = derive(
            &self.0.key,
            "Pair-Setup-Controller-Sign-Salt",
            "Pair-Setup-Controller-Sign-Info",
        );
        let signature = key.sign(&[&signed[..], me.as_bytes(), &public].concat());
        let inside = tlv::write(&[
            (tlv::IDENTIFIER, me.as_bytes()),
            (tlv::PUBLIC_KEY, &public),
            (tlv::SIGNATURE, &signature.to_bytes()),
            (tlv::NAME, &named(name)),
        ]);
        let sealed = seal(&self.envelope(), b"PS-Msg05", &inside);
        let message = tlv::write(&[(tlv::STATE, &[5]), (tlv::ENCRYPTED, &sealed)]);
        (Introduced { me, secret }, message)
    }

    /// The device's key, and with it everything there is to keep.
    pub fn finish(
        &self,
        introduced: Introduced,
        device: &str,
        bytes: &[u8],
    ) -> Result<Pairing, PairingError> {
        let answer = answer(bytes, 6)?;
        let sealed = answer.get(tlv::ENCRYPTED).ok_or(PairingError::Nonsense)?;
        let inside = open(&self.envelope(), b"PS-Msg06", sealed)
            .and_then(|inside| Tlv::read(&inside))
            .ok_or(PairingError::Nonsense)?;
        let identifier = inside.get(tlv::IDENTIFIER).ok_or(PairingError::Nonsense)?;
        let key = inside
            .fixed(tlv::PUBLIC_KEY)
            .ok_or(PairingError::Nonsense)?;
        let signed = derive(
            &self.0.key,
            "Pair-Setup-Accessory-Sign-Salt",
            "Pair-Setup-Accessory-Sign-Info",
        );
        check(&key, &inside, &[&signed[..], identifier, &key].concat())?;
        Ok(Pairing {
            device: device.to_owned(),
            key,
            identifier: identifier.to_vec(),
            me: introduced.me,
            secret: introduced.secret,
        })
    }

    fn envelope(&self) -> [u8; 32] {
        derive(
            &self.0.key,
            "Pair-Setup-Encrypt-Salt",
            "Pair-Setup-Encrypt-Info",
        )
    }
}

/// This end, as the device has just been told of it.
pub struct Introduced {
    me: String,
    secret: [u8; 32],
}

fn check(key: &[u8; 32], inside: &Tlv, signed: &[u8]) -> Result<(), PairingError> {
    let signature = inside.fixed(tlv::SIGNATURE).ok_or(PairingError::Nonsense)?;
    let key = VerifyingKey::from_bytes(key).map_err(|_| PairingError::Nonsense)?;
    key.verify(signed, &Signature::from_bytes(&signature))
        .map_err(|_| PairingError::Imposter)
}

/// `{ "name": name }` in Apple's OPACK. A longer name would need a longer way to say so.
fn named(name: &str) -> Vec<u8> {
    let end = (0..=32).rev().find(|end| name.is_char_boundary(*end));
    let name = &name[..end.unwrap_or(0).min(name.len())];
    let word = |text: &str| [&[0x40 + text.len() as u8], text.as_bytes()].concat();
    [vec![0xe1], word("name"), word(name)].concat()
}

/// A device that is already paired, and the proof on both sides that nothing has changed.
pub struct Verify<'a> {
    pairing: &'a Pairing,
    secret: [u8; 32],
    public: [u8; 32],
}

impl<'a> Verify<'a> {
    pub fn new(pairing: &'a Pairing, rng: &mut Rng) -> (Self, Vec<u8>) {
        let secret = rng.bytes();
        let public = MontgomeryPoint::mul_base_clamped(secret).to_bytes();
        let message = tlv::write(&[(tlv::STATE, &[1]), (tlv::PUBLIC_KEY, &public)]);
        let verify = Self {
            pairing,
            secret,
            public,
        };
        (verify, message)
    }

    /// Checks the device, and gives this end's proof and a secret of both.
    pub fn prove(&self, bytes: &[u8]) -> Result<(Vec<u8>, [u8; 32]), PairingError> {
        let answer = answer(bytes, 2)?;
        let theirs: [u8; 32] = answer
            .fixed(tlv::PUBLIC_KEY)
            .ok_or(PairingError::Nonsense)?;
        let shared = MontgomeryPoint(theirs).mul_clamped(self.secret).to_bytes();
        // A number that makes the secret nothing would let anybody read along.
        if shared == [0; 32] {
            return Err(PairingError::Imposter);
        }
        let envelope = derive(
            &shared,
            "Pair-Verify-Encrypt-Salt",
            "Pair-Verify-Encrypt-Info",
        );
        let sealed = answer.get(tlv::ENCRYPTED).ok_or(PairingError::Nonsense)?;
        let inside = open(&envelope, b"PV-Msg02", sealed)
            .and_then(|inside| Tlv::read(&inside))
            .ok_or(PairingError::Nonsense)?;
        let Pairing {
            key,
            identifier,
            me,
            secret,
            ..
        } = self.pairing;
        if inside.get(tlv::IDENTIFIER) != Some(identifier) {
            return Err(PairingError::Imposter);
        }
        check(
            key,
            &inside,
            &[&theirs[..], identifier, &self.public].concat(),
        )?;

        let signed = [&self.public[..], me.as_bytes(), &theirs].concat();
        let signature = SigningKey::from_bytes(secret).sign(&signed).to_bytes();
        let inside = tlv::write(&[
            (tlv::IDENTIFIER, me.as_bytes()),
            (tlv::SIGNATURE, &signature),
        ]);
        let sealed = seal(&envelope, b"PV-Msg03", &inside);
        let message = tlv::write(&[(tlv::STATE, &[3]), (tlv::ENCRYPTED, &sealed)]);
        Ok((message, shared))
    }

    /// Whether the device takes this end for the one it was paired with.
    pub fn finish(bytes: &[u8]) -> Result<(), PairingError> {
        answer(bytes, 4).map(drop)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::vectors;

    fn pairing() -> Pairing {
        Pairing {
            device: "02:11:22:33:44:55".to_owned(),
            key: [3; 32],
            identifier: b"5D797FD3-3538-427E-A47B-A32FC6CF3A69".to_vec(),
            me: "me".to_owned(),
            secret: [4; 32],
        }
    }

    #[test]
    fn a_pairing_is_kept_as_bytes() {
        let bytes = pairing().to_bytes();
        assert_eq!(Pairing::from_bytes(&bytes), Some(pairing()));
        assert_eq!(Pairing::from_bytes(&bytes[..bytes.len() - 1]), None);
        assert_eq!(Pairing::from_bytes(&[]), None);
        assert!(!format!("{:?}", pairing()).contains("secret"));
    }

    #[test]
    fn a_device_that_says_no_says_why() {
        let no = |code| tlv::write(&[(tlv::STATE, &[4]), (tlv::ERROR, &[code])]);
        assert_eq!(answer(&no(2), 4).err(), Some(PairingError::Rejected));
        assert_eq!(answer(&no(3), 4).err(), Some(PairingError::TooMany));
        let other = tlv::write(&[(tlv::STATE, &[2])]);
        assert_eq!(answer(&other, 4).err(), Some(PairingError::Nonsense));
        assert_eq!(answer(b"\x06", 4).err(), Some(PairingError::Nonsense));
    }

    #[test]
    fn a_name_is_written_as_apple_does() {
        assert_eq!(named("Desk"), b"\xe1\x44name\x44Desk");
        assert_eq!(named("").len(), 7);
        // 31 letters and one of two bytes, which does not fit.
        let long = format!("{}é", "a".repeat(32));
        assert_eq!(named(&long).len(), 6 + 1 + 32);
        let split = format!("{}é", "a".repeat(31));
        assert_eq!(named(&split).len(), 6 + 1 + 31);
    }

    #[test]
    fn a_device_is_read_as_the_specification_has_it() {
        let known = vectors::named("pairing for good");
        let setup = Setup(Agreed {
            public: vec![],
            proof: [0; 64],
            answer: [0; 64],
            key: known.fixed("K"),
        });
        let introduced = || Introduced {
            me: "me".to_owned(),
            secret: [1; 32],
        };
        let message = |sealed: &[u8]| tlv::write(&[(tlv::STATE, &[6]), (tlv::ENCRYPTED, sealed)]);
        let sealed = known.get("m6_encrypted");
        let pairing = setup.finish(introduced(), "TV", &message(&sealed)).unwrap();
        let theirs = SigningKey::from_bytes(&known.fixed("accessory_seed"));
        assert_eq!(pairing.key, theirs.verifying_key().to_bytes());
        assert_eq!(pairing.identifier, known.get("accessory_id"));
        let changed = setup.finish(introduced(), "TV", &message(&sealed[1..]));
        assert_eq!(changed.err(), Some(PairingError::Nonsense));
    }

    #[test]
    fn a_pairing_is_proven_as_the_specification_has_it() {
        let known = vectors::named("pairing proven");
        let theirs = SigningKey::from_bytes(&known.fixed("accessory_seed"));
        let pairing = Pairing {
            key: theirs.verifying_key().to_bytes(),
            identifier: known.get("accessory_id"),
            me: String::from_utf8(known.get("controller_id")).unwrap(),
            secret: known.fixed("controller_seed"),
            ..pairing()
        };
        // Its script counts from 201 for the secret half of this one.
        let secret = std::array::from_fn(|n| 201 + n as u8);
        let verify = Verify {
            pairing: &pairing,
            secret,
            public: MontgomeryPoint::mul_base_clamped(secret).to_bytes(),
        };
        assert_eq!(verify.public, known.fixed("controller_ephemeral"));
        let message = tlv::write(&[
            (tlv::STATE, &[2]),
            (tlv::PUBLIC_KEY, &known.get("accessory_ephemeral")),
            (tlv::ENCRYPTED, &known.get("m2_encrypted")),
        ]);
        let (proof, shared) = verify.prove(&message).unwrap();
        assert_eq!(shared, known.fixed("shared"));
        let proof = Tlv::read(&proof).unwrap();
        assert_eq!(proof.get(tlv::ENCRYPTED), Some(&*known.get("m3_encrypted")));
        let key = |info| derive(&shared, "Control-Salt", info);
        assert_eq!(
            key("Control-Write-Encryption-Key"),
            known.fixed("control_write_key")
        );
        assert_eq!(
            key("Control-Read-Encryption-Key"),
            known.fixed("control_read_key")
        );

        let other = Pairing {
            key: SigningKey::from_bytes(&[9; 32]).verifying_key().to_bytes(),
            ..pairing.clone()
        };
        let verify = Verify {
            pairing: &other,
            ..verify
        };
        assert_eq!(verify.prove(&message).err(), Some(PairingError::Imposter));
    }

    #[test]
    fn a_secret_that_is_nothing_is_not_taken() {
        let pairing = pairing();
        let (verify, _) = Verify::new(&pairing, &mut Rng::system());
        let nothing = tlv::write(&[
            (tlv::STATE, &[2]),
            (tlv::PUBLIC_KEY, &[0; 32]),
            (tlv::ENCRYPTED, &[0; 100]),
        ]);
        assert_eq!(verify.prove(&nothing).err(), Some(PairingError::Imposter));
    }
}
