use semver::Version;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const SCHEMA: &str = "E_SCHEMA";
const CAPABILITY: &str = "E_CAPABILITY";
const BUBBLE: &str = "bubble.visibility";
const EXCLUSIVE: &str = "ui.bubble.visibility";
const MODES: [&str; 3] = ["observe", "hide-when-present", "show-normal"];
const SUPPORTED: [Version; 1] = [Version::new(1, 0, 0)];

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Manifest {
    schema_version: u32,
    pub(super) id: String,
    #[serde(deserialize_with = "version")]
    pub(super) version: Version,
    host_api: ApiRange,
    pub(super) capabilities: Vec<String>,
    pub(super) exclusive: Vec<String>,
    pub(super) settings: BTreeMap<String, Setting>,
    #[serde(default, deserialize_with = "present_contribution")]
    pub(super) contribution: Option<Contribution>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct ApiRange {
    #[serde(deserialize_with = "version")]
    min: Version,
    #[serde(deserialize_with = "version")]
    max: Version,
}

fn version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Version, D::Error> {
    Version::parse(&String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
}

fn present_contribution<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Contribution>, D::Error> {
    Contribution::deserialize(d).map(Some)
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Contribution {
    kind: String,
    windows: Vec<String>,
    pub(super) mode_setting: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Setting {
    Boolean {
        default: bool,
    },
    Integer {
        min: i64,
        max: i64,
        default: i64,
    },
    String {
        #[serde(rename = "maxLength")]
        max_length: usize,
        default: String,
    },
    Enum {
        values: Vec<String>,
        default: String,
    },
}

impl Setting {
    pub(super) fn accepts(&self, value: &Value) -> bool {
        match self {
            Self::Boolean { .. } => value.is_boolean(),
            Self::Integer { min, max, .. } => {
                value.as_i64().is_some_and(|v| (*min..=*max).contains(&v))
            }
            Self::String { max_length, .. } => {
                *max_length <= 2048 && value.as_str().is_some_and(|v| v.len() <= *max_length)
            }
            Self::Enum { values, .. } => {
                unique(values)
                    && value
                        .as_str()
                        .is_some_and(|v| values.iter().any(|choice| choice == v))
            }
        }
    }

    pub(super) fn default_value(&self) -> Value {
        match self {
            Self::Boolean { default } => Value::from(*default),
            Self::Integer { default, .. } => Value::from(*default),
            Self::String { default, .. } | Self::Enum { default, .. } => {
                Value::from(default.clone())
            }
        }
    }
}

fn unique(values: &[String]) -> bool {
    values.iter().collect::<BTreeSet<_>>().len() == values.len()
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() <= 255
        && id.contains('.')
        && id.split('.').all(|part| {
            let alnum = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
            part.as_bytes().first().copied().is_some_and(alnum)
                && part.as_bytes().last().copied().is_some_and(alnum)
                && part.bytes().all(|c| alnum(c) || c == b'-')
        })
}

pub(super) fn validate(bytes: &[u8]) -> Result<Manifest, &'static str> {
    let json = super::strict_json::parse(bytes).map_err(|_| SCHEMA)?;
    let manifest: Manifest = serde_json::from_value(json).map_err(|_| SCHEMA)?;
    if manifest.schema_version != 1
        || !valid_id(&manifest.id)
        || manifest
            .host_api
            .min
            .cmp_precedence(&manifest.host_api.max)
            .is_gt()
        || manifest
            .settings
            .values()
            .any(|field| !field.accepts(&field.default_value()))
    {
        return Err(SCHEMA);
    }
    if SUPPORTED
        .iter()
        .filter(|api| {
            api.major == manifest.host_api.min.major
                && api.major == manifest.host_api.max.major
                && !api.cmp_precedence(&manifest.host_api.min).is_lt()
                && !api.cmp_precedence(&manifest.host_api.max).is_gt()
        })
        .max_by(|a, b| a.cmp_precedence(b))
        .is_none()
    {
        return Err("E_UNSUPPORTED_API");
    }
    let bubble = manifest.capabilities.iter().any(|cap| cap == BUBBLE);
    if !unique(&manifest.capabilities)
        || manifest.capabilities.iter().any(|cap| cap != BUBBLE)
        || !unique(&manifest.exclusive)
        || manifest.exclusive.iter().any(|claim| claim != EXCLUSIVE)
        || (!manifest.exclusive.is_empty() && !bubble)
        || (manifest.contribution.is_some() && !bubble)
    {
        return Err(CAPABILITY);
    }
    if let Some(contribution) = &manifest.contribution {
        let mode = manifest.settings.get(&contribution.mode_setting);
        if contribution.kind != "speech-bubble"
            || contribution.windows.len() != 2
            || !contribution.windows.iter().any(|w| w == "main")
            || !contribution.windows.iter().any(|w| w == "overlay")
            || !matches!(mode, Some(Setting::Enum { values, .. }) if values.iter().all(|v| MODES.contains(&v.as_str())))
        {
            return Err(SCHEMA);
        }
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        json!({"schemaVersion":1,"id":"fixture.visibility","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},
            "capabilities":["bubble.visibility"],"exclusive":["ui.bubble.visibility"],
            "settings":{"mode":{"type":"enum","values":["observe","hide-when-present","show-normal"],"default":"observe"}},
            "contribution":{"kind":"speech-bubble","windows":["main","overlay"],"modeSetting":"mode"}})
    }

    fn check(value: &Value) -> Result<Manifest, &'static str> {
        validate(&serde_json::to_vec(value).unwrap())
    }

    #[test]
    fn rejects_unknown_fields_and_schema_versions() {
        assert!(check(&fixture()).is_ok());
        let mut document = fixture();
        document["provenance"] = json!("curated");
        assert_eq!(check(&document), Err("E_SCHEMA"));
        let mut document = fixture();
        document["schemaVersion"] = json!(2);
        assert_eq!(check(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn rejects_invalid_identity_and_incompatible_api_with_distinct_errors() {
        let mut document = fixture();
        document["id"] = json!("Fixture.invalid");
        assert_eq!(check(&document), Err("E_SCHEMA"));
        let mut document = fixture();
        document["version"] = json!("1.01.0");
        assert_eq!(check(&document), Err("E_SCHEMA"));
        let mut document = fixture();
        document["hostApi"] = json!({"min":"2.0.0","max":"2.0.0"});
        assert_eq!(check(&document), Err("E_UNSUPPORTED_API"));
    }

    #[test]
    fn rejects_unsupported_capability_and_unbacked_claim() {
        let mut document = fixture();
        document["capabilities"] = json!(["audio"]);
        assert_eq!(check(&document), Err("E_CAPABILITY"));
        document["capabilities"] = json!([]);
        assert_eq!(check(&document), Err("E_CAPABILITY"));
    }

    #[test]
    fn accepts_data_only_typed_settings_without_coercion() {
        let mut document = fixture();
        document.as_object_mut().unwrap().remove("contribution");
        document["capabilities"] = json!([]);
        document["exclusive"] = json!([]);
        document["settings"] = json!({"a":{"type":"boolean","default":true},
            "b":{"type":"integer","min":1,"max":2,"default":2},
            "c":{"type":"string","maxLength":4,"default":"text"}});
        assert!(check(&document).is_ok());
        document["settings"]["b"]["default"] = json!("2");
        assert_eq!(check(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn requires_global_bubble_contribution_with_a_valid_mode_setting() {
        let mut document = fixture();
        document["contribution"]["windows"] = json!(["main"]);
        assert_eq!(check(&document), Err("E_SCHEMA"));
        let mut document = fixture();
        document["settings"]["mode"]["values"] = json!(["observe", "invalid"]);
        assert_eq!(check(&document), Err("E_SCHEMA"));
    }
}
