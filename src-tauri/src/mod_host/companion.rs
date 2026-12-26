//! Host-owned applied companion snapshot, separate from the saved screen
//! selection. It stores only typed mapped role values, never a raw record,
//! paths or sensitive data; stored provenance grants no permission by itself.

use super::{
    manifest::{valid_id, CompanionRole},
    screen::valid_identifier,
    trust::ApprovalKind,
};
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

pub(super) const SCHEMA_VERSION: u32 = 1;
pub(super) const MAX_BYTES: usize = 64 * 1024;
const MAX_TEXT_BYTES: usize = 8192;
const MAX_ID_BYTES: usize = 2048;
const MAX_ID_SET_ITEMS: usize = 64;
const MAX_ID_SET_ITEM_BYTES: usize = 64;
const UI_SCREENS: &str = "ui.screens";
const COMPANION_PROFILE: &str = "companion.profile";
const SCHEMA: &str = "E_SNAPSHOT_SCHEMA";
const JSON: &str = "E_SNAPSHOT_JSON";
const LIMIT: &str = "E_SNAPSHOT_LIMIT";
const OWNER: &str = "E_SNAPSHOT_OWNER";
const SOURCE: &str = "E_SNAPSHOT_SOURCE";
const VALUE: &str = "E_SNAPSHOT_VALUE";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AppliedSnapshot {
    pub(super) schema: u32,
    pub(super) owner: SnapshotOwner,
    pub(super) source: SnapshotSource,
    #[serde(default)]
    pub(super) applied_revision: u64,
    #[serde(deserialize_with = "deserialize_roles")]
    pub(super) roles: BTreeMap<CompanionRole, Option<RoleValue>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SnapshotOwner {
    pub(super) id: String,
    pub(super) digest: String,
    /// Closed granted capabilities: `ui.screens` and `companion.profile`.
    pub(super) capabilities: Vec<String>,
    /// Approval evidence only; never an authorization input by itself.
    pub(super) provenance: ApprovalKind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SnapshotSource {
    pub(super) screen: String,
    pub(super) record: String,
    pub(super) revision: u64,
}

/// Applied snapshot baseline observed when a pending Apply was queued.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum AppliedBaseline {
    Absent,
    Valid { owner: String, applied_revision: u64 },
}

/// In-memory pending Apply: validated snapshot plus baseline and takeover fence.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PendingApply {
    pub(super) snapshot: AppliedSnapshot,
    pub(super) baseline: AppliedBaseline,
    pub(super) takeover: bool,
    pub(super) expected_owner: Option<String>,
    pub(super) expected_applied_revision: Option<u64>,
}

/// In-memory pending choice for the next turn boundary; never persisted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum PendingCompanionChoice {
    Apply(PendingApply),
    Clear,
}

/// Host-memory pending choice status exposed only to the main window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum CompanionPending {
    Apply,
    Clear,
}

/// Main-window state: valid applied snapshot presence and pending choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompanionStatus {
    pub(super) applied: bool,
    pub(super) pending: Option<CompanionPending>,
}

/// Closed warning codes for snapshot restore failures; never carries record data.
/// `E_SNAPSHOT_STALE` covers every revalidation rejection of a readable snapshot:
/// owner, manifest/trust/grant, digest, provenance, capabilities.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) enum CompanionWarning {
    #[serde(rename = "E_SNAPSHOT_EMPTY")] SnapshotEmpty,
    #[serde(rename = "E_SNAPSHOT_JSON")] SnapshotJson,
    #[serde(rename = "E_SNAPSHOT_UNREADABLE")] SnapshotUnreadable,
    #[serde(rename = "E_SNAPSHOT_STALE")] SnapshotStale,
    #[serde(rename = "E_SNAPSHOT_LIMIT")] SnapshotLimit,
    #[serde(rename = "E_SNAPSHOT_UNKNOWN_KEY")] SnapshotUnknownKey,
    #[serde(rename = "E_SNAPSHOT_SCHEMA")] SnapshotSchema,
}

/// Typed mapped role value: text or opaque id, or a bounded reference set.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum RoleValue {
    Scalar(String),
    IdSet(Vec<String>),
}

fn role_key(role: CompanionRole) -> &'static str {
    match role {
        CompanionRole::Name => "name",
        CompanionRole::Personality => "personality",
        CompanionRole::Voice => "voice",
        CompanionRole::Avatar => "avatar",
        CompanionRole::AnimationsThinking => "animations.thinking",
        CompanionRole::AnimationsIdle => "animations.idle",
        CompanionRole::AnimationsGesture => "animations.gesture",
        CompanionRole::Poses => "poses",
    }
}

fn role_from_key(key: &str) -> Option<CompanionRole> {
    Some(match key {
        "name" => CompanionRole::Name,
        "personality" => CompanionRole::Personality,
        "voice" => CompanionRole::Voice,
        "avatar" => CompanionRole::Avatar,
        "animations.thinking" => CompanionRole::AnimationsThinking,
        "animations.idle" => CompanionRole::AnimationsIdle,
        "animations.gesture" => CompanionRole::AnimationsGesture,
        "poses" => CompanionRole::Poses,
        _ => return None,
    })
}

impl Serialize for CompanionRole {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(role_key(*self))
    }
}

impl<'de> Deserialize<'de> for CompanionRole {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        role_from_key(&String::deserialize(deserializer)?)
            .ok_or_else(|| <D::Error as serde::de::Error>::custom("unknown companion role"))
    }
}

fn deserialize_roles<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<CompanionRole, Option<RoleValue>>, D::Error> {
    deserializer.deserialize_map(RolesVisitor)
}

struct RolesVisitor;

impl<'de> Visitor<'de> for RolesVisitor {
    type Value = BTreeMap<CompanionRole, Option<RoleValue>>;
    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("companion role map")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut roles = BTreeMap::new();
        while let Some((role, value)) = map.next_entry::<CompanionRole, Option<RoleValue>>()? {
            if roles.insert(role, value).is_some() {
                return Err(<A::Error as serde::de::Error>::custom(
                    "duplicate companion role",
                ));
            }
        }
        Ok(roles)
    }
}

pub(super) fn parse(bytes: &[u8]) -> Result<AppliedSnapshot, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    let snapshot: AppliedSnapshot = serde_json::from_slice(bytes).map_err(|error| {
        match error.classify() {
            serde_json::error::Category::Syntax | serde_json::error::Category::Eof => JSON,
            _ => SCHEMA,
        }
    })?;
    snapshot.check()?;
    Ok(snapshot)
}

pub(super) fn serialize(snapshot: &AppliedSnapshot) -> Result<Vec<u8>, &'static str> {
    snapshot.check()?;
    let bytes = serde_json::to_vec(snapshot).map_err(|_| SCHEMA)?;
    if bytes.len() > MAX_BYTES {
        return Err(LIMIT);
    }
    Ok(bytes)
}

/// Reports whether a document that failed `parse` contains a key outside the
/// closed snapshot schema; used only to classify a read failure.
pub(super) fn has_unknown_key(bytes: &[u8]) -> bool {
    let Ok(serde_json::Value::Object(root)) =
        serde_json::from_slice::<serde_json::Value>(bytes)
    else {
        return false;
    };
    if root
        .keys()
        .any(|key| !matches!(key.as_str(), "schema" | "owner" | "source" | "appliedRevision" | "roles"))
    {
        return true;
    }
    for (field, allowed) in [
        ("owner", &["id", "digest", "capabilities", "provenance"][..]),
        ("source", &["screen", "record", "revision"][..]),
    ] {
        if let Some(serde_json::Value::Object(map)) = root.get(field) {
            if map.keys().any(|key| !allowed.contains(&key.as_str())) {
                return true;
            }
        }
    }
    match root.get("roles") {
        Some(serde_json::Value::Object(roles)) => {
            roles.keys().any(|key| role_from_key(key).is_none())
        }
        _ => false,
    }
}

impl AppliedSnapshot {
    pub(super) fn check(&self) -> Result<(), &'static str> {
        if self.schema != SCHEMA_VERSION {
            return Err(SCHEMA);
        }
        if !valid_id(&self.owner.id)
            || !valid_digest(&self.owner.digest)
            || !valid_capabilities(&self.owner.capabilities)
        {
            return Err(OWNER);
        }
        if !valid_identifier(&self.source.screen)
            || !valid_identifier(&self.source.record)
            || self.source.revision == 0
        {
            return Err(SOURCE);
        }
        if self
            .roles
            .iter()
            .any(|(role, value)| value.as_ref().is_some_and(|value| !role_accepts(*role, value)))
        {
            return Err(VALUE);
        }
        Ok(())
    }
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_capabilities(capabilities: &[String]) -> bool {
    capabilities.len() == 2
        && capabilities.iter().collect::<BTreeSet<_>>().len() == 2
        && capabilities
            .iter()
            .all(|cap| cap == UI_SCREENS || cap == COMPANION_PROFILE)
}

fn role_accepts(role: CompanionRole, value: &RoleValue) -> bool {
    match (role, value) {
        (CompanionRole::Name | CompanionRole::Personality, RoleValue::Scalar(text)) => {
            !text.trim().is_empty() && text.len() <= MAX_TEXT_BYTES
        }
        (
            CompanionRole::Voice | CompanionRole::Avatar | CompanionRole::AnimationsThinking,
            RoleValue::Scalar(id),
        ) => valid_opaque_id(id, MAX_ID_BYTES),
        (
            CompanionRole::AnimationsIdle | CompanionRole::AnimationsGesture | CompanionRole::Poses,
            RoleValue::IdSet(ids),
        ) => {
            ids.len() <= MAX_ID_SET_ITEMS
                && ids.iter().enumerate().all(|(index, id)| {
                    valid_opaque_id(id, MAX_ID_SET_ITEM_BYTES)
                        && !ids[..index].iter().any(|prior| prior == id)
                })
        }
        _ => false,
    }
}

fn valid_opaque_id(id: &str, max_len: usize) -> bool {
    !id.is_empty()
        && id.len() <= max_len
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        && !id.starts_with('.')
        && !id.ends_with('.')
        && !id.contains("..")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot() -> AppliedSnapshot {
        AppliedSnapshot {
            schema: SCHEMA_VERSION,
            owner: SnapshotOwner {
                id: "profile.screens".into(),
                digest: "a".repeat(64),
                capabilities: vec![UI_SCREENS.into(), COMPANION_PROFILE.into()],
                provenance: ApprovalKind::LocalApproval,
            },
            source: SnapshotSource {
                screen: "list".into(),
                record: "r3".into(),
                revision: 7,
            },
            applied_revision: 3,
            roles: BTreeMap::from([
                (CompanionRole::Name, Some(RoleValue::Scalar("Aki".into()))),
                (CompanionRole::Personality, None),
                (CompanionRole::Voice, Some(RoleValue::Scalar("voice-1".into()))),
                (CompanionRole::Avatar, Some(RoleValue::Scalar("default-vita".into()))),
                (CompanionRole::AnimationsThinking, Some(RoleValue::Scalar("think_01".into()))),
                (CompanionRole::AnimationsIdle, Some(RoleValue::IdSet(vec!["idle-1".into()]))),
                (CompanionRole::AnimationsGesture, Some(RoleValue::IdSet(vec![]))),
            ]),
        }
    }

    fn encoded(snapshot: &AppliedSnapshot) -> serde_json::Value {
        serde_json::from_slice(&serialize(snapshot).unwrap()).unwrap()
    }

    #[test]
    fn round_trips_typed_roles_and_keeps_unset_distinct_from_unmapped() {
        let original = snapshot();
        let bytes = serialize(&original).unwrap();
        let parsed = parse(&bytes).unwrap();
        assert_eq!(parsed, original);
        assert_eq!(serialize(&parsed).unwrap(), bytes);
        let document = encoded(&original);
        assert_eq!(document, json!({
            "schema": 1,
            "owner": {"id": "profile.screens", "digest": "a".repeat(64),
                "capabilities": ["ui.screens", "companion.profile"], "provenance": "local"},
            "source": {"screen": "list", "record": "r3", "revision": 7},
            "appliedRevision": 3,
            "roles": {"name": "Aki", "personality": null, "voice": "voice-1",
                "avatar": "default-vita", "animations.thinking": "think_01",
                "animations.idle": ["idle-1"], "animations.gesture": []}
        }));
        assert_eq!(parsed.roles.get(&CompanionRole::Personality), Some(&None));
        assert_eq!(parsed.roles.get(&CompanionRole::Poses), None);
        assert_eq!(
            parsed.roles.get(&CompanionRole::AnimationsGesture),
            Some(&Some(RoleValue::IdSet(vec![])))
        );
        assert!(!document.to_string().contains("poses"));
        assert!(!document.to_string().contains("record\":{\"id"));
        assert!(!document.to_string().contains("/tmp"));
    }

    #[test]
    fn legacy_snapshot_without_applied_revision_loads_as_zero() {
        let mut document = encoded(&snapshot());
        document.as_object_mut().unwrap().remove("appliedRevision");
        let legacy = document.to_string();
        let parsed = parse(legacy.as_bytes()).unwrap();
        assert_eq!(parsed.applied_revision, 0);
        let rewritten = serialize(&parsed).unwrap();
        let document: serde_json::Value = serde_json::from_slice(&rewritten).unwrap();
        assert_eq!(document["appliedRevision"], 0);
        assert_eq!(parse(&rewritten).unwrap().applied_revision, 0);
    }

    #[test]
    fn enforces_text_opaque_id_and_reference_set_bounds() {
        let mut ok = snapshot();
        ok.roles.insert(CompanionRole::Name, Some(RoleValue::Scalar("x".repeat(8192))));
        ok.roles.insert(CompanionRole::Avatar, Some(RoleValue::Scalar("a".repeat(2048))));
        ok.roles.insert(
            CompanionRole::Poses,
            Some(RoleValue::IdSet((0..64).map(|i| format!("p{i}")).collect())),
        );
        ok.roles.insert(
            CompanionRole::AnimationsGesture,
            Some(RoleValue::IdSet(vec!["p".repeat(64)])),
        );
        assert!(serialize(&ok).is_ok());
        for (role, text) in [
            (CompanionRole::Name, ""), (CompanionRole::Personality, "   "),
            (CompanionRole::Voice, "../a"), (CompanionRole::Avatar, "https://x/y"),
            (CompanionRole::Avatar, "<script>"), (CompanionRole::Avatar, "a b"),
            (CompanionRole::Avatar, "a\0b"), (CompanionRole::Voice, ".hidden"),
            (CompanionRole::Voice, "id..x"),
        ] {
            let mut bad = snapshot();
            bad.roles.insert(role, Some(RoleValue::Scalar(text.into())));
            assert_eq!(serialize(&bad).unwrap_err(), VALUE, "{role:?}/{text}");
        }
        for (role, text) in [
            (CompanionRole::Name, "x".repeat(8193)),
            (CompanionRole::Voice, "a".repeat(2049)),
        ] {
            let mut bad = snapshot();
            bad.roles.insert(role, Some(RoleValue::Scalar(text)));
            assert_eq!(serialize(&bad).unwrap_err(), VALUE);
        }
        let mut bad = snapshot();
        bad.roles.insert(CompanionRole::Name, Some(RoleValue::IdSet(vec!["a".into()])));
        assert_eq!(serialize(&bad).unwrap_err(), VALUE);
        let mut bad = snapshot();
        bad.roles.insert(CompanionRole::AnimationsIdle, Some(RoleValue::Scalar("a".into())));
        assert_eq!(serialize(&bad).unwrap_err(), VALUE);
        for ids in [
            vec!["a".repeat(65)],
            (0..65).map(|i| format!("i{i}")).collect(),
            vec!["a".into(), "a".into()],
            vec!["a/b".into()],
            vec!["..".into()],
            vec!["a".into(), "b c".into()],
        ] {
            let mut bad = snapshot();
            bad.roles.insert(CompanionRole::Poses, Some(RoleValue::IdSet(ids)));
            assert_eq!(serialize(&bad).unwrap_err(), VALUE);
        }
        let mut huge = snapshot();
        huge.roles.insert(CompanionRole::Name, Some(RoleValue::Scalar("\0".repeat(8192))));
        huge.roles.insert(CompanionRole::Personality, Some(RoleValue::Scalar("\0".repeat(8192))));
        assert_eq!(serialize(&huge).unwrap_err(), LIMIT);
    }

    #[test]
    fn rejects_oversized_malformed_unknown_and_wrong_shape_documents() {
        let bytes = serialize(&snapshot()).unwrap();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert_eq!(parse(b"not json").unwrap_err(), JSON);
        assert_eq!(parse(b"   ").unwrap_err(), JSON);
        assert_eq!(parse(&vec![b' '; MAX_BYTES + 1]).unwrap_err(), LIMIT);
        for bad in [
            text.replacen("\"schema\":1", "\"schema\":2", 1),
            text.replacen("\"schema\":1", "\"schema\":1,\"schema\":1", 1),
            text.replacen("\"schema\":1", "\"schema\":1,\"record\":{}", 1),
            text.replacen("\"schema\":1", "\"schema\":1,\"permissions\":[]", 1),
            text.replacen("\"id\":\"profile.screens\"", "\"id\":\"profile.screens\",\"path\":\"/tmp/x\"", 1),
            text.replacen("\"screen\":\"list\"", "\"screen\":\"list\",\"secret\":\"x\"", 1),
            text.replacen("\"name\":\"Aki\"", "\"name\":\"Aki\",\"extra\":\"x\"", 1),
            text.replacen("\"personality\":null", "\"personality\":null,\"personality\":null", 1),
            text.replacen("\"voice\":\"voice-1\"", "\"voice\":17", 1),
            text.replacen("\"provenance\":\"local\"", "\"provenance\":\"self\"", 1),
            text.replacen("\"schema\":1,", "", 1),
        ] {
            assert_eq!(parse(bad.as_bytes()).unwrap_err(), SCHEMA, "{bad}");
        }
        for (bad, code) in [
            (text.replacen("\"name\":\"Aki\"", "\"name\":[\"Aki\"]", 1), VALUE),
            (text.replacen("\"animations.idle\":[\"idle-1\"]", "\"animations.idle\":\"idle-1\"", 1), VALUE),
        ] {
            assert_eq!(parse(bad.as_bytes()).unwrap_err(), code, "{bad}");
        }
    }

    #[test]
    fn validates_owner_capabilities_provenance_and_source_identity() {
        let mut reversed = snapshot();
        reversed.owner.capabilities = vec![COMPANION_PROFILE.into(), UI_SCREENS.into()];
        assert!(serialize(&reversed).is_ok());
        let owner_bad: [fn(&mut AppliedSnapshot); 8] = [
            |s| s.owner.id = "Bad".into(), |s| s.owner.id = "profile".into(),
            |s| s.owner.digest = "a".repeat(63), |s| s.owner.digest = "A".repeat(64),
            |s| s.owner.digest = "g".repeat(64), |s| s.owner.capabilities = vec![UI_SCREENS.into()],
            |s| s.owner.capabilities = vec![UI_SCREENS.into(), COMPANION_PROFILE.into(), UI_SCREENS.into()],
            |s| s.owner.capabilities = vec![UI_SCREENS.into(), "bubble.visibility".into()],
        ];
        for mutate in owner_bad {
            let mut bad = snapshot();
            mutate(&mut bad);
            assert_eq!(serialize(&bad).unwrap_err(), OWNER);
        }
        let source_bad: [fn(&mut AppliedSnapshot); 3] = [
            |s| s.source.screen = "List".into(), |s| s.source.record = "r 1".into(),
            |s| s.source.revision = 0,
        ];
        for mutate in source_bad {
            let mut bad = snapshot();
            mutate(&mut bad);
            assert_eq!(serialize(&bad).unwrap_err(), SOURCE);
        }
        let mut document = encoded(&snapshot());
        document["owner"]["provenance"] = json!("curated");
        assert_eq!(
            parse(document.to_string().as_bytes()).unwrap().owner.provenance,
            ApprovalKind::CuratedPin
        );
    }
}
