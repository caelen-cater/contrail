//! Between JavaScript objects and the CBOR maps of the protocol.

use contrail_core::cbor::{Map, Value};
use js_sys::{Array, Reflect, Uint8Array};
use wasm_bindgen::{JsCast, JsValue};

/// The largest integer that a JavaScript number holds exactly.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
const MAX_DEPTH: usize = 8;

/// A plain object, built up field by field.
pub struct Object(js_sys::Object);

impl Object {
    pub fn new() -> Self {
        Self(js_sys::Object::new())
    }

    pub fn set(self, key: &str, value: impl Into<JsValue>) -> Self {
        // Setting a field of a fresh plain object cannot fail.
        let _ = Reflect::set(&self.0, &key.into(), &value.into());
        self
    }

    pub fn set_some(self, key: &str, value: Option<impl Into<JsValue>>) -> Self {
        match value {
            Some(value) => self.set(key, value),
            None => self,
        }
    }
}

impl From<Object> for JsValue {
    fn from(object: Object) -> Self {
        object.0.into()
    }
}

/// A field of an object, `undefined` when it is not there.
pub fn get(object: &JsValue, key: &str) -> JsValue {
    Reflect::get(object, &key.into()).unwrap_or(JsValue::UNDEFINED)
}

pub fn to_js(map: &Map) -> JsValue {
    map.iter()
        .fold(Object::new(), |object, (key, value)| {
            object.set(key, value_to_js(value))
        })
        .into()
}

fn value_to_js(value: &Value) -> JsValue {
    match value {
        Value::Uint(number) => JsValue::from_f64(*number as f64),
        Value::Negative(number) => JsValue::from_f64(-1.0 - *number as f64),
        Value::Bytes(bytes) => Uint8Array::from(&bytes[..]).into(),
        Value::Text(text) => text.into(),
        Value::Array(items) => items.iter().map(value_to_js).collect::<Array>().into(),
        Value::Map(map) => to_js(map),
        Value::Bool(value) => (*value).into(),
        _ => JsValue::UNDEFINED,
    }
}

/// Reads a plain object. Fields that are `undefined` are left out.
pub fn from_js(object: &JsValue) -> Result<Map, String> {
    map_from_js(object, 0)
}

fn map_from_js(object: &JsValue, depth: usize) -> Result<Map, String> {
    let mut map = Map::new();
    if object.is_undefined() || object.is_null() {
        return Ok(map);
    }
    let object: &js_sys::Object = object.dyn_ref().ok_or("a message body is an object")?;
    for entry in js_sys::Object::entries(object) {
        let entry: Array = entry.into();
        let key = entry.get(0).as_string().unwrap_or_default();
        let value = entry.get(1);
        if !value.is_undefined() {
            map.set(&key, value_from_js(&value, &key, depth)?);
        }
    }
    Ok(map)
}

fn value_from_js(value: &JsValue, key: &str, depth: usize) -> Result<Value, String> {
    if depth > MAX_DEPTH {
        return Err(format!("{key} is nested too deeply"));
    }
    if let Some(text) = value.as_string() {
        return Ok(Value::Text(text));
    }
    if let Some(value) = value.as_bool() {
        return Ok(Value::Bool(value));
    }
    if let Some(number) = value.as_f64() {
        let whole = number.fract() == 0.0 && (0.0..=MAX_SAFE).contains(&number);
        return if whole {
            Ok(Value::Uint(number as u64))
        } else {
            Err(format!("{key} has to be a whole number from 0 up"))
        };
    }
    if let Some(bytes) = value.dyn_ref::<Uint8Array>() {
        return Ok(Value::Bytes(bytes.to_vec()));
    }
    if let Some(items) = value.dyn_ref::<Array>() {
        return items
            .iter()
            .map(|item| value_from_js(&item, key, depth + 1))
            .collect::<Result<_, _>>()
            .map(Value::Array);
    }
    if value.is_object() {
        return map_from_js(value, depth + 1).map(Value::Map);
    }
    Err(format!("{key} has a value that cannot be sent"))
}
