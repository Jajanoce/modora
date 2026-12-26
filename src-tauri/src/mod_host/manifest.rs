use super::screen::Screen;
use semver::Version;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const SCHEMA: &str = "E_SCHEMA";
const CAPABILITY: &str = "E_CAPABILITY";
const BUBBLE: &str = "bubble.visibility";
const EXCLUSIVE: &str = "ui.bubble.visibility";
const SCREENS: &str = "ui.screens";
const COMPANION: &str = "companion.profile";
const MODES: [&str; 3] = ["observe", "hide-when-present", "show-normal"];
const SUPPORTED: [Version; 1] = [Version::new(1, 0, 0)];
/// One max-size v3 screen adds at most 32 fields of at most 7 JSON keys each
/// (`id`, `label`, `required`, `type` plus `min`, `max`, `default` on an
/// integer) on top of the original global 64-key budget shared by the header,
/// `hostApi`, `settings` and `screen`.
const SCREENS_MAX_KEYS: usize = super::strict_json::MAX_KEYS + 32 * 7;
/// v4 adds the optional `companion` object plus its eight role keys.
const SCREENS_V4_MAX_KEYS: usize = SCREENS_MAX_KEYS + 9;
/// Strict bounds for the verified `ui/` bundle declared by v5 manifests.
pub(super) const UI_MAX_FILES: usize = 64;
pub(super) const UI_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(super) const UI_MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024;
/// v5 adds `ui` plus its `entry`/`files` keys and up to 64 `UiFile` objects
/// of three keys each on top of the v4 budget.
const SCREENS_V5_MAX_KEYS: usize = SCREENS_V4_MAX_KEYS + 3 + UI_MAX_FILES * 3;

/// Manifest kind carried by a validated candidate and by the mod projection.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ModKind {
    #[default]
    Contribution,
    Process,
    Screens,
}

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

fn present_companion<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Companion>, D::Error> {
    Companion::deserialize(d).map(Some)
}

fn present_ui<'de, D: Deserializer<'de>>(d: D) -> Result<Option<UiSpec>, D::Error> {
    UiSpec::deserialize(d).map(Some)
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

/// The one compatibility rule shared by every manifest variant: a supported host
/// API must span the declared range with a matching major.
fn compatible(min: &Version, max: &Version) -> bool {
    SUPPORTED.iter().any(|api| {
        api.major == min.major
            && api.major == max.major
            && !api.cmp_precedence(min).is_lt()
            && !api.cmp_precedence(max).is_gt()
    })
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
    if !compatible(&manifest.host_api.min, &manifest.host_api.max) {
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

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ProcessManifest {
    schema_version: u32,
    kind: String,
    pub(super) id: String,
    #[serde(deserialize_with = "version")]
    pub(super) version: Version,
    host_api: ApiRange,
    pub(super) entry: String,
    pub(super) platforms: Vec<ProcessPlatform>,
    pub(super) capabilities: Vec<String>,
    pub(super) settings: BTreeMap<String, Setting>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProcessPlatform {
    pub(super) os: String,
    pub(super) arch: String,
    pub(super) digest: String,
}

impl ProcessManifest {
    pub(super) fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        const CAPABILITIES: [&str; 3] = ["audio.frames", "conversation.intent", "status.publish"];
        let json = super::strict_json::parse(bytes).map_err(|_| SCHEMA)?;
        let manifest: Self = serde_json::from_value(json).map_err(|_| SCHEMA)?;
        let ApiRange { min, max } = &manifest.host_api;
        let mut targets = BTreeSet::new();
        if manifest.schema_version != 2
            || manifest.kind != "process"
            || !valid_id(&manifest.id)
            || min.cmp_precedence(max).is_gt()
            || !valid_process_entry(&manifest.entry)
            || manifest.platforms.is_empty()
            || manifest.platforms.iter().any(|platform| {
                platform.os != "linux"
                    || !matches!(platform.arch.as_str(), "x86_64" | "aarch64")
                    || platform.digest.len() != 64
                    || !platform
                        .digest
                        .bytes()
                        .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                    || !targets.insert((platform.os.as_str(), platform.arch.as_str()))
            })
            || manifest
                .settings
                .values()
                .any(|field| !field.accepts(&field.default_value()))
        {
            return Err(SCHEMA);
        }
        if !compatible(min, max) {
            return Err("E_UNSUPPORTED_API");
        }
        if manifest.capabilities.is_empty()
            || !unique(&manifest.capabilities)
            || manifest
                .capabilities
                .iter()
                .any(|cap| !CAPABILITIES.contains(&cap.as_str()))
        {
            return Err(CAPABILITY);
        }
        Ok(manifest)
    }
}

fn valid_process_entry(entry: &str) -> bool {
    // This is lexical and platform-neutral; the import path checks symlinks.
    !entry.contains(['\\', '\0'])
        && !matches!(entry.as_bytes(), [drive, b':', ..] if drive.is_ascii_alphabetic())
        && entry
            .split('/')
            .all(|part| !part.is_empty() && part != "..")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum CompanionRole {
    Name,
    Personality,
    Voice,
    Avatar,
    AnimationsThinking,
    AnimationsIdle,
    AnimationsGesture,
    Poses,
}

impl CompanionRole {
    fn from_key(key: &str) -> Option<Self> {
        match key {
            "name" => Some(Self::Name),
            "personality" => Some(Self::Personality),
            "voice" => Some(Self::Voice),
            "avatar" => Some(Self::Avatar),
            "animations.thinking" => Some(Self::AnimationsThinking),
            "animations.idle" => Some(Self::AnimationsIdle),
            "animations.gesture" => Some(Self::AnimationsGesture),
            "poses" => Some(Self::Poses),
            _ => None,
        }
    }

    fn accepts(self, kind: &str) -> bool {
        match self {
            Self::Name | Self::Personality => matches!(kind, "string" | "text"),
            Self::Voice | Self::Avatar | Self::AnimationsThinking => {
                matches!(kind, "string" | "enum")
            }
            Self::AnimationsIdle | Self::AnimationsGesture | Self::Poses => kind == "id-set",
        }
    }
}

/// Static role map: each role names one declared field id, and no field serves
/// two roles. Reference-set roles only accept v4 `id-set` fields.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Companion {
    pub(super) roles: BTreeMap<CompanionRole, String>,
}

impl<'de> Deserialize<'de> for Companion {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        let object = BTreeMap::<String, Value>::deserialize(deserializer)?;
        let mut roles = BTreeMap::new();
        for (key, value) in object {
            let role = CompanionRole::from_key(&key)
                .ok_or_else(|| Error::custom("unknown companion role"))?;
            let Value::String(field) = value else {
                return Err(Error::custom("companion role must reference one field id"));
            };
            roles.insert(role, field);
        }
        Ok(Self { roles })
    }
}

impl Companion {
    fn validate(&self, declared: &BTreeMap<String, String>) -> bool {
        let mut used = BTreeSet::new();
        self.roles.iter().all(|(role, field)| {
            declared
                .get(field)
                .is_some_and(|kind| role.accepts(kind))
                && used.insert(field.as_str())
        })
    }
}

/// Raw field ids and their declared `type` strings, read before `Screen`
/// consumes them; `Screen::validate` still owns field shape and uniqueness.
fn declared_field_types(json: &Value) -> Result<BTreeMap<String, String>, &'static str> {
    let fields = json
        .get("screen")
        .and_then(|screen| screen.get("fields"))
        .and_then(Value::as_array)
        .ok_or(SCHEMA)?;
    let mut types = BTreeMap::new();
    for field in fields {
        let object = field.as_object().ok_or(SCHEMA)?;
        let id = object.get("id").and_then(Value::as_str).ok_or(SCHEMA)?;
        let kind = object.get("type").and_then(Value::as_str).ok_or(SCHEMA)?;
        if types.insert(id.to_owned(), kind.to_owned()).is_some() {
            return Err(SCHEMA);
        }
    }
    Ok(types)
}

/// Declared, validated `ui/` bundle for a v5 manifest: only listed files may
/// ever be served, and each path uses an allowed lowercase extension.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct UiSpec {
    pub(super) entry: String,
    pub(super) files: Vec<UiFile>,
}

/// One verified file of a v5 `ui/` bundle.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct UiFile {
    pub(super) path: String,
    pub(super) sha256: String,
    pub(super) bytes: u64,
}

/// Strict Content-Type for a validated ui path's allowed lowercase extension.
pub(super) fn ui_content_type(path: &str) -> Option<&'static str> {
    let name = path.rsplit('/').next()?;
    let (stem, extension) = name.rsplit_once('.')?;
    if stem.is_empty() {
        return None;
    }
    match extension {
        "html" => Some("text/html; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "js" => Some("text/javascript; charset=utf-8"),
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "woff2" => Some("font/woff2"),
        "json" => Some("application/json"),
        _ => None,
    }
}

/// Returns `path` relative to the `ui/` root, stripping exactly one leading
/// `ui/` component; a missing prefix or empty relative path returns `None`.
pub(super) fn ui_relative(path: &str) -> Option<&str> {
    path.strip_prefix("ui/").filter(|relative| !relative.is_empty())
}

/// Validates and canonicalizes a manifest-relative ui path. Valid paths are
/// already normalized, so the returned value equals the input. Extensions are
/// matched exactly in lowercase.
pub(super) fn normalize_ui_path(path: &str) -> Option<String> {
    if path.is_empty()
        || path.contains(['\\', '\0', ':'])
        || path.starts_with('/')
        || path.ends_with('/')
    {
        return None;
    }
    let mut segments = path.split('/');
    if segments.next()? != "ui" {
        return None;
    }
    let mut count = 0usize;
    for segment in segments {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.chars().any(|c| c.is_control())
        {
            return None;
        }
        count += 1;
    }
    if count == 0 {
        return None;
    }
    ui_content_type(path)?;
    Some(path.to_owned())
}

fn valid_lowercase_hex_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

impl UiSpec {
    fn validate(&self) -> bool {
        if self.files.is_empty() || self.files.len() > UI_MAX_FILES {
            return false;
        }
        let Some(entry) = normalize_ui_path(&self.entry) else {
            return false;
        };
        if !entry.ends_with(".html") {
            return false;
        }
        let mut seen = BTreeSet::new();
        let mut total: u64 = 0;
        let mut has_entry = false;
        for file in &self.files {
            let Some(path) = normalize_ui_path(&file.path) else {
                return false;
            };
            // ASCII case-fold catches collisions on case-insensitive filesystems
            // (Windows/macOS) before install can publish an ambiguous bundle.
            if !seen.insert(path.to_ascii_lowercase()) || !valid_lowercase_hex_sha256(&file.sha256) {
                return false;
            }
            if file.bytes > UI_MAX_FILE_BYTES {
                return false;
            }
            total = match total.checked_add(file.bytes) {
                Some(value) if value <= UI_MAX_TOTAL_BYTES => value,
                _ => return false,
            };
            if path == entry {
                has_entry = true;
            }
        }
        has_entry
    }
}

/// v3: one standard screen. It carries no executable and no contribution, so
/// only the declaration and its closed contract live here.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ScreensManifest {
    schema_version: u32,
    kind: String,
    pub(super) id: String,
    #[serde(deserialize_with = "version")]
    pub(super) version: Version,
    host_api: ApiRange,
    pub(super) capabilities: Vec<String>,
    pub(super) settings: BTreeMap<String, Setting>,
    #[serde(default, deserialize_with = "present_companion")]
    pub(super) companion: Option<Companion>,
    #[serde(default, deserialize_with = "present_ui")]
    ui: Option<UiSpec>,
    pub(super) screen: Screen,
}

impl ScreensManifest {
    pub(super) fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        let json = super::strict_json::parse_with_key_limit(bytes, SCREENS_MAX_KEYS)
            .map_err(|_| SCHEMA)?;
        Self::from_value(json)
    }

    pub(super) fn ui(&self) -> Option<&UiSpec> {
        self.ui.as_ref()
    }

    fn from_value(json: Value) -> Result<Self, &'static str> {
        // v3 never carries the v4 companion or v5 ui declaration, even as null.
        if json.get("companion").is_some() || json.get("ui").is_some() {
            return Err(SCHEMA);
        }
        let manifest: Self = serde_json::from_value(json).map_err(|_| SCHEMA)?;
        if manifest.schema_version != 3
            || manifest.kind != "screens"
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
            || !manifest.screen.validate()
        {
            return Err(SCHEMA);
        }
        if !compatible(&manifest.host_api.min, &manifest.host_api.max) {
            return Err("E_UNSUPPORTED_API");
        }
        // Exactly one capability, unique by construction: screens own only data.
        if manifest.capabilities.len() != 1 || manifest.capabilities[0] != SCREENS {
            return Err(CAPABILITY);
        }
        Ok(manifest)
    }
}

/// v4 parser: the same one standard screen with an optional companion map.
struct ScreensV4Manifest;

impl ScreensV4Manifest {
    fn parse(bytes: &[u8]) -> Result<ScreensManifest, &'static str> {
        let json = super::strict_json::parse_with_key_limit(bytes, SCREENS_V4_MAX_KEYS)
            .map_err(|_| SCHEMA)?;
        Self::validate_value(json, 4)
    }

    /// Shared v4/v5 contract: v5 is the v4 data contract plus a required ui
    /// bundle, so both versions reuse one parser and validation path.
    fn validate_value(json: Value, schema_version: u32) -> Result<ScreensManifest, &'static str> {
        let declared = declared_field_types(&json)?;
        let manifest: ScreensManifest = serde_json::from_value(json).map_err(|_| SCHEMA)?;
        let ui_valid = match schema_version {
            4 => manifest.ui.is_none(),
            5 => manifest.ui.as_ref().is_some_and(UiSpec::validate),
            _ => false,
        };
        if manifest.schema_version != schema_version
            || manifest.kind != "screens"
            || !valid_id(&manifest.id)
            || manifest.host_api.min.cmp_precedence(&manifest.host_api.max).is_gt()
            || manifest.settings.values().any(|field| !field.accepts(&field.default_value()))
            || !manifest.screen.validate_v4()
            || manifest
                .companion
                .as_ref()
                .is_some_and(|companion| !companion.validate(&declared))
            || !ui_valid
        {
            return Err(SCHEMA);
        }
        if !compatible(&manifest.host_api.min, &manifest.host_api.max) {
            return Err("E_UNSUPPORTED_API");
        }
        if manifest.capabilities.len() != 2
            || !unique(&manifest.capabilities)
            || manifest.capabilities.iter().any(|cap| cap != SCREENS && cap != COMPANION)
        {
            return Err(CAPABILITY);
        }
        Ok(manifest)
    }
}

/// v5 parser: the v4 data contract plus the required verified ui/ bundle.
struct ScreensV5Manifest;

impl ScreensV5Manifest {
    fn parse(bytes: &[u8]) -> Result<ScreensManifest, &'static str> {
        let json = super::strict_json::parse_with_key_limit(bytes, SCREENS_V5_MAX_KEYS)
            .map_err(|_| SCHEMA)?;
        ScreensV4Manifest::validate_value(json, 5)
    }
}

/// A validated manifest, tagged by the `schemaVersion` that selected its parser.
#[derive(Debug, PartialEq)]
pub(super) enum ParsedManifest {
    Contribution(Manifest),
    Process(ProcessManifest),
    Screens(ScreensManifest),
}

impl ParsedManifest {
    pub(super) fn kind(&self) -> ModKind {
        match self {
            Self::Contribution(_) => ModKind::Contribution,
            Self::Process(_) => ModKind::Process,
            Self::Screens(_) => ModKind::Screens,
        }
    }

    pub(super) fn id(&self) -> &str {
        match self {
            Self::Contribution(manifest) => &manifest.id,
            Self::Process(manifest) => &manifest.id,
            Self::Screens(manifest) => &manifest.id,
        }
    }

    pub(super) fn version(&self) -> &Version {
        match self {
            Self::Contribution(manifest) => &manifest.version,
            Self::Process(manifest) => &manifest.version,
            Self::Screens(manifest) => &manifest.version,
        }
    }

    pub(super) fn capabilities(&self) -> &[String] {
        match self {
            Self::Contribution(manifest) => &manifest.capabilities,
            Self::Process(manifest) => &manifest.capabilities,
            Self::Screens(manifest) => &manifest.capabilities,
        }
    }

    pub(super) fn settings(&self) -> &BTreeMap<String, Setting> {
        match self {
            Self::Contribution(manifest) => &manifest.settings,
            Self::Process(manifest) => &manifest.settings,
            Self::Screens(manifest) => &manifest.settings,
        }
    }

    pub(super) fn contribution(&self) -> Option<&Manifest> {
        match self {
            Self::Contribution(manifest) => Some(manifest),
            Self::Process(_) | Self::Screens(_) => None,
        }
    }

    pub(super) fn process(&self) -> Option<&ProcessManifest> {
        match self {
            Self::Contribution(_) | Self::Screens(_) => None,
            Self::Process(manifest) => Some(manifest),
        }
    }

    pub(super) fn screens(&self) -> Option<&ScreensManifest> {
        match self {
            Self::Screens(manifest) => Some(manifest),
            Self::Contribution(_) | Self::Process(_) => None,
        }
    }

    pub(super) fn ui(&self) -> Option<&UiSpec> {
        match self {
            Self::Screens(manifest) => manifest.ui(),
            Self::Contribution(_) | Self::Process(_) => None,
        }
    }
}

/// Strict additive dispatch: v1 keeps its parser and exact codes, v2 uses the
/// process parser, v3 uses the screens parser, v4 uses the companion screens
/// parser, v5 uses the same v4 data contract plus the verified ui bundle, and
/// any other `schemaVersion` stays a schema rejection.
pub(super) fn validate_candidate(bytes: &[u8]) -> Result<ParsedManifest, &'static str> {
    // Bounded provisional parse at the widest manifest budget (492 keys: v5
    // adds the ui bundle with up to 64 three-key UiFile objects to v4's 297,
    // with the same 64 KiB input, depth and string limits) so a v5 manifest
    // reaches its own parser; v1-v4 still reparse under their exact limits.
    let json = super::strict_json::parse_with_key_limit(bytes, SCREENS_V5_MAX_KEYS)
        .map_err(|_| SCHEMA)?;
    match json.get("schemaVersion").and_then(Value::as_u64) {
        Some(1) => validate(bytes).map(ParsedManifest::Contribution),
        Some(2) => ProcessManifest::parse(bytes).map(ParsedManifest::Process),
        Some(3) => ScreensManifest::parse(bytes).map(ParsedManifest::Screens),
        Some(4) => ScreensV4Manifest::parse(bytes).map(ParsedManifest::Screens),
        Some(5) => ScreensV5Manifest::parse(bytes).map(ParsedManifest::Screens),
        _ => Err(SCHEMA),
    }
}

#[cfg(test)]
fn key_count(value: &Value) -> usize {
    match value {
        Value::Object(entries) => entries.len() + entries.values().map(key_count).sum::<usize>(),
        Value::Array(values) => values.iter().map(key_count).sum(),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn add_settings(document: &mut Value, prefix: &str, count: usize, kind: &str) {
        for index in 0..count {
            let key = format!("{prefix}{index}");
            document["settings"][key] = match kind {
                "boolean" => json!({"type":"boolean","default":true}),
                "integer" => json!({"type":"integer","min":0,"max":1,"default":0}),
                "string" => json!({"type":"string","maxLength":4,"default":""}),
                _ => unreachable!(),
            };
        }
    }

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

    fn process_fixture() -> Value {
        json!({"schemaVersion":2,"kind":"process","id":"fixture.process","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},"entry":"bin/worker",
            "platforms":[
                {"os":"linux","arch":"x86_64","digest":"a".repeat(64)},
                {"os":"linux","arch":"aarch64","digest":"7".repeat(64)}],
            "capabilities":["audio.frames","conversation.intent","status.publish"],
            "settings":{"enabled":{"type":"boolean","default":true}}})
    }

    fn check_process(document: &Value) -> Result<(), &'static str> {
        ProcessManifest::parse(&serde_json::to_vec(document).unwrap()).map(|_| ())
    }

    #[test]
    fn process_accepts_a_valid_manifest() {
        assert_eq!(check_process(&process_fixture()), Ok(()));
    }

    #[test]
    fn process_requires_schema_two_and_process_kind() {
        let mut wrong_version = process_fixture();
        wrong_version["schemaVersion"] = json!(1);
        let mut wrong_kind = process_fixture();
        wrong_kind["kind"] = json!("speech-bubble");
        let mut wrong_shape = fixture();
        wrong_shape["schemaVersion"] = json!(2);
        for document in [wrong_version, wrong_kind, wrong_shape] {
            assert_eq!(check_process(&document), Err("E_SCHEMA"));
        }
    }

    #[test]
    fn process_rejects_unknown_fields() {
        for field in ["url", "args"] {
            let mut document = process_fixture();
            document[field] = json!([]);
            assert_eq!(check_process(&document), Err("E_SCHEMA"), "{field}");
        }
        let mut document = process_fixture();
        document["platforms"][0]["url"] = json!("https://example.invalid/worker");
        assert_eq!(check_process(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn process_rejects_invalid_id_version_and_api() {
        for (field, value, error) in [
            ("id", json!("Fixture.invalid"), "E_SCHEMA"),
            ("version", json!("1.01.0"), "E_SCHEMA"),
            ("hostApi", json!({"min":"1.1.0","max":"1.0.0"}), "E_SCHEMA"),
            (
                "hostApi",
                json!({"min":"2.0.0","max":"2.0.0"}),
                "E_UNSUPPORTED_API",
            ),
        ] {
            let mut document = process_fixture();
            document[field] = value;
            assert_eq!(check_process(&document), Err(error), "{field}");
        }
    }

    #[test]
    fn process_rejects_non_package_entry_paths() {
        for entry in [
            "",
            "/worker",
            "C:/worker",
            "../worker",
            "bin/../worker",
            "bin//worker",
            "bin/",
            "bin\\worker",
            "bin/wo\0rker",
        ] {
            let mut document = process_fixture();
            document["entry"] = json!(entry);
            assert_eq!(check_process(&document), Err("E_SCHEMA"), "{entry:?}");
        }
    }

    #[test]
    fn process_requires_a_platform_and_rejects_unknown_platforms() {
        let mut document = process_fixture();
        document["platforms"] = json!([]);
        assert_eq!(check_process(&document), Err("E_SCHEMA"));
        for (field, value) in [("os", "windows"), ("arch", "riscv64")] {
            let mut document = process_fixture();
            document["platforms"][0][field] = json!(value);
            assert_eq!(check_process(&document), Err("E_SCHEMA"), "{value}");
        }
    }

    #[test]
    fn process_rejects_a_duplicate_platform_even_with_a_different_digest() {
        let mut document = process_fixture();
        document["platforms"][1]["arch"] = json!("x86_64");
        assert_eq!(check_process(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn process_requires_a_lowercase_hex_sha256_digest() {
        for digest in ["a".repeat(63), "A".repeat(64), "g".repeat(64)] {
            let mut document = process_fixture();
            document["platforms"][0]["digest"] = json!(digest);
            assert_eq!(check_process(&document), Err("E_SCHEMA"));
        }
    }

    #[test]
    fn process_rejects_an_unknown_capability() {
        let mut document = process_fixture();
        document["capabilities"] = json!(["bubble.visibility"]);
        assert_eq!(check_process(&document), Err("E_CAPABILITY"));
    }

    #[test]
    fn process_rejects_duplicate_capabilities() {
        let mut document = process_fixture();
        document["capabilities"] = json!(["audio.frames", "audio.frames"]);
        assert_eq!(check_process(&document), Err("E_CAPABILITY"));
    }

    #[test]
    fn process_requires_at_least_one_capability() {
        let mut document = process_fixture();
        document["capabilities"] = json!([]);
        assert_eq!(check_process(&document), Err("E_CAPABILITY"));
    }

    #[test]
    fn process_reuses_v1_settings_validation() {
        let settings = json!({"level":{"type":"integer","min":1,"max":2,"default":3}});
        let mut v1 = fixture();
        v1.as_object_mut().unwrap().remove("contribution");
        v1["settings"] = settings.clone();
        let mut v2 = process_fixture();
        v2["settings"] = settings;
        assert_eq!(check(&v1).map(|_| ()), Err("E_SCHEMA"));
        assert_eq!(check_process(&v2), check(&v1).map(|_| ()));
    }

    #[test]
    fn v2_bytes_are_still_rejected_by_v1_validation_and_import() {
        let bytes = serde_json::to_vec(&process_fixture()).unwrap();
        assert_eq!(validate(&bytes).err(), Some("E_SCHEMA"));
        let package = tempfile::tempdir().unwrap();
        let file = package.path().join("mod.json");
        std::fs::write(&file, &bytes).unwrap();
        #[cfg(all(
            target_os = "linux",
            any(target_arch = "x86_64", target_arch = "aarch64")
        ))]
        assert_eq!(
            super::super::import::Candidate::read(&file).err(),
            Some("E_ENTRY")
        );
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
    }

    fn v1_cases() -> Vec<(&'static str, Vec<u8>, Result<(), &'static str>)> {
        let mut cases = vec![("valid", serde_json::to_vec(&fixture()).unwrap(), Ok(()))];
        for (name, pointer, value, error) in [
            ("schema-version", "/schemaVersion", json!(2), "E_SCHEMA"),
            ("identity", "/id", json!("Fixture.invalid"), "E_SCHEMA"),
            ("semver", "/version", json!("1.01.0"), "E_SCHEMA"),
            ("reversed-api", "/hostApi/min", json!("1.1.0"), "E_SCHEMA"),
            (
                "unsupported-api",
                "/hostApi",
                json!({"min":"2.0.0","max":"2.0.0"}),
                "E_UNSUPPORTED_API",
            ),
            (
                "settings-default",
                "/settings/mode/default",
                json!("invalid"),
                "E_SCHEMA",
            ),
            (
                "unknown-capability",
                "/capabilities",
                json!(["audio"]),
                "E_CAPABILITY",
            ),
            (
                "duplicate-capability",
                "/capabilities",
                json!([BUBBLE, BUBBLE]),
                "E_CAPABILITY",
            ),
            (
                "duplicate-claim",
                "/exclusive",
                json!([EXCLUSIVE, EXCLUSIVE]),
                "E_CAPABILITY",
            ),
            (
                "unknown-claim",
                "/exclusive/0",
                json!("unknown"),
                "E_CAPABILITY",
            ),
            ("unbacked-claim", "/capabilities", json!([]), "E_CAPABILITY"),
            (
                "unbacked-contribution",
                "/capabilities",
                json!([]),
                "E_CAPABILITY",
            ),
            (
                "null-contribution",
                "/contribution",
                Value::Null,
                "E_SCHEMA",
            ),
            (
                "contribution-kind",
                "/contribution/kind",
                json!("unknown"),
                "E_SCHEMA",
            ),
            (
                "missing-main",
                "/contribution/windows",
                json!(["overlay", "overlay"]),
                "E_SCHEMA",
            ),
            (
                "missing-overlay",
                "/contribution/windows",
                json!(["main", "main"]),
                "E_SCHEMA",
            ),
            (
                "window-count",
                "/contribution/windows",
                json!(["main"]),
                "E_SCHEMA",
            ),
            (
                "missing-mode",
                "/contribution/modeSetting",
                json!("absent"),
                "E_SCHEMA",
            ),
            (
                "invalid-mode",
                "/settings/mode/values",
                json!(["observe", "invalid"]),
                "E_SCHEMA",
            ),
        ] {
            let mut document = fixture();
            if name == "unbacked-claim" {
                document.as_object_mut().unwrap().remove("contribution");
            } else if name == "unbacked-contribution" {
                document["exclusive"] = json!([]);
            }
            *document.pointer_mut(pointer).unwrap() = value;
            cases.push((name, serde_json::to_vec(&document).unwrap(), Err(error)));
        }
        let mut document = fixture();
        document["kind"] = json!("process");
        document["entry"] = json!("bin/worker");
        document["platforms"] = json!([]);
        cases.push((
            "v2-fields-on-v1",
            serde_json::to_vec(&document).unwrap(),
            Err("E_SCHEMA"),
        ));
        let valid = serde_json::to_string(&fixture()).unwrap();
        let duplicate = format!("{{\"schemaVersion\":1,{}", &valid[1..]);
        cases.push((
            "duplicate-json-key",
            duplicate.into_bytes(),
            Err("E_SCHEMA"),
        ));
        cases
    }

    #[test]
    fn v1_contract_preserves_acceptance_and_exact_errors() {
        for (name, bytes, expected) in v1_cases() {
            assert_eq!(validate(&bytes).map(|_| ()), expected, "{name}");
        }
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

    #[test]
    fn candidate_dispatch_keeps_v1_and_v2_variants() {
        let v1 = serde_json::to_vec(&fixture()).unwrap();
        let v2 = serde_json::to_vec(&process_fixture()).unwrap();
        assert!(matches!(
            validate_candidate(&v1),
            Ok(ParsedManifest::Contribution(_))
        ));
        assert!(matches!(
            validate_candidate(&v2),
            Ok(ParsedManifest::Process(_))
        ));
    }

    #[test]
    fn v1_and_v2_keep_their_exact_64_key_cap_in_direct_and_candidate_parsers() {
        // Data-only v1: 7 root + 2 hostApi + 4 mode setting = 13 keys;
        // 17 boolean settings add 51 keys, so 64 is accepted and 67 rejected.
        let mut v1 = fixture();
        v1.as_object_mut().unwrap().remove("contribution");
        v1["capabilities"] = json!([]);
        v1["exclusive"] = json!([]);
        add_settings(&mut v1, "b", 17, "boolean");
        assert_eq!(key_count(&v1), 64);
        let bytes = serde_json::to_vec(&v1).unwrap();
        assert_eq!(validate(&bytes).map(|_| ()), Ok(()));
        assert!(matches!(
            validate_candidate(&bytes),
            Ok(ParsedManifest::Contribution(_))
        ));
        add_settings(&mut v1, "c", 1, "boolean");
        assert_eq!(key_count(&v1), 67);
        let bytes = serde_json::to_vec(&v1).unwrap();
        assert_eq!(validate(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));

        // v2: 9 root + 2 hostApi + 6 platform + 3 setting = 20 keys;
        // 8 integer and 1 string setting add 44 keys (64 accepted),
        // and one more boolean setting brings it to 67 (rejected).
        let mut v2 = process_fixture();
        add_settings(&mut v2, "i", 8, "integer");
        add_settings(&mut v2, "s", 1, "string");
        assert_eq!(key_count(&v2), 64);
        let bytes = serde_json::to_vec(&v2).unwrap();
        assert!(ProcessManifest::parse(&bytes).is_ok());
        assert!(matches!(
            validate_candidate(&bytes),
            Ok(ParsedManifest::Process(_))
        ));
        add_settings(&mut v2, "b", 1, "boolean");
        assert_eq!(key_count(&v2), 67);
        let bytes = serde_json::to_vec(&v2).unwrap();
        assert_eq!(ProcessManifest::parse(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
    }
}

#[cfg(test)]
mod screens_tests {
    use super::*;
    use serde_json::json;

    fn screens_fixture() -> Value {
        json!({"schemaVersion":3,"kind":"screens","id":"fixture.screens","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},
            "capabilities":["ui.screens"],
            "settings":{"enabled":{"type":"boolean","default":true}},
            "screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":50,
                "fields":[
                    {"id":"name","label":"Name","type":"string","maxLength":80,"default":""},
                    {"id":"notes","label":"Notes","type":"text","maxLength":2048,"default":""},
                    {"id":"level","label":"Level","type":"integer","min":1,"max":10,"default":1},
                    {"id":"ready","label":"Ready","required":true,"type":"boolean","default":false},
                    {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"a"}],
                "actions":["create","edit","delete","select"]}})
    }

    fn check_screens(document: &Value) -> Result<(), &'static str> {
        validate_candidate(&serde_json::to_vec(document).unwrap()).map(|_| ())
    }

    /// Replaces one pointer, so each rejection keeps every other declaration valid.
    fn at(pointer: &str, value: Value) -> Result<(), &'static str> {
        let mut document = screens_fixture();
        *document.pointer_mut(pointer).unwrap() = value;
        check_screens(&document)
    }

    #[test]
    fn screens_manifest_is_recognized() {
        assert_eq!(check_screens(&screens_fixture()), Ok(()));
    }

    #[test]
    fn screens_manifest_maps_to_its_own_variant() {
        let bytes = serde_json::to_vec(&screens_fixture()).unwrap();
        let parsed = validate_candidate(&bytes).unwrap();
        assert_eq!(parsed.kind(), ModKind::Screens);
        assert_eq!(parsed.id(), "fixture.screens");
        assert_eq!(parsed.version().to_string(), "1.0.0");
        assert_eq!(parsed.capabilities().to_vec(), vec![SCREENS.to_string()]);
        assert_eq!(parsed.settings().len(), 1);
        assert!(parsed.contribution().is_none() && parsed.process().is_none());
    }

    #[test]
    fn screens_rejections_keep_exact_errors() {
        for (pointer, value) in [
            ("/schemaVersion", json!(2)),
            ("/kind", json!("process")),
            ("/id", json!("Fixture.screens")),
            ("/version", json!("1.01.0")),
            ("/hostApi/min", json!("1.1.0")),
            ("/settings/enabled/default", json!("yes")),
            ("/screen/id", json!("List")),
            ("/screen/title", json!(" ")),
            ("/screen/title", json!("x".repeat(81))),
            ("/screen/title", json!("a\tb")),
            ("/screen/maxRecords", json!(0)),
            ("/screen/maxRecords", json!(1001)),
            ("/screen/fields", json!([])),
            ("/screen/fields/0/id", json!("Name")),
            ("/screen/fields/1/id", json!("name")),
            ("/screen/fields/0/label", json!("")),
            ("/screen/fields/0/label", json!("x".repeat(81))),
            ("/screen/fields/0/label", json!("a\u{7}b")),
            ("/screen/fields/0/type", json!("date")),
            ("/screen/fields/0/maxLength", json!(2049)),
            ("/screen/fields/0/default", json!("x".repeat(81))),
            ("/screen/fields/1/maxLength", json!(8193)),
            ("/screen/fields/2/min", json!(11)),
            ("/screen/fields/2/default", json!(11)),
            ("/screen/fields/4/values", json!(["a", "a"])),
            ("/screen/fields/4/default", json!("c")),
            ("/screen/titleField", json!("absent")),
            ("/screen/titleField", json!("level")),
            ("/screen/actions/0", json!("save")),
            ("/screen/actions/1", json!("create")),
            ("/screen/actions", json!([])),
        ] {
            assert_eq!(at(pointer, value), Err("E_SCHEMA"), "{pointer}");
        }
        assert_eq!(
            at("/hostApi", json!({"min":"2.0.0","max":"2.0.0"})),
            Err("E_UNSUPPORTED_API")
        );
        for (name, capabilities) in [
            ("empty", json!([])),
            ("duplicate", json!(["ui.screens", "ui.screens"])),
            ("extra", json!(["ui.screens", "bubble.visibility"])),
            ("v1-only", json!(["bubble.visibility"])),
        ] {
            assert_eq!(
                at("/capabilities", capabilities),
                Err("E_CAPABILITY"),
                "{name}"
            );
        }
    }

    #[test]
    fn screens_reject_keys_that_belong_to_older_variants() {
        for key in ["contribution", "exclusive", "entry", "platforms", "unknown"] {
            let mut document = screens_fixture();
            document[key] = json!([]);
            assert_eq!(check_screens(&document), Err("E_SCHEMA"), "{key}");
        }
        let mut document = screens_fixture();
        document["screen"]["extra"] = json!(true);
        assert_eq!(check_screens(&document), Err("E_SCHEMA"));
        let mut document = screens_fixture();
        document["screen"]["fields"][0]["hint"] = json!("extra");
        assert_eq!(check_screens(&document), Err("E_SCHEMA"));
        let mut document = screens_fixture();
        document["screen"]["fields"][0]
            .as_object_mut()
            .unwrap()
            .remove("default");
        assert_eq!(check_screens(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_reject_duplicate_json_keys() {
        let valid = serde_json::to_string(&screens_fixture()).unwrap();
        let duplicate = format!("{{\"schemaVersion\":3,{}", &valid[1..]);
        assert_eq!(
            validate_candidate(duplicate.as_bytes()).err(),
            Some("E_SCHEMA")
        );
    }

    #[test]
    fn screens_bytes_are_still_rejected_by_v1_and_v2_parsers() {
        let bytes = serde_json::to_vec(&screens_fixture()).unwrap();
        assert_eq!(validate(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(ProcessManifest::parse(&bytes).err(), Some("E_SCHEMA"));
    }

    fn field(id: &str, kind: &str, required: Option<bool>) -> Value {
        let mut field = match kind {
            "string" => json!({"id":id,"label":"Field","type":"string","maxLength":8,"default":""}),
            "integer" => json!({"id":id,"label":"Field","type":"integer","min":0,"max":8,"default":0}),
            "boolean" => json!({"id":id,"label":"Field","type":"boolean","default":false}),
            "id-set" => json!({"id":id,"label":"Field","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]}),
            _ => unreachable!(),
        };
        if let Some(required) = required {
            field["required"] = json!(required);
        }
        field
    }

    fn fields_document(fields: Vec<Value>) -> Value {
        json!({"schemaVersion":3,"kind":"screens","id":"fixture.screens","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},
            "capabilities":["ui.screens"],"settings":{},
            "screen":{"id":"list","title":"Fixture","titleField":"f0","maxRecords":50,
                "fields":fields,"actions":["create","edit","delete","select"]}})
    }

    fn min_fields(count: usize) -> Vec<Value> {
        let mut fields = vec![field("f0", "string", None)];
        fields.extend((1..count).map(|index| field(&format!("f{index}"), "boolean", None)));
        fields
    }

    fn max_fields(count: usize) -> Vec<Value> {
        let mut fields = vec![field("f0", "string", Some(true))];
        fields.extend((1..count).map(|index| field(&format!("f{index}"), "integer", Some(true))));
        fields
    }

    fn max_field_document() -> Value {
        fields_document(max_fields(32))
    }

    fn settings(integer: usize, boolean: usize) -> Value {
        let mut entries = serde_json::Map::new();
        for index in 0..integer {
            entries.insert(
                format!("i{index}"),
                json!({"type":"integer","min":0,"max":1,"default":0}),
            );
        }
        for index in 0..boolean {
            entries.insert(
                format!("b{index}"),
                json!({"type":"boolean","default":false}),
            );
        }
        Value::Object(entries)
    }

    #[test]
    fn screens_key_budget_covers_the_worst_valid_field_shape_and_stays_bounded() {
        let min = fields_document(min_fields(32));
        let max = max_field_document();
        assert_eq!(key_count(&min), 145);
        assert_eq!(key_count(&max), 239);
        assert_eq!(64 + 32 * 7, 288);
        for document in [&min, &max] {
            let bytes = serde_json::to_vec(document).unwrap();
            assert!(ScreensManifest::parse(&bytes).is_ok());
            assert!(matches!(
                validate_candidate(&bytes),
                Ok(ParsedManifest::Screens(_))
            ));
        }
        let mut at_limit = max.clone();
        at_limit["settings"] = settings(8, 3);
        assert_eq!(key_count(&at_limit), 288);
        let bytes = serde_json::to_vec(&at_limit).unwrap();
        assert!(ScreensManifest::parse(&bytes).is_ok());
        assert!(matches!(
            validate_candidate(&bytes),
            Ok(ParsedManifest::Screens(_))
        ));
        let mut over_limit = max;
        over_limit["settings"] = settings(10, 0);
        assert_eq!(key_count(&over_limit), 289);
        let bytes = serde_json::to_vec(&over_limit).unwrap();
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn screens_with_32_fields_accept_the_schema_key_late_in_the_document() {
        let document = max_field_document();
        let screen = serde_json::to_string(&document["screen"]).unwrap();
        let bytes = format!(
            "{{\"kind\":\"screens\",\"id\":\"fixture.screens\",\"version\":\"1.0.0\",\"hostApi\":{{\"min\":\"1.0.0\",\"max\":\"1.0.0\"}},\"capabilities\":[\"ui.screens\"],\"settings\":{{}},\"screen\":{screen},\"schemaVersion\":3}}"
        )
        .into_bytes();
        assert!(ScreensManifest::parse(&bytes).is_ok());
        assert!(matches!(
            validate_candidate(&bytes),
            Ok(ParsedManifest::Screens(_))
        ));
    }

    #[test]
    fn screens_with_33_fields_are_rejected_inside_the_scoped_key_budget() {
        for fields in [min_fields(33), max_fields(33)] {
            let document = fields_document(fields);
            assert!(key_count(&document) <= 288);
            let bytes = serde_json::to_vec(&document).unwrap();
            assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
            assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
        }
    }

    #[test]
    fn screens_over_64_keys_still_reject_duplicates_and_unknown_keys() {
        let document = max_field_document();
        let valid = serde_json::to_string(&document).unwrap();
        assert!(key_count(&document) > 64);
        assert!(ScreensManifest::parse(valid.as_bytes()).is_ok());
        assert!(validate_candidate(valid.as_bytes()).is_ok());

        let duplicate_schema = valid.replacen(
            "\"schemaVersion\":3",
            "\"schemaVersion\":3,\"schemaVersion\":3",
            1,
        );
        assert_ne!(duplicate_schema, valid);
        for bytes in [duplicate_schema.as_bytes()] {
            assert_eq!(ScreensManifest::parse(bytes).err(), Some("E_SCHEMA"));
            assert_eq!(validate_candidate(bytes).err(), Some("E_SCHEMA"));
        }

        let duplicate_nested = valid.replacen(
            "\"id\":\"f0\"",
            "\"id\":\"f0\",\"\\u0069d\":\"f0\"",
            1,
        );
        assert_ne!(duplicate_nested, valid);
        for bytes in [duplicate_nested.as_bytes()] {
            assert_eq!(ScreensManifest::parse(bytes).err(), Some("E_SCHEMA"));
            assert_eq!(validate_candidate(bytes).err(), Some("E_SCHEMA"));
        }

        let mut unknown_root = document.clone();
        unknown_root["unknown"] = json!(true);
        let mut unknown_field = document;
        unknown_field["screen"]["fields"][0]["hint"] = json!("extra");
        for document in [unknown_root, unknown_field] {
            assert!(key_count(&document) > 64);
            let bytes = serde_json::to_vec(&document).unwrap();
            assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
            assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
        }
    }

    #[test]
    fn screens_with_32_fields_keep_exact_errors_and_do_not_mutate_input() {
        let bytes = serde_json::to_vec(&max_field_document()).unwrap();
        let original = bytes.clone();
        assert!(ScreensManifest::parse(&bytes).is_ok());
        assert!(matches!(
            validate_candidate(&bytes),
            Ok(ParsedManifest::Screens(_))
        ));
        assert_eq!(bytes, original);

        let mut unsupported = max_field_document();
        unsupported["hostApi"] = json!({"min":"2.0.0","max":"2.0.0"});
        let bytes = serde_json::to_vec(&unsupported).unwrap();
        let original = bytes.clone();
        assert_eq!(validate_candidate(&bytes).err(), Some("E_UNSUPPORTED_API"));
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_UNSUPPORTED_API"));
        assert_eq!(bytes, original);

        let mut capability = max_field_document();
        capability["capabilities"] = json!(["bubble.visibility"]);
        let bytes = serde_json::to_vec(&capability).unwrap();
        assert_eq!(validate_candidate(&bytes).err(), Some("E_CAPABILITY"));
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_CAPABILITY"));

        let mut wrong = max_field_document();
        wrong["screen"]["fields"][0]["type"] = json!("date");
        let bytes = serde_json::to_vec(&wrong).unwrap();
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn scoped_screens_key_limit_is_the_derived_constant() {
        assert_eq!(SCREENS_MAX_KEYS, 64 + 32 * 7);
        assert_eq!(SCREENS_MAX_KEYS, 288);
    }

    #[test]
    fn screens_import_accepts_a_32_field_manifest() {
        let bytes = serde_json::to_vec(&max_field_document()).unwrap();
        let package = tempfile::tempdir().unwrap();
        let file = package.path().join("mod.json");
        std::fs::write(&file, &bytes).unwrap();
        let original = std::fs::read(&file).unwrap();
        let candidate = super::super::import::Candidate::read(&file).unwrap();
        assert_eq!(candidate.manifest.kind(), ModKind::Screens);
        assert_eq!(candidate.bytes, original);
        assert_eq!(std::fs::read(&file).unwrap(), original);
    }

    fn v4_fixture() -> Value {
        json!({"schemaVersion":4,"kind":"screens","id":"fixture.screens","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},
            "capabilities":["ui.screens","companion.profile"],
            "settings":{"enabled":{"type":"boolean","default":true}},
            "companion":{"name":"name","personality":"notes","voice":"kind",
                "avatar":"name-2","animations.thinking":"thinking"},
            "screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":50,
                "fields":[
                    {"id":"name","label":"Name","type":"string","maxLength":80,"default":""},
                    {"id":"notes","label":"Notes","type":"text","maxLength":2048,"default":""},
                    {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"a"},
                    {"id":"name-2","label":"Model","type":"string","maxLength":80,"default":""},
                    {"id":"thinking","label":"Thinking","type":"string","maxLength":80,"default":""}],
                "actions":["create","edit","delete","select"]}})
    }

    #[test]
    fn screens_v4_accepts_an_absent_companion_map_but_not_explicit_null() {
        let mut absent = v4_fixture();
        absent.as_object_mut().unwrap().remove("companion");
        assert_eq!(check_screens(&absent), Ok(()));
        let parsed = validate_candidate(&serde_json::to_vec(&absent).unwrap()).unwrap();
        assert_eq!(parsed.kind(), ModKind::Screens);
        assert_eq!(parsed.id(), "fixture.screens");
        assert_eq!(
            parsed.capabilities().to_vec(),
            vec!["ui.screens".to_owned(), "companion.profile".to_owned()]
        );
        let mut explicit_null = v4_fixture();
        explicit_null["companion"] = Value::Null;
        assert_eq!(check_screens(&explicit_null), Err("E_SCHEMA"));
        assert_eq!(check_screens(&v4_fixture()), Ok(()));
    }

    #[test]
    fn screens_v4_manifest_accepts_scalar_companion_and_companion_capability() {
        let bytes = serde_json::to_vec(&v4_fixture()).unwrap();
        let parsed = validate_candidate(&bytes).unwrap();
        assert_eq!(parsed.kind(), ModKind::Screens);
        assert_eq!(parsed.id(), "fixture.screens");
        assert_eq!(parsed.version().to_string(), "1.0.0");
        assert_eq!(
            parsed.capabilities().to_vec(),
            vec!["ui.screens".to_owned(), "companion.profile".to_owned()]
        );
        assert_eq!(parsed.settings().len(), 1);
        assert!(parsed.contribution().is_none() && parsed.process().is_none());
        let mut reversed = v4_fixture();
        reversed["capabilities"] = json!(["companion.profile", "ui.screens"]);
        assert_eq!(check_screens(&reversed), Ok(()));
        for companion in [
            json!({}),
            json!({"personality":"notes"}),
            json!({"voice":"name"}),
            json!({"avatar":"kind"}),
            json!({"animations.thinking":"kind"}),
            json!({"name":"notes"}),
        ] {
            let mut document = v4_fixture();
            document["companion"] = companion.clone();
            assert_eq!(check_screens(&document), Ok(()), "{companion}");
        }
    }

    #[test]
    fn screens_v4_rejects_unknown_and_invalid_companion_declarations() {
        for companion in [
            json!({"mood":"name"}),
            json!({"animations":{"thinking":"thinking"}}),
            json!({"name":"absent"}),
            json!({"name":"kind"}),
            json!({"personality":"kind"}),
            json!({"voice":"notes"}),
            json!({"avatar":"notes"}),
            json!({"animations.thinking":"notes"}),
            json!({"name":"name","personality":"name"}),
            json!({"name":"name-2","avatar":"name-2"}),
            json!({"name":null}),
            json!({"name":7}),
            json!([]),
            json!("name"),
            Value::Null,
        ] {
            let mut document = v4_fixture();
            document["companion"] = companion.clone();
            assert_eq!(check_screens(&document), Err("E_SCHEMA"), "{companion}");
        }
        for key in ["contribution", "exclusive", "entry", "platforms", "unknown"] {
            let mut document = v4_fixture();
            document[key] = json!([]);
            assert_eq!(check_screens(&document), Err("E_SCHEMA"), "{key}");
        }
    }

    #[test]
    fn screens_v4_requires_exactly_both_capabilities_once() {
        for capabilities in [
            json!([]),
            json!(["ui.screens"]),
            json!(["companion.profile"]),
            json!(["ui.screens", "companion.profile", "companion.profile"]),
            json!(["ui.screens", "ui.screens", "companion.profile"]),
            json!(["ui.screens", "bubble.visibility"]),
            json!(["ui.screens", "companion.profile", "bubble.visibility"]),
        ] {
            let mut document = v4_fixture();
            document["capabilities"] = capabilities.clone();
            assert_eq!(
                check_screens(&document),
                Err("E_CAPABILITY"),
                "{capabilities}"
            );
        }
    }

    #[test]
    fn screens_v4_keeps_structural_errors_and_api_distinction() {
        for (pointer, value, error) in [
            ("/kind", json!("process"), "E_SCHEMA"),
            ("/id", json!("Fixture.screens"), "E_SCHEMA"),
            ("/version", json!("1.01.0"), "E_SCHEMA"),
            ("/hostApi/min", json!("1.1.0"), "E_SCHEMA"),
            ("/settings/enabled/default", json!("yes"), "E_SCHEMA"),
            ("/screen/fields/0/type", json!("date"), "E_SCHEMA"),
            (
                "/hostApi",
                json!({"min":"2.0.0","max":"2.0.0"}),
                "E_UNSUPPORTED_API",
            ),
        ] {
            let mut document = v4_fixture();
            *document.pointer_mut(pointer).unwrap() = value;
            assert_eq!(check_screens(&document), Err(error), "{pointer}");
        }
    }

    #[test]
    fn older_screens_versions_keep_their_exact_errors() {
        let mut v3_companion_capability = screens_fixture();
        v3_companion_capability["capabilities"] =
            json!(["ui.screens", "companion.profile"]);
        assert_eq!(
            check_screens(&v3_companion_capability),
            Err("E_CAPABILITY")
        );
        for companion in [json!({"name":"name"}), json!({}), Value::Null] {
            let mut v3_companion_key = screens_fixture();
            v3_companion_key["companion"] = companion.clone();
            assert_eq!(
                check_screens(&v3_companion_key),
                Err("E_SCHEMA"),
                "{companion}"
            );
        }
        assert_eq!(check_screens(&screens_fixture()), Ok(()));
        let v4 = serde_json::to_vec(&v4_fixture()).unwrap();
        let v3 = serde_json::to_vec(&screens_fixture()).unwrap();
        assert_eq!(validate(&v3).err(), Some("E_SCHEMA"));
        assert_eq!(validate(&v4).err(), Some("E_SCHEMA"));
        assert_eq!(ProcessManifest::parse(&v4).err(), Some("E_SCHEMA"));
        assert_eq!(ScreensManifest::parse(&v4).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn screens_v4_key_budget_is_narrowly_extended_and_bounded() {
        let mut fields: Vec<Value> = (0..5)
            .map(|index| field(&format!("f{index}"), "string", Some(true)))
            .collect();
        fields.extend((5..8).map(|index| field(&format!("f{index}"), "id-set", Some(true))));
        fields.extend((8..32).map(|index| {
            field(&format!("f{index}"), "integer", Some(true))
        }));
        let mut document = fields_document(fields);
        document["schemaVersion"] = json!(4);
        document["capabilities"] = json!(["ui.screens", "companion.profile"]);
        document["companion"] = json!({"name":"f0","personality":"f1","voice":"f2",
            "avatar":"f3","animations.thinking":"f4","animations.idle":"f5",
            "animations.gesture":"f6","poses":"f7"});
        document["settings"] = settings(10, 1);
        assert_eq!(key_count(&document), 64 + 32 * 7 + 9);
        assert_eq!(key_count(&document), 297);
        let bytes = serde_json::to_vec(&document).unwrap();
        assert!(validate_candidate(&bytes).is_ok());
        let mut over = document;
        over["settings"]["extra"] = json!({"type":"boolean","default":false});
        assert_eq!(key_count(&over), 300);
        let bytes = serde_json::to_vec(&over).unwrap();
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
    }

    fn v4_set_fixture() -> Value {
        let mut document = v4_fixture();
        document["companion"] = json!({"name":"name","personality":"notes",
            "voice":"kind","avatar":"name-2","animations.thinking":"thinking",
            "animations.idle":"idle","animations.gesture":"gestures","poses":"poses"});
        document["screen"]["fields"].as_array_mut().unwrap().extend([
            field("idle", "id-set", None),
            field("gestures", "id-set", Some(false)),
            field("poses", "id-set", None),
        ]);
        document
    }

    #[test]
    fn screens_v4_accepts_scalar_and_reference_set_roles_and_omits_any() {
        assert_eq!(check_screens(&v4_set_fixture()), Ok(()));
        let mut absent = v4_set_fixture();
        absent.as_object_mut().unwrap().remove("companion");
        assert_eq!(check_screens(&absent), Ok(()));
        for companion in [
            json!({}),
            json!({"animations.idle":"idle"}),
            json!({"animations.gesture":"gestures"}),
            json!({"poses":"poses"}),
            json!({"animations.idle":"idle","poses":"poses"}),
        ] {
            let mut document = v4_set_fixture();
            document["companion"] = companion.clone();
            assert_eq!(check_screens(&document), Ok(()), "{companion}");
        }
    }

    #[test]
    fn screens_v4_enforces_reference_set_role_matrix_and_duplicates() {
        for companion in [
            json!({"animations.idle":"name"}),
            json!({"animations.gesture":"kind"}),
            json!({"poses":"notes"}),
            json!({"name":"idle"}),
            json!({"personality":"idle"}),
            json!({"voice":"idle"}),
            json!({"avatar":"idle"}),
            json!({"animations.thinking":"idle"}),
            json!({"animations.idle":"absent"}),
            json!({"animations.idle":"idle","animations.gesture":"idle"}),
            json!({"animations.idle":"idle","poses":"idle"}),
            json!({"idle":"idle"}),
            json!({"animations":{"idle":"idle"}}),
            json!({"poses":null}),
            json!({"poses":["poses"]}),
        ] {
            let mut document = v4_set_fixture();
            document["companion"] = companion.clone();
            assert_eq!(check_screens(&document), Err("E_SCHEMA"), "{companion}");
        }
        let valid = serde_json::to_string(&v4_set_fixture()).unwrap();
        let duplicate = valid.replacen(
            "\"poses\":\"poses\"",
            "\"poses\":\"poses\",\"poses\":\"poses\"",
            1,
        );
        assert_ne!(duplicate, valid);
        assert_eq!(
            validate_candidate(duplicate.as_bytes()).err(),
            Some("E_SCHEMA")
        );
    }

    #[test]
    fn screens_v4_bounds_and_validates_id_set_declarations() {
        for declaration in [
            json!({"id":"idle","label":"I","type":"id-set","maxItems":0,"maxItemLength":8,"default":[]}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":65,"maxItemLength":8,"default":[]}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":1,"maxItemLength":0,"default":[]}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":1,"maxItemLength":65,"default":[]}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":1,"maxItemLength":8}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":1,"maxItemLength":8,"default":["a"]}),
            json!({"id":"idle","label":"I","type":"id-set","maxItems":1,"maxItemLength":8,"default":[],"extra":true}),
        ] {
            let mut document = v4_set_fixture();
            document["screen"]["fields"][5] = declaration.clone();
            assert_eq!(check_screens(&document), Err("E_SCHEMA"), "{declaration}");
        }
    }

    #[test]
    fn screens_v3_rejects_id_set_fields_with_prior_schema_error() {
        let mut document = screens_fixture();
        document["screen"]["fields"]
            .as_array_mut()
            .unwrap()
            .push(field("ids", "id-set", None));
        assert_eq!(check_screens(&document), Err("E_SCHEMA"));
        let bytes = serde_json::to_vec(&document).unwrap();
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn screens_v4_rejects_a_ui_declaration() {
        let mut document = v4_fixture();
        document["ui"] = json!({
            "entry": "ui/index.html",
            "files": [{"path":"ui/index.html","sha256":"a".repeat(64),"bytes":1}]
        });
        assert_eq!(check_screens(&document), Err("E_SCHEMA"));
        for ui in [Value::Null, json!({})] {
            let mut document = v4_fixture();
            document["ui"] = ui;
            assert_eq!(check_screens(&document), Err("E_SCHEMA"));
        }
    }
}

#[cfg(test)]
mod v5_tests {
    use super::*;
    use serde_json::{json, Value};

    fn ui_file(path: &str, bytes: u64) -> Value {
        json!({"path": path, "sha256": "a".repeat(64), "bytes": bytes})
    }

    fn field(id: &str, kind: &str, required: Option<bool>) -> Value {
        let mut field = match kind {
            "string" => {
                json!({"id":id,"label":"Field","type":"string","maxLength":8,"default":""})
            }
            "integer" => {
                json!({"id":id,"label":"Field","type":"integer","min":0,"max":8,"default":0})
            }
            "id-set" => {
                json!({"id":id,"label":"Field","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]})
            }
            _ => unreachable!(),
        };
        if let Some(required) = required {
            field["required"] = json!(required);
        }
        field
    }

    fn fields_document(fields: Vec<Value>) -> Value {
        json!({"schemaVersion":5,"kind":"screens","id":"fixture.screens","version":"1.0.0",
            "hostApi":{"min":"1.0.0","max":"1.0.0"},
            "capabilities":["ui.screens","companion.profile"],"settings":{},
            "screen":{"id":"list","title":"Fixture","titleField":"f0","maxRecords":50,
                "fields":fields,"actions":["create","edit","delete","select"]}})
    }

    fn settings(integer: usize, boolean: usize) -> Value {
        let mut entries = serde_json::Map::new();
        for index in 0..integer {
            entries.insert(
                format!("i{index}"),
                json!({"type":"integer","min":0,"max":1,"default":0}),
            );
        }
        for index in 0..boolean {
            entries.insert(
                format!("b{index}"),
                json!({"type":"boolean","default":false}),
            );
        }
        Value::Object(entries)
    }

    fn v5_fixture() -> Value {
        json!({
            "schemaVersion": 5,
            "kind": "screens",
            "id": "fixture.screens",
            "version": "1.0.0",
            "hostApi": {"min":"1.0.0","max":"1.0.0"},
            "capabilities": ["ui.screens","companion.profile"],
            "settings": {"enabled":{"type":"boolean","default":true}},
            "companion": {"name":"name","personality":"notes","voice":"kind",
                "avatar":"name-2","animations.thinking":"thinking"},
            "screen": {
                "id":"list","title":"Fixture","titleField":"name","maxRecords":50,
                "fields":[
                    {"id":"name","label":"Name","type":"string","maxLength":80,"default":""},
                    {"id":"notes","label":"Notes","type":"text","maxLength":2048,"default":""},
                    {"id":"kind","label":"Kind","type":"enum","values":["a","b"],"default":"a"},
                    {"id":"name-2","label":"Model","type":"string","maxLength":80,"default":""},
                    {"id":"thinking","label":"Thinking","type":"string","maxLength":80,"default":""}
                ],
                "actions":["create","edit","delete","select"]
            },
            "ui": {
                "entry": "ui/index.html",
                "files": [
                    {"path":"ui/index.html","sha256": "a".repeat(64),"bytes":100},
                    {"path":"ui/app.js","sha256": "b".repeat(64),"bytes":50}
                ]
            }
        })
    }

    fn check_v5(document: &Value) -> Result<(), &'static str> {
        validate_candidate(&serde_json::to_vec(document).unwrap()).map(|_| ())
    }

    #[test]
    fn screens_v5_accepts_a_valid_manifest_and_keeps_v4_data_contract() {
        assert_eq!(check_v5(&v5_fixture()), Ok(()));
        let mut absent_companion = v5_fixture();
        absent_companion.as_object_mut().unwrap().remove("companion");
        assert_eq!(check_v5(&absent_companion), Ok(()));
    }

    #[test]
    fn screens_v5_accepts_every_allowed_extension_and_nested_paths() {
        let mut document = v5_fixture();
        document["ui"]["files"] = json!([
            ui_file("ui/index.html", 1),
            ui_file("ui/assets/app.css", 1),
            ui_file("ui/assets/app.js", 1),
            ui_file("ui/assets/icon.svg", 1),
            ui_file("ui/assets/logo.png", 1),
            ui_file("ui/assets/photo.webp", 1),
            ui_file("ui/assets/font.woff2", 1),
            ui_file("ui/data/config.json", 1),
        ]);
        assert_eq!(check_v5(&document), Ok(()));
    }

    #[test]
    fn screens_v5_rejects_invalid_ui_paths() {
        for path in [
            "ui/../x.html",
            "../ui/a.js",
            "ui/./a.js",
            "ui//a.js",
            "ui/a.js/",
            "/ui/a.js",
            "C:/ui/a.js",
            "ui\\a.js",
            "index.html",
            "assets/a.js",
            "UI/a.js",
            "ui/a.js\0",
        ] {
            let mut document = v5_fixture();
            document["ui"]["files"][1]["path"] = json!(path);
            assert_eq!(check_v5(&document), Err("E_SCHEMA"), "{path:?}");
        }
    }

    #[test]
    fn screens_v5_rejects_forbidden_and_uppercase_extensions() {
        for path in [
            "ui/a.exe",
            "ui/a.wasm",
            "ui/a.mjs",
            "ui/a.HTML",
            "ui/a.JS",
            "ui/a.htm",
            "ui/a",
            "ui/.html",
        ] {
            let mut document = v5_fixture();
            document["ui"]["files"][1]["path"] = json!(path);
            assert_eq!(check_v5(&document), Err("E_SCHEMA"), "{path:?}");
        }
    }

    #[test]
    fn screens_v5_rejects_duplicate_file_paths() {
        let mut document = v5_fixture();
        document["ui"]["files"][1]["path"] = json!("ui/index.html");
        assert_eq!(check_v5(&document), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_rejects_case_insensitive_duplicate_file_paths() {
        let mut mixed_stem = v5_fixture();
        mixed_stem["ui"]["files"][1]["path"] = json!("ui/INDEX.html");
        assert_eq!(check_v5(&mixed_stem), Err("E_SCHEMA"));

        let mut mixed_directory = v5_fixture();
        mixed_directory["ui"]["files"] = json!([
            ui_file("ui/index.html", 1),
            ui_file("ui/Assets/app.js", 1),
            ui_file("ui/assets/app.js", 1),
        ]);
        assert_eq!(check_v5(&mixed_directory), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_requires_html_entry_listed_in_files() {
        let mut not_html = v5_fixture();
        not_html["ui"]["entry"] = json!("ui/app.js");
        assert_eq!(check_v5(&not_html), Err("E_SCHEMA"));
        let mut wrong_case = v5_fixture();
        wrong_case["ui"]["entry"] = json!("ui/INDEX.HTML");
        assert_eq!(check_v5(&wrong_case), Err("E_SCHEMA"));
        let mut missing = v5_fixture();
        missing["ui"]["entry"] = json!("ui/missing.html");
        assert_eq!(check_v5(&missing), Err("E_SCHEMA"));
        let mut traversal = v5_fixture();
        traversal["ui"]["entry"] = json!("ui/../index.html");
        assert_eq!(check_v5(&traversal), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_bounds_file_count() {
        let mut at_limit = v5_fixture();
        let mut files = vec![ui_file("ui/index.html", 0)];
        files.extend((1..64).map(|index| ui_file(&format!("ui/f{index}.js"), 0)));
        at_limit["ui"]["files"] = Value::Array(files);
        assert_eq!(check_v5(&at_limit), Ok(()));
        let mut over = at_limit;
        let mut files = over["ui"]["files"].as_array().unwrap().clone();
        files.push(ui_file("ui/f64.js", 0));
        over["ui"]["files"] = Value::Array(files);
        assert_eq!(check_v5(&over), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_bounds_per_file_and_total_bytes() {
        const MIB2: u64 = 2 * 1024 * 1024;
        let mut at_file_limit = v5_fixture();
        at_file_limit["ui"]["files"][0]["bytes"] = json!(MIB2);
        at_file_limit["ui"]["files"][1]["bytes"] = json!(0);
        assert_eq!(check_v5(&at_file_limit), Ok(()));
        let mut over_file = v5_fixture();
        over_file["ui"]["files"][0]["bytes"] = json!(MIB2 + 1);
        over_file["ui"]["files"][1]["bytes"] = json!(0);
        assert_eq!(check_v5(&over_file), Err("E_SCHEMA"));

        let mut at_total = v5_fixture();
        at_total["ui"]["files"] = json!([
            ui_file("ui/index.html", MIB2),
            ui_file("ui/a.js", MIB2),
            ui_file("ui/b.css", MIB2),
            ui_file("ui/c.svg", MIB2),
        ]);
        assert_eq!(check_v5(&at_total), Ok(()));
        let mut over_total = at_total.clone();
        over_total["ui"]["files"]
            .as_array_mut()
            .unwrap()
            .push(ui_file("ui/d.json", 1));
        assert_eq!(check_v5(&over_total), Err("E_SCHEMA"));
        let mut five_full = v5_fixture();
        five_full["ui"]["files"] = json!([
            ui_file("ui/index.html", MIB2),
            ui_file("ui/a.js", MIB2),
            ui_file("ui/b.css", MIB2),
            ui_file("ui/c.svg", MIB2),
            ui_file("ui/d.json", MIB2),
        ]);
        assert_eq!(check_v5(&five_full), Err("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_requires_lowercase_hex_sha256() {
        for bad in [
            "a".repeat(63),
            "a".repeat(65),
            "A".repeat(64),
            "g".repeat(64),
            String::new(),
        ] {
            let mut document = v5_fixture();
            document["ui"]["files"][1]["sha256"] = json!(bad);
            assert_eq!(check_v5(&document), Err("E_SCHEMA"), "{bad:?}");
        }
    }

    #[test]
    fn screens_v5_rejects_unknown_and_missing_ui_declarations() {
        let mut ui_extra = v5_fixture();
        ui_extra["ui"]["extra"] = json!(true);
        assert_eq!(check_v5(&ui_extra), Err("E_SCHEMA"));
        let mut file_extra = v5_fixture();
        file_extra["ui"]["files"][0]["extra"] = json!(true);
        assert_eq!(check_v5(&file_extra), Err("E_SCHEMA"));
        let mut missing_ui = v5_fixture();
        missing_ui.as_object_mut().unwrap().remove("ui");
        assert_eq!(check_v5(&missing_ui), Err("E_SCHEMA"));
        for ui in [
            Value::Null,
            json!({"entry":"ui/index.html"}),
            json!({"files":[]}),
            json!([]),
            json!("ui"),
        ] {
            let mut document = v5_fixture();
            document["ui"] = ui;
            assert_eq!(check_v5(&document), Err("E_SCHEMA"));
        }
    }

    #[test]
    fn screens_v5_keeps_exact_api_and_capability_errors() {
        let mut unsupported = v5_fixture();
        unsupported["hostApi"] = json!({"min":"2.0.0","max":"2.0.0"});
        assert_eq!(check_v5(&unsupported), Err("E_UNSUPPORTED_API"));
        for capabilities in [
            json!([]),
            json!(["ui.screens"]),
            json!(["ui.screens","bubble.visibility"]),
            json!(["ui.screens","companion.profile","companion.profile"]),
        ] {
            let mut document = v5_fixture();
            document["capabilities"] = capabilities.clone();
            assert_eq!(check_v5(&document), Err("E_CAPABILITY"), "{capabilities}");
        }
    }

    #[test]
    fn screens_v5_stays_incompatible_with_older_parsers() {
        let bytes = serde_json::to_vec(&v5_fixture()).unwrap();
        assert_eq!(validate(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(ProcessManifest::parse(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(ScreensManifest::parse(&bytes).err(), Some("E_SCHEMA"));
        assert_eq!(ScreensV4Manifest::parse(&bytes).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn screens_v5_exposes_the_validated_ui_spec() {
        let bytes = serde_json::to_vec(&v5_fixture()).unwrap();
        let parsed = validate_candidate(&bytes).unwrap();
        assert_eq!(parsed.kind(), ModKind::Screens);
        let screens = parsed.screens().expect("screens variant");
        let ui = parsed.ui().expect("v5 ui spec");
        assert!(std::ptr::eq(ui, screens.ui().unwrap()));
        assert_eq!(ui.entry, "ui/index.html");
        assert_eq!(ui.files.len(), 2);
        assert_eq!(ui.files[0].path, "ui/index.html");
        assert_eq!(ui.files[0].sha256, "a".repeat(64));
        assert_eq!(ui.files[0].bytes, 100);
        assert_eq!(ui.files[1].path, "ui/app.js");
        let v4 = serde_json::to_vec(&screens_v4_fixture()).unwrap();
        let parsed_v4 = validate_candidate(&v4).unwrap();
        assert!(parsed_v4.ui().is_none());
        assert!(parsed_v4.screens().unwrap().ui().is_none());
    }

    fn screens_v4_fixture() -> Value {
        let mut document = v5_fixture();
        document["schemaVersion"] = json!(4);
        document.as_object_mut().unwrap().remove("ui");
        document
    }

    #[test]
    fn screens_v5_key_budget_is_narrowly_extended_and_bounded() {
        assert_eq!(
            SCREENS_V5_MAX_KEYS,
            SCREENS_V4_MAX_KEYS + 3 + UI_MAX_FILES * 3
        );
        assert_eq!(SCREENS_V5_MAX_KEYS, 492);
        assert_eq!(UI_MAX_FILES, 64);
        assert_eq!(UI_MAX_FILE_BYTES, 2 * 1024 * 1024);
        assert_eq!(UI_MAX_TOTAL_BYTES, 8 * 1024 * 1024);
        let mut fields: Vec<Value> = (0..5)
            .map(|index| field(&format!("f{index}"), "string", Some(true)))
            .collect();
        fields.extend((5..8).map(|index| field(&format!("f{index}"), "id-set", Some(true))));
        fields.extend(
            (8..32).map(|index| field(&format!("f{index}"), "integer", Some(true))),
        );
        let mut document = fields_document(fields);
        document["companion"] = json!({"name":"f0","personality":"f1","voice":"f2",
            "avatar":"f3","animations.thinking":"f4","animations.idle":"f5",
            "animations.gesture":"f6","poses":"f7"});
        document["settings"] = settings(10, 1);
        let mut files = vec![ui_file("ui/index.html", 0)];
        files.extend((1..64).map(|index| ui_file(&format!("ui/f{index}.js"), 0)));
        document["ui"] = json!({"entry":"ui/index.html","files":files});
        assert_eq!(key_count(&document), SCREENS_V5_MAX_KEYS);
        let bytes = serde_json::to_vec(&document).unwrap();
        assert!(validate_candidate(&bytes).is_ok());
        let mut over = document;
        over["settings"]["extra"] = json!({"type":"boolean","default":false});
        assert!(key_count(&over) > SCREENS_V5_MAX_KEYS);
        let bytes = serde_json::to_vec(&over).unwrap();
        assert_eq!(validate_candidate(&bytes).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn ui_relative_strips_exactly_one_ui_prefix() {
        assert_eq!(ui_relative("ui/app.js"), Some("app.js"));
        assert_eq!(ui_relative("ui/ui/app.js"), Some("ui/app.js"));
        assert_eq!(ui_relative("ui/assets/logo.png"), Some("assets/logo.png"));
        assert_eq!(ui_relative("index.html"), None);
        assert_eq!(ui_relative("ui/"), None);
    }

    #[test]
    fn ui_path_helper_validates_and_normalizes_relative_paths() {
        for path in [
            "ui/index.html",
            "ui/app.js",
            "ui/assets/logo.png",
            "ui/deep/nested/file.woff2",
        ] {
            assert_eq!(normalize_ui_path(path).as_deref(), Some(path), "{path}");
        }
        for path in [
            "",
            "ui",
            "ui/",
            "ui//a.js",
            "ui/./a.js",
            "ui/../a.js",
            "../ui/a.js",
            "/ui/a.js",
            "C:/ui/a.js",
            "ui\\a.js",
            "index.html",
            "assets/a.js",
            "UI/a.js",
            "ui/a.exe",
            "ui/a.HTML",
            "ui/a.htm",
            "ui/a",
            "ui/.html",
            "ui/a.js\0",
        ] {
            assert_eq!(normalize_ui_path(path), None, "{path:?}");
        }
    }

    #[test]
    fn ui_content_type_maps_the_exact_allowed_extensions() {
        for (path, expected) in [
            ("ui/index.html", Some("text/html; charset=utf-8")),
            ("ui/assets/app.css", Some("text/css; charset=utf-8")),
            ("ui/assets/app.js", Some("text/javascript; charset=utf-8")),
            ("ui/assets/icon.svg", Some("image/svg+xml")),
            ("ui/assets/logo.png", Some("image/png")),
            ("ui/assets/photo.webp", Some("image/webp")),
            ("ui/assets/font.woff2", Some("font/woff2")),
            ("ui/data/config.json", Some("application/json")),
        ] {
            assert_eq!(ui_content_type(path), expected, "{path}");
        }
        for path in [
            "ui/a.HTML",
            "ui/a.exe",
            "ui/a.wasm",
            "ui/a.mjs",
            "ui/a.htm",
            "ui/a",
            "html",
            "ui/.html",
        ] {
            assert_eq!(ui_content_type(path), None, "{path}");
        }
    }
}
