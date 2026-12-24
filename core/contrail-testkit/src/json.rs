//! JSON as `spec/conformance/DRIVER.md` writes it: byte strings in hexadecimal, and
//! `{"$bytes": "..."}` where a CBOR value has one.

use contrail_core::cbor::{Map, Value as Cbor};
use serde_json::{Value as Json, json};

/// Why a request cannot be answered.
pub type Problem = String;

/// Hexadecimal, in lower case.
pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Reads hexadecimal.
pub fn from_hex(text: &str) -> Result<Vec<u8>, Problem> {
    let digit = |b: u8| char::from(b).to_digit(16).ok_or("not hexadecimal");
    if !text.len().is_multiple_of(2) {
        return Err("half a byte".to_owned());
    }
    text.as_bytes()
        .chunks(2)
        .map(|pair| Ok((digit(pair[0])? << 4 | digit(pair[1])?) as u8))
        .collect::<Result<_, &str>>()
        .map_err(str::to_owned)
}

/// A field with bytes.
pub fn bytes(request: &Json, field: &str) -> Result<Vec<u8>, Problem> {
    from_hex(text(request, field)?)
}

/// A field with `N` bytes.
pub fn array<const N: usize>(request: &Json, field: &str) -> Result<[u8; N], Problem> {
    bytes(request, field)?
        .try_into()
        .map_err(|_| format!("{field} has to have {N} bytes"))
}

/// A field with text.
pub fn text<'a>(request: &'a Json, field: &str) -> Result<&'a str, Problem> {
    request[field]
        .as_str()
        .ok_or_else(|| format!("{field} has to be text"))
}

/// A CBOR value as JSON.
pub fn from_cbor(value: &Cbor) -> Json {
    match value {
        Cbor::Uint(n) => json!(n),
        Cbor::Negative(n) => i64::try_from(*n).map_or(Json::Null, |n| json!(-1 - n)),
        Cbor::Bytes(bytes) => json!({ "$bytes": to_hex(bytes) }),
        Cbor::Text(text) => json!(text),
        Cbor::Array(items) => items.iter().map(from_cbor).collect(),
        Cbor::Map(map) => map
            .iter()
            .map(|(key, value)| (key.to_owned(), from_cbor(value)))
            .collect(),
        Cbor::Bool(b) => json!(b),
        Cbor::Null | Cbor::Foreign(_) => Json::Null,
    }
}

/// JSON as a CBOR value. Version 1 has no fractions, so there are none here.
pub fn to_cbor(json: &Json) -> Result<Cbor, Problem> {
    Ok(match json {
        Json::Null => Cbor::Null,
        Json::Bool(b) => Cbor::Bool(*b),
        Json::Number(n) => match (n.as_u64(), n.as_i64()) {
            (Some(n), _) => Cbor::Uint(n),
            (None, Some(n)) => Cbor::Negative(n.unsigned_abs() - 1),
            _ => return Err(format!("{n} is not a whole number")),
        },
        Json::String(text) => Cbor::from(text),
        Json::Array(items) => Cbor::Array(items.iter().map(to_cbor).collect::<Result<_, _>>()?),
        Json::Object(fields) => match fields.get("$bytes") {
            Some(hex) if fields.len() == 1 => {
                Cbor::Bytes(from_hex(hex.as_str().ok_or("$bytes has to be text")?)?)
            }
            _ => Cbor::Map(to_map(json)?),
        },
    })
}

/// A JSON object as a CBOR map.
pub fn to_map(json: &Json) -> Result<Map, Problem> {
    let mut map = Map::new();
    for (key, value) in json.as_object().ok_or("an object is needed")? {
        map.set(key, to_cbor(value)?);
    }
    Ok(map)
}
