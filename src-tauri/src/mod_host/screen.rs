//! Closed declaration contract for the `screens` (`schemaVersion` 3) manifest.
//!
//! One package describes one standard screen: a list, one editor and the
//! buttons that operate on it. The host, never the package, decides how it is
//! rendered, and this module knows no concrete mod.

use super::manifest::Setting;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

const SCHEMA: &str = "E_SCHEMA";
const MAX_FIELDS: usize = 32;
const MAX_RECORDS: u32 = 1000;
const MAX_TEXT_BYTES: usize = 8192;
const MAX_LABEL_BYTES: usize = 80;
const MAX_ACTIONS: usize = 4;
const MAX_ID_SET_ITEMS: usize = 64;
const MAX_ID_SET_ITEM_BYTES: usize = 64;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Screen {
    id: String,
    title: String,
    title_field: String,
    max_records: u32,
    fields: Vec<Field>,
    actions: Vec<Action>,
}

/// Closed host-managed actions. `select` only records a selection in the mod's
/// own data, so it carries no further semantics in this unit.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Action {
    Create,
    Edit,
    Delete,
    Select,
}

/// One editor field: shared identity plus exactly one closed value type.
#[derive(Debug, PartialEq)]
pub(super) struct Field {
    id: String,
    label: String,
    /// A required field must be defined on every record write.
    required: bool,
    value: FieldValue,
}

#[derive(Debug, PartialEq)]
enum FieldValue {
    Setting(Setting),
    /// `text` shares the string shape but not its 2048-byte ceiling.
    Text {
        max_length: usize,
        default: String,
    },
    /// v4-only bounded set of opaque reference ids, never arbitrary JSON text.
    IdSet {
        max_items: usize,
        max_item_length: usize,
    },
}

impl Screen {
    pub(super) fn validate(&self) -> bool {
        self.validate_with(false)
    }

    /// v4 is the only version that may declare an `id-set` field.
    pub(super) fn validate_v4(&self) -> bool {
        self.validate_with(true)
    }

    fn validate_with(&self, id_sets: bool) -> bool {
        valid_identifier(&self.id)
            && valid_label(&self.title)
            && (1..=MAX_RECORDS).contains(&self.max_records)
            && (1..=MAX_FIELDS).contains(&self.fields.len())
            // Unique among fields; the screen id is not part of that namespace.
            && self.fields.iter().enumerate().all(|(index, field)| {
                !self.fields[..index]
                    .iter()
                    .any(|prior| prior.id == field.id)
            })
            && self.fields.iter().all(|field| {
                if id_sets {
                    field.valid_v4()
                } else {
                    field.valid()
                }
            })
            && self
                .fields
                .iter()
                .any(|field| field.id == self.title_field && field.is_string())
            && !self.actions.is_empty()
            && self.actions.len() <= MAX_ACTIONS
            && self
                .actions
                .iter()
                .enumerate()
                .all(|(index, action)| !self.actions[..index].contains(action))
    }

    pub(super) fn id(&self) -> &str {
        &self.id
    }

    /// Every caller of the records store (units U3 and U5) MUST pass this value
    /// as the record bound: the store enforces only the bound it is given, plus
    /// the absolute 1000-record cap.
    pub(super) fn max_records(&self) -> u32 {
        self.max_records
    }

    /// The declared action set is closed: a write the manifest does not declare
    /// is refused before the host touches a stored document.
    pub(super) fn allows(&self, action: Action) -> bool {
        self.actions.contains(&action)
    }

    /// One declared field by id: the only keys a record write may carry.
    pub(super) fn field(&self, id: &str) -> Option<&Field> {
        self.fields.iter().find(|field| field.id == id)
    }

    /// Whether a write left a required field out. A cleared field is absent by
    /// design, so presence is the whole answer here.
    pub(super) fn missing_required(&self, values: &BTreeMap<String, Value>) -> bool {
        self.fields
            .iter()
            .any(|field| field.required && !values.contains_key(&field.id))
    }

    /// Every declared default keyed by field id: the seed of a new draft. No
    /// write ever consults it, so a cleared field stays undefined instead of
    /// recovering this value.
    pub(super) fn defaults(&self) -> BTreeMap<String, Value> {
        self.fields
            .iter()
            .map(|field| (field.id.clone(), field.default_value()))
            .collect()
    }
}

impl<'de> Deserialize<'de> for Field {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::from_value(Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// The declaration shape of one field, read back unchanged: the closed value
/// type keeps its own `type`, constraint and `default` keys next to `id`,
/// `label` and `required`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldShape<'a> {
    id: &'a str,
    label: &'a str,
    required: bool,
    #[serde(flatten)]
    value: ValueShape<'a>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum ValueShape<'a> {
    Setting(&'a Setting),
    Text {
        #[serde(rename = "type")]
        kind: &'static str,
        #[serde(rename = "maxLength")]
        max_length: usize,
        default: &'a str,
    },
    IdSet {
        #[serde(rename = "type")]
        kind: &'static str,
        #[serde(rename = "maxItems")]
        max_items: usize,
        #[serde(rename = "maxItemLength")]
        max_item_length: usize,
        default: &'a [String],
    },
}

impl Serialize for Field {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let value = match &self.value {
            FieldValue::Setting(setting) => ValueShape::Setting(setting),
            FieldValue::Text {
                max_length,
                default,
            } => ValueShape::Text {
                kind: "text",
                max_length: *max_length,
                default,
            },
            FieldValue::IdSet {
                max_items,
                max_item_length,
            } => ValueShape::IdSet {
                kind: "id-set",
                max_items: *max_items,
                max_item_length: *max_item_length,
                default: &[],
            },
        };
        FieldShape {
            id: &self.id,
            label: &self.label,
            required: self.required,
            value,
        }
        .serialize(serializer)
    }
}

impl Field {
    /// Lifts `id`, `label` and `required` off the object so every remaining key
    /// is judged by the same closed `Setting` contract as a v1/v2 setting. That
    /// keeps one copy of the type, default and unknown-key rules.
    fn from_value(value: Value) -> Result<Self, &'static str> {
        let Value::Object(mut object) = value else {
            return Err(SCHEMA);
        };
        let id = take_string(&mut object, "id")?;
        let label = take_string(&mut object, "label")?;
        let required = match object.remove("required") {
            None => false,
            Some(Value::Bool(required)) => required,
            Some(_) => return Err(SCHEMA),
        };
        let kind = take_string(&mut object, "type")?;
        let value = if kind == "text" {
            let max_length = take_usize(&mut object, "maxLength")?;
            let default = take_string(&mut object, "default")?;
            if !object.is_empty() {
                return Err(SCHEMA);
            }
            FieldValue::Text {
                max_length,
                default,
            }
        } else if kind == "id-set" {
            let max_items = take_usize(&mut object, "maxItems")?;
            let max_item_length = take_usize(&mut object, "maxItemLength")?;
            let empty_default = matches!(
                object.remove("default"),
                Some(Value::Array(values)) if values.is_empty()
            );
            if !empty_default || !object.is_empty() {
                return Err(SCHEMA);
            }
            FieldValue::IdSet {
                max_items,
                max_item_length,
            }
        } else {
            object.insert("type".to_owned(), Value::String(kind));
            FieldValue::Setting(serde_json::from_value(Value::Object(object)).map_err(|_| SCHEMA)?)
        };
        Ok(Self {
            id,
            label,
            required,
            value,
        })
    }

    /// A write accepts exactly what the declaration accepts: `Setting::accepts`
    /// for the shared types, and the same string rule with its own ceiling for
    /// `text`, so neither path can take a value over its bound.
    pub(super) fn accepts(&self, value: &Value) -> bool {
        match &self.value {
            FieldValue::Setting(setting) => setting.accepts(value),
            FieldValue::Text { max_length, .. } => {
                *max_length <= MAX_TEXT_BYTES
                    && value.as_str().is_some_and(|v| v.len() <= *max_length)
            }
            FieldValue::IdSet {
                max_items,
                max_item_length,
            } => {
                (1..=MAX_ID_SET_ITEMS).contains(max_items)
                    && (1..=MAX_ID_SET_ITEM_BYTES).contains(max_item_length)
                    && accepts_id_set(value, *max_items, *max_item_length)
            }
        }
    }

    fn default_value(&self) -> Value {
        match &self.value {
            FieldValue::Setting(setting) => setting.default_value(),
            FieldValue::Text { default, .. } => Value::from(default.clone()),
            FieldValue::IdSet { .. } => Value::Array(Vec::new()),
        }
    }

    fn valid(&self) -> bool {
        self.valid_with(false)
    }

    fn valid_v4(&self) -> bool {
        self.valid_with(true)
    }

    fn valid_with(&self, id_sets: bool) -> bool {
        valid_identifier(&self.id)
            && valid_label(&self.label)
            && match &self.value {
                // Reuses `Setting::accepts`, so a field default obeys exactly the
                // constraints the host enforces for the same setting type.
                FieldValue::Setting(setting) => setting.accepts(&setting.default_value()),
                FieldValue::Text {
                    max_length,
                    default,
                } => *max_length <= MAX_TEXT_BYTES && default.len() <= *max_length,
                FieldValue::IdSet {
                    max_items,
                    max_item_length,
                } => {
                    id_sets
                        && (1..=MAX_ID_SET_ITEMS).contains(max_items)
                        && (1..=MAX_ID_SET_ITEM_BYTES).contains(max_item_length)
                }
            }
    }

    fn is_string(&self) -> bool {
        matches!(self.value, FieldValue::Setting(Setting::String { .. }))
    }
}

fn take_string(object: &mut Map<String, Value>, key: &str) -> Result<String, &'static str> {
    match object.remove(key) {
        Some(Value::String(value)) => Ok(value),
        _ => Err(SCHEMA),
    }
}

fn take_usize(object: &mut Map<String, Value>, key: &str) -> Result<usize, &'static str> {
    object
        .remove(key)
        .and_then(|value| value.as_u64())
        .and_then(|value| usize::try_from(value).ok())
        .ok_or(SCHEMA)
}

/// One v4 `id-set` value: a JSON array of unique opaque ids inside the declared
/// item and byte bounds. Ids are lexical tokens only: no paths, `..`, URLs,
/// markup, whitespace or controls.
fn accepts_id_set(value: &Value, max_items: usize, max_item_length: usize) -> bool {
    let Some(items) = value.as_array() else {
        return false;
    };
    items.len() <= max_items
        && items.iter().enumerate().all(|(index, item)| {
            item.as_str().is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= max_item_length
                    && id.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
                    })
                    && !id.starts_with('.')
                    && !id.ends_with('.')
                    && !id.contains("..")
                    && !items[..index]
                        .iter()
                        .any(|prior| prior.as_str() == Some(id))
            })
        })
}

/// `^[a-z][a-z0-9-]{0,31}$`, the stable identifier shape of screens and fields.
pub(super) fn valid_identifier(id: &str) -> bool {
    id.len() <= 32
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= MAX_LABEL_BYTES
        && label.trim() == label
        && !label.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn field(raw: Value) -> Result<Field, serde_json::Error> {
        serde_json::from_value(raw)
    }

    fn valid_field(raw: Value) -> bool {
        field(raw).is_ok_and(|field| field.valid())
    }

    fn boolean(id: &str) -> Value {
        json!({"id": id, "label": "Field", "type": "boolean", "default": false})
    }

    fn string(id: &str) -> Value {
        json!({"id": id, "label": "Field", "type": "string", "maxLength": 8, "default": ""})
    }

    fn screen(fields: Value, actions: Value) -> Screen {
        serde_json::from_value(json!({"id": "list", "title": "List", "titleField": "first",
            "maxRecords": 50, "fields": fields, "actions": actions}))
        .unwrap()
    }

    #[test]
    fn accepts_every_closed_field_type_and_action() {
        let fields = json!([
            {"id":"first","label":"First","type":"string","maxLength":2048,"default":"x"},
            {"id":"notes","label":"Notes","type":"text","maxLength":8192,"default":"x"},
            {"id":"level","label":"Level","type":"integer","min":-5,"max":5,"default":-5},
            {"id":"ready","label":"Ready","required":true,"type":"boolean","default":true},
            {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"b"}]);
        let parsed = screen(fields.clone(), json!(["select", "create"]));
        assert!(parsed.validate() && parsed.fields[3].required);
        assert_eq!(parsed.actions, [Action::Select, Action::Create]);
        for index in [0, 2, 3, 4] {
            assert!(matches!(parsed.fields[index].value, FieldValue::Setting(_)));
        }
        assert!(matches!(
            parsed.fields[1].value,
            FieldValue::Text {
                max_length: 8192,
                ..
            }
        ));
        let all = json!(["create", "edit", "delete", "select"]);
        assert!(screen(fields, all).validate());
    }

    #[test]
    fn rejects_a_default_that_breaks_its_own_constraints() {
        for raw in [
            json!({"id":"a","label":"A","type":"string","maxLength":1,"default":"xx"}),
            json!({"id":"a","label":"A","type":"text","maxLength":1,"default":"xx"}),
            json!({"id":"a","label":"A","type":"integer","min":1,"max":2,"default":3}),
            json!({"id":"a","label":"A","type":"integer","min":2,"max":1,"default":2}),
            json!({"id":"a","label":"A","type":"boolean","default":"true"}),
            json!({"id":"a","label":"A","type":"enum","values":[],"default":"a"}),
            json!({"id":"a","label":"A","type":"enum","values":["a","a"],"default":"a"}),
            json!({"id":"a","label":"A","type":"enum","values":["a"],"default":"b"}),
        ] {
            assert!(!valid_field(raw.clone()), "{raw}");
        }
        assert!(valid_field(json!({"id":"a","label":"A","type":"string",
            "maxLength":2048,"default":"x".repeat(2048)})));
        assert!(!valid_field(json!({"id":"a","label":"A","type":"string",
            "maxLength":2049,"default":""})));
        assert!(valid_field(json!({"id":"a","label":"A","type":"text",
            "maxLength":8192,"default":"x"})));
        assert!(!valid_field(json!({"id":"a","label":"A","type":"text",
            "maxLength":8193,"default":""})));
        assert!(valid_field(json!({"id":"a","label":"A","type":"integer",
            "min":-9,"max":9,"default":-9})));
    }

    #[test]
    fn rejects_unknown_field_keys_and_types() {
        for raw in [
            json!({"id":"a","label":"A","type":"date","default":"x"}),
            json!({"id":"a","label":"A","type":"string","maxLength":1,"default":"","hint":"x"}),
            json!({"id":"a","label":"A","type":"text","maxLength":1,"default":"","hint":"x"}),
            json!({"id":"a","label":"A","type":"string","maxLength":1}),
            json!({"id":"a","label":"A","type":"boolean","default":false,"required":"yes"}),
        ] {
            assert!(field(raw.clone()).is_err(), "{raw}");
        }
        let extra = json!({"id":"list","title":"List","titleField":"first","maxRecords":1,
            "fields":[string("first")],"actions":["create"],"extra":true});
        assert!(serde_json::from_value::<Screen>(extra).is_err());
    }

    #[test]
    fn ids_and_labels_follow_the_declared_shape() {
        for id in ["a", "abc-123", "a-"] {
            assert!(valid_field(boolean(id)), "{id}");
        }
        let long = "a".repeat(33);
        for id in ["", "A", "1a", "-a", "a_b", "a b", long.as_str()] {
            assert!(!valid_field(boolean(id)), "{id:?}");
        }
        let labeled = |label: &str| {
            let mut raw = boolean("a");
            raw["label"] = json!(label);
            valid_field(raw)
        };
        for label in ["", " x", "x ", "a\u{7}b"] {
            assert!(!labeled(label), "{label:?}");
        }
        assert!(labeled(&"x".repeat(80)));
        assert!(!labeled(&"x".repeat(81)));
    }

    #[test]
    fn field_and_record_bounds_are_enforced() {
        let fields = |count: usize| {
            let mut fields = vec![string("first")];
            fields.extend((1..count.max(1)).map(|index| boolean(&format!("f{index}"))));
            Value::Array(if count == 0 { Vec::new() } else { fields })
        };
        assert!(screen(fields(1), json!(["create"])).validate());
        assert!(screen(fields(32), json!(["create"])).validate());
        assert!(!screen(fields(0), json!(["create"])).validate());
        assert!(!screen(fields(33), json!(["create"])).validate());
        for (records, valid) in [(1_u64, true), (1000, true), (0, false), (1001, false)] {
            let raw = json!({"id":"list","title":"List","titleField":"first","maxRecords":records,
                "fields":[string("first")],"actions":["create"]});
            let parsed = serde_json::from_value::<Screen>(raw).unwrap();
            assert_eq!(parsed.validate(), valid, "{records}");
        }
    }

    #[test]
    fn actions_are_closed_unique_and_ordered() {
        let one = |actions: Value| screen(json!([string("first")]), actions);
        assert_eq!(
            one(json!(["select", "create"])).actions,
            [Action::Select, Action::Create]
        );
        assert!(one(json!(["create", "edit", "delete", "select"])).validate());
        assert!(!one(json!(["create", "create"])).validate());
        assert!(!one(json!([])).validate());
        let unknown = json!({"id":"list","title":"List","titleField":"first","maxRecords":1,
            "fields":[string("first")],"actions":["save"]});
        assert!(serde_json::from_value::<Screen>(unknown).is_err());
    }

    #[test]
    fn defaults_seed_a_draft_and_the_declared_actions_gate_writes() {
        let parsed = screen(
            json!([
                {"id":"first","label":"First","type":"string","maxLength":4,"default":"x"},
                {"id":"notes","label":"Notes","type":"text","maxLength":8192,"default":"y"},
                {"id":"level","label":"Level","type":"integer","min":0,"max":2,"default":1},
                {"id":"ready","label":"Ready","required":true,"type":"boolean","default":true}]),
            json!(["create", "select"]),
        );
        assert_eq!(
            parsed.defaults(),
            BTreeMap::from([
                ("first".to_owned(), json!("x")),
                ("notes".to_owned(), json!("y")),
                ("level".to_owned(), json!(1)),
                ("ready".to_owned(), json!(true)),
            ])
        );
        assert!(parsed.allows(Action::Create) && parsed.allows(Action::Select));
        assert!(!parsed.allows(Action::Edit) && !parsed.allows(Action::Delete));
        assert!(!parsed.missing_required(&BTreeMap::from([("ready".to_owned(), json!(false))])));
        assert!(parsed.missing_required(&BTreeMap::from([("first".to_owned(), json!("x"))])));
        assert!(parsed.field("absent").is_none());

        let notes = parsed.field("notes").unwrap();
        assert!(notes.accepts(&json!("x".repeat(8192))));
        assert!(!notes.accepts(&json!("x".repeat(8193))));
        assert!(!notes.accepts(&Value::Null) && !notes.accepts(&json!(1)));
        // The ceiling holds even for a field parsed past it: never taken.
        let over = field(json!({"id":"a","label":"A","type":"text",
            "maxLength":8193,"default":""}))
        .unwrap();
        assert!(!over.accepts(&json!("")) && !over.valid());
    }

    #[test]
    fn title_field_must_reference_a_string_field() {
        let mut raw = json!({"id":"list","title":"List","titleField":"first","maxRecords":1,
            "fields":[boolean("first")],"actions":["create"]});
        let valid = |raw: &Value| {
            serde_json::from_value::<Screen>(raw.clone())
                .unwrap()
                .validate()
        };
        assert!(!valid(&raw));
        raw["fields"][0] =
            json!({"id":"first","label":"F","type":"text","maxLength":1,"default":""});
        assert!(!valid(&raw));
        raw["fields"][0] =
            json!({"id":"first","label":"F","type":"string","maxLength":1,"default":""});
        assert!(valid(&raw));
        raw["titleField"] = json!("absent");
        assert!(!valid(&raw));
    }

    #[test]
    fn screen_identity_and_title_follow_the_declared_shape() {
        for (id, title) in [("List", "List"), ("list", ""), ("list", " List")] {
            let raw = json!({"id":id,"title":title,"titleField":"first","maxRecords":1,
                "fields":[string("first")],"actions":["create"]});
            assert!(
                !serde_json::from_value::<Screen>(raw).unwrap().validate(),
                "{id:?} {title:?}"
            );
        }
    }

    #[test]
    fn serializes_the_declared_screen_wire_shape() {
        let parsed = screen(
            json!([
                {"id":"first","label":"First","type":"string","maxLength":64,"default":"x"},
                {"id":"notes","label":"Notes","required":true,"type":"text","maxLength":8192,"default":"y"},
                {"id":"level","label":"Level","type":"integer","min":-5,"max":5,"default":-5},
                {"id":"ready","label":"Ready","required":true,"type":"boolean","default":true},
                {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"b"}]),
            json!(["delete", "select", "create", "edit"]),
        );
        let value = serde_json::to_value(&parsed).unwrap();
        assert_eq!(value["titleField"], json!("first"));
        assert_eq!(value["maxRecords"], json!(50));
        assert_eq!(
            value["fields"],
            json!([
                {"id":"first","label":"First","required":false,"type":"string","maxLength":64,"default":"x"},
                {"id":"notes","label":"Notes","required":true,"type":"text","maxLength":8192,"default":"y"},
                {"id":"level","label":"Level","required":false,"type":"integer","min":-5,"max":5,"default":-5},
                {"id":"ready","label":"Ready","required":true,"type":"boolean","default":true},
                {"id":"kind","label":"Kind","required":false,"type":"enum","values":["a","b"],"default":"b"}])
        );
        assert_eq!(
            value["actions"],
            json!(["delete", "select", "create", "edit"])
        );
        let mut keys: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "actions",
                "fields",
                "id",
                "maxRecords",
                "title",
                "titleField"
            ]
        );
    }

    #[test]
    fn declaration_round_trips_through_serialization() {
        let declaration = json!({
            "id": "list",
            "title": "List",
            "titleField": "first",
            "maxRecords": 50,
            "fields": [
                {"id":"first","label":"First","required":false,"type":"string","maxLength":64,"default":"x"},
                {"id":"notes","label":"Notes","required":true,"type":"text","maxLength":8192,"default":"y"},
                {"id":"level","label":"Level","required":false,"type":"integer","min":-5,"max":5,"default":-5},
                {"id":"ready","label":"Ready","required":true,"type":"boolean","default":true},
                {"id":"kind","label":"Kind","required":false,"type":"enum","values":["a","b"],"default":"b"}
            ],
            "actions": ["delete", "select", "create", "edit"]
        });
        let parsed: Screen = serde_json::from_value(declaration.clone()).unwrap();
        assert!(parsed.validate());
        let serialized = serde_json::to_value(&parsed).unwrap();
        assert_eq!(serialized["fields"], declaration["fields"]);
        assert_eq!(serialized["actions"], declaration["actions"]);
        assert_eq!(serialized, declaration);
    }

    fn id_set_field(max_items: usize, max_item_length: usize) -> Value {
        json!({"id":"ids","label":"Ids","type":"id-set","maxItems":max_items,
            "maxItemLength":max_item_length,"default":[]})
    }

    #[test]
    fn id_set_fields_parse_bound_values_and_reject_unsafe_identifiers() {
        let parsed = field(id_set_field(3, 8)).unwrap();
        assert_eq!(parsed.default_value(), json!([]));
        assert_eq!(
            serde_json::to_value(&parsed).unwrap(),
            json!({"id":"ids","label":"Ids","required":false,"type":"id-set",
                "maxItems":3,"maxItemLength":8,"default":[]})
        );
        for accepted in [
            json!([]),
            json!(["a", "b"]),
            json!(["12345678"]),
            json!(["idle_1", "vrma-01", "pose.one"]),
        ] {
            assert!(parsed.accepts(&accepted), "{accepted}");
        }
        for refused in [
            json!(["a", "b", "c", "d"]),
            json!(["123456789"]),
            json!(["a", "a"]),
            json!([""]),
            json!([1]),
            json!("[\"a\"]"),
            json!(null),
            json!({"a": 1}),
            json!(["a/b"]),
            json!(["a\\b"]),
            json!(["."]),
            json!([".."]),
            json!(["../a"]),
            json!(["id..x"]),
            json!([".hidden"]),
            json!(["https://example.invalid/x"]),
            json!(["javascript:alert(1)"]),
            json!(["<script>"]),
            json!(["a&b"]),
            json!(["a b"]),
            json!(["a\tb"]),
            json!(["a\u{0}b"]),
        ] {
            assert!(!parsed.accepts(&refused), "{refused}");
        }
        let wide = field(id_set_field(64, 64)).unwrap();
        assert!(wide.accepts(&json!(["a".repeat(64)])));
        assert!(!wide.accepts(&json!(["a".repeat(65)])));
        for (items, bytes) in [(0, 8), (65, 8), (1, 0), (1, 65)] {
            let invalid = field(id_set_field(items, bytes)).unwrap();
            assert!(!invalid.accepts(&json!([])), "{items}/{bytes}");
        }
        for raw in [
            json!({"id":"ids","label":"Ids","type":"id-set","maxItems":1,"maxItemLength":8}),
            json!({"id":"ids","label":"Ids","type":"id-set","maxItems":1,"maxItemLength":8,"default":["a"]}),
            json!({"id":"ids","label":"Ids","type":"id-set","maxItems":1,"maxItemLength":8,"default":[],"extra":true}),
        ] {
            assert!(field(raw.clone()).is_err(), "{raw}");
        }
    }

    #[test]
    fn v3_screens_reject_id_set_fields_while_drafts_keep_an_explicit_default() {
        let raw = json!({"id":"list","title":"List","titleField":"first","maxRecords":1,
            "fields":[
                {"id":"first","label":"First","type":"string","maxLength":8,"default":""},
                id_set_field(2, 8)],
            "actions":["create","edit"]});
        let parsed: Screen = serde_json::from_value(raw).unwrap();
        assert!(!parsed.validate());
        assert_eq!(parsed.defaults()["ids"], json!([]));
        assert!(parsed.field("ids").unwrap().accepts(&json!(["a"])));
        assert!(parsed.field("ids").unwrap().accepts(&json!([])));
    }
}
