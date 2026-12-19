use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};
use std::fmt;

pub(super) const MAX_BYTES: usize = 64 * 1024;
const MAX_DEPTH: usize = 8;
pub(super) const MAX_KEYS: usize = 64;
const MAX_STRING_BYTES: usize = 2 * 1024;

pub(super) fn parse(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    parse_with_key_limit(bytes, MAX_KEYS)
}

/// Strict parse with an explicit total object-key ceiling. The bytes, nesting,
/// decoded string and duplicate-key guards are identical to `parse`; only the
/// v3 screens manifest parser passes the derived screen allowance.
pub(super) fn parse_with_key_limit(
    bytes: &[u8],
    max_keys: usize,
) -> Result<Value, serde_json::Error> {
    if bytes.len() > MAX_BYTES {
        return Err(de::Error::custom("manifest exceeds input limit"));
    }
    let mut decoder = serde_json::Deserializer::from_slice(bytes);
    let mut keys = 0;
    let value = Bounded {
        depth: 0,
        keys: &mut keys,
        max_keys,
    }
    .deserialize(&mut decoder)?;
    decoder.end()?;
    Ok(value)
}

struct Bounded<'a> {
    depth: usize,
    keys: &'a mut usize,
    max_keys: usize,
}

impl Bounded<'_> {
    fn child(&mut self) -> Bounded<'_> {
        Bounded {
            depth: self.depth + 1,
            keys: self.keys,
            max_keys: self.max_keys,
        }
    }

    fn check_container<E: de::Error>(&self) -> Result<(), E> {
        if self.depth >= MAX_DEPTH {
            return Err(E::custom("manifest nesting limit exceeded"));
        }
        Ok(())
    }
}

impl<'de> DeserializeSeed<'de> for Bounded<'_> {
    type Value = Value;

    fn deserialize<D: de::Deserializer<'de>>(self, decoder: D) -> Result<Value, D::Error> {
        decoder.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Bounded<'_> {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("bounded JSON")
    }

    fn visit_unit<E: de::Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_bool<E: de::Error>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }
    fn visit_i64<E: de::Error>(self, value: i64) -> Result<Value, E> {
        Ok(Value::from(value))
    }
    fn visit_u64<E: de::Error>(self, value: u64) -> Result<Value, E> {
        Ok(Value::from(value))
    }
    fn visit_f64<E: de::Error>(self, value: f64) -> Result<Value, E> {
        Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("nonfinite number"))
    }
    fn visit_str<E: de::Error>(self, value: &str) -> Result<Value, E> {
        check_string::<E>(value)?;
        Ok(Value::String(value.to_owned()))
    }

    fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<Value, A::Error> {
        self.check_container()?;
        let mut values = Vec::new();
        while let Some(value) = seq.next_element_seed(self.child())? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(mut self, mut map: A) -> Result<Value, A::Error> {
        self.check_container()?;
        let mut values = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            check_string::<A::Error>(&key)?;
            *self.keys += 1;
            if *self.keys > self.max_keys {
                return Err(de::Error::custom("manifest key limit exceeded"));
            }
            if values.contains_key(&key) {
                return Err(de::Error::custom("duplicate manifest key"));
            }
            values.insert(key, map.next_value_seed(self.child())?);
        }
        Ok(Value::Object(values))
    }
}

fn check_string<E: de::Error>(value: &str) -> Result<(), E> {
    if value.len() > MAX_STRING_BYTES {
        return Err(E::custom("manifest string limit exceeded"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_the_exact_input_byte_limit_and_utf8() {
        let mut padded = b"{}".to_vec();
        padded.resize(MAX_BYTES, b' ');
        assert!(parse(&padded).is_ok());
        padded.push(b' ');
        assert!(parse(&padded).is_err());
        assert!(parse(b"\"\xff\"").is_err());
    }

    #[test]
    fn rejects_duplicate_keys_even_when_escaped_or_nested() {
        assert!(parse(br#"{"nested":{"id":0,"\u0069d":1}}"#).is_err());
        assert!(parse(br#"{"a":{"id":0},"b":{"id":1}}"#).is_ok());
    }

    #[test]
    fn limits_nested_containers() {
        let nested = |n: usize| format!("{}0{}", "[".repeat(n), "]".repeat(n));
        assert!(parse(nested(MAX_DEPTH).as_bytes()).is_ok());
        assert!(parse(nested(MAX_DEPTH + 1).as_bytes()).is_err());
    }

    #[test]
    fn counts_keys_across_objects() {
        let objects = |n: usize| format!("[{}]", vec![r#"{"x":null}"#; n].join(","));
        assert!(parse(objects(MAX_KEYS).as_bytes()).is_ok());
        assert!(parse(objects(MAX_KEYS + 1).as_bytes()).is_err());
    }

    #[test]
    fn wider_key_limit_keeps_every_other_guard() {
        let wider = MAX_KEYS + 32 * 7;
        assert_eq!(MAX_KEYS, 64);
        let objects = |n: usize| format!("[{}]", vec![r#"{"x":null}"#; n].join(","));
        assert!(parse_with_key_limit(objects(wider).as_bytes(), wider).is_ok());
        assert!(parse_with_key_limit(objects(wider + 1).as_bytes(), wider).is_err());
        let mut padded = b"{}".to_vec();
        padded.resize(MAX_BYTES + 1, b' ');
        assert!(parse_with_key_limit(&padded, wider).is_err());
        let nested = format!("{}0{}", "[".repeat(MAX_DEPTH + 1), "]".repeat(MAX_DEPTH + 1));
        assert!(parse_with_key_limit(nested.as_bytes(), wider).is_err());
        let wide = "x".repeat(MAX_STRING_BYTES + 1);
        assert!(parse_with_key_limit(format!("{{\"{wide}\":null}}").as_bytes(), wider).is_err());
        assert!(parse_with_key_limit(br#"{"nested":{"id":0,"\u0069d":1}}"#, wider).is_err());
        assert!(parse_with_key_limit(br#"{"a":[false,1,null,-1.5]}"#, wider).is_ok());
        assert!(parse_with_key_limit(b"{} {}", wider).is_err());
    }

    #[test]
    fn limits_decoded_string_bytes_in_keys_and_values() {
        let boundary = "é".repeat(MAX_STRING_BYTES / 2);
        assert!(parse(format!("{{\"{boundary}\":\"{boundary}\"}}").as_bytes()).is_ok());
        assert!(parse(format!("{{\"{boundary}x\":null}}").as_bytes()).is_err());
        assert!(parse(format!("\"{boundary}x\"").as_bytes()).is_err());
    }

    #[test]
    fn accepts_one_json_value_without_comments() {
        assert!(parse(br#"{"a":[false,1,null,-1.5]}"#).is_ok());
        assert!(parse(b"{} {}").is_err());
        assert!(parse(b"{/*comment*/}").is_err());
    }
}
