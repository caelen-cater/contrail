//! The lists of values that HomeKit pairing is made of: a type, a length and a value,
//! where a value longer than 255 bytes goes on in the next one of its type.

pub const METHOD: u8 = 0x00;
pub const IDENTIFIER: u8 = 0x01;
pub const SALT: u8 = 0x02;
pub const PUBLIC_KEY: u8 = 0x03;
pub const PROOF: u8 = 0x04;
pub const ENCRYPTED: u8 = 0x05;
pub const STATE: u8 = 0x06;
pub const ERROR: u8 = 0x07;
pub const SIGNATURE: u8 = 0x0a;
pub const NAME: u8 = 0x11;
pub const FLAGS: u8 = 0x13;

pub struct Tlv(Vec<(u8, Vec<u8>)>);

impl Tlv {
    pub fn read(mut bytes: &[u8]) -> Option<Self> {
        let mut values: Vec<(u8, Vec<u8>)> = Vec::new();
        let mut goes_on = false;
        while let [kind, length, rest @ ..] = bytes {
            let (value, rest) = rest.split_at_checked(usize::from(*length))?;
            match values.last_mut() {
                Some((last, whole)) if goes_on && last == kind => whole.extend(value),
                _ => values.push((*kind, value.to_vec())),
            }
            goes_on = *length == 255;
            bytes = rest;
        }
        bytes.is_empty().then_some(Self(values))
    }

    pub fn get(&self, kind: u8) -> Option<&[u8]> {
        let mut values = self.0.iter();
        values
            .find(|(found, _)| *found == kind)
            .map(|(_, value)| value.as_slice())
    }

    pub fn fixed<const N: usize>(&self, kind: u8) -> Option<[u8; N]> {
        self.get(kind)?.try_into().ok()
    }
}

pub fn write(values: &[(u8, &[u8])]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for (kind, value) in values {
        for part in value.chunks(255) {
            bytes.extend([*kind, part.len() as u8]);
            bytes.extend(part);
        }
    }
    bytes
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn a_long_value_goes_on_in_the_next() {
        let key = [7; 384];
        let bytes = write(&[(STATE, &[2]), (PUBLIC_KEY, &key), (SALT, &[1; 16])]);
        assert_eq!(bytes[..5], [STATE, 1, 2, PUBLIC_KEY, 255]);
        let read = Tlv::read(&bytes).unwrap();
        assert_eq!(read.get(PUBLIC_KEY), Some(&key[..]));
        assert_eq!(read.fixed::<16>(SALT), Some([1; 16]));
        assert_eq!(read.fixed::<8>(SALT), None);
        assert_eq!(read.get(ERROR), None);
    }

    #[test]
    fn what_is_cut_off_is_nothing() {
        assert!(Tlv::read(&[STATE, 2, 1]).is_none());
        assert!(Tlv::read(&[STATE]).is_none());
        assert!(Tlv::read(&[]).is_some());
    }
}
