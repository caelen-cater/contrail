//! Noise handshakes and transport messages (PROTOCOL.md section 9), on `snow`.

use core::fmt;

use snow::{
    Builder, Error as SnowError, HandshakeState, StatelessTransportState,
    params::{CipherChoice, DHChoice, HashChoice},
    resolvers::{CryptoResolver, DefaultResolver},
    types::{Cipher, Dh, Hash, Random},
};
use thiserror::Error;
use zeroize::Zeroizing;

use crate::{
    cbor::labelled,
    ids::{ChannelId, DeviceId},
    pairing::Psk,
    rng::Rng,
};

/// The longest message plaintext.
pub const MAX_PLAINTEXT: usize = 65_000;
const TAG: usize = 16;

/// How a channel starts: the `p` of `hs.1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pattern {
    /// First contact with the secret of a scanned link.
    Qr,
    /// First contact with the key made from a typed code.
    Code,
    /// The two devices hold each other's keys.
    Ik,
}

impl Pattern {
    /// The `p` on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Qr => "qr",
            Self::Code => "code",
            Self::Ik => "ik",
        }
    }

    /// Reads a `p`.
    pub fn parse(text: &str) -> Option<Self> {
        [Self::Qr, Self::Code, Self::Ik]
            .into_iter()
            .find(|p| p.as_str() == text)
    }

    fn protocol(self) -> &'static str {
        match self {
            Self::Qr | Self::Code => "Noise_XXpsk0_25519_ChaChaPoly_SHA256",
            Self::Ik => "Noise_IK_25519_ChaChaPoly_SHA256",
        }
    }
}

/// What a handshake is tied to: the kind, the two devices and the channel.
pub fn prologue(
    pattern: Pattern,
    sender: &DeviceId,
    receiver: &DeviceId,
    ch: &ChannelId,
) -> Vec<u8> {
    labelled(
        "contrail noise v1",
        &[
            pattern.as_str().into(),
            sender.as_str().into(),
            receiver.as_str().into(),
            (&ch.0).into(),
        ],
    )
}

/// A handshake message was not accepted, or a message does not decrypt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum NoiseError {
    /// It does not authenticate, is malformed, or came at the wrong moment.
    #[error("the message does not authenticate")]
    Rejected,
    /// The sequence number is not higher than the highest one so far.
    #[error("the message is old or was already read")]
    Stale,
    /// The message is longer than the protocol allows.
    #[error("the message is too long")]
    TooLong,
}

/// The keys one side brings to a handshake.
pub struct Local<'a> {
    /// The X25519 private key.
    pub static_key: &'a [u8; 32],
    /// A fixed ephemeral key, to reproduce a test vector.
    pub ephemeral_for_tests: Option<&'a [u8; 32]>,
}

/// A handshake under way.
pub struct Handshake(Box<HandshakeState>);

impl Handshake {
    /// The sender's side. `remote` is the receiver's static key, for [`Pattern::Ik`].
    pub fn initiator(
        pattern: Pattern,
        prologue: &[u8],
        local: &Local<'_>,
        remote: Option<&[u8; 32]>,
        psk: Option<&Psk>,
        rng: &mut Rng,
    ) -> Result<Self, NoiseError> {
        let builder = builder(pattern, prologue, local, remote, psk, rng)?;
        builder
            .build_initiator()
            .map(|state| Self(Box::new(state)))
            .map_err(reject)
    }

    /// The receiver's side.
    pub fn responder(
        pattern: Pattern,
        prologue: &[u8],
        local: &Local<'_>,
        psk: Option<&Psk>,
        rng: &mut Rng,
    ) -> Result<Self, NoiseError> {
        let builder = builder(pattern, prologue, local, None, psk, rng)?;
        builder
            .build_responder()
            .map(|state| Self(Box::new(state)))
            .map_err(reject)
    }

    /// The next handshake message.
    pub fn write(&mut self, payload: &[u8]) -> Result<Vec<u8>, NoiseError> {
        // Two keys, two tags and room to spare.
        let mut out = vec![0; payload.len() + 160];
        let len = self.0.write_message(payload, &mut out).map_err(reject)?;
        out.truncate(len);
        Ok(out)
    }

    /// Reads the peer's handshake message and gives its payload. After an error the
    /// handshake is as it was, and can still read the right message.
    pub fn read(&mut self, message: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let mut out = vec![0; message.len()];
        let len = self.0.read_message(message, &mut out).map_err(reject)?;
        out.truncate(len);
        Ok(out)
    }

    /// The peer's static key, once it has been authenticated.
    pub fn remote_static(&self) -> Option<[u8; 32]> {
        self.0.get_remote_static()?.try_into().ok()
    }

    /// The handshake hash.
    pub fn hash(&self) -> [u8; 32] {
        let mut out = [0; 32];
        out.copy_from_slice(&self.0.get_handshake_hash()[..32]);
        out
    }

    /// Goes on to transport messages. An error when the handshake is not finished.
    pub fn into_transport(self) -> Result<Transport, NoiseError> {
        let state = self.0.into_stateless_transport_mode().map_err(reject)?;
        Ok(Transport {
            state: Box::new(state),
            next: 0,
            highest: None,
        })
    }
}

impl fmt::Debug for Handshake {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Handshake")
    }
}

fn builder<'a>(
    pattern: Pattern,
    prologue: &'a [u8],
    local: &Local<'a>,
    remote: Option<&'a [u8; 32]>,
    psk: Option<&'a Psk>,
    rng: &mut Rng,
) -> Result<Builder<'a>, NoiseError> {
    let params = pattern.protocol().parse().map_err(reject)?;
    let mut builder = Builder::with_resolver(params, Box::new(Resolver(rng.fork_seed())))
        .prologue(prologue)
        .and_then(|b| b.local_private_key(local.static_key))
        .map_err(reject)?;
    if let Some(remote) = remote {
        builder = builder.remote_public_key(remote).map_err(reject)?;
    }
    if let Some(psk) = psk {
        builder = builder.psk(0, psk.as_bytes()).map_err(reject)?;
    }
    if let Some(ephemeral) = local.ephemeral_for_tests {
        builder = builder.fixed_ephemeral_key_for_testing_only(ephemeral);
    }
    Ok(builder)
}

fn reject(_: SnowError) -> NoiseError {
    NoiseError::Rejected
}

/// The two ciphers of a finished handshake.
pub struct Transport {
    state: Box<StatelessTransportState>,
    next: u64,
    highest: Option<u64>,
}

/// A message that was read.
#[derive(Debug, PartialEq, Eq)]
pub struct Opened {
    /// The plaintext.
    pub plaintext: Zeroizing<Vec<u8>>,
    /// Whether messages before this one never came.
    pub gap: bool,
}

impl Transport {
    /// Encrypts a message. The first value is its `seq`.
    pub fn seal(&mut self, plaintext: &[u8]) -> Result<(u64, Vec<u8>), NoiseError> {
        if plaintext.len() > MAX_PLAINTEXT {
            return Err(NoiseError::TooLong);
        }
        let mut out = vec![0; plaintext.len() + TAG];
        let len = self
            .state
            .write_message(self.next, plaintext, &mut out)
            .map_err(reject)?;
        out.truncate(len);
        let seq = self.next;
        self.next += 1;
        Ok((seq, out))
    }

    /// Decrypts a message. Each `seq` works once, and only upwards. A message that
    /// fails changes nothing.
    pub fn open(&mut self, seq: u64, ciphertext: &[u8]) -> Result<Opened, NoiseError> {
        if self.highest.is_some_and(|highest| seq <= highest) {
            return Err(NoiseError::Stale);
        }
        // Noise keeps this nonce for itself.
        if seq == u64::MAX {
            return Err(NoiseError::Rejected);
        }
        let mut out = Zeroizing::new(vec![0; ciphertext.len()]);
        let len = self
            .state
            .read_message(seq, ciphertext, &mut out)
            .map_err(reject)?;
        if len > MAX_PLAINTEXT {
            return Err(NoiseError::TooLong);
        }
        out.truncate(len);
        let expected = self.highest.map_or(0, |highest| highest + 1);
        self.highest = Some(seq);
        Ok(Opened {
            plaintext: out,
            gap: seq != expected,
        })
    }
}

impl fmt::Debug for Transport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Transport(next {}, highest {:?})",
            self.next, self.highest
        )
    }
}

/// `snow`'s own primitives, with this crate's randomness and a check it leaves out.
struct Resolver(Option<Zeroizing<[u8; 32]>>);

impl CryptoResolver for Resolver {
    fn resolve_rng(&self) -> Option<Box<dyn Random>> {
        Some(Box::new(NoiseRng(match &self.0 {
            Some(seed) => Rng::from_seed(**seed),
            None => Rng::system(),
        })))
    }

    fn resolve_dh(&self, choice: &DHChoice) -> Option<Box<dyn Dh>> {
        Some(Box::new(CheckedDh(DefaultResolver.resolve_dh(choice)?)))
    }

    fn resolve_hash(&self, choice: &HashChoice) -> Option<Box<dyn Hash>> {
        DefaultResolver.resolve_hash(choice)
    }

    fn resolve_cipher(&self, choice: &CipherChoice) -> Option<Box<dyn Cipher>> {
        DefaultResolver.resolve_cipher(choice)
    }
}

struct NoiseRng(Rng);

impl Random for NoiseRng {
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), SnowError> {
        self.0.fill(dest);
        Ok(())
    }
}

/// X25519 that refuses an all-zero result, which PROTOCOL.md section 3 asks for and
/// `snow` leaves to its caller.
struct CheckedDh(Box<dyn Dh>);

impl Dh for CheckedDh {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn pub_len(&self) -> usize {
        self.0.pub_len()
    }

    fn priv_len(&self) -> usize {
        self.0.priv_len()
    }

    fn set(&mut self, privkey: &[u8]) {
        self.0.set(privkey);
    }

    fn generate(&mut self, rng: &mut dyn Random) -> Result<(), SnowError> {
        self.0.generate(rng)
    }

    fn pubkey(&self) -> &[u8] {
        self.0.pubkey()
    }

    fn privkey(&self) -> &[u8] {
        self.0.privkey()
    }

    fn dh(&self, pubkey: &[u8], out: &mut [u8]) -> Result<(), SnowError> {
        self.0.dh(pubkey, out)?;
        let shared = out.get(..32).ok_or(SnowError::Dh)?;
        if shared.iter().fold(0, |all, byte| all | byte) == 0 {
            Err(SnowError::Dh)
        } else {
            Ok(())
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::identity::Identity;

    struct Pair {
        sender: Identity,
        receiver: Identity,
        prologue: Vec<u8>,
    }

    fn pair(pattern: Pattern) -> Pair {
        let (sender, receiver) = (Identity::generate(), Identity::generate());
        let prologue = prologue(pattern, sender.id(), receiver.id(), &ChannelId([5; 16]));
        Pair {
            sender,
            receiver,
            prologue,
        }
    }

    fn local(identity: &Identity) -> Local<'_> {
        Local {
            static_key: identity.static_key(),
            ephemeral_for_tests: None,
        }
    }

    fn finished(psk_a: [u8; 32], psk_b: [u8; 32]) -> Result<(Transport, Transport), NoiseError> {
        let p = pair(Pattern::Qr);
        let mut rng = Rng::system();
        let (psk_a, psk_b) = (Psk::from_bytes(psk_a), Psk::from_bytes(psk_b));
        let mut i = Handshake::initiator(
            Pattern::Qr,
            &p.prologue,
            &local(&p.sender),
            None,
            Some(&psk_a),
            &mut rng,
        )?;
        let mut r = Handshake::responder(
            Pattern::Qr,
            &p.prologue,
            &local(&p.receiver),
            Some(&psk_b),
            &mut rng,
        )?;
        r.read(&i.write(b"")?)?;
        assert_eq!(i.read(&r.write(b"two")?)?, b"two");
        assert_eq!(r.read(&i.write(b"three")?)?, b"three");
        assert_eq!(r.remote_static(), Some(p.sender.public().xpk));
        assert_eq!(i.remote_static(), Some(p.receiver.public().xpk));
        assert_eq!(i.hash(), r.hash());
        Ok((i.into_transport()?, r.into_transport()?))
    }

    #[test]
    fn a_wrong_key_fails_on_the_first_message() {
        assert!(finished([1; 32], [1; 32]).is_ok());
        assert_eq!(
            finished([1; 32], [2; 32]).unwrap_err(),
            NoiseError::Rejected
        );
    }

    #[test]
    fn each_sequence_number_opens_once_and_only_upwards() {
        let (mut a, mut b) = finished([1; 32], [1; 32]).unwrap();
        let sealed: Vec<_> = (0..4).map(|i| a.seal(&[i]).unwrap()).collect();
        assert!(!b.open(0, &sealed[0].1).unwrap().gap);
        assert_eq!(b.open(0, &sealed[0].1), Err(NoiseError::Stale));
        assert_eq!(b.open(2, &sealed[1].1), Err(NoiseError::Rejected));
        assert_eq!(b.open(u64::MAX, &sealed[1].1), Err(NoiseError::Rejected));
        assert!(b.open(2, &sealed[2].1).unwrap().gap);
        assert_eq!(b.open(1, &sealed[1].1), Err(NoiseError::Stale));
        assert!(!b.open(3, &sealed[3].1).unwrap().gap);
        assert_eq!(
            a.seal(&vec![0; MAX_PLAINTEXT + 1]),
            Err(NoiseError::TooLong)
        );
    }

    #[test]
    fn a_damaged_handshake_message_leaves_room_for_the_right_one() {
        let p = pair(Pattern::Ik);
        let mut rng = Rng::system();
        let remote = p.receiver.public().xpk;
        let mut i = Handshake::initiator(
            Pattern::Ik,
            &p.prologue,
            &local(&p.sender),
            Some(&remote),
            None,
            &mut rng,
        )
        .unwrap();
        let mut r = Handshake::responder(
            Pattern::Ik,
            &p.prologue,
            &local(&p.receiver),
            None,
            &mut rng,
        )
        .unwrap();
        r.read(&i.write(b"").unwrap()).unwrap();
        let answer = r.write(b"").unwrap();
        let mut damaged = answer.clone();
        damaged[40] ^= 1;
        assert_eq!(i.read(&damaged), Err(NoiseError::Rejected));
        assert_eq!(i.read(&[]), Err(NoiseError::Rejected));
        i.read(&answer).unwrap();
        assert!(i.into_transport().is_ok());
    }

    #[test]
    fn low_order_keys_are_refused() {
        let p = pair(Pattern::Ik);
        let mut rng = Rng::system();
        // The point of order 1 gives an all-zero shared secret with any key.
        let mut i = Handshake::initiator(
            Pattern::Ik,
            &p.prologue,
            &local(&p.sender),
            Some(&[0; 32]),
            None,
            &mut rng,
        )
        .unwrap();
        assert_eq!(i.write(b""), Err(NoiseError::Rejected));

        let psk = Psk::from_bytes([1; 32]);
        let mut r = Handshake::responder(
            Pattern::Qr,
            &p.prologue,
            &local(&p.receiver),
            Some(&psk),
            &mut rng,
        )
        .unwrap();
        let mut i = Handshake::initiator(
            Pattern::Qr,
            &p.prologue,
            &Local {
                static_key: p.sender.static_key(),
                ephemeral_for_tests: None,
            },
            None,
            Some(&psk),
            &mut rng,
        )
        .unwrap();
        r.read(&i.write(b"").unwrap()).unwrap();
        let mut answer = r.write(b"").unwrap();
        answer[..32].fill(0);
        assert_eq!(i.read(&answer), Err(NoiseError::Rejected));
    }
}
