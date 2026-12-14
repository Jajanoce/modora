//! Per-mod, per-screen record documents for the `screens` manifest.
//!
//! One JSON document holds the host-managed records of one screen. The store
//! owns the file and its revision; this module owns the shape and every
//! document rule, so an unreadable document is never silently replaced.
//!
//! `strict_json` caps a document at 64 KiB, 64 keys and 2048-byte strings and
//! cannot represent a valid screen document (up to 1 MiB and 8192-byte text
//! values), so this module parses the same family of JSON with its own bounds:
//! byte limit, duplicate keys, unknown keys and nesting depth.

use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Number, Value};
use std::{collections::BTreeMap, fmt};

use super::screen;

/// Only the host writes this document, so there is exactly one schema number.
pub(super) const SCHEMA_VERSION: u32 = 1;
/// Serialized document bound; also the input bound, so every host write reads back.
pub(super) const MAX_BYTES: usize = 1024 * 1024;
/// Absolute record cap; the screen's declared `maxRecords` is the actual bound.
pub(super) const MAX_RECORDS: u32 = 1000;
/// The screen's field cap, and therefore the values bound of one record.
pub(super) const MAX_VALUES: usize = 32;
const MAX_DEPTH: usize = 8;

// Distinct incompatibility reasons, reported unchanged by the store.
const SCHEMA: &str = "E_RECORD_SCHEMA";
const REVISION: &str = "E_RECORD_REVISION";
const JSON: &str = "E_RECORD_JSON";
const ID: &str = "E_RECORD_ID";
const SELECTION: &str = "E_RECORD_SELECTION";
const LIMIT: &str = "E_RECORD_LIMIT";
const FIELD: &str = "E_RECORD_FIELD";
const VALUE: &str = "E_RECORD_VALUE";
const REQUIRED: &str = "E_RECORD_REQUIRED";
const MISSING: &str = "E_RECORD_MISSING";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RecordsDocument {
    pub(super) schema: u32,
    pub(super) revision: u64,
    pub(super) records: Vec<Record>,
    pub(super) selection: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub(super) id: String,
    pub(super) values: BTreeMap<String, Value>,
}

/// Parses one stored document and applies every document rule. `max_records`
/// is the screen's declared `maxRecords`; `revision` 0 is never a stored state.
pub(super) fn parse(bytes: &[u8], max_records: u32) -> Result<RecordsDocument, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    let value = strict(bytes).map_err(|_| JSON)?;
    let document: RecordsDocument = serde_json::from_value(value).map_err(|_| JSON)?;
    document.check(max_records)?;
    if document.revision == 0 {
        return Err(REVISION);
    }
    Ok(document)
}

/// Deterministic bytes for one validated document; BTreeMaps and the fixed
/// field order make the output stable, and the bound matches the input bound.
pub(super) fn serialize(document: &RecordsDocument) -> Result<Vec<u8>, &'static str> {
    let bytes = serde_json::to_vec(document).map_err(|_| JSON)?;
    if bytes.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    Ok(bytes)
}

/// A screen with no stored document yet: the state before the first write.
/// Revision 0 is never a stored state (`parse` rejects it), so this value only
/// ever describes a document a write is about to create.
#[allow(dead_code)] // removed by U3b (host create/edit)
pub(super) fn empty() -> RecordsDocument {
    RecordsDocument {
        schema: SCHEMA_VERSION,
        revision: 0,
        records: Vec::new(),
        selection: None,
    }
}

impl RecordsDocument {
    pub(super) fn check(&self, max_records: u32) -> Result<(), &'static str> {
        if self.schema != SCHEMA_VERSION {
            return Err(SCHEMA);
        }
        if max_records == 0
            || max_records > MAX_RECORDS
            || self.records.len() > max_records as usize
        {
            return Err(LIMIT);
        }
        for (index, record) in self.records.iter().enumerate() {
            if !screen::valid_identifier(&record.id)
                || self.records[..index]
                    .iter()
                    .any(|prior| prior.id == record.id)
                || !record
                    .values
                    .keys()
                    .all(|key| screen::valid_identifier(key))
            {
                return Err(ID);
            }
            if record.values.len() > MAX_VALUES {
                return Err(LIMIT);
            }
        }
        if self
            .selection
            .as_ref()
            .is_some_and(|selection| !self.records.iter().any(|record| &record.id == selection))
        {
            return Err(SELECTION);
        }
        Ok(())
    }
}

/// Appends one record built from exactly `values` and returns its generated id.
/// The document keeps its revision: the store assigns the next one. Declared
/// defaults are never merged in, so a field the caller left out is undefined.
#[allow(dead_code)] // removed by U3b (host create/edit)
pub(super) fn create(
    screen: &screen::Screen,
    document: &mut RecordsDocument,
    values: BTreeMap<String, Value>,
) -> Result<String, &'static str> {
    validate(screen, &values)?;
    if document.records.len() >= screen.max_records() as usize {
        return Err(LIMIT);
    }
    let id = next_id(&document.records)?;
    document.records.push(Record {
        id: id.clone(),
        values,
    });
    Ok(id)
}

/// Replaces the whole value set of one existing record: an omitted field is
/// gone, which is what keeps "cleared stays undefined" free of a sentinel.
/// Only the target record is judged; every other record is preserved as stored.
#[allow(dead_code)] // removed by U3b (host create/edit)
pub(super) fn edit(
    screen: &screen::Screen,
    document: &mut RecordsDocument,
    record_id: &str,
    values: BTreeMap<String, Value>,
) -> Result<(), &'static str> {
    let record = document
        .records
        .iter_mut()
        .find(|record| record.id == record_id)
        .ok_or(MISSING)?;
    validate(screen, &values)?;
    record.values = values;
    Ok(())
}

/// Judges one write against the declared screen: every key must be a declared
/// field, every value must satisfy that field and every required field must be
/// defined. A missing key is a deliberate "undefined", never an error.
fn validate(screen: &screen::Screen, values: &BTreeMap<String, Value>) -> Result<(), &'static str> {
    for (key, value) in values {
        if !screen.field(key).ok_or(FIELD)?.accepts(value) {
            return Err(VALUE);
        }
    }
    if screen.missing_required(values) {
        return Err(REQUIRED);
    }
    Ok(())
}

/// Host-generated id: one past the highest `r{n}` already stored, so it is
/// deterministic, a valid identifier and unique in the document. A document
/// holds at most 1000 records, so a suffix that cannot advance is unreachable
/// in practice; `checked_add` still refuses instead of wrapping into a repeat.
fn next_id(records: &[Record]) -> Result<String, &'static str> {
    let highest = records
        .iter()
        .filter_map(|record| record.id.strip_prefix('r'))
        .filter_map(|digits| digits.parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    highest
        .checked_add(1)
        .map(|next| format!("r{next}"))
        .ok_or(ID)
}

/// Rejects duplicate keys and bounds nesting; neither `serde_json::Value` nor
/// `deny_unknown_fields` can detect a repeated key on its own.
fn strict(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    let mut decoder = serde_json::Deserializer::from_slice(bytes);
    let value = Node { depth: 0 }.deserialize(&mut decoder)?;
    decoder.end()?;
    Ok(value)
}

struct Node {
    depth: usize,
}

impl Node {
    fn child<E: de::Error>(&self) -> Result<Node, E> {
        if self.depth >= MAX_DEPTH {
            return Err(E::custom("record document nesting limit"));
        }
        Ok(Node {
            depth: self.depth + 1,
        })
    }
}

impl<'de> DeserializeSeed<'de> for Node {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(self, decoder: D) -> Result<Value, D::Error> {
        decoder.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Node {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("record document JSON")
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
        Ok(Value::String(value.to_owned()))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(value) = seq.next_element_seed(self.child()?)? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut values = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if values.contains_key(&key) {
                return Err(de::Error::custom("duplicate record document key"));
            }
            values.insert(key, map.next_value_seed(self.child()?)?);
        }
        Ok(Value::Object(values))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document(revision: u64, ids: &[&str]) -> RecordsDocument {
        RecordsDocument {
            schema: SCHEMA_VERSION,
            revision,
            records: ids
                .iter()
                .map(|id| Record {
                    id: (*id).to_owned(),
                    values: BTreeMap::from([("name".to_owned(), json!(*id))]),
                })
                .collect(),
            selection: None,
        }
    }

    fn screen_with(max_records: u32) -> screen::Screen {
        serde_json::from_value(json!({
            "id": "list", "title": "List", "titleField": "name", "maxRecords": max_records,
            "fields": [
                {"id":"name","label":"Name","type":"string","maxLength":8,"default":"draft"},
                {"id":"level","label":"Level","type":"integer","min":1,"max":5,"default":1},
                {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"a"},
                {"id":"notes","label":"Notes","type":"text","maxLength":8192,"default":""},
                {"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}],
            "actions": ["create", "edit"],
        }))
        .unwrap()
    }

    fn screen() -> screen::Screen {
        screen_with(4)
    }

    fn write(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect()
    }

    fn defined() -> BTreeMap<String, Value> {
        write(&[
            ("name", json!("one")),
            ("level", json!(2)),
            ("ready", json!(true)),
        ])
    }

    #[test]
    fn a_document_round_trips_and_serializes_deterministically() {
        let mut document = document(1, &["one", "two"]);
        document.selection = Some("two".to_owned());
        document.records[0]
            .values
            .insert("notes".to_owned(), json!("x".repeat(8192)));
        let bytes = serialize(&document).unwrap();
        assert_eq!(bytes, serialize(&parse(&bytes, 2).unwrap()).unwrap());
        assert_eq!(parse(&bytes, 2).unwrap(), document);
        assert!(bytes.len() < MAX_BYTES);
    }

    #[test]
    fn rejects_malformed_or_inconsistent_documents_with_a_reason() {
        let valid = serialize(&document(1, &["a"])).unwrap();
        assert!(parse(&valid, 1).is_ok());
        let cases: [(&[u8], &str); 10] = [
            (
                br#"{"schema":2,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_SCHEMA",
            ),
            (
                br#"{"schema":1,"revision":0,"records":[],"selection":null}"#,
                "E_RECORD_REVISION",
            ),
            (b"{", "E_RECORD_JSON"),
            (
                br#"{"schema":1,"revision":1,"revision":2,"records":[],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[],"selection":null,"extra":true}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[{"id":"a","values":{},"extra":true}],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[{"id":"A","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[{"id":"a","values":{}},{"id":"a","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[{"id":"a","values":{"A":1}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":1,"revision":1,"records":[{"id":"a","values":{}}],"selection":"b"}"#,
                "E_RECORD_SELECTION",
            ),
        ];
        for (bytes, reason) in cases {
            assert_eq!(parse(bytes, 2), Err(reason), "{reason}");
        }
    }

    #[test]
    fn enforces_the_record_value_and_nesting_limits_at_both_boundaries() {
        let ids: Vec<String> = (0..1000).map(|index| format!("r{index}")).collect();
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        let many = serialize(&document(1, &ids)).unwrap();
        assert!(parse(&many, 1000).is_ok());
        assert_eq!(parse(&many, 999), Err("E_RECORD_LIMIT"));
        let two = serialize(&document(1, &["a", "b"])).unwrap();
        assert_eq!(parse(&two, 1), Err("E_RECORD_LIMIT"));
        let empty = serialize(&document(1, &[])).unwrap();
        assert_eq!(parse(&empty, 0), Err("E_RECORD_LIMIT"));
        assert_eq!(parse(&empty, 1001), Err("E_RECORD_LIMIT"));

        let mut values = BTreeMap::new();
        for index in 0..MAX_VALUES {
            values.insert(format!("v{index}"), Value::from(index));
        }
        let mut record = Record {
            id: "a".to_owned(),
            values,
        };
        let at_limit = RecordsDocument {
            schema: 1,
            revision: 1,
            records: vec![record.clone()],
            selection: None,
        };
        assert!(parse(&serialize(&at_limit).unwrap(), 1).is_ok());
        record.values.insert("v32".to_owned(), Value::from(0));
        let over = RecordsDocument {
            schema: 1,
            revision: 1,
            records: vec![record],
            selection: None,
        };
        assert_eq!(parse(&serialize(&over).unwrap(), 1), Err("E_RECORD_LIMIT"));

        let mut long = document(1, &[]);
        long.records.push(Record {
            id: "a".repeat(32),
            values: BTreeMap::new(),
        });
        assert!(parse(&serialize(&long).unwrap(), 1).is_ok());
        long.records[0].id.push('a');
        assert_eq!(parse(&serialize(&long).unwrap(), 1), Err("E_RECORD_ID"));

        let nested = |depth: usize| {
            let mut value = Value::from(0);
            for _ in 0..depth {
                value = Value::Array(vec![value]);
            }
            let mut document = document(1, &["a"]);
            document.records[0].values.insert("deep".to_owned(), value);
            parse(&serialize(&document).unwrap(), 1)
        };
        assert!(nested(4).is_ok());
        assert_eq!(nested(12), Err("E_RECORD_JSON"));
    }

    #[test]
    fn enforces_the_serialized_size_limit_at_both_boundaries() {
        let mut document = document(1, &["a"]);
        document.records[0].values.insert("a".to_owned(), json!(""));
        let base = serialize(&document).unwrap().len();
        let text = "a".repeat(MAX_BYTES - base);
        document.records[0]
            .values
            .insert("a".to_owned(), json!(text));
        let bytes = serialize(&document).unwrap();
        assert_eq!(bytes.len(), MAX_BYTES);
        assert!(parse(&bytes, 1).is_ok());
        let mut larger = document.clone();
        larger.records[0]
            .values
            .insert("a".to_owned(), json!(format!("{text}a")));
        assert_eq!(serialize(&larger), Err("E_RECORD_LIMIT"));
        let over = serde_json::to_vec(&larger).unwrap();
        assert_eq!(over.len(), MAX_BYTES + 1);
        assert_eq!(parse(&over, 1), Err("E_RECORD_LIMIT"));
    }

    #[test]
    fn create_appends_exactly_the_given_values_under_a_generated_id() {
        let mut document = empty();
        let id = create(&screen(), &mut document, defined()).unwrap();
        assert_eq!(id, "r1");
        assert_eq!(document.records.len(), 1);
        // Exactly what the caller sent: the omitted fields stay undefined.
        assert_eq!(document.records[0].values, defined());
        assert_eq!(document.records[0].values.get("kind"), None);
        // The document keeps its revision; only the store assigns the next one.
        assert_eq!(document.revision, 0);
        // What a later load reads back is the same value set. A stored document
        // always carries a revision past zero.
        document.revision = 1;
        let reloaded = parse(&serialize(&document).unwrap(), 4).unwrap();
        assert_eq!(reloaded.records, document.records);
    }

    #[test]
    fn generated_ids_follow_the_highest_stored_numeric_suffix() {
        let screen = screen();
        // Gaps and leading zeros keep the next id past the highest suffix.
        let mut document = document(1, &["a", "r2", "r007"]);
        assert_eq!(
            create(&screen, &mut document, defined()),
            Ok("r8".to_owned())
        );
        assert_eq!(
            create(&screen, &mut document, defined()),
            Err("E_RECORD_LIMIT")
        );
        let ids: Vec<&str> = document
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["a", "r2", "r007", "r8"]);
        // A document with no numeric suffix starts at one.
        let mut fresh = empty();
        assert_eq!(create(&screen, &mut fresh, defined()), Ok("r1".to_owned()));
    }

    #[test]
    fn a_write_takes_only_declared_fields_with_values_inside_their_rules() {
        let screen = screen();
        let mut document = document(1, &["r1"]);
        document.records[0].values = defined();
        let before = serialize(&document).unwrap();
        let refusals = [
            (
                write(&[("name", json!("one")), ("absent", json!(1))]),
                "E_RECORD_FIELD",
            ),
            // Wrong type, and an explicit null, which is never a defined value.
            (write(&[("name", json!(1))]), "E_RECORD_VALUE"),
            (
                write(&[("name", json!("one")), ("ready", json!("yes"))]),
                "E_RECORD_VALUE",
            ),
            (
                write(&[("name", Value::Null), ("ready", json!(true))]),
                "E_RECORD_VALUE",
            ),
            // Over-constraint: integer range, enum membership and both ceilings.
            (
                write(&[
                    ("name", json!("one")),
                    ("level", json!(6)),
                    ("ready", json!(true)),
                ]),
                "E_RECORD_VALUE",
            ),
            (
                write(&[
                    ("name", json!("one")),
                    ("kind", json!("c")),
                    ("ready", json!(true)),
                ]),
                "E_RECORD_VALUE",
            ),
            (
                write(&[("name", json!("123456789")), ("ready", json!(true))]),
                "E_RECORD_VALUE",
            ),
            (
                write(&[
                    ("name", json!("one")),
                    ("notes", json!("x".repeat(8193))),
                    ("ready", json!(true)),
                ]),
                "E_RECORD_VALUE",
            ),
            // Required fields must be defined on every write.
            (write(&[("name", json!("one"))]), "E_RECORD_REQUIRED"),
            (write(&[]), "E_RECORD_REQUIRED"),
        ];
        for (values, reason) in refusals {
            assert_eq!(
                create(&screen, &mut document, values.clone()),
                Err(reason),
                "{reason}"
            );
            assert_eq!(document.records.len(), 1);
            assert_eq!(edit(&screen, &mut document, "r1", values), Err(reason));
            assert_eq!(serialize(&document).unwrap(), before, "{reason}");
        }
        // Every accepting boundary is taken: the exact string and `text`
        // ceilings, the integer range end, a declared enum value, required set.
        let accepted = write(&[
            ("name", json!("12345678")),
            ("level", json!(5)),
            ("kind", json!("b")),
            ("notes", json!("x".repeat(8192))),
            ("ready", json!(true)),
        ]);
        assert_eq!(edit(&screen, &mut document, "r1", accepted.clone()), Ok(()));
        assert_eq!(document.records[0].values, accepted);
    }

    #[test]
    fn an_edit_replaces_one_value_set_and_never_recovers_a_default() {
        let screen = screen();
        let mut document = document(1, &["r1", "r2"]);
        document.records[0].values = defined();
        // Another record may carry a key the screen no longer declares.
        document.records[1].values = write(&[
            ("name", json!("two")),
            ("level", json!(3)),
            ("legacy", json!("keep")),
        ]);
        let untouched = document.records[0].clone();
        assert_eq!(
            edit(
                &screen,
                &mut document,
                "r2",
                write(&[("name", json!("edited")), ("ready", json!(true))])
            ),
            Ok(())
        );
        // Full replace: `level` is gone, not restored from the declaration.
        assert_eq!(
            document.records[1].values,
            write(&[("name", json!("edited")), ("ready", json!(true))])
        );
        assert_eq!(document.records[1].values.get("level"), None);
        // The target's undeclared key went with it; the other record is intact.
        assert_eq!(document.records[1].values.get("legacy"), None);
        assert_eq!(document.records[0], untouched);
        // A reload keeps both: nothing is repaired and nothing is inherited.
        let reloaded = parse(&serialize(&document).unwrap(), 4).unwrap();
        assert_eq!(reloaded.records, document.records);
        // An unknown record id is refused and changes nothing.
        let before = serialize(&document).unwrap();
        assert_eq!(
            edit(&screen, &mut document, "absent", defined()),
            Err("E_RECORD_MISSING")
        );
        assert_eq!(serialize(&document).unwrap(), before);
    }

    #[test]
    fn the_declared_bound_refuses_one_record_more() {
        let screen = screen_with(1);
        let mut document = empty();
        assert_eq!(
            create(&screen, &mut document, defined()),
            Ok("r1".to_owned())
        );
        let stored = document.records.clone();
        assert_eq!(
            create(&screen, &mut document, defined()),
            Err("E_RECORD_LIMIT")
        );
        assert_eq!(document.records, stored);
    }
}
