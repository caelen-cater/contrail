//! Codes, links and what pairing leaves behind (PROTOCOL.md section 8).

use core::fmt;

use data_encoding::BASE64URL_NOPAD;
use hkdf::Hkdf;
use sha2::Sha256;
use thiserror::Error;
use zeroize::Zeroizing;

use crate::{
    Millis,
    address::{RelayAddress, direct_address},
    cbor::Map,
    identity::PeerKeys,
    ids::DeviceId,
    message::DeviceKind,
    rng::Rng,
};

/// The 27 characters of a typed code.
pub const ALPHABET: &[u8; 27] = b"23456789ACDEFGHJKMNPQRTVWXY";
/// How many characters at the end of a code are the secret half.
pub const SECRET_LEN: usize = 4;
const PUBLIC_LEN: core::ops::RangeInclusive<usize> = 2..=12;
/// The host in the link of a receiver that has no relay, so that the app opens.
const NO_RELAY_ORIGIN: &str = "https://contrail.sh";

/// The pre-shared key of a first handshake.
pub struct Psk(Zeroizing<[u8; 32]>);

impl Psk {
    /// From the secret in a link.
    pub fn from_link(secret: &PairingSecret) -> Self {
        Self::derive(&*secret.0, "qr")
    }

    /// From the key that CPace gave.
    pub fn from_code(key: &crate::cpace::SessionKey) -> Self {
        Self::derive(key.as_bytes(), "code")
    }

    /// `HKDF-SHA256(ikm, "contrail psk v1", info)`.
    pub fn derive(ikm: &[u8], info: &str) -> Self {
        let mut out = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(Some(b"contrail psk v1"), ikm)
            .expand(info.as_bytes(), &mut *out)
            .expect("32 bytes is a valid HKDF-SHA256 length");
        Self(out)
    }

    /// A known key.
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    /// The 32 bytes.
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl fmt::Debug for Psk {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Psk")
    }
}

// ---------------------------------------------------------------- typed codes

/// A code that a person types, in its normal form.
#[derive(Clone, PartialEq, Eq)]
pub struct TypedCode {
    public: String,
    secret: Zeroizing<String>,
}

/// What is wrong with a typed code, so that an app can say something useful.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum CodeError {
    /// Nothing was typed.
    #[error("there is no code")]
    Empty,
    /// `0`, `1`, `I`, `L` or `O`, which are in no code because they look alike.
    #[error("{0:?} is never in a code")]
    NeverUsed(char),
    /// Something that is not a letter or a digit.
    #[error("{0:?} is not a character of a code")]
    NotACodeCharacter(char),
    /// Some characters are missing.
    #[error("the code is too short")]
    TooShort,
    /// There are too many characters.
    #[error("the code is too long")]
    TooLong,
}

impl TypedCode {
    /// Reads what a person typed. Case, spaces and dashes do not matter, and `B`,
    /// `S`, `Z` and `U` stand for the characters they are confused with.
    pub fn parse(text: &str) -> Result<Self, CodeError> {
        let mut code = Zeroizing::new(String::with_capacity(16));
        for typed in text.chars().filter(|c| !is_separator(*c)) {
            let c = match typed.to_ascii_uppercase() {
                'B' => '8',
                'S' => '5',
                'Z' => '2',
                'U' => 'V',
                c => c,
            };
            match c {
                '0' | '1' | 'I' | 'L' | 'O' => return Err(CodeError::NeverUsed(typed)),
                c if u8::try_from(c).is_ok_and(|c| ALPHABET.contains(&c)) => code.push(c),
                _ => return Err(CodeError::NotACodeCharacter(typed)),
            }
        }
        if code.is_empty() {
            return Err(CodeError::Empty);
        }
        let Some(split) = code
            .len()
            .checked_sub(SECRET_LEN)
            .filter(|n| n >= PUBLIC_LEN.start())
        else {
            return Err(CodeError::TooShort);
        };
        if split > *PUBLIC_LEN.end() {
            return Err(CodeError::TooLong);
        }
        let (public, secret) = code.split_at(split);
        Ok(Self {
            public: public.to_owned(),
            secret: Zeroizing::new(secret.to_owned()),
        })
    }

    /// A new secret half for a public half.
    pub(crate) fn generate(public: String, rng: &mut Rng) -> Self {
        Self {
            public,
            secret: Zeroizing::new(random_characters(SECRET_LEN, rng)),
        }
    }

    /// The half that finds the receiver. Anyone may see it.
    pub fn public_half(&self) -> &str {
        &self.public
    }

    /// The half that never leaves the two devices.
    pub fn secret_half(&self) -> &str {
        &self.secret
    }

    /// The code as it is shown: `K7 4M9X`.
    pub fn grouped(&self) -> String {
        format!("{} {}", self.public, self.secret.as_str())
    }
}

/// Prints the public half only.
impl fmt::Debug for TypedCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "TypedCode({} ****)", self.public)
    }
}

fn is_separator(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '-' | '\u{ad}' | '\u{2010}'..='\u{2015}' | '\u{2212}' | '\u{200b}' | '\u{feff}'
        )
}

fn random_characters(len: usize, rng: &mut Rng) -> String {
    (0..len).map(|_| char::from(rng.pick(ALPHABET))).collect()
}

/// A public half for a receiver that no relay gives one.
pub(crate) fn local_public_half(rng: &mut Rng) -> String {
    random_characters(*PUBLIC_LEN.start(), rng)
}

/// Whether a text has the form of a public half.
pub fn is_public_half(text: &str) -> bool {
    PUBLIC_LEN.contains(&text.len()) && text.bytes().all(|b| ALPHABET.contains(&b))
}

// ---------------------------------------------------------------- links

/// The 16 random bytes in a QR code.
#[derive(Clone, PartialEq, Eq)]
pub struct PairingSecret(pub(crate) Zeroizing<[u8; 16]>);

impl PairingSecret {
    /// Known bytes.
    pub fn from_bytes(bytes: [u8; 16]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    pub(crate) fn random(rng: &mut Rng) -> Self {
        Self(Zeroizing::new(rng.bytes()))
    }

    /// The 16 bytes.
    pub fn as_bytes(&self) -> &[u8; 16] {
        &self.0
    }
}

impl fmt::Debug for PairingSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PairingSecret")
    }
}

/// What a QR code holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairingLink {
    /// The receiver.
    pub receiver: DeviceId,
    /// Its relay, or nothing when it has none.
    pub relay: Option<RelayAddress>,
    /// Direct addresses, as `<address>:<port>`.
    pub direct: Vec<String>,
    /// The secret from the fragment.
    pub secret: PairingSecret,
}

/// Why a text is not a pairing link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum LinkError {
    /// It is not a link to a receiver at all.
    #[error("this is not a pairing link")]
    NotALink,
    /// The device ID in it is malformed.
    #[error("the link names no valid device")]
    BadDevice,
    /// The part after `#` is missing. Some apps cut it off when a link is shared.
    #[error("the link has lost its secret")]
    NoSecret,
    /// The secret is malformed.
    #[error("the secret in the link is damaged")]
    BadSecret,
    /// The relay is missing where it has to be there, or malformed.
    #[error("the link names no valid relay")]
    BadRelay,
    /// There is neither a relay nor a direct address.
    #[error("the link says neither relay nor address")]
    NoWay,
}

impl PairingLink {
    /// Reads an `https`, `http` or `contrail` link.
    pub fn parse(text: &str) -> Result<Self, LinkError> {
        let (scheme, rest) = text.trim().split_once("://").ok_or(LinkError::NotALink)?;
        let (rest, fragment) = rest
            .split_once('#')
            .map_or((rest, None), |(a, b)| (a, Some(b)));
        let (place, query) = rest.split_once('?').unwrap_or((rest, ""));
        let (host, path) = place.split_once('/').ok_or(LinkError::NotALink)?;

        let scheme = scheme.to_ascii_lowercase();
        let (origin, device) = match scheme.as_str() {
            "contrail" if host.eq_ignore_ascii_case("c") => (None, path),
            "https" | "http" => {
                let device = path.strip_prefix("c/").ok_or(LinkError::NotALink)?;
                (Some(format!("{scheme}://{host}")), device)
            }
            _ => return Err(LinkError::NotALink),
        };
        let device = device.strip_suffix('/').unwrap_or(device);
        let receiver = DeviceId::parse(device).map_err(|_| LinkError::BadDevice)?;

        let relay = match (first(query, "r").ok_or(LinkError::BadRelay)?, origin) {
            (Some(relay), _) if relay.is_empty() => None,
            (Some(relay), _) | (None, Some(relay)) => {
                Some(RelayAddress::parse(&relay).map_err(|_| LinkError::BadRelay)?)
            }
            (None, None) => return Err(LinkError::BadRelay),
        };
        // An address that cannot be used is no reason to refuse the ones that can.
        let direct: Vec<String> = pairs(query)
            .filter(|(key, _)| key.as_deref() == Some("a"))
            .filter_map(|(_, value)| direct_address(&value?).ok())
            .collect();
        if relay.is_none() && direct.is_empty() {
            return Err(LinkError::NoWay);
        }

        let secret = first(fragment.unwrap_or_default(), "k").ok_or(LinkError::BadSecret)?;
        let secret = Zeroizing::new(
            secret
                .filter(|k| !k.is_empty())
                .ok_or(LinkError::NoSecret)?,
        );
        let mut bytes = Zeroizing::new([0; 16]);
        if secret.len() != 22
            || BASE64URL_NOPAD
                .decode_mut(secret.as_bytes(), &mut *bytes)
                .is_err()
        {
            return Err(LinkError::BadSecret);
        }
        Ok(Self {
            receiver,
            relay,
            direct,
            secret: PairingSecret(bytes),
        })
    }

    /// The `https` link, or `http` for a relay without encryption.
    pub fn to_url(&self) -> String {
        let origin = self
            .relay
            .as_ref()
            .map_or(NO_RELAY_ORIGIN.to_owned(), RelayAddress::origin);
        self.build(&format!("{origin}/c/"))
    }

    /// The link that opens the app.
    pub fn to_app_url(&self) -> String {
        self.build("contrail://c/")
    }

    fn build(&self, start: &str) -> String {
        let relay = self
            .relay
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default();
        let mut url = format!("{start}{}?r={}", self.receiver, encode(&relay));
        for address in &self.direct {
            url.push_str("&a=");
            url.push_str(&encode(address));
        }
        url.push_str("#k=");
        url.push_str(&BASE64URL_NOPAD.encode(self.secret.as_bytes()));
        url
    }
}

/// The parameters of a query string. `None` stands for a value that does not decode.
fn pairs(query: &str) -> impl Iterator<Item = (Option<String>, Option<String>)> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(key), decode(value))
        })
}

/// The first value of a parameter: `None` when it is damaged, `Some(None)` when it
/// is missing.
fn first(query: &str, name: &str) -> Option<Option<String>> {
    match pairs(query).find(|(key, _)| key.as_deref() == Some(name)) {
        None => Some(None),
        Some((_, value)) => value.map(Some),
    }
}

fn decode(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        out.push(match byte {
            b'+' => b' ',
            b'%' => {
                let digit = |b: Option<u8>| char::from(b?).to_digit(16);
                let (high, low) = (digit(bytes.next())?, digit(bytes.next())?);
                (high << 4 | low) as u8
            }
            byte => byte,
        });
    }
    String::from_utf8(out).ok()
}

/// Percent encoding of what would end or change a query value, and nothing more, to
/// keep the QR code small.
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => out.push(char::from(byte)),
            b'-' | b'.' | b'_' | b'~' | b':' | b'/' | b'[' | b']' => out.push(char::from(byte)),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

// ---------------------------------------------------------------- what a sender keeps

/// What a sender stores about a receiver it is paired with, or a guest of.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pairing {
    /// The receiver.
    pub receiver: DeviceId,
    /// Its keys. All trust rests on these.
    pub keys: PeerKeys,
    /// Its name, as it gave it.
    pub name: String,
    /// What it is, for an icon.
    pub kind: DeviceKind,
    /// Its relay, or nothing when it has none.
    pub relay: Option<RelayAddress>,
    /// Whether the receiver took this sender as a guest. Keep it no longer than the
    /// app or the browser tab lives.
    pub guest: bool,
}

/// Stored bytes are not a pairing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
#[error("the stored pairing is damaged or from a newer version")]
pub struct BadPairing;

impl Pairing {
    /// What to store.
    pub fn to_bytes(&self) -> Vec<u8> {
        Map::new()
            .with("v", 1)
            .with("idk", &self.keys.idk)
            .with("xpk", &self.keys.xpk)
            .with("name", &self.name)
            .with("kind", self.kind.as_str())
            .with_some(
                "relay",
                self.relay.as_ref().map(ToString::to_string).as_ref(),
            )
            .with("guest", self.guest)
            .encode()
    }

    /// Reads what [`Pairing::to_bytes`] wrote.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, BadPairing> {
        let read = || {
            let map = Map::decode(bytes).ok()?;
            if map.uint("v") != Ok(1) {
                return None;
            }
            let keys = PeerKeys {
                idk: map.array("idk").ok()?,
                xpk: map.array("xpk").ok()?,
            };
            Some(Self {
                receiver: keys.id(),
                keys,
                name: map.text("name").ok()?.to_owned(),
                kind: DeviceKind::parse(map.text("kind").ok()?),
                relay: match map.opt_text("relay").ok()? {
                    Some(relay) => Some(RelayAddress::parse(relay).ok()?),
                    None => None,
                },
                guest: map.bool("guest").ok()?,
            })
        };
        read().ok_or(BadPairing)
    }
}

// ---------------------------------------------------------------- the guess budget

/// How many wrong guesses at one typed code replace it.
pub const GUESSES_PER_CODE: u8 = 5;
const BUDGET: u8 = 10;
const REFILL: Millis = 15 * 60 * 1000;
const SLOW_REFILL: Millis = 4 * 60 * 60 * 1000;
const SLOW_AFTER: u32 = 100;

/// How many guesses at typed codes a receiver still allows (section 8.3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Budget {
    left: u8,
    /// Wrong guesses with no right one in between.
    streak: u32,
    /// When the next guess comes back. Without meaning while the budget is full.
    refill_at: Millis,
}

impl Budget {
    pub fn full() -> Self {
        Self {
            left: BUDGET,
            streak: 0,
            refill_at: 0,
        }
    }

    /// Goes on with a budget whose next refill was `until_refill` away, `elapsed` ago.
    pub fn restore(
        left: u64,
        streak: u64,
        until_refill: Millis,
        elapsed: Millis,
        now: Millis,
    ) -> Self {
        let mut budget = Self {
            left: left.min(u64::from(BUDGET)) as u8,
            streak: streak.min(u64::from(u32::MAX)) as u32,
            refill_at: 0,
        };
        let interval = budget.interval();
        let until_refill = until_refill.min(interval);
        budget.refill_at = now
            + match elapsed.checked_sub(until_refill) {
                None => until_refill - elapsed,
                Some(since) => {
                    let refills = 1 + since / interval;
                    let left = u64::from(budget.left).saturating_add(refills);
                    budget.left = left.min(u64::from(BUDGET)) as u8;
                    interval - since % interval
                }
            };
        budget
    }

    pub fn left(&self) -> u8 {
        self.left
    }

    pub fn streak(&self) -> u32 {
        self.streak
    }

    pub fn until_refill(&self, now: Millis) -> Millis {
        self.next_refill()
            .map_or(self.interval(), |at| at.saturating_sub(now))
    }

    fn interval(&self) -> Millis {
        if self.streak >= SLOW_AFTER {
            SLOW_REFILL
        } else {
            REFILL
        }
    }

    /// Adds the guesses that time has given back.
    pub fn refill(&mut self, now: Millis) {
        while self.next_refill().is_some_and(|at| at <= now) {
            self.left += 1;
            self.refill_at += self.interval();
        }
    }

    /// When the next guess comes back.
    pub fn next_refill(&self) -> Option<Millis> {
        (self.left < BUDGET).then_some(self.refill_at)
    }

    /// Takes a guess, and counts it as wrong until [`Budget::was_right`] says
    /// otherwise, so that a crash in between is no free guess. `false` when none is
    /// left.
    pub fn take(&mut self, now: Millis) -> bool {
        self.refill(now);
        if self.left == 0 {
            return false;
        }
        if self.left == BUDGET {
            self.refill_at = now + self.interval();
        }
        self.left -= 1;
        self.streak = self.streak.saturating_add(1);
        if self.streak == SLOW_AFTER {
            self.refill_at += SLOW_REFILL - REFILL;
        }
        true
    }

    pub fn was_right(&mut self, now: Millis) {
        self.left = (self.left + 1).min(BUDGET);
        self.streak = 0;
        self.refill_at = self.refill_at.min(now + REFILL);
    }

    pub fn is_empty(&self) -> bool {
        self.left == 0
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn each_mistake_in_a_code_has_its_own_error() {
        for (text, error) in [
            ("", CodeError::Empty),
            (" - ", CodeError::Empty),
            ("K7 4M9", CodeError::TooShort),
            ("K7 4M9O", CodeError::NeverUsed('O')),
            ("k7 4m9l", CodeError::NeverUsed('l')),
            ("K7 4M9!", CodeError::NotACodeCharacter('!')),
            ("K7 4M9\u{e9}", CodeError::NotACodeCharacter('\u{e9}')),
            (&"A".repeat(17), CodeError::TooLong),
        ] {
            assert_eq!(TypedCode::parse(text), Err(error), "{text:?}");
        }
    }

    #[test]
    fn made_codes_parse_and_hide_their_secret() {
        let mut rng = Rng::system();
        for _ in 0..200 {
            let code = TypedCode::generate(local_public_half(&mut rng), &mut rng);
            assert_eq!(TypedCode::parse(&code.grouped()), Ok(code.clone()));
            assert!(!format!("{code:?}").contains(code.secret_half()));
        }
    }

    #[test]
    fn links_say_what_is_wrong_with_them() {
        let id = "mfrggzdfmztwq2lknnwg";
        let k = "AAAAAAAAAAAAAAAAAAAAAA";
        for (url, error) in [
            ("hello".to_owned(), LinkError::NotALink),
            (
                format!("https://contrail.sh/{id}#k={k}"),
                LinkError::NotALink,
            ),
            (
                format!("https://contrail.sh/c/nope#k={k}"),
                LinkError::BadDevice,
            ),
            (format!("https://contrail.sh/c/{id}"), LinkError::NoSecret),
            (
                format!("https://contrail.sh/c/{id}#k=AAAA"),
                LinkError::BadSecret,
            ),
            (
                format!("https://contrail.sh/c/{id}#k=%zz"),
                LinkError::BadSecret,
            ),
            // 22 characters whose last bits are not zero.
            (
                format!("https://contrail.sh/c/{id}#k={}B", &k[1..]),
                LinkError::BadSecret,
            ),
            (format!("contrail://c/{id}#k={k}"), LinkError::BadRelay),
            (
                format!("https://contrail.sh/c/{id}?r=a%20b#k={k}"),
                LinkError::BadRelay,
            ),
            (
                format!("https://contrail.sh/c/{id}?r=#k={k}"),
                LinkError::NoWay,
            ),
            (
                format!("https://contrail.sh/c/{id}?r=&a=nonsense#k={k}"),
                LinkError::NoWay,
            ),
        ] {
            assert_eq!(PairingLink::parse(&url), Err(error), "{url}");
        }
    }

    #[test]
    fn both_forms_of_a_link_mean_the_same() {
        let link = PairingLink {
            receiver: DeviceId::parse("mfrggzdfmztwq2lknnwg").unwrap(),
            relay: Some(RelayAddress::parse("http://10.0.0.7:8080").unwrap()),
            direct: vec![
                "192.168.1.20:27272".to_owned(),
                "[fd00::20]:27272".to_owned(),
            ],
            secret: PairingSecret::from_bytes([0xfb; 16]),
        };
        assert_eq!(PairingLink::parse(&link.to_url()), Ok(link.clone()));
        assert_eq!(PairingLink::parse(&link.to_app_url()), Ok(link));
    }

    #[test]
    fn stored_pairings_come_back() {
        let keys = PeerKeys {
            idk: [1; 32],
            xpk: [2; 32],
        };
        let pairing = Pairing {
            receiver: keys.id(),
            keys,
            name: "Kitchen TV".to_owned(),
            kind: DeviceKind::Tv,
            relay: Some(RelayAddress::parse("contrail.sh").unwrap()),
            guest: false,
        };
        assert_eq!(Pairing::from_bytes(&pairing.to_bytes()), Ok(pairing));
        assert_eq!(Pairing::from_bytes(b"x"), Err(BadPairing));
    }

    #[test]
    fn a_budget_refills_by_one_each_quarter_of_an_hour() {
        let mut budget = Budget::full();
        assert_eq!(budget.next_refill(), None);
        assert!((0..10).all(|i| budget.take(1000 + i)));
        assert!(!budget.take(2000));
        assert_eq!(budget.next_refill(), Some(1000 + REFILL));
        assert!(!budget.take(999 + REFILL));
        assert!(budget.take(1000 + REFILL));
        assert!(!budget.take(1001 + REFILL));
        budget.refill(1000 + 40 * REFILL);
        assert_eq!(budget.left(), 10);
    }

    #[test]
    fn a_right_guess_gives_its_guess_back() {
        let mut budget = Budget::full();
        assert!((0..3).all(|_| budget.take(0)));
        assert_eq!((budget.left(), budget.streak()), (7, 3));
        assert!(budget.take(0));
        budget.was_right(0);
        assert_eq!((budget.left(), budget.streak()), (7, 0));
    }

    #[test]
    fn a_hundred_wrong_guesses_slow_the_refill() {
        let mut budget = Budget::full();
        let mut now = 0;
        while budget.streak() < 99 {
            now += REFILL;
            assert!(budget.take(now));
        }
        while budget.take(now) {}
        assert!(budget.next_refill().unwrap() > now + SLOW_REFILL - REFILL);
        let mut taken = 0;
        for _ in 0..24 * 4 {
            now += REFILL;
            taken += u32::from(budget.take(now));
        }
        assert_eq!(taken, 6);
        now = budget.next_refill().unwrap();
        assert!(budget.take(now));
        budget.was_right(now);
        assert_eq!(budget.next_refill(), Some(now + REFILL));
    }

    #[test]
    fn a_restart_changes_nothing() {
        let mut budget = Budget::full();
        while budget.take(1000) {}
        let restore = |elapsed| Budget::restore(0, 10, budget.until_refill(400_000), elapsed, 5);
        assert_eq!(budget.until_refill(400_000), 501_000);
        assert_eq!(
            (restore(0).left(), restore(0).next_refill()),
            (0, Some(501_005))
        );
        assert_eq!(
            (restore(1000).left(), restore(1000).next_refill()),
            (0, Some(500_005))
        );
        assert_eq!(
            (restore(501_000).left(), restore(501_000).next_refill()),
            (1, Some(5 + REFILL))
        );
        assert_eq!(restore(24 * 60 * 60 * 1000).left(), 10);
        assert_eq!(
            Budget::restore(0, 100, SLOW_REFILL, 24 * 60 * 60 * 1000, 5).left(),
            6
        );
    }
}
