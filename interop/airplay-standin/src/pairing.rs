//! The device's side of HomeKit pairing, by the HomeKit Accessory Protocol specification
//! and RFC 5054.

use std::collections::BTreeMap;

use chacha20poly1305::{ChaCha20Poly1305, KeyInit, aead::Aead};
use curve25519_dalek::MontgomeryPoint;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use num_bigint::BigUint;
use sha2::{Digest, Sha512};

const PRIME: &str = concat!(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74",
    "020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437",
    "4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED",
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05",
    "98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB",
    "9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B",
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718",
    "3995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33",
    "A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7",
    "ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864",
    "D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E2",
    "08E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF",
);

pub type Values = BTreeMap<u8, Vec<u8>>;

pub fn values(mut bytes: &[u8]) -> Values {
    let mut values = Values::new();
    while let [kind, length, rest @ ..] = bytes {
        let (value, rest) = rest.split_at(usize::from(*length).min(rest.len()));
        values.entry(*kind).or_default().extend(value);
        bytes = rest;
    }
    values
}

pub fn message(values: &[(u8, &[u8])]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for (kind, value) in values {
        for part in value.chunks(255) {
            bytes.extend([*kind, part.len() as u8]);
            bytes.extend(part);
        }
    }
    bytes
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system has random bytes");
    bytes
}

fn hash(parts: &[&[u8]]) -> Vec<u8> {
    Sha512::digest(parts.concat()).to_vec()
}

fn wide(number: &BigUint) -> Vec<u8> {
    let bytes = number.to_bytes_be();
    [vec![0; 384 - bytes.len()], bytes].concat()
}

pub fn key(secret: &[u8], salt: &str, info: &str) -> [u8; 32] {
    let mut key = [0; 32];
    let from = Hkdf::<Sha512>::new(Some(salt.as_bytes()), secret);
    from.expand(info.as_bytes(), &mut key)
        .expect("short enough");
    key
}

fn cipher(key: [u8; 32], name: &str) -> (ChaCha20Poly1305, [u8; 12]) {
    let mut nonce = [0; 12];
    nonce[4..].copy_from_slice(name.as_bytes());
    (ChaCha20Poly1305::new(&key.into()), nonce)
}

fn seal(key: [u8; 32], name: &str, plain: &[u8]) -> Vec<u8> {
    let (cipher, nonce) = cipher(key, name);
    cipher.encrypt(&nonce.into(), plain).expect("short enough")
}

fn open(key: [u8; 32], name: &str, sealed: &[u8]) -> Option<Values> {
    let (cipher, nonce) = cipher(key, name);
    Some(values(&cipher.decrypt(&nonce.into(), sealed).ok()?))
}

/// Who the device is, and whom it knows.
pub struct Identity {
    pub id: &'static str,
    key: SigningKey,
    pub known: BTreeMap<Vec<u8>, [u8; 32]>,
}

/// Where one connection has got to.
pub enum Stage {
    Nothing,
    /// The first number is out, and with it the code can be proven.
    Asked {
        salt: [u8; 16],
        verifier: BigUint,
        secret: BigUint,
        public: Vec<u8>,
        is_for_now: bool,
    },
    Proven(Vec<u8>),
    Verifying {
        shared: [u8; 32],
        theirs: Vec<u8>,
        mine: [u8; 32],
    },
}

pub struct Answer {
    pub body: Vec<u8>,
    /// From here on everything is encrypted with this.
    pub secret: Option<Vec<u8>>,
}

impl Identity {
    pub fn new() -> Self {
        Self {
            id: "5D797FD3-3538-427E-A47B-A32FC6CF3A69",
            key: SigningKey::from_bytes(&random()),
            known: BTreeMap::new(),
        }
    }

    pub fn public(&self) -> [u8; 32] {
        self.key.verifying_key().to_bytes()
    }

    /// `codes` are the one that is shown or was set, and the one for everybody, where the
    /// device has them.
    pub fn setup(
        &mut self,
        stage: &mut Stage,
        body: &[u8],
        codes: (Option<&str>, Option<&str>),
    ) -> Option<Answer> {
        let asked = values(body);
        let answer = |body| Some(Answer { body, secret: None });
        match (
            asked.get(&6)?.first()?,
            std::mem::replace(stage, Stage::Nothing),
        ) {
            (1, _) => {
                let is_for_now = asked.get(&0x13).is_some_and(|flags| flags == &[0x10]);
                let code = if is_for_now { codes.1 } else { codes.0 }?;
                let (prime, five) = (prime(), BigUint::from(5_u8));
                let salt = random();
                let inner = hash(&[b"Pair-Setup:", code.as_bytes()]);
                let x = BigUint::from_bytes_be(&hash(&[&salt, &inner]));
                let verifier = five.modpow(&x, &prime);
                let secret = BigUint::from_bytes_be(&random::<32>());
                let k = BigUint::from_bytes_be(&hash(&[&wide(&prime), &wide(&five)]));
                let public = wide(&((k * &verifier + five.modpow(&secret, &prime)) % &prime));
                let body = message(&[(6, &[2]), (2, &salt), (3, &public)]);
                *stage = Stage::Asked {
                    salt,
                    verifier,
                    secret,
                    public,
                    is_for_now,
                };
                answer(body)
            }
            (
                3,
                Stage::Asked {
                    salt,
                    verifier,
                    secret,
                    public,
                    is_for_now,
                },
            ) => {
                let (prime, theirs) = (prime(), asked.get(&3)?);
                let a = BigUint::from_bytes_be(theirs);
                let u = BigUint::from_bytes_be(&hash(&[&wide(&a), &public]));
                let shared = (a * verifier.modpow(&u, &prime)).modpow(&secret, &prime);
                let shared = hash(&[&wide(&shared)]);
                let group: Vec<u8> = hash(&[&wide(&prime)])
                    .iter()
                    .zip(hash(&[&[5]]))
                    .map(|(a, b)| a ^ b)
                    .collect();
                let user = hash(&[b"Pair-Setup"]);
                let proof = hash(&[&group, &user, &salt, theirs, &public, &shared]);
                if asked.get(&4) != Some(&proof) {
                    return answer(message(&[(6, &[4]), (7, &[2])]));
                }
                let mine = hash(&[theirs, &proof, &shared]);
                *stage = Stage::Proven(shared.clone());
                Some(Answer {
                    body: message(&[(6, &[4]), (4, &mine)]),
                    secret: is_for_now.then_some(shared),
                })
            }
            (5, Stage::Proven(shared)) => {
                let envelope = key(
                    &shared,
                    "Pair-Setup-Encrypt-Salt",
                    "Pair-Setup-Encrypt-Info",
                );
                let inside = open(envelope, "PS-Msg05", asked.get(&5)?)?;
                let (id, theirs) = (inside.get(&1)?, inside.get(&3)?);
                let signed = [
                    &key(
                        &shared,
                        "Pair-Setup-Controller-Sign-Salt",
                        "Pair-Setup-Controller-Sign-Info",
                    )[..],
                    id,
                    theirs,
                ]
                .concat();
                let theirs: [u8; 32] = theirs.as_slice().try_into().ok()?;
                is_signed(theirs, &signed, inside.get(&10)?)?;
                self.known.insert(id.clone(), theirs);
                let signed = [
                    &key(
                        &shared,
                        "Pair-Setup-Accessory-Sign-Salt",
                        "Pair-Setup-Accessory-Sign-Info",
                    )[..],
                    self.id.as_bytes(),
                    &self.public(),
                ]
                .concat();
                let inside = message(&[
                    (1, self.id.as_bytes()),
                    (3, &self.public()),
                    (10, &self.key.sign(&signed).to_bytes()),
                ]);
                let sealed = seal(envelope, "PS-Msg06", &inside);
                answer(message(&[(6, &[6]), (5, &sealed)]))
            }
            _ => None,
        }
    }

    pub fn verify(&self, stage: &mut Stage, body: &[u8]) -> Option<Answer> {
        let asked = values(body);
        match (
            asked.get(&6)?.first()?,
            std::mem::replace(stage, Stage::Nothing),
        ) {
            (1, _) => {
                let theirs = asked.get(&3)?.clone();
                let secret: [u8; 32] = random();
                let mine = MontgomeryPoint::mul_base_clamped(secret).to_bytes();
                let point: [u8; 32] = theirs.as_slice().try_into().ok()?;
                let shared = MontgomeryPoint(point).mul_clamped(secret).to_bytes();
                let signed = [&mine[..], self.id.as_bytes(), &theirs].concat();
                let inside = message(&[
                    (1, self.id.as_bytes()),
                    (10, &self.key.sign(&signed).to_bytes()),
                ]);
                let sealed = seal(verify_envelope(&shared), "PV-Msg02", &inside);
                *stage = Stage::Verifying {
                    shared,
                    theirs,
                    mine,
                };
                Some(Answer {
                    body: message(&[(6, &[2]), (3, &mine), (5, &sealed)]),
                    secret: None,
                })
            }
            (
                3,
                Stage::Verifying {
                    shared,
                    theirs,
                    mine,
                },
            ) => {
                let known = || {
                    let inside = open(verify_envelope(&shared), "PV-Msg03", asked.get(&5)?)?;
                    let id = inside.get(&1)?;
                    let signed = [&theirs[..], id, &mine].concat();
                    is_signed(*self.known.get(id)?, &signed, inside.get(&10)?)
                };
                Some(match known() {
                    Some(()) => Answer {
                        body: message(&[(6, &[4])]),
                        secret: Some(shared.to_vec()),
                    },
                    None => Answer {
                        body: message(&[(6, &[4]), (7, &[2])]),
                        secret: None,
                    },
                })
            }
            _ => None,
        }
    }
}

fn verify_envelope(shared: &[u8]) -> [u8; 32] {
    key(
        shared,
        "Pair-Verify-Encrypt-Salt",
        "Pair-Verify-Encrypt-Info",
    )
}

fn prime() -> BigUint {
    BigUint::parse_bytes(PRIME.as_bytes(), 16).expect("hexadecimal")
}

fn is_signed(key: [u8; 32], signed: &[u8], signature: &[u8]) -> Option<()> {
    let signature = Signature::from_slice(signature).ok()?;
    let key = VerifyingKey::from_bytes(&key).ok()?;
    key.verify_strict(signed, &signature).ok()
}
