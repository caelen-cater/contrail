//! The sender's side of SRP-6a (RFC 5054) as HomeKit uses it: the group of 3072 bits,
//! SHA-512, and always the same user. It proves that both sides know a code without
//! either saying it.

use contrail_core::rng::Rng;
use num_bigint::BigUint;
use sha2::{Digest, Sha512};

const USER: &[u8] = b"Pair-Setup";
const GENERATOR: u8 = 5;
const SIZE: usize = 384;

/// The prime of RFC 5054 for 3072 bits.
const PRIME: &str = "\
ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22\
514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6\
f44c42e9a637ed6b0bff5cb6f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3d\
c2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb\
9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3be39e772c180e8603\
9b2783a2ec07a28fb5c55df06f4c52c9de2bcbf6955817183995497cea956ae515d2261898fa0510\
15728e5a8aaac42dad33170d04507a33a85521abdf1cba64ecfb850458dbef0a8aea71575d060c7d\
b3970f85a6e1e4c7abf5ae8cdb0933d71e8c94e04a25619dcee3d2261ad2ee6bf12ffa06d98a0864\
d87602733ec86a64521f2b18177b200cbbe117577a615d6c770988c0bad946e208e24fa074e5ab31\
43db5bfce0fd108e4b82d120a93ad2caffffffffffffffff";

fn hash(parts: &[&[u8]]) -> [u8; 64] {
    let mut hash = Sha512::new();
    for part in parts {
        hash.update(part);
    }
    hash.finalize().into()
}

fn padded(number: &BigUint) -> Vec<u8> {
    let bytes = number.to_bytes_be();
    let mut all = vec![0; SIZE.saturating_sub(bytes.len())];
    all.extend(bytes);
    all
}

fn prime() -> BigUint {
    BigUint::parse_bytes(PRIME.as_bytes(), 16).expect("the prime is written in hexadecimal")
}

/// What comes of an exchange.
pub struct Agreed {
    /// This side's number.
    pub public: Vec<u8>,
    pub proof: [u8; 64],
    /// What the other side has to answer to have known the code.
    pub answer: [u8; 64],
    pub key: [u8; 64],
}

/// Answers the other side's number. Nothing when that number would give the code away.
pub fn agree(salt: &[u8], theirs: &[u8], code: &str, rng: &mut Rng) -> Option<Agreed> {
    loop {
        let secret: [u8; 32] = rng.bytes();
        let agreed = agree_with(salt, theirs, code, &secret)?;
        // Not everybody writes a leading zero when they hash this. Then neither matters.
        if agreed.public[0] != 0 {
            return Some(agreed);
        }
    }
}

fn agree_with(salt: &[u8], theirs: &[u8], code: &str, secret: &[u8]) -> Option<Agreed> {
    let (prime, generator) = (prime(), BigUint::from(GENERATOR));
    let b = BigUint::from_bytes_be(theirs);
    if theirs.len() > SIZE || &b % &prime == BigUint::ZERO {
        return None;
    }
    let a = BigUint::from_bytes_be(secret);
    let public = padded(&generator.modpow(&a, &prime));
    let k = BigUint::from_bytes_be(&hash(&[&padded(&prime), &padded(&generator)]));
    let u = BigUint::from_bytes_be(&hash(&[&public, &padded(&b)]));
    let inner = hash(&[USER, b":", code.as_bytes()]);
    let x = BigUint::from_bytes_be(&hash(&[salt, &inner]));

    let hidden = k * generator.modpow(&x, &prime) % &prime;
    let shared = ((b + &prime) - hidden).modpow(&(a + u * x), &prime);
    let key = hash(&[&padded(&shared)]);

    let (of_prime, of_generator) = (hash(&[&padded(&prime)]), hash(&[&[GENERATOR]]));
    let group: Vec<u8> = of_prime
        .iter()
        .zip(of_generator)
        .map(|(a, b)| a ^ b)
        .collect();
    let proof = hash(&[&group, &hash(&[USER]), salt, &public, theirs, &key]);
    let answer = hash(&[&public, &proof, &key]);
    Some(Agreed {
        public,
        proof,
        answer,
        key,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// The other side, by the formulas of RFC 5054.
    #[test]
    fn both_sides_come_to_the_same_key() {
        let (prime, g) = (prime(), BigUint::from(GENERATOR));
        let salt = [9; 16];
        let x = BigUint::from_bytes_be(&hash(&[&salt, &hash(&[USER, b":", b"1234"])]));
        let verifier = g.modpow(&x, &prime);
        let k = BigUint::from_bytes_be(&hash(&[&padded(&prime), &padded(&g)]));
        let b = BigUint::from_bytes_be(&[0x5a; 32]);
        let public = padded(&((k * &verifier + g.modpow(&b, &prime)) % &prime));

        let agreed = agree(&salt, &public, "1234", &mut Rng::system()).unwrap();
        let a = BigUint::from_bytes_be(&agreed.public);
        let u = BigUint::from_bytes_be(&hash(&[&agreed.public, &public]));
        let shared = (a * verifier.modpow(&u, &prime)).modpow(&b, &prime);
        assert_eq!(agreed.key, hash(&[&padded(&shared)]));

        let other = agree(&salt, &public, "1235", &mut Rng::system()).unwrap();
        assert_ne!(other.key, agreed.key);
    }

    #[test]
    fn the_answers_are_the_known_ones() {
        let known = crate::vectors::named("a code is agreed on");
        let (salt, theirs) = (known.get("salt"), known.get("B"));
        let agreed = agree_with(&salt, &theirs, "1234", &known.get("a")).unwrap();
        assert_eq!(agreed.public, known.get("A"));
        assert_eq!(agreed.key, known.fixed("K"));
        assert_eq!(agreed.proof, known.fixed("M1"));
        assert_eq!(agreed.answer, known.fixed("M2"));
    }

    #[test]
    fn a_number_that_says_nothing_is_refused() {
        let rng = &mut Rng::system();
        assert!(agree(&[1; 16], &[0; 384], "1234", rng).is_none());
        assert!(agree(&[1; 16], &padded(&prime()), "1234", rng).is_none());
        assert!(agree(&[1; 16], &[1; 400], "1234", rng).is_none());
    }
}
