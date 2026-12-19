use super::import::Candidate;
use semver::Version;
use serde::{Deserialize, Serialize};

/// Host-owned record of how one exact-byte import was granted trust.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Provenance {
    pub(crate) source: String,
    pub(crate) digest: String,
    pub(crate) imported_at: u64,
    pub(crate) approval: ApprovalKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum ApprovalKind {
    #[serde(rename = "curated")]
    CuratedPin,
    #[serde(rename = "local")]
    LocalApproval,
}

/// Durable explicit local approval of the exact imported bytes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Approval {
    pub digest: String,
    pub source: String,
    pub imported_at: u64,
}

/// Curated host pin: identity, immutable version and exact-byte digest.
#[derive(Clone)]
pub(super) struct Pin {
    pub id: String,
    pub version: Version,
    pub digest: String,
}

/// Resolves a grant for the exact candidate bytes, then applies the existing
/// digest and capability-consent checks. A pin wins over a local approval, so a
/// curated identity can never silently run different bytes.
pub(super) fn check(
    candidate: &Candidate,
    pins: &[Pin],
    approval: Option<&Approval>,
    prior_capabilities: Option<&[String]>,
    capability_consent: bool,
) -> Result<ApprovalKind, &'static str> {
    let pinned = pins.iter().find(|pin| {
        pin.id == candidate.manifest.id() && pin.version == *candidate.manifest.version()
    });
    let (digest, kind) = match (pinned, approval) {
        (Some(pin), _) => (pin.digest.as_str(), ApprovalKind::CuratedPin),
        (None, Some(approval)) => (approval.digest.as_str(), ApprovalKind::LocalApproval),
        (None, None) => return Err("E_TRUST"),
    };
    require_trust(
        candidate,
        Some(digest),
        prior_capabilities,
        capability_consent,
    )?;
    Ok(kind)
}

pub(super) fn require_trust(
    candidate: &Candidate,
    approved_digest: Option<&str>,
    prior_capabilities: Option<&[String]>,
    capability_consent: bool,
) -> Result<(), &'static str> {
    match approved_digest {
        None => return Err("E_TRUST"),
        Some(digest) if digest != candidate.digest => return Err("E_DIGEST"),
        Some(_) => {}
    }
    if !capability_consent
        && prior_capabilities
            .is_some_and(|prior| capabilities_changed(prior, candidate.manifest.capabilities()))
    {
        return Err("E_CAPABILITY");
    }
    Ok(())
}

pub(super) fn capabilities_changed(prior: &[String], requested: &[String]) -> bool {
    prior.len() != requested.len() || prior.iter().any(|cap| !requested.contains(cap))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn approval_and_capability_consent_govern_exact_bytes_independently() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mod.json");
        let bytes = br#"{"schemaVersion":1,"id":"fixture.data","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":["bubble.visibility"],"exclusive":[],"settings":{}}"#;
        fs::write(&path, bytes).unwrap();
        let original = Candidate::read(&path).unwrap();
        assert_eq!(require_trust(&original, None, None, false), Err("E_TRUST"));
        assert_eq!(
            require_trust(&original, Some(&original.digest), None, false),
            Ok(())
        );
        assert_eq!(
            require_trust(&original, Some(&original.digest), Some(&[]), false),
            Err("E_CAPABILITY")
        );
        assert_eq!(
            require_trust(&original, Some(&original.digest), Some(&[]), true),
            Ok(())
        );
        fs::write(&path, [bytes.as_slice(), b"\n"].concat()).unwrap();
        let changed = Candidate::read(&path).unwrap();
        assert_eq!(
            require_trust(&changed, Some(&original.digest), None, true),
            Err("E_DIGEST")
        );
    }
}
