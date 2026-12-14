//! Closed declaration contract for the `screens` (`schemaVersion` 3) manifest.
//!
//! One package describes one standard screen: a list, one editor and the
//! buttons that operate on it. The host, never the package, decides how it is
//! rendered, and this module knows no concrete mod.

use super::manifest::Setting;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

const SCHEMA: &str = "E_SCHEMA";
const MAX_FIELDS: usize = 32;
const MAX_RECORDS: u32 = 1000;
const MAX_TEXT_BYTES: usize = 8192;
const MAX_LABEL_BYTES: usize = 80;
const MAX_ACTIONS: usize = 4;

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Screen {
    id: String,
    title: String,
    title_field: String,
    max_records: u32,
    fields: Vec<Field>,
    actions: Vec<Action>,
}

/// Closed host-managed actions. `select` only records a selection in the mod's
/// own data, so it carries no further semantics in this unit.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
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
    /// Parsed and preserved; the editor unit is the first reader.
    #[allow(dead_code)]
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
}

impl Screen {
    pub(super) fn validate(&self) -> bool {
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
            && self.fields.iter().all(Field::valid)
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

    #[allow(dead_code)]
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    /// Every caller of the records store (units U3 and U5) MUST pass this value
    /// as the record bound: the store enforces only the bound it is given, plus
    /// the absolute 1000-record cap.
    #[allow(dead_code)]
    pub(super) fn max_records(&self) -> u32 {
        self.max_records
    }
}

impl<'de> Deserialize<'de> for Field {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::from_value(Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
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

    fn valid(&self) -> bool {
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
}
