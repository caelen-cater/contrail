//! Between the core's unsigned numbers and the signed ones that apps use.

pub fn signed(number: u64) -> i64 {
    i64::try_from(number).unwrap_or(i64::MAX)
}

pub fn unsigned(number: i64) -> u64 {
    u64::try_from(number).unwrap_or(0)
}

pub fn small(number: u64) -> i32 {
    i32::try_from(number).unwrap_or(i32::MAX)
}

pub fn large(number: i32) -> u64 {
    u64::try_from(number).unwrap_or(0)
}

/// A close code or an HTTP status, or nothing for a number that cannot be one.
/// `URLSession` gives 0 when a socket closed without a code.
pub fn code(number: Option<i32>) -> Option<u16> {
    number
        .and_then(|number| u16::try_from(number).ok())
        .filter(|number| *number != 0)
}
