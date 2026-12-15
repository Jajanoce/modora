//! Per-mod, per-screen record documents for the `screens` manifest.
//!
//! One JSON document holds the host-managed records of one screen. The store
//! owns the file and its revision; this module owns the shape and every
//! document rule, so an unreadable document is never silently replaced.
//!
//! `strict_json` caps a document at 64 KiB, 64 keys and 2048-byte strings and
//! cannot represent a valid screen document (up to 1 MiB plus the persisted
//! counter, with 8192-byte text values), so this module parses the same family
//! of JSON with its own bounds: byte limit, duplicate keys, unknown keys and
//! nesting depth.

use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Number, Value};
use std::{collections::BTreeMap, fmt};

use super::screen;

/// The schema number this host writes. Schema 2 adds the persisted id counter;
/// schema 1 — the layout before it — is still read and converted in memory.
pub(super) const SCHEMA_VERSION: u32 = 2;
/// The layout before the counter was persisted. It is read for compatibility
/// and never emitted, so its shape stays exactly what the old host wrote.
const LEGACY_SCHEMA_VERSION: u32 = 1;
/// The bound the schema 1 host enforced on one document. A document it accepted
/// must stay savable after the conversion, so it is not the current bound.
pub(super) const LEGACY_MAX_BYTES: usize = 1024 * 1024;
/// The widest bytes the persisted counter adds to a document: the field with
/// its longest value, `,"nextId":18446744073709551615`. It is the only
/// difference between the two layouts, so no other byte can grow.
const NEXT_ID_BYTES: usize = br#","nextId":18446744073709551615"#.len();
/// Serialized document bound; also the input bound, so every host write reads
/// back. It is the legacy bound plus exactly the counter, so every schema 1
/// document the old rule accepted still fits once it is written as schema 2.
pub(super) const MAX_BYTES: usize = LEGACY_MAX_BYTES + NEXT_ID_BYTES;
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
    /// The next numeric suffix to hand out. It is stored, never derived, and it
    /// only ever grows: a deleted id is never issued a second time. `u64::MAX`
    /// is the exhausted sentinel: the allocator cannot advance it and reports
    /// `E_RECORD_ID`, while explicit edits, selects and deletes stay allowed.
    pub(super) next_id: u64,
    pub(super) records: Vec<Record>,
    pub(super) selection: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Record {
    pub(super) id: String,
    pub(super) values: BTreeMap<String, Value>,
}

/// The schema 1 layout: the same document without the counter. The exact shape
/// is load-bearing, so `deny_unknown_fields` keeps any key the old host never
/// wrote — `nextId` included — a shape error instead of a silent conversion.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyDocument {
    schema: u32,
    revision: u64,
    records: Vec<Record>,
    selection: Option<String>,
}

/// Parses one stored document and applies every document rule. `max_records`
/// is the screen's declared `maxRecords`; `revision` 0 is never a stored state.
pub(super) fn parse(bytes: &[u8], max_records: u32) -> Result<RecordsDocument, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    let value = strict(bytes).map_err(|_| JSON)?;
    // The schema number is read before the document shape: a version this host
    // cannot read is an explicit incompatibility, even when the rest of it has
    // a shape this version does not know. A missing or non-numeric schema stays
    // the JSON shape error every other malformed document gets.
    let document = match value.get("schema").and_then(Value::as_u64) {
        Some(version) if version == u64::from(SCHEMA_VERSION) => {
            serde_json::from_value(value).map_err(|_| JSON)?
        }
        Some(version) if version == u64::from(LEGACY_SCHEMA_VERSION) => from_legacy(value)?,
        Some(_) => return Err(SCHEMA),
        None => return Err(JSON),
    };
    document.check(max_records)?;
    if document.revision == 0 {
        return Err(REVISION);
    }
    Ok(document)
}

/// Reads one schema 1 document and converts it in memory to the current one.
/// The previous host had no delete operation, so no id was ever removed and the
/// highest stored `r{n}` suffix is exactly the counter it would have kept.
fn from_legacy(value: Value) -> Result<RecordsDocument, &'static str> {
    let legacy: LegacyDocument = serde_json::from_value(value).map_err(|_| JSON)?;
    if legacy.schema != LEGACY_SCHEMA_VERSION {
        return Err(SCHEMA);
    }
    // A highest stored suffix at `u64::MAX` saturates to the same exhausted
    // sentinel the persisted counter uses. The document stays readable and
    // editable; allocation still reports `E_RECORD_ID` because the counter
    // cannot advance past the maximum.
    let next_id = highest_suffix(&legacy.records).saturating_add(1);
    Ok(RecordsDocument {
        schema: SCHEMA_VERSION,
        revision: legacy.revision,
        next_id,
        records: legacy.records,
        selection: legacy.selection,
    })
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
pub(super) fn empty() -> RecordsDocument {
    RecordsDocument {
        schema: SCHEMA_VERSION,
        revision: 0,
        next_id: 1,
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
        // A counter at or below a stored suffix would hand that id out twice, so
        // an edited counter is refused; `empty()` starts at one, so zero is only
        // ever a damaged document. `u64::MAX` is the exhausted sentinel and is
        // admitted only when it equals the highest stored suffix: the allocator
        // cannot advance it, so no id can be reissued, while every ordinary
        // equality or lower counter stays refused.
        let highest = highest_suffix(&self.records);
        if self.next_id <= highest && !(self.next_id == u64::MAX && highest == u64::MAX) {
            return Err(ID);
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
pub(super) fn create(
    screen: &screen::Screen,
    document: &mut RecordsDocument,
    values: BTreeMap<String, Value>,
) -> Result<String, &'static str> {
    validate(screen, &values)?;
    if document.records.len() >= screen.max_records() as usize {
        return Err(LIMIT);
    }
    let id = next_id(document)?;
    document.records.push(Record {
        id: id.clone(),
        values,
    });
    Ok(id)
}

/// Replaces the whole value set of one existing record: an omitted field is
/// gone, which is what keeps "cleared stays undefined" free of a sentinel.
/// Only the target record is judged; every other record is preserved as stored.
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

/// Removes one record. The counter is never lowered, so the removed id is never
/// issued again; a selection that named the removed record is cleared, and a
/// selection of any other record is preserved.
pub(super) fn delete(document: &mut RecordsDocument, record_id: &str) -> Result<(), &'static str> {
    let index = document
        .records
        .iter()
        .position(|record| record.id == record_id)
        .ok_or(MISSING)?;
    document.records.remove(index);
    if document.selection.as_deref() == Some(record_id) {
        document.selection = None;
    }
    Ok(())
}

/// Stores one stored record id as the selection. An id the document does not
/// hold is refused, so the selection always names a record; selecting the
/// stored selection again is allowed and changes nothing.
pub(super) fn select(document: &mut RecordsDocument, record_id: &str) -> Result<(), &'static str> {
    if !document.records.iter().any(|record| record.id == record_id) {
        return Err(MISSING);
    }
    document.selection = Some(record_id.to_owned());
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

/// The highest `r{n}` suffix the records already claim, or zero when none does.
/// A suffix that does not fit in `u64` cannot be reissued by a counter, so it is
/// not folded into the bound.
fn highest_suffix(records: &[Record]) -> u64 {
    records
        .iter()
        .filter_map(|record| record.id.strip_prefix('r'))
        .filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
        .filter_map(|digits| digits.parse::<u64>().ok())
        .max()
        .unwrap_or(0)
}

/// The next id a document hands out: exactly its stored counter. The counter is
/// advanced first with `checked_add`, so a create at the exhausted `u64::MAX`
/// sentinel leaves the document untouched and reports `E_RECORD_ID` instead of
/// repeating an id.
fn next_id(document: &mut RecordsDocument) -> Result<String, &'static str> {
    let next = document.next_id.checked_add(1).ok_or(ID)?;
    let id = format!("r{}", document.next_id);
    document.next_id = next;
    Ok(id)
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
        // One past the highest numeric suffix, so the fixture is a document the
        // format accepts; tests that need another counter set it themselves.
        let next_id = ids
            .iter()
            .filter_map(|id| id.strip_prefix('r'))
            .filter_map(|digits| digits.parse::<u64>().ok())
            .max()
            .unwrap_or(0)
            + 1;
        RecordsDocument {
            schema: SCHEMA_VERSION,
            revision,
            next_id,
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
        // The counter is a stored value, not something a reload re-derives.
        document.next_id = 9;
        document.records[0]
            .values
            .insert("notes".to_owned(), json!("x".repeat(8192)));
        let bytes = serialize(&document).unwrap();
        assert_eq!(bytes, serialize(&parse(&bytes, 2).unwrap()).unwrap());
        assert_eq!(parse(&bytes, 2).unwrap(), document);
        assert_eq!(parse(&bytes, 2).unwrap().next_id, 9);
        assert!(bytes.len() < MAX_BYTES);
    }

    #[test]
    fn rejects_malformed_or_inconsistent_documents_with_a_reason() {
        let valid = serialize(&document(1, &["a"])).unwrap();
        assert!(parse(&valid, 1).is_ok());
        let cases: [(&[u8], &str); 16] = [
            // A version this host cannot read is a schema reason, read before
            // any field the other version does not have can fail as a shape.
            (
                br#"{"schema":3,"revision":1,"nextId":1,"records":[],"selection":null}"#,
                "E_RECORD_SCHEMA",
            ),
            // Schema 1 is the exact pre-counter shape: it is read, so any key
            // that layout never wrote stays a shape error.
            (
                br#"{"schema":1,"revision":1,"records":[],"selection":null,"extra":true}"#,
                "E_RECORD_JSON",
            ),
            // The schema number must be a number, and in this version the
            // counter is required: an absent one is a shape error.
            (
                br#"{"schema":"2","revision":1,"nextId":1,"records":[],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":2,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":0,"records":[],"selection":null}"#,
                "E_RECORD_REVISION",
            ),
            (b"{", "E_RECORD_JSON"),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"revision":2,"records":[],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[],"selection":null,"extra":true}"#,
                "E_RECORD_JSON",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[{"id":"a","values":{},"extra":true}],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            // A counter at or below a stored suffix would issue an id twice, so
            // a hand-edited counter is refused as an id error.
            (
                br#"{"schema":2,"nextId":7,"revision":1,"records":[{"id":"r007","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":6,"revision":1,"records":[{"id":"r7","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":0,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[{"id":"A","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[{"id":"a","values":{}},{"id":"a","values":{}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[{"id":"a","values":{"A":1}}],"selection":null}"#,
                "E_RECORD_ID",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"records":[{"id":"a","values":{}}],"selection":"b"}"#,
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
            schema: SCHEMA_VERSION,
            revision: 1,
            next_id: 1,
            records: vec![record.clone()],
            selection: None,
        };
        assert!(parse(&serialize(&at_limit).unwrap(), 1).is_ok());
        record.values.insert("v32".to_owned(), Value::from(0));
        let over = RecordsDocument {
            schema: SCHEMA_VERSION,
            revision: 1,
            next_id: 1,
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
        // Both boundaries are the current bound: the legacy 1 MiB plus exactly
        // the counter headroom a converted document gains.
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
    fn the_counter_issues_ids_in_order_and_persists_a_round_trip() {
        let screen = screen();
        let mut document = empty();
        assert_eq!(
            create(&screen, &mut document, defined()),
            Ok("r1".to_owned())
        );
        assert_eq!(
            create(&screen, &mut document, defined()),
            Ok("r2".to_owned())
        );
        assert_eq!(document.next_id, 3);
        // The counter is stored with the records, so a reload continues from it
        // and never derives the next id from the ids that happen to be stored.
        document.revision = 1;
        let mut reloaded = parse(&serialize(&document).unwrap(), 4).unwrap();
        assert_eq!(reloaded.next_id, 3);
        assert_eq!(
            create(&screen, &mut reloaded, defined()),
            Ok("r3".to_owned())
        );
        assert_eq!(reloaded.next_id, 4);
    }

    #[test]
    fn a_deleted_id_is_never_issued_again_even_when_it_was_the_last_record() {
        let screen = screen();
        let mut document = document(1, &["r1", "r2"]);
        // The delete-then-create case lives here, at the model level, because
        // the host delete_record arrives in U4b; the counter never goes back.
        assert_eq!(delete(&mut document, "r2"), Ok(()));
        assert_eq!(document.next_id, 3);
        assert_eq!(
            create(&screen, &mut document, defined()),
            Ok("r3".to_owned())
        );
        let ids: Vec<&str> = document
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["r1", "r3"]);
    }

    #[test]
    fn a_counter_past_the_stored_suffixes_decides_the_next_id_and_its_limit_refuses() {
        // A stored id the old u32 derivation could not advance no longer blocks
        // a create: the counter, not the records, decides the next id.
        let mut seeded = document(1, &["r4294967295"]);
        assert_eq!(
            create(&screen(), &mut seeded, defined()),
            Ok("r4294967296".to_owned())
        );
        // At the numeric limit the counter cannot advance, so nothing changes.
        let mut limit = document(1, &["r1"]);
        limit.next_id = u64::MAX;
        let before = serialize(&limit).unwrap();
        assert_eq!(create(&screen(), &mut limit, defined()), Err("E_RECORD_ID"));
        assert_eq!(serialize(&limit).unwrap(), before);
    }

    #[test]
    fn a_delete_removes_only_its_record_and_never_lowers_the_counter() {
        let mut document = document(1, &["r1", "r2", "r3"]);
        document.selection = Some("r1".to_owned());
        let before = serialize(&document).unwrap();
        assert_eq!(delete(&mut document, "absent"), Err("E_RECORD_MISSING"));
        assert_eq!(serialize(&document).unwrap(), before);
        assert_eq!(delete(&mut document, "r2"), Ok(()));
        let ids: Vec<&str> = document
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["r1", "r3"]);
        // The counter is untouched by a delete and the rest of the document is
        // still what the format accepts.
        assert_eq!(document.next_id, 4);
        assert_eq!(document.selection.as_deref(), Some("r1"));
        document.revision = 1;
        assert!(parse(&serialize(&document).unwrap(), 4).is_ok());
    }

    #[test]
    fn a_delete_clears_the_selection_only_when_it_named_the_removed_record() {
        let mut document = document(1, &["r1", "r2"]);
        document.selection = Some("r1".to_owned());
        assert_eq!(delete(&mut document, "r2"), Ok(()));
        assert_eq!(document.selection.as_deref(), Some("r1"));
        assert_eq!(delete(&mut document, "r1"), Ok(()));
        assert_eq!(document.selection, None);
    }

    #[test]
    fn a_select_stores_one_stored_id_and_refuses_an_unknown_one() {
        let mut document = document(1, &["r1", "r2"]);
        assert_eq!(select(&mut document, "r2"), Ok(()));
        assert_eq!(document.selection.as_deref(), Some("r2"));
        // Selecting the stored selection again is not an error.
        assert_eq!(select(&mut document, "r2"), Ok(()));
        assert_eq!(document.selection.as_deref(), Some("r2"));
        let before = serialize(&document).unwrap();
        assert_eq!(select(&mut document, "absent"), Err("E_RECORD_MISSING"));
        assert_eq!(serialize(&document).unwrap(), before);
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

    #[test]
    fn a_schema_one_document_is_converted_with_the_counter_derived_from_its_ids() {
        // What the host wrote before the counter was stored: schema 1, no
        // `nextId`. The previous host had no delete, so no id was ever removed.
        let legacy = br#"{"schema":1,"revision":3,"records":[{"id":"r1","values":{"name":"r1"}},{"id":"r7","values":{"name":"r7"}}],"selection":"r7"}"#;
        let converted = parse(legacy, 4).unwrap();
        assert_eq!(converted.schema, SCHEMA_VERSION);
        // Same revision, records and selection; the counter is one past the
        // highest numeric suffix the document holds.
        assert_eq!(converted.revision, 3);
        assert_eq!(converted.next_id, 8);
        let mut expected = document(3, &["r1", "r7"]);
        expected.selection = Some("r7".to_owned());
        assert_eq!(converted, expected);
        // The conversion is in memory only: this host serializes schema 2.
        let bytes = serialize(&converted).unwrap();
        assert!(std::str::from_utf8(&bytes)
            .unwrap()
            .starts_with(r#"{"schema":2,"#));
        assert_eq!(bytes, serialize(&expected).unwrap());
        assert_eq!(bytes, serialize(&parse(&bytes, 4).unwrap()).unwrap());
        assert_eq!(parse(&bytes, 4).unwrap(), converted);
    }

    #[test]
    fn a_schema_one_document_without_counter_suffixes_starts_the_counter_at_one() {
        // Ids that claim no counter suffix leave the first id to be issued.
        let legacy = br#"{"schema":1,"revision":1,"records":[{"id":"draft","values":{}},{"id":"r","values":{}}],"selection":null}"#;
        let converted = parse(legacy, 2).unwrap();
        assert_eq!(converted.next_id, 1);
        assert_eq!(converted.records.len(), 2);
        assert_eq!(converted.selection, None);
    }

    #[test]
    fn a_schema_one_document_still_refuses_an_extra_counter_key() {
        // The legacy layout has no counter: `nextId` is an unknown key.
        let with_counter = br#"{"schema":1,"revision":1,"nextId":1,"records":[],"selection":null}"#;
        assert_eq!(parse(with_counter, 1), Err("E_RECORD_JSON"));
    }

    #[test]
    fn the_maximum_suffix_round_trips_through_the_exhausted_counter() {
        // A schema 1 document whose highest suffix is the u64 maximum derives
        // the exhausted sentinel by saturation instead of becoming unreadable.
        let legacy = br#"{"schema":1,"revision":3,"records":[{"id":"r1","values":{"name":"r1"}},{"id":"r18446744073709551615","values":{"name":"max"}}],"selection":"r18446744073709551615"}"#;
        let converted = parse(legacy, 4).unwrap();
        assert_eq!(converted.schema, SCHEMA_VERSION);
        assert_eq!(converted.revision, 3);
        assert_eq!(converted.next_id, u64::MAX);
        assert_eq!(converted.records.len(), 2);
        assert_eq!(converted.records[1].id, "r18446744073709551615");
        assert_eq!(
            converted.selection.as_deref(),
            Some("r18446744073709551615")
        );
        // The conversion is in memory only and serializes as schema 2; the
        // maximum id is a valid record id and survives the round trip.
        let bytes = serialize(&converted).unwrap();
        assert!(std::str::from_utf8(&bytes)
            .unwrap()
            .starts_with(r#"{"schema":2,"revision":3,"nextId":18446744073709551615,"#));
        assert_eq!(parse(&bytes, 4).unwrap(), converted);

        // Equality of counter and highest suffix is admitted only at the max
        // sentinel. Near-max counters keep their existing behaviour, while
        // ordinary equal, below or zero counters stay damaged documents.
        let parse_case = |next_id: u64, suffix: &str| {
            let doc = format!(
                r#"{{"schema":2,"revision":1,"nextId":{next_id},"records":[{{"id":"r{suffix}","values":{{}}}}],"selection":null}}"#
            );
            parse(doc.as_bytes(), 1)
        };
        assert!(parse_case(u64::MAX, "18446744073709551615").is_ok());
        assert!(parse_case(u64::MAX, "18446744073709551614").is_ok());
        assert!(parse_case(u64::MAX - 1, "18446744073709551613").is_ok());
        assert_eq!(
            parse_case(u64::MAX - 1, "18446744073709551614"),
            Err("E_RECORD_ID")
        );
        assert_eq!(
            parse_case(u64::MAX - 1, "18446744073709551615"),
            Err("E_RECORD_ID")
        );
        assert_eq!(parse_case(7, "7"), Err("E_RECORD_ID"));
        assert_eq!(parse_case(6, "7"), Err("E_RECORD_ID"));
        assert_eq!(parse_case(0, "0"), Err("E_RECORD_ID"));
        // Normal allocation still takes and advances the stored counter.
        let mut normal = document(1, &[]);
        assert_eq!(create(&screen(), &mut normal, defined()), Ok("r1".to_owned()));
        assert_eq!(normal.next_id, 2);
    }

    #[test]
    fn an_exhausted_counter_allows_edits_deletes_and_selects_but_never_allocates() {
        let screen = screen_with(4);
        let legacy = br#"{"schema":1,"revision":1,"records":[{"id":"r1","values":{"name":"one"}},{"id":"r18446744073709551615","values":{"name":"max"}}],"selection":null}"#;
        let mut live = parse(legacy, 4).unwrap();
        // Explicit edit and select are allowed and keep the exhausted counter.
        assert_eq!(
            edit(&screen, &mut live, "r18446744073709551615", defined()),
            Ok(())
        );
        assert_eq!(select(&mut live, "r18446744073709551615"), Ok(()));
        assert_eq!(
            live.selection.as_deref(),
            Some("r18446744073709551615")
        );
        assert_eq!(select(&mut live, "r1"), Ok(()));
        live.revision = 2;
        assert_eq!(parse(&serialize(&live).unwrap(), 4).unwrap(), live);
        // Create at the sentinel returns E_RECORD_ID without mutating state.
        let before = serialize(&live).unwrap();
        assert_eq!(create(&screen, &mut live, defined()), Err("E_RECORD_ID"));
        assert_eq!(live.next_id, u64::MAX);
        assert_eq!(serialize(&live).unwrap(), before);
        // Deleting the max-suffix record is allowed and never lowers the
        // counter, so a reload stays exhausted and never reissues the id.
        assert_eq!(delete(&mut live, "r18446744073709551615"), Ok(()));
        assert_eq!(live.next_id, u64::MAX);
        live.revision = 3;
        let mut reloaded = parse(&serialize(&live).unwrap(), 4).unwrap();
        assert_eq!(reloaded.next_id, u64::MAX);
        assert_eq!(reloaded.records.len(), 1);
        assert_eq!(reloaded.records[0].id, "r1");
        assert_eq!(reloaded.selection.as_deref(), Some("r1"));
        let after_delete = serialize(&reloaded).unwrap();
        assert_eq!(create(&screen, &mut reloaded, defined()), Err("E_RECORD_ID"));
        assert_eq!(serialize(&reloaded).unwrap(), after_delete);
        // Normal allocation at a non-exhausted counter still succeeds.
        let mut normal = document(1, &["r1"]);
        assert_eq!(create(&screen, &mut normal, defined()), Ok("r2".to_owned()));
        assert_eq!(normal.next_id, 3);
    }

    #[test]
    fn a_converted_schema_one_document_still_obeys_every_document_rule() {
        let dangling =
            br#"{"schema":1,"revision":1,"records":[{"id":"r1","values":{}}],"selection":"r2"}"#;
        assert_eq!(parse(dangling, 1), Err("E_RECORD_SELECTION"));
        let invalid =
            br#"{"schema":1,"revision":1,"records":[{"id":"A","values":{}}],"selection":null}"#;
        assert_eq!(parse(invalid, 1), Err("E_RECORD_ID"));
        let two = br#"{"schema":1,"revision":1,"records":[{"id":"r1","values":{}},{"id":"r2","values":{}}],"selection":null}"#;
        assert_eq!(parse(two, 1), Err("E_RECORD_LIMIT"));
        // Revision zero is never a stored state in either layout.
        let zero = br#"{"schema":1,"revision":0,"records":[],"selection":null}"#;
        assert_eq!(parse(zero, 1), Err("E_RECORD_REVISION"));
    }

    #[test]
    fn a_legacy_document_at_the_old_bound_converts_and_its_same_length_edit_still_saves() {
        // The worst case for the counter: a schema 1 document the old 1 MiB
        // rule accepted exactly, and the widest counter it can derive.
        let legacy_at = |size: usize| {
            let frame = |pad: &str| {
                format!(
                    r#"{{"schema":1,"revision":1,"records":[{{"id":"r18446744073709551614","values":{{"legacy":"{pad}"}}}},{{"id":"r2","values":{{"notes":"aaaaaaaa","ready":true}}}}],"selection":null}}"#
                )
            };
            frame(&"a".repeat(size - frame("").len()))
        };
        let legacy = legacy_at(LEGACY_MAX_BYTES);
        assert_eq!(legacy.len(), LEGACY_MAX_BYTES);
        let converted = parse(legacy.as_bytes(), 4).unwrap();
        assert_eq!(converted.next_id, u64::MAX);
        // The next save writes the counter, and the converted document lands
        // exactly on the new bound: the headroom is neither missing nor rounded.
        let stored = serialize(&converted).unwrap();
        assert_eq!(stored.len(), MAX_BYTES);
        assert_eq!(parse(&stored, 4).unwrap(), converted);
        // A same-length edit changes no byte count, so the document the old rule
        // accepted stays savable after the conversion.
        let mut edited = converted;
        assert_eq!(
            edit(
                &screen(),
                &mut edited,
                "r2",
                write(&[("notes", json!("bbbbbbbb")), ("ready", json!(true))]),
            ),
            Ok(())
        );
        let saved = serialize(&edited).unwrap();
        assert_eq!(saved.len(), stored.len());
        assert_eq!(parse(&saved, 4).unwrap(), edited);
    }

    #[test]
    fn the_bound_covers_the_counter_headroom_and_refuses_only_beyond_it() {
        let current_at = |size: usize| {
            let frame = |pad: &str| {
                format!(
                    r#"{{"schema":2,"revision":1,"nextId":1,"records":[{{"id":"draft","values":{{"legacy":"{pad}"}}}}],"selection":null}}"#
                )
            };
            frame(&"a".repeat(size - frame("").len()))
        };
        let legacy_at = |size: usize| {
            let frame = |pad: &str| {
                format!(
                    r#"{{"schema":1,"revision":1,"records":[{{"id":"draft","values":{{"legacy":"{pad}"}}}}],"selection":null}}"#
                )
            };
            frame(&"a".repeat(size - frame("").len()))
        };
        // A schema 2 document one byte past the old 1 MiB bound was refused
        // before the headroom existed; it is a valid document now.
        let accepted = current_at(LEGACY_MAX_BYTES + 1);
        assert_eq!(accepted.len(), LEGACY_MAX_BYTES + 1);
        assert!(parse(accepted.as_bytes(), 2).is_ok());
        // Exactly the new bound is accepted in both layouts...
        assert!(parse(current_at(MAX_BYTES).as_bytes(), 2).is_ok());
        assert!(parse(legacy_at(MAX_BYTES).as_bytes(), 2).is_ok());
        // ... and one byte past it is the record limit in both.
        let refused = current_at(MAX_BYTES + 1);
        assert_eq!(refused.len(), MAX_BYTES + 1);
        assert_eq!(parse(refused.as_bytes(), 2), Err("E_RECORD_LIMIT"));
        assert_eq!(
            parse(legacy_at(MAX_BYTES + 1).as_bytes(), 2),
            Err("E_RECORD_LIMIT")
        );
    }

    fn id_set_screen() -> screen::Screen {
        let parsed = serde_json::from_value(json!({
            "id": "list", "title": "List", "titleField": "name", "maxRecords": 4,
            "fields": [
                {"id":"name","label":"Name","type":"string","maxLength":8,"default":"draft"},
                {"id":"ids","label":"Ids","required":true,"type":"id-set",
                    "maxItems":2,"maxItemLength":8,"default":[]},
                {"id":"optional","label":"Optional","type":"id-set",
                    "maxItems":1,"maxItemLength":4,"default":[]}],
            "actions": ["create", "edit"],
        }));
        assert!(
            parsed.is_ok(),
            "expected id-set screen declaration to parse before record save validation; got {parsed:?}"
        );
        parsed.unwrap()
    }

    #[test]
    fn id_set_records_validate_saved_values_and_never_refill_a_cleared_field() {
        let screen = id_set_screen();
        // The declaration default [] seeds a draft only; a write never inherits it.
        assert_eq!(screen.defaults()["ids"], json!([]));
        assert_eq!(screen.defaults()["optional"], json!([]));
        let mut document = empty();
        assert_eq!(
            create(&screen, &mut document, write(&[("name", json!("one"))])),
            Err("E_RECORD_REQUIRED")
        );
        let id = create(
            &screen,
            &mut document,
            write(&[("name", json!("one")), ("ids", json!([]))]),
        )
        .unwrap();
        assert_eq!(document.records[0].values.get("optional"), None);
        document.revision = 1;
        let before = serialize(&document).unwrap();
        for values in [
            write(&[("name", json!("one")), ("ids", json!(["a", "b", "c"]))]),
            write(&[
                ("name", json!("one")),
                ("ids", json!(["a", "b"])),
                ("optional", json!(["12345"])),
            ]),
            write(&[("name", json!("one")), ("ids", json!("[\"a\"]"))]),
            write(&[("name", json!("one")), ("ids", json!(["a", "a"]))]),
            write(&[("name", json!("one")), ("ids", json!(null))]),
            write(&[("name", json!("one")), ("ids", json!(["../a"]))]),
            write(&[("name", json!("one")), ("ids", json!(["https://x"]))]),
            write(&[("name", json!("one")), ("ids", json!(["<b>"]))]),
            write(&[("name", json!("one")), ("ids", json!(["a b"]))]),
            write(&[("name", json!("one")), ("ids", json!(["a\u{0}b"]))]),
            write(&[
                ("name", json!("one")),
                ("ids", json!(["a"])),
                ("optional", json!(["a", "b"])),
            ]),
        ] {
            assert_eq!(
                create(&screen, &mut document, values.clone()),
                Err("E_RECORD_VALUE"),
                "{values:?}"
            );
            assert_eq!(
                edit(&screen, &mut document, &id, values),
                Err("E_RECORD_VALUE")
            );
            assert_eq!(serialize(&document).unwrap(), before);
        }
        let accepted = write(&[
            ("name", json!("one")),
            ("ids", json!(["a", "b"])),
            ("optional", json!(["1234"])),
        ]);
        assert_eq!(edit(&screen, &mut document, &id, accepted.clone()), Ok(()));
        assert_eq!(document.records[0].values, accepted);
        // Clearing omits the optional field instead of reinserting [] or a default.
        let cleared = write(&[("name", json!("one")), ("ids", json!([]))]);
        assert_eq!(edit(&screen, &mut document, &id, cleared.clone()), Ok(()));
        assert_eq!(document.records[0].values.get("optional"), None);
        assert_eq!(document.records[0].values["ids"], json!([]));
        document.revision = 2;
        let bytes = serialize(&document).unwrap();
        assert_eq!(parse(&bytes, 4).unwrap().records[0].values, cleared);
        // Record document schemas 1 and 2 stay compatible; the value is plain data.
        let legacy = br#"{"schema":1,"revision":1,"records":[{"id":"r1","values":{"name":"one","ids":["a","b"]}}],"selection":null}"#;
        let converted = parse(legacy, 4).unwrap();
        assert_eq!(converted.schema, SCHEMA_VERSION);
        assert_eq!(converted.records[0].values["ids"], json!(["a", "b"]));
        assert_eq!(converted.next_id, 2);
    }
}
