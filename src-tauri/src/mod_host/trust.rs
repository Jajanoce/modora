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

    const V3: &[u8] = br#"{"schemaVersion":3,"kind":"screens","id":"fixture.screens","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":["ui.screens"],"settings":{},"screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":50,"fields":[{"id":"name","label":"Name","type":"string","maxLength":80,"default":""}],"actions":["create","edit","delete","select"]}}"#;
    const V4: &[u8] = br#"{"schemaVersion":4,"kind":"screens","id":"fixture.screens","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":["ui.screens","companion.profile"],"settings":{},"companion":{"name":"name"},"screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":50,"fields":[{"id":"name","label":"Name","type":"string","maxLength":80,"default":""}],"actions":["create","edit","delete","select"]}}"#;

    #[test]
    fn v3_approval_does_not_authorize_v4_without_new_capability_consent() {
        let dir = tempfile::tempdir().unwrap();
        let v3_path = dir.path().join("v3.json");
        let v4_path = dir.path().join("v4.json");
        fs::write(&v3_path, V3).unwrap();
        fs::write(&v4_path, V4).unwrap();
        let v3 = Candidate::read(&v3_path).unwrap();
        let v4 = Candidate::read(&v4_path).unwrap();
        assert_ne!(v3.digest, v4.digest);
        assert_eq!(
            v4.manifest.capabilities().to_vec(),
            vec!["ui.screens".to_owned(), "companion.profile".to_owned()]
        );
        let prior = ["ui.screens".to_owned()];
        assert_eq!(
            require_trust(&v4, Some(&v3.digest), Some(&prior), true),
            Err("E_DIGEST")
        );
        assert_eq!(
            require_trust(&v4, Some(&v4.digest), Some(&prior), false),
            Err("E_CAPABILITY")
        );
        assert_eq!(
            require_trust(&v4, Some(&v4.digest), Some(&prior), true),
            Ok(())
        );
        let stale = Approval {
            digest: v3.digest.clone(),
            source: "local".to_owned(),
            imported_at: 1,
        };
        assert_eq!(
            check(&v4, &[], Some(&stale), Some(&prior), true),
            Err("E_DIGEST")
        );
        let fresh = Approval {
            digest: v4.digest.clone(),
            source: "local".to_owned(),
            imported_at: 2,
        };
        assert_eq!(
            check(&v4, &[], Some(&fresh), Some(&prior), false),
            Err("E_CAPABILITY")
        );
        assert_eq!(
            check(&v4, &[], Some(&fresh), Some(&prior), true),
            Ok(ApprovalKind::LocalApproval)
        );
        let same = Approval {
            digest: v3.digest.clone(),
            source: "local".to_owned(),
            imported_at: 3,
        };
        assert_eq!(
            check(&v3, &[], Some(&same), Some(&prior), false),
            Ok(ApprovalKind::LocalApproval)
        );
    }
}
