//! What everything on the way to a device is encrypted with.

use chacha20poly1305::{
    ChaCha20Poly1305, Key, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use sha2::Sha512;

pub fn derive(secret: &[u8], salt: &str, info: &str) -> [u8; 32] {
    let mut key = [0; 32];
    Hkdf::<Sha512>::new(Some(salt.as_bytes()), secret)
        .expand(info.as_bytes(), &mut key)
        .expect("32 bytes are not too many");
    key
}

fn nonce(last: &[u8; 8]) -> Nonce {
    let mut nonce = Nonce::default();
    nonce[4..].copy_from_slice(last);
    nonce
}

pub fn seal(key: &[u8; 32], name: &[u8; 8], plain: &[u8]) -> Vec<u8> {
    ChaCha20Poly1305::new(&Key::from(*key))
        .encrypt(&nonce(name), plain)
        .expect("a message is not too long")
}

pub fn open(key: &[u8; 32], name: &[u8; 8], sealed: &[u8]) -> Option<Vec<u8>> {
    let cipher = ChaCha20Poly1305::new(&Key::from(*key));
    cipher.decrypt(&nonce(name), sealed).ok()
}

/// One direction of a connection, in frames of at most 1024 bytes. A frame has its length
/// in front, which is not secret but cannot be changed either.
pub struct Direction {
    cipher: ChaCha20Poly1305,
    number: u64,
}

const FRAME: usize = 1024;
const TAG: usize = 16;

impl Direction {
    pub fn new(key: [u8; 32]) -> Self {
        Self {
            cipher: ChaCha20Poly1305::new(&Key::from(key)),
            number: 0,
        }
    }

    fn next(&mut self) -> Nonce {
        let nonce = nonce(&self.number.to_le_bytes());
        self.number += 1;
        nonce
    }

    pub fn seal(&mut self, plain: &[u8]) -> Vec<u8> {
        let mut sealed = Vec::with_capacity(plain.len() + (plain.len() / FRAME + 1) * (TAG + 2));
        for part in plain.chunks(FRAME) {
            let length = (part.len() as u16).to_le_bytes();
            let payload = Payload {
                msg: part,
                aad: &length,
            };
            let nonce = self.next();
            let frame = self.cipher.encrypt(&nonce, payload);
            sealed.extend(length);
            sealed.extend(frame.expect("a frame is not too long"));
        }
        sealed
    }

    /// Takes the whole frames out of `sealed`. Nothing when one of them was tampered with.
    pub fn open(&mut self, sealed: &mut Vec<u8>) -> Option<Vec<u8>> {
        let (mut plain, mut at) = (Vec::new(), 0);
        while let Some(length) = sealed[at..].first_chunk::<2>() {
            let size = usize::from(u16::from_le_bytes(*length)) + TAG;
            let Some(frame) = sealed.get(at + 2..at + 2 + size) else {
                break;
            };
            let payload = Payload {
                msg: frame,
                aad: length,
            };
            let nonce = self.next();
            plain.extend(self.cipher.decrypt(&nonce, payload).ok()?);
            at += 2 + size;
        }
        sealed.drain(..at);
        Some(plain)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn frames_come_out_as_they_went_in_however_they_arrive() {
        let (mut from, mut to) = (Direction::new([1; 32]), Direction::new([1; 32]));
        let message: Vec<u8> = (0..3000).map(|n| n as u8).collect();
        let sealed = [from.seal(&message), from.seal(b"more")].concat();
        assert_eq!(sealed.len(), 3004 + 4 * (TAG + 2));
        let (mut waiting, mut plain) = (Vec::new(), Vec::new());
        for part in sealed.chunks(700) {
            waiting.extend(part);
            plain.extend(to.open(&mut waiting).unwrap());
        }
        assert_eq!(plain, [&message[..], b"more"].concat());
        assert!(waiting.is_empty());
    }

    #[test]
    fn a_changed_frame_is_noticed() {
        let (mut from, mut to) = (Direction::new([1; 32]), Direction::new([1; 32]));
        let mut sealed = from.seal(b"hello");
        sealed[4] ^= 1;
        assert!(to.open(&mut sealed).is_none());
    }
}
