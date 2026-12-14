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
fn valid_identifier(id: &str) -> bool {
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
