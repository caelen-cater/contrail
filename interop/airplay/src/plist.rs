//! Apple's binary property lists, as far as AirPlay needs them.
//!
//! Reading has limits that the format lacks. Its lists name their members by number, so a
//! few hundred bytes from a stranger could stand for more values than there is memory.

/// How many values one list may stand for, and how deep they may lie in each other.
const MAX_VALUES: usize = 10_000;
const MAX_DEPTH: usize = 32;

const HEAD: &[u8] = b"bplist00";
const TRAILER: usize = 32;

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Bool(bool),
    /// Larger numbers without a sign have the same bits.
    Whole(i64),
    Real(f64),
    Text(String),
    Data(Vec<u8>),
    List(Vec<Value>),
    Map(Map),
    /// A date, or something else that nobody here asks for.
    Other,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Map(Vec<(String, Value)>);

macro_rules! from {
    ($($kind:ty => $value:expr),* $(,)?) => {
        $(impl From<$kind> for Value {
            fn from(value: $kind) -> Self {
                #[allow(clippy::redundant_closure_call)]
                $value(value)
            }
        })*
    };
}

from! {
    bool => Self::Bool,
    i64 => Self::Whole,
    f64 => Self::Real,
    &str => |text: &str| Self::Text(text.to_owned()),
    String => Self::Text,
    Vec<u8> => Self::Data,
    Map => Self::Map,
}

impl<const N: usize> From<[(&str, Value); N]> for Map {
    fn from(entries: [(&str, Value); N]) -> Self {
        let entries = entries.into_iter();
        Self(
            entries
                .map(|(name, value)| (name.to_owned(), value))
                .collect(),
        )
    }
}

impl Map {
    pub fn set(&mut self, name: &str, value: impl Into<Value>) {
        self.0.push((name.to_owned(), value.into()));
    }

    pub fn get(&self, name: &str) -> Option<&Value> {
        let mut entries = self.0.iter();
        entries
            .find(|(found, _)| found == name)
            .map(|(_, value)| value)
    }

    pub fn text(&self, name: &str) -> Option<&str> {
        match self.get(name)? {
            Value::Text(text) => Some(text),
            _ => None,
        }
    }

    pub fn map(&self, name: &str) -> Option<&Self> {
        match self.get(name)? {
            Value::Map(map) => Some(map),
            _ => None,
        }
    }

    pub fn list(&self, name: &str) -> &[Value] {
        match self.get(name) {
            Some(Value::List(list)) => list,
            _ => &[],
        }
    }

    pub fn data(&self, name: &str) -> Option<&[u8]> {
        match self.get(name)? {
            Value::Data(data) => Some(data),
            _ => None,
        }
    }

    pub fn whole(&self, name: &str) -> Option<i64> {
        match self.get(name)? {
            Value::Whole(number) => Some(*number),
            _ => None,
        }
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        match self.get(name)? {
            Value::Real(number) => Some(*number).filter(|number| number.is_finite()),
            Value::Whole(number) => Some(*number as f64),
            _ => None,
        }
    }

    pub fn is(&self, name: &str) -> bool {
        matches!(self.get(name), Some(Value::Bool(true)))
    }
}

// ---------------------------------------------------------------- reading

struct Reader<'a> {
    bytes: &'a [u8],
    objects: &'a [u8],
    offsets: &'a [u8],
    offset_size: usize,
    name_size: usize,
    left: usize,
}

fn number(bytes: &[u8]) -> Option<usize> {
    let number = bytes.iter().try_fold(0_u64, |sum, byte| {
        (sum >> 56 == 0).then_some(sum << 8 | u64::from(*byte))
    });
    usize::try_from(number?).ok()
}

pub fn read(bytes: &[u8]) -> Option<Map> {
    let (rest, trailer) = bytes.split_at_checked(bytes.len().checked_sub(TRAILER)?)?;
    rest.starts_with(HEAD).then_some(())?;
    let (offset_size, name_size) = (trailer[6].into(), trailer[7].into());
    let count = number(&trailer[8..16])?;
    let table = number(&trailer[24..32])?;
    let is_size = |size| (1..=8).contains(&size);
    if !is_size(offset_size) || !is_size(name_size) {
        return None;
    }
    let (objects, offsets) = rest.split_at_checked(table)?;
    let mut reader = Reader {
        bytes,
        objects,
        offsets: offsets.get(..count.checked_mul(offset_size)?)?,
        offset_size,
        name_size,
        left: MAX_VALUES,
    };
    match reader.object(number(&trailer[16..24])?, 0)? {
        Value::Map(map) => Some(map),
        _ => None,
    }
}

impl Reader<'_> {
    fn object(&mut self, name: usize, depth: usize) -> Option<Value> {
        self.left = self.left.checked_sub(1)?;
        if depth > MAX_DEPTH {
            return None;
        }
        let from = name.checked_mul(self.offset_size)?;
        let offset = self.offsets.get(from..from + self.offset_size)?;
        let offset = number(offset)?;
        let (marker, rest) = self.objects.get(offset..)?.split_first()?;
        let (kind, size) = (marker >> 4, usize::from(marker & 0xf));
        Some(match kind {
            0 => match size {
                8 => Value::Bool(false),
                9 => Value::Bool(true),
                _ => Value::Other,
            },
            1 => {
                let bytes = rest.get(..1 << size)?;
                // Sixteen bytes hold a number that needs all bits of eight.
                let last = bytes.last_chunk::<8>().copied();
                let short = || number(bytes).map(|number| number as i64);
                Value::Whole(last.map(i64::from_be_bytes).or_else(short)?)
            }
            2 => match rest.get(..1 << size)? {
                bytes @ [_, _, _, _] => {
                    Value::Real(f32::from_be_bytes(bytes.try_into().ok()?).into())
                }
                bytes => Value::Real(f64::from_be_bytes(bytes.try_into().ok()?)),
            },
            4..=6 | 0xa | 0xd => {
                let (count, rest) = self.count(size, rest)?;
                match kind {
                    4 => Value::Data(rest.get(..count)?.to_vec()),
                    5 => Value::Text(rest.get(..count)?.iter().copied().map(char::from).collect()),
                    6 => {
                        let units = rest.get(..count.checked_mul(2)?)?.chunks_exact(2);
                        let units: Vec<_> = units
                            .map(|unit| u16::from_be_bytes([unit[0], unit[1]]))
                            .collect();
                        Value::Text(String::from_utf16_lossy(&units))
                    }
                    0xa => Value::List(self.members(rest, 0, count, depth)?),
                    _ => {
                        let names = self.members(rest, 0, count, depth)?;
                        let values = self.members(rest, count, count, depth)?;
                        let entries = names.into_iter().zip(values);
                        let named = entries.filter_map(|(name, value)| match name {
                            Value::Text(name) => Some((name, value)),
                            _ => None,
                        });
                        Value::Map(Map(named.collect()))
                    }
                }
            }
            _ => Value::Other,
        })
    }

    /// How many there are of something, and what comes behind that.
    fn count<'a>(&self, size: usize, rest: &'a [u8]) -> Option<(usize, &'a [u8])> {
        if size != 0xf {
            return Some((size, rest));
        }
        let (marker, rest) = rest.split_first()?;
        let (count, rest) = rest.split_at_checked(1 << (marker & 0xf))?;
        (marker >> 4 == 1).then_some((number(count)?, rest))
    }

    fn members(
        &mut self,
        names: &[u8],
        from: usize,
        count: usize,
        depth: usize,
    ) -> Option<Vec<Value>> {
        if count > self.left || count > self.bytes.len() {
            return None;
        }
        (from..from + count)
            .map(|at| {
                let from = at.checked_mul(self.name_size)?;
                let name = number(names.get(from..from + self.name_size)?)?;
                self.object(name, depth + 1)
            })
            .collect()
    }
}

// ---------------------------------------------------------------- writing

pub fn write(map: &Map) -> Vec<u8> {
    let mut objects = Vec::new();
    collect(&Value::Map(map.clone()), &mut objects);
    let mut bytes = HEAD.to_vec();
    let mut offsets = Vec::new();
    for object in &objects {
        offsets.push(bytes.len() as u32);
        bytes.extend(object);
    }
    let table = bytes.len() as u64;
    for offset in &offsets {
        bytes.extend(offset.to_be_bytes());
    }
    bytes.extend([0, 0, 0, 0, 0, 0, 4, 2]);
    bytes.extend((objects.len() as u64).to_be_bytes());
    bytes.extend([0; 8]);
    bytes.extend(table.to_be_bytes());
    bytes
}

fn head(kind: u8, count: usize) -> Vec<u8> {
    match count {
        0..=14 => vec![kind << 4 | count as u8],
        _ => [&[kind << 4 | 0xf, 0x12][..], &(count as u32).to_be_bytes()].concat(),
    }
}

/// Puts a value into the table behind the others, and everything in it, and gives its
/// number. Nothing this sender says has as many as a number of two bytes can count.
fn collect(value: &Value, objects: &mut Vec<Vec<u8>>) -> u16 {
    let number = objects.len();
    objects.push(Vec::new());
    let mut names = |values: &mut dyn Iterator<Item = &Value>| -> Vec<u8> {
        let mut names = Vec::new();
        for value in values {
            names.extend(collect(value, objects).to_be_bytes());
        }
        names
    };
    let bytes = match value {
        Value::Bool(false) => vec![0x08],
        Value::Bool(true) => vec![0x09],
        Value::Whole(number) => [&[0x13][..], &number.to_be_bytes()].concat(),
        Value::Real(number) => [&[0x23][..], &number.to_be_bytes()].concat(),
        Value::Text(text) if text.is_ascii() => {
            [head(5, text.len()), text.as_bytes().to_vec()].concat()
        }
        Value::Text(text) => {
            let units: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
            [head(6, units.len() / 2), units].concat()
        }
        Value::Data(data) => [head(4, data.len()), data.clone()].concat(),
        Value::List(list) => [head(0xa, list.len()), names(&mut list.iter())].concat(),
        Value::Map(Map(entries)) => {
            let keys: Vec<Value> = entries
                .iter()
                .map(|(name, _)| name.clone().into())
                .collect();
            let mut all = head(0xd, entries.len());
            all.extend(names(&mut keys.iter()));
            all.extend(names(&mut entries.iter().map(|(_, value)| value)));
            all
        }
        Value::Other => vec![0x00],
    };
    objects[number] = bytes;
    number as u16
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn what_is_written_can_be_read() {
        let stream = Map::from([("type", 130_i64.into())]);
        let map = Map::from([
            ("yes", true.into()),
            ("no", false.into()),
            ("port", 7000_i64.into()),
            ("clock", (-6_144_091_866_766_770_166_i64).into()),
            ("rate", 1.5.into()),
            ("name", "Küche 📺".into()),
            ("long", "a".repeat(400).into()),
            ("key", vec![1, 2, 3].into()),
            ("streams", Value::List(vec![Value::Map(stream)])),
        ]);
        let bytes = write(&map);
        assert_eq!(read(&bytes), Some(map.clone()));
        for end in 0..bytes.len() {
            assert_eq!(read(&bytes[..end]), None);
        }
        let Value::Map(stream) = &map.list("streams")[0] else {
            panic!("not a map");
        };
        assert_eq!(stream.whole("type"), Some(130));
        assert_eq!(map.number("port"), Some(7000.0));
        assert!(map.is("yes") && !map.is("no") && !map.is("other"));
    }

    /// Each list names the next one twice, so the last is there 2^30 times.
    #[test]
    fn a_small_list_cannot_stand_for_a_huge_one() {
        let mut bytes = HEAD.to_vec();
        let mut offsets = vec![bytes.len() as u8];
        bytes.extend([0xd1, 1, 2]);
        offsets.push(bytes.len() as u8);
        bytes.extend([0x51, b'a']);
        for next in 3..33 {
            offsets.push(bytes.len() as u8);
            bytes.extend([0xa2, next, next]);
        }
        offsets.push(bytes.len() as u8);
        bytes.push(0x09);
        let table = bytes.len() as u8;
        bytes.extend(&offsets);
        bytes.extend([0, 0, 0, 0, 0, 0, 1, 1]);
        bytes.extend((offsets.len() as u64).to_be_bytes());
        bytes.extend([0; 15]);
        bytes.push(table);
        assert_eq!(read(&bytes), None);
    }

    #[test]
    fn nonsense_is_nothing_and_does_no_harm() {
        let map = Map::from([("a", Value::List(vec![true.into(), "b".into()]))]);
        let good = write(&map);
        let mut rng = contrail_core::rng::Rng::seeded_for_tests(1);
        for _ in 0..20_000 {
            let mut bytes = good.clone();
            for _ in 0..=rng.below(3) {
                let at = rng.below(bytes.len() as u32) as usize;
                bytes[at] = rng.below(256) as u8;
            }
            let _ = read(&bytes);
        }
    }
}
