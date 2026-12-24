//! The part of CBOR (RFC 8949) that the protocol uses.
//!
//! The writer produces core deterministic encoding. The reader takes any valid
//! CBOR with definite lengths and text for keys, because PROTOCOL.md section 2 asks
//! for that, and refuses duplicate keys, trailing bytes and deep nesting. Values that version 1
//! has no use for (floating point numbers, tags, `undefined`) are kept as
//! [`Value::Foreign`]: harmless in a field nobody knows, and an error in one that
//! somebody does.

use core::fmt;

use thiserror::Error;

/// How deep arrays, maps and tags may be nested. PROTOCOL.md section 2 asks for no
/// less, and version 1 needs five levels.
const MAX_DEPTH: usize = 64;

/// One CBOR value.
#[derive(Clone, PartialEq, Eq)]
pub enum Value {
    /// An unsigned integer.
    Uint(u64),
    /// A negative integer, stored as CBOR does: the value is `-1 - n`.
    Negative(u64),
    /// A byte string.
    Bytes(Vec<u8>),
    /// A text string.
    Text(String),
    /// An array.
    Array(Vec<Value>),
    /// A map with text keys.
    Map(Map),
    /// `true` or `false`.
    Bool(bool),
    /// `null`.
    Null,
    /// A well-formed value of a kind that version 1 does not use, as it was encoded.
    Foreign(Vec<u8>),
}

/// Why bytes are not a CBOR value the protocol accepts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Error)]
pub enum CborError {
    /// The data stops in the middle of a value.
    #[error("the data is cut short")]
    CutShort,
    /// There is something after the value.
    #[error("there are bytes after the end")]
    Trailing,
    /// A map has the same key twice.
    #[error("a map has the same key twice")]
    DuplicateKey,
    /// A map has a key that is not text.
    #[error("a map has a key that is not text")]
    KeyNotText,
    /// An indefinite length, or a head that RFC 8949 reserves.
    #[error("a length is indefinite or reserved")]
    BadLength,
    /// A text string is not UTF-8.
    #[error("a text is not UTF-8")]
    NotUtf8,
    /// Arrays or maps are nested too deeply.
    #[error("the value is nested too deeply")]
    TooDeep,
    /// The value is valid but is not a map.
    #[error("the value is not a map")]
    NotAMap,
}

/// A field that a structure needs is missing or has the wrong type.
#[derive(Clone, Debug, PartialEq, Eq, Error)]
#[error("the field {0:?} is missing or malformed")]
pub struct BadField(pub String);

impl BadField {
    /// Names the field.
    pub fn new(name: &str) -> Self {
        Self(name.to_owned())
    }
}

impl Value {
    /// The deterministic encoding.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut Vec<u8>) {
        match self {
            Self::Uint(n) => head(out, 0, *n),
            Self::Negative(n) => head(out, 1, *n),
            Self::Bytes(b) => {
                head(out, 2, b.len() as u64);
                out.extend_from_slice(b);
            }
            Self::Text(t) => {
                head(out, 3, t.len() as u64);
                out.extend_from_slice(t.as_bytes());
            }
            Self::Array(items) => {
                head(out, 4, items.len() as u64);
                for item in items {
                    item.write(out);
                }
            }
            Self::Map(map) => {
                head(out, 5, map.0.len() as u64);
                for (key, value) in &map.0 {
                    head(out, 3, key.len() as u64);
                    out.extend_from_slice(key.as_bytes());
                    value.write(out);
                }
            }
            Self::Bool(false) => out.push(0xf4),
            Self::Bool(true) => out.push(0xf5),
            Self::Null => out.push(0xf6),
            Self::Foreign(raw) => out.extend_from_slice(raw),
        }
    }

    /// Reads exactly one value.
    pub fn decode(bytes: &[u8]) -> Result<Self, CborError> {
        let mut reader = Reader { bytes, at: 0 };
        let value = reader.value(0)?;
        if reader.at == bytes.len() {
            Ok(value)
        } else {
            Err(CborError::Trailing)
        }
    }
}

/// `cbor([...])` of PROTOCOL.md section 2: what is signed, hashed or bound.
pub fn labelled(label: &str, parts: &[Value]) -> Vec<u8> {
    let mut items = Vec::with_capacity(parts.len() + 1);
    items.push(Value::from(label));
    items.extend_from_slice(parts);
    Value::Array(items).encode()
}

fn head(out: &mut Vec<u8>, major: u8, n: u64) {
    let major = major << 5;
    match n {
        0..=23 => out.push(major | n as u8),
        24..=0xff => out.extend_from_slice(&[major | 24, n as u8]),
        0x100..=0xffff => {
            out.push(major | 25);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        0x1_0000..=0xffff_ffff => {
            out.push(major | 26);
            out.extend_from_slice(&(n as u32).to_be_bytes());
        }
        _ => {
            out.push(major | 27);
            out.extend_from_slice(&n.to_be_bytes());
        }
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, len: u64) -> Result<&'a [u8], CborError> {
        let rest = self.bytes.get(self.at..).unwrap_or_default();
        let taken = usize::try_from(len)
            .ok()
            .and_then(|len| rest.get(..len))
            .ok_or(CborError::CutShort)?;
        self.at += taken.len();
        Ok(taken)
    }

    /// The major type, the additional information and the argument.
    fn head(&mut self) -> Result<(u8, u8, u64), CborError> {
        let first = self.take(1)?[0];
        let (major, info) = (first >> 5, first & 0x1f);
        let argument = match info {
            0..=23 => u64::from(info),
            24..=27 => self
                .take(1 << (info - 24))?
                .iter()
                .fold(0, |n, byte| n << 8 | u64::from(*byte)),
            _ => return Err(CborError::BadLength),
        };
        Ok((major, info, argument))
    }

    fn text(&mut self, len: u64) -> Result<String, CborError> {
        core::str::from_utf8(self.take(len)?)
            .map(str::to_owned)
            .map_err(|_| CborError::NotUtf8)
    }

    fn value(&mut self, depth: usize) -> Result<Value, CborError> {
        if depth > MAX_DEPTH {
            return Err(CborError::TooDeep);
        }
        let start = self.at;
        let (major, info, n) = self.head()?;
        Ok(match major {
            0 => Value::Uint(n),
            1 => Value::Negative(n),
            2 => Value::Bytes(self.take(n)?.to_vec()),
            3 => Value::Text(self.text(n)?),
            4 => {
                let mut items = Vec::new();
                for _ in 0..n {
                    items.push(self.value(depth + 1)?);
                }
                Value::Array(items)
            }
            5 => Value::Map(self.map(n, depth)?),
            6 => {
                self.value(depth + 1)?;
                Value::Foreign(self.bytes[start..self.at].to_vec())
            }
            _ => match (info, n) {
                (20, _) => Value::Bool(false),
                (21, _) => Value::Bool(true),
                (22, _) => Value::Null,
                // RFC 8949 section 3.3: simple values below 32 have a one byte form only.
                (24, 0..32) => return Err(CborError::BadLength),
                _ => Value::Foreign(self.bytes[start..self.at].to_vec()),
            },
        })
    }

    fn map(&mut self, entries: u64, depth: usize) -> Result<Map, CborError> {
        let mut fields = Vec::new();
        for _ in 0..entries {
            let Value::Text(key) = self.value(depth + 1)? else {
                return Err(CborError::KeyNotText);
            };
            fields.push((key, self.value(depth + 1)?));
        }
        // Once, at the end: putting each one in its place would let 64 KB of them in
        // the wrong order take a tenth of a second.
        fields.sort_unstable_by(|(a, _), (b, _)| order(a).cmp(&order(b)));
        if fields.is_sorted_by(|(a, _), (b, _)| a != b) {
            Ok(Map(fields))
        } else {
            Err(CborError::DuplicateKey)
        }
    }
}

// Shorter keys come first because their length is what the encoding starts with.
fn order(key: &str) -> (usize, &str) {
    (key.len(), key)
}

/// A map with text keys, in the order the encoding wants.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Map(Vec<(String, Value)>);

impl Map {
    /// An empty map.
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads a map and nothing else.
    pub fn decode(bytes: &[u8]) -> Result<Self, CborError> {
        match Value::decode(bytes)? {
            Value::Map(map) => Ok(map),
            _ => Err(CborError::NotAMap),
        }
    }

    /// The deterministic encoding.
    pub fn encode(&self) -> Vec<u8> {
        Value::Map(self.clone()).encode()
    }

    fn find(&self, key: &str) -> Result<usize, usize> {
        self.0.binary_search_by(|(k, _)| order(k).cmp(&order(key)))
    }

    /// Sets a field, replacing what was there.
    pub fn set(&mut self, key: &str, value: impl Into<Value>) {
        let value = value.into();
        match self.find(key) {
            Ok(at) => self.0[at].1 = value,
            Err(at) => self.0.insert(at, (key.to_owned(), value)),
        }
    }

    /// [`Map::set`] that can be chained.
    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.set(key, value);
        self
    }

    /// [`Map::with`] for a field that is left out when it has no value.
    pub fn with_some(self, key: &str, value: Option<impl Into<Value>>) -> Self {
        match value {
            Some(value) => self.with(key, value),
            None => self,
        }
    }

    /// The value of a field.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.find(key).ok().map(|at| &self.0[at].1)
    }

    /// Every field, in encoding order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.0.iter().map(|(key, value)| (key.as_str(), value))
    }

    /// Whether there are no fields.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn typed<'a, T>(
        &'a self,
        key: &str,
        read: impl FnOnce(&'a Value) -> Option<T>,
    ) -> Result<Option<T>, BadField> {
        match self.get(key) {
            None => Ok(None),
            Some(value) => read(value).map(Some).ok_or_else(|| BadField::new(key)),
        }
    }

    /// An unsigned integer that may be missing.
    pub fn opt_uint(&self, key: &str) -> Result<Option<u64>, BadField> {
        self.typed(key, |v| {
            if let Value::Uint(n) = v {
                Some(*n)
            } else {
                None
            }
        })
    }

    /// An unsigned integer.
    pub fn uint(&self, key: &str) -> Result<u64, BadField> {
        self.opt_uint(key)?.ok_or_else(|| BadField::new(key))
    }

    /// A text that may be missing.
    pub fn opt_text(&self, key: &str) -> Result<Option<&str>, BadField> {
        self.typed(key, |v| {
            if let Value::Text(t) = v {
                Some(t.as_str())
            } else {
                None
            }
        })
    }

    /// A text.
    pub fn text(&self, key: &str) -> Result<&str, BadField> {
        self.opt_text(key)?.ok_or_else(|| BadField::new(key))
    }

    /// A byte string that may be missing.
    pub fn opt_bytes(&self, key: &str) -> Result<Option<&[u8]>, BadField> {
        self.typed(key, |v| {
            if let Value::Bytes(b) = v {
                Some(b.as_slice())
            } else {
                None
            }
        })
    }

    /// A byte string.
    pub fn bytes(&self, key: &str) -> Result<&[u8], BadField> {
        self.opt_bytes(key)?.ok_or_else(|| BadField::new(key))
    }

    /// A byte string of `N` bytes.
    pub fn array<const N: usize>(&self, key: &str) -> Result<[u8; N], BadField> {
        self.bytes(key)?.try_into().map_err(|_| BadField::new(key))
    }

    /// `true` or `false`, that may be missing.
    pub fn opt_bool(&self, key: &str) -> Result<Option<bool>, BadField> {
        self.typed(key, |v| {
            if let Value::Bool(b) = v {
                Some(*b)
            } else {
                None
            }
        })
    }

    /// `true` or `false`.
    pub fn bool(&self, key: &str) -> Result<bool, BadField> {
        self.opt_bool(key)?.ok_or_else(|| BadField::new(key))
    }

    /// A map that may be missing.
    pub fn opt_map(&self, key: &str) -> Result<Option<&Map>, BadField> {
        self.typed(key, |v| if let Value::Map(m) = v { Some(m) } else { None })
    }

    /// A list that may be missing, which is the same as an empty one.
    pub fn list(&self, key: &str) -> Result<&[Value], BadField> {
        Ok(self
            .typed(key, |v| {
                if let Value::Array(a) = v {
                    Some(a.as_slice())
                } else {
                    None
                }
            })?
            .unwrap_or_default())
    }

    /// The texts in a list. Anything else in it is an unknown value, and is skipped.
    pub fn texts(&self, key: &str) -> Result<Vec<String>, BadField> {
        let texts = self.list(key)?.iter();
        Ok(texts
            .filter_map(|v| {
                if let Value::Text(t) = v {
                    Some(t.clone())
                } else {
                    None
                }
            })
            .collect())
    }

    /// The unsigned integers in a list. Anything else in it is skipped.
    pub fn uints(&self, key: &str) -> Result<Vec<u64>, BadField> {
        let uints = self.list(key)?.iter();
        Ok(uints
            .filter_map(|v| {
                if let Value::Uint(n) = v {
                    Some(*n)
                } else {
                    None
                }
            })
            .collect())
    }
}

impl From<u64> for Value {
    fn from(n: u64) -> Self {
        Self::Uint(n)
    }
}

impl From<bool> for Value {
    fn from(b: bool) -> Self {
        Self::Bool(b)
    }
}

impl From<&str> for Value {
    fn from(t: &str) -> Self {
        Self::Text(t.to_owned())
    }
}

impl From<&String> for Value {
    fn from(t: &String) -> Self {
        Self::Text(t.clone())
    }
}

impl From<&[u8]> for Value {
    fn from(b: &[u8]) -> Self {
        Self::Bytes(b.to_vec())
    }
}

impl<const N: usize> From<&[u8; N]> for Value {
    fn from(b: &[u8; N]) -> Self {
        Self::Bytes(b.to_vec())
    }
}

impl From<Map> for Value {
    fn from(m: Map) -> Self {
        Self::Map(m)
    }
}

impl From<&[String]> for Value {
    fn from(texts: &[String]) -> Self {
        Self::Array(texts.iter().map(Self::from).collect())
    }
}

impl From<&[u64]> for Value {
    fn from(uints: &[u64]) -> Self {
        Self::Array(uints.iter().copied().map(Self::from).collect())
    }
}

impl From<Vec<Value>> for Value {
    fn from(items: Vec<Value>) -> Self {
        Self::Array(items)
    }
}

impl fmt::Debug for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Uint(n) => write!(f, "{n}"),
            Self::Negative(n) => write!(f, "{}", -1 - i128::from(*n)),
            Self::Bytes(b) => write!(f, "h'{}'", data_encoding::HEXLOWER.encode(b)),
            Self::Text(t) => write!(f, "{t:?}"),
            Self::Array(items) => f.debug_list().entries(items).finish(),
            Self::Map(map) => map.fmt(f),
            Self::Bool(b) => write!(f, "{b}"),
            Self::Null => f.write_str("null"),
            Self::Foreign(raw) => write!(f, "foreign({})", data_encoding::HEXLOWER.encode(raw)),
        }
    }
}

impl fmt::Debug for Map {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_map().entries(self.iter()).finish()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    fn hex(text: &str) -> Vec<u8> {
        data_encoding::HEXLOWER.decode(text.as_bytes()).unwrap()
    }

    // RFC 8949, appendix A.
    #[test]
    fn encodes_and_decodes_the_rfc_examples() {
        for (n, encoded) in [
            (0, "00"),
            (23, "17"),
            (24, "1818"),
            (100, "1864"),
            (1000, "1903e8"),
            (1_000_000, "1a000f4240"),
            (1_000_000_000_000, "1b000000e8d4a51000"),
            (u64::MAX, "1bffffffffffffffff"),
        ] {
            assert_eq!(Value::Uint(n).encode(), hex(encoded));
            assert_eq!(Value::decode(&hex(encoded)), Ok(Value::Uint(n)));
        }
        assert_eq!(Value::decode(&hex("3903e7")), Ok(Value::Negative(999)));
        assert_eq!(
            Value::decode(&hex("64f0908591")),
            Ok(Value::from("\u{10151}"))
        );
        let nested = Value::decode(&hex("a26161016162820203")).unwrap();
        assert_eq!(nested.encode(), hex("a26161016162820203"));
        assert_eq!(format!("{nested:?}"), r#"{"a": 1, "b": [2, 3]}"#);
    }

    /// 64 KB from a stranger must not cost more than reading 64 KB.
    #[test]
    fn many_keys_in_the_worst_order_are_read_quickly() {
        let mut bytes = vec![0xb9];
        bytes.extend_from_slice(&13_000u16.to_be_bytes());
        for n in (0..13_000u32).rev() {
            bytes.push(0x63);
            bytes.extend([18, 12, 6].map(|shift| b'0' + (n >> (shift - 6) & 0x3f) as u8));
            bytes.push(0);
        }
        let start = std::time::Instant::now();
        assert_eq!(Map::decode(&bytes).unwrap().iter().count(), 13_000);
        assert!(start.elapsed().as_millis() < 500);
    }

    #[test]
    fn keys_are_written_shortest_first_and_read_in_any_order() {
        let map = Map::new()
            .with("seq", 1)
            .with("v", 2)
            .with("to", 3)
            .with("ch", 4);
        assert_eq!(map.encode(), hex("a46176026263680462746f036373657101"));
        let keys: Vec<_> = map.iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["v", "ch", "to", "seq"]);
        assert_eq!(
            Map::decode(&hex("a263736571016176182a")).unwrap().uint("v"),
            Ok(42)
        );
    }

    #[test]
    fn refuses_what_is_not_definite_or_not_unique_or_not_text() {
        for (bytes, error) in [
            ("", CborError::CutShort),
            ("a1", CborError::CutShort),
            ("62 61", CborError::CutShort),
            ("0000", CborError::Trailing),
            ("a2616101616102", CborError::DuplicateKey),
            ("a261610178016102", CborError::DuplicateKey),
            ("a10101", CborError::KeyNotText),
            ("a1810100", CborError::KeyNotText),
            ("bf616101ff", CborError::BadLength),
            ("9fff", CborError::BadLength),
            ("5f4101ff", CborError::BadLength),
            ("1c", CborError::BadLength),
            ("f818", CborError::BadLength),
            ("62c328", CborError::NotUtf8),
            ("9bffffffffffffffff", CborError::CutShort),
            ("5bffffffffffffffff00", CborError::CutShort),
        ] {
            assert_eq!(
                Value::decode(&hex(&bytes.replace(' ', ""))),
                Err(error),
                "{bytes}"
            );
        }
        let nested = |levels: usize| [vec![0x81; levels], vec![0]].concat();
        assert!(Value::decode(&nested(64)).is_ok());
        assert_eq!(Value::decode(&nested(65)), Err(CborError::TooDeep));
        assert_eq!(Value::decode(&[0x81; 100_000]), Err(CborError::TooDeep));
    }

    #[test]
    fn values_nobody_uses_pass_in_unknown_fields_and_fail_in_known_ones() {
        // {"n": 1.5, "t": 0("x"), "u": undefined, "v": 1}
        let map = Map::decode(&hex("a4616ef93e006174c061786175f7617601")).unwrap();
        assert_eq!(map.uint("v"), Ok(1));
        assert_eq!(map.uint("n"), Err(BadField::new("n")));
        assert_eq!(map.opt_text("t"), Err(BadField::new("t")));
        assert_eq!(map.encode(), hex("a4616ef93e006174c061786175f7617601"));
    }

    #[test]
    fn any_bytes_are_a_value_or_an_error() {
        let mut rng = Rng::seeded_for_tests(7);
        for _ in 0..20_000 {
            let len = rng.below(40) as usize;
            let mut bytes = vec![0; len];
            rng.fill(&mut bytes);
            if let Ok(value) = Value::decode(&bytes) {
                assert_eq!(Value::decode(&value.encode()), Ok(value));
            }
        }
    }
}
