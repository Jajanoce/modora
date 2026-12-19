use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::super::manifest::valid_id;

pub(crate) const PROTOCOL_VERSION: u32 = 1;
pub(crate) const DISCARD_LIMIT: u8 = 8;
const TOKEN_BYTES: usize = 32;
const MAX_ENGINE_BYTES: usize = 64;
const MAX_DEVICE_BYTES: usize = 128;
const MAX_TEXT_BYTES: usize = 8192;
const SAMPLE_RATES: std::ops::RangeInclusive<u32> = 8000..=48000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) enum Capability {
    #[serde(rename = "audio.frames")]
    AudioFrames,
    #[serde(rename = "conversation.intent")]
    ConversationIntent,
    #[serde(rename = "status.publish")]
    StatusPublish,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Status {
    Listening,
    Capturing,
    Paused,
    Stopped,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RevokeReason {
    Tts,
    Stt,
    User,
    Shutdown,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) enum ErrorCode {
    #[serde(rename = "E_PROTOCOL")]
    Protocol,
    #[serde(rename = "E_CAPABILITY")]
    Capability,
    #[serde(rename = "E_AUDIO_DEVICE")]
    AudioDevice,
    #[serde(rename = "E_MODEL")]
    Model,
    #[serde(rename = "E_INTERNAL")]
    Internal,
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[rustfmt::skip] // Keep each wire schema together in declaration order.
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum HostToMod {
    Hello { protocol: u32, session_token: String, generation: u64 },
    LeaseGranted { lease: u64, device: String, sample_rate: u32 },
    LeaseRevoked { lease: u64, reason: RevokeReason },
    Capture {},
    Pause {},
    Resume {},
    Quit {},
    Ping { nonce: u64 },
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[rustfmt::skip] // Keep each wire schema together in declaration order.
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ModToHost {
    Ready { protocol: u32, mod_id: String, generation: u64, session_token: String, capabilities: Vec<Capability> },
    Status { state: Status },
    WakeDetected { lease: u64, engine: String, score: f64, ts_ms: u64 },
    ProposeTranscript { lease: u64, text: String, confidence: f64 },
    RequestTurn { lease: u64 },
    CancelOwnRequest { lease: u64 },
    Pong { nonce: u64 },
    Error { code: ErrorCode },
    LeaseReleased { lease: u64 },
}

#[derive(Debug, PartialEq)]
pub(crate) enum Decode<T> {
    Known(T),
    UnknownType(String),
    Invalid(ErrorCode),
}

pub(crate) trait WireMessage: DeserializeOwned + Serialize {
    const TYPES: &'static [&'static str];
    fn valid(&self) -> bool;

    fn decode(json: &str) -> Decode<Self> {
        #[derive(Deserialize)]
        struct Tag {
            #[serde(rename = "type")]
            name: String,
        }
        if !json
            .trim_start_matches([' ', '\t', '\n', '\r'])
            .starts_with('{')
        {
            return Decode::Invalid(ErrorCode::Protocol);
        }
        let Ok(tag) = serde_json::from_str::<Tag>(json) else {
            return Decode::Invalid(ErrorCode::Protocol);
        };
        if !Self::TYPES.contains(&tag.name.as_str()) {
            return Decode::UnknownType(tag.name);
        }
        // Deserialize the original JSON; a Value round trip could erase duplicate fields.
        match serde_json::from_str::<Self>(json) {
            Ok(message) if message.valid() => Decode::Known(message),
            _ => Decode::Invalid(ErrorCode::Protocol),
        }
    }

    fn encode(&self) -> Result<String, ErrorCode> {
        if !self.valid() {
            return Err(ErrorCode::Protocol);
        }
        serde_json::to_string(self).map_err(|_| ErrorCode::Protocol)
    }
}

impl WireMessage for HostToMod {
    const TYPES: &'static [&'static str] = &[
        "hello",
        "lease_granted",
        "lease_revoked",
        "capture",
        "pause",
        "resume",
        "quit",
        "ping",
    ];

    fn valid(&self) -> bool {
        match self {
            Self::Hello {
                protocol,
                session_token,
                ..
            } => valid_handshake(*protocol, session_token),
            Self::LeaseGranted {
                device,
                sample_rate,
                ..
            } => device.len() <= MAX_DEVICE_BYTES && SAMPLE_RATES.contains(sample_rate),
            _ => true,
        }
    }
}

impl HostToMod {
    pub(crate) fn required_capability(&self) -> Option<Capability> {
        match self {
            Self::LeaseGranted { .. } | Self::LeaseRevoked { .. } => Some(Capability::AudioFrames),
            _ => None,
        }
    }
}

impl WireMessage for ModToHost {
    const TYPES: &'static [&'static str] = &[
        "ready",
        "status",
        "wake_detected",
        "propose_transcript",
        "request_turn",
        "cancel_own_request",
        "pong",
        "error",
        "lease_released",
    ];

    fn valid(&self) -> bool {
        match self {
            Self::Ready {
                protocol,
                mod_id,
                session_token,
                capabilities,
                ..
            } => {
                valid_handshake(*protocol, session_token)
                    && valid_id(mod_id)
                    && capabilities.len() <= 3
                    && capabilities
                        .iter()
                        .enumerate()
                        .all(|(index, cap)| !capabilities[..index].contains(cap))
            }
            Self::WakeDetected { engine, score, .. } => {
                engine.len() <= MAX_ENGINE_BYTES && (0.0..=1.0).contains(score)
            }
            Self::ProposeTranscript {
                text, confidence, ..
            } => text.len() <= MAX_TEXT_BYTES && (0.0..=1.0).contains(confidence),
            _ => true,
        }
    }
}

fn valid_handshake(protocol: u32, session_token: &str) -> bool {
    protocol == PROTOCOL_VERSION
        && session_token.len() == TOKEN_BYTES
        && session_token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl ModToHost {
    fn requirements(&self) -> Option<(Capability, Option<u64>)> {
        match self {
            Self::Status { .. } => Some((Capability::StatusPublish, None)),
            Self::LeaseReleased { lease } => Some((Capability::AudioFrames, Some(*lease))),
            Self::WakeDetected { lease, .. }
            | Self::ProposeTranscript { lease, .. }
            | Self::RequestTurn { lease }
            | Self::CancelOwnRequest { lease } => {
                Some((Capability::ConversationIntent, Some(*lease)))
            }
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DiscardReason {
    UnknownType,
    StaleGeneration,
    StaleLease,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Decision {
    Accept(ModToHost),
    Discard(DiscardReason),
    Fatal(ErrorCode),
}

// A gate belongs to one launch. On Fatal the caller must stop that session.
pub(crate) struct Gate {
    state: State,
    consecutive_discards: u8,
}

enum State {
    PreReady {
        generation: u64,
        token: String,
        approved_caps: Vec<Capability>,
    },
    Ready {
        generation: u64,
        granted_caps: Vec<Capability>,
        current_lease: Option<u64>,
    },
}

impl Gate {
    pub(crate) fn new(generation: u64, token: String, approved_caps: Vec<Capability>) -> Self {
        Self {
            state: State::PreReady {
                generation,
                token,
                approved_caps,
            },
            consecutive_discards: 0,
        }
    }

    // The broker owns lease transitions and clears the epoch when it is no longer current.
    pub(crate) fn set_current_lease(&mut self, lease: Option<u64>) {
        if let State::Ready { current_lease, .. } = &mut self.state {
            *current_lease = lease;
        }
    }

    pub(crate) fn receive(&mut self, input: Decode<ModToHost>) -> Decision {
        let message = match input {
            Decode::Known(message) if message.valid() => message,
            Decode::UnknownType(_) if matches!(self.state, State::Ready { .. }) => {
                return self.discard(DiscardReason::UnknownType);
            }
            _ => return Decision::Fatal(ErrorCode::Protocol),
        };
        match &self.state {
            State::PreReady {
                generation,
                token,
                approved_caps,
            } => {
                let ModToHost::Ready {
                    generation: echo,
                    session_token,
                    capabilities,
                    ..
                } = &message
                else {
                    return Decision::Fatal(ErrorCode::Protocol);
                };
                if echo != generation || session_token != token {
                    return Decision::Fatal(ErrorCode::Protocol);
                }
                if capabilities.iter().any(|cap| !approved_caps.contains(cap)) {
                    return Decision::Fatal(ErrorCode::Capability);
                }
                self.state = State::Ready {
                    generation: *generation,
                    granted_caps: capabilities.clone(),
                    current_lease: None,
                };
            }
            State::Ready {
                generation,
                granted_caps,
                current_lease,
            } => {
                if let ModToHost::Ready {
                    generation: echo, ..
                } = &message
                {
                    if echo != generation {
                        return self.discard(DiscardReason::StaleGeneration);
                    }
                    return Decision::Fatal(ErrorCode::Protocol); // The handshake is single-use.
                }
                if let Some((cap, lease)) = message.requirements() {
                    if !granted_caps.contains(&cap) {
                        return Decision::Fatal(ErrorCode::Capability);
                    }
                    if lease.is_some() && lease != *current_lease {
                        return self.discard(DiscardReason::StaleLease);
                    }
                }
            }
        }
        self.consecutive_discards = 0;
        Decision::Accept(message)
    }

    fn discard(&mut self, reason: DiscardReason) -> Decision {
        self.consecutive_discards = self.consecutive_discards.saturating_add(1);
        if self.consecutive_discards >= DISCARD_LIMIT {
            Decision::Fatal(ErrorCode::Protocol)
        } else {
            Decision::Discard(reason)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::framing::{read_frame, write_frame};
    use super::*;
    use Decision::{Accept, Discard, Fatal};
    use DiscardReason::{StaleGeneration, StaleLease, UnknownType};

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const ALL: [Capability; 3] = [
        Capability::AudioFrames,
        Capability::ConversationIntent,
        Capability::StatusPublish,
    ];
    #[rustfmt::skip] // Keep each complete wire vector on one line.
    const HOST_VECTORS: &[(u32, &str)] = &[
        (0x5f, r#"{"type":"hello","protocol":1,"session_token":"0123456789abcdef0123456789abcdef","generation":7}"#),
        (0x49, r#"{"type":"lease_granted","lease":9,"device":"default","sample_rate":16000}"#),
        (0x31, r#"{"type":"lease_revoked","lease":9,"reason":"tts"}"#),
        (0x12, r#"{"type":"capture"}"#),
        (0x10, r#"{"type":"pause"}"#),
        (0x11, r#"{"type":"resume"}"#),
        (0x0f, r#"{"type":"quit"}"#),
        (0x19, r#"{"type":"ping","nonce":4}"#),
    ];
    #[rustfmt::skip]
    const MOD_VECTORS: &[(u32, &str)] = &[
        (0xc0, r#"{"type":"ready","protocol":1,"mod_id":"fixture.worker","generation":7,"session_token":"0123456789abcdef0123456789abcdef","capabilities":["audio.frames","conversation.intent","status.publish"]}"#),
        (0x25, r#"{"type":"status","state":"listening"}"#),
        (0x49, r#"{"type":"wake_detected","lease":9,"engine":"dummy","score":0.5,"ts_ms":3}"#),
        (0x46, r#"{"type":"propose_transcript","lease":9,"text":"hola","confidence":1.0}"#),
        (0x21, r#"{"type":"request_turn","lease":9}"#),
        (0x27, r#"{"type":"cancel_own_request","lease":9}"#),
        (0x19, r#"{"type":"pong","nonce":4}"#),
        (0x24, r#"{"type":"error","code":"E_INTERNAL"}"#),
        (0x23, r#"{"type":"lease_released","lease":9}"#),
    ];

    fn assert_known<T: WireMessage>(json: &str) {
        assert!(matches!(T::decode(json), Decode::Known(_)), "{json}");
    }

    fn assert_invalid<T: WireMessage>(json: &str) {
        assert!(
            matches!(T::decode(json), Decode::Invalid(ErrorCode::Protocol)),
            "{json}"
        );
    }

    fn assert_wire(expected_header: u32, expected_json: &str, encoded: &str) {
        assert_eq!(encoded.as_bytes(), expected_json.as_bytes());
        let mut wire = Vec::new();
        write_frame(&mut wire, encoded).unwrap();
        let mut expected_wire = expected_header.to_be_bytes().to_vec();
        expected_wire.extend_from_slice(expected_json.as_bytes());
        assert_eq!(wire, expected_wire);
        let decoded = read_frame(&mut wire.as_slice()).unwrap();
        assert_eq!(decoded.as_deref(), Some(expected_json));
    }

    #[test]
    fn every_message_matches_its_exact_json_and_frame_vector() {
        for &(header, json) in HOST_VECTORS {
            let Decode::Known(message) = HostToMod::decode(json) else {
                panic!("{json}")
            };
            assert_wire(header, json, &message.encode().unwrap());
        }
        for &(header, json) in MOD_VECTORS {
            let Decode::Known(message) = ModToHost::decode(json) else {
                panic!("{json}")
            };
            assert_wire(header, json, &message.encode().unwrap());
        }
    }

    #[test]
    fn unknown_type_is_distinct_from_invalid_tag_or_known_message() {
        assert_eq!(
            ModToHost::decode(r#"{"type":"future","data":4}"#),
            Decode::UnknownType("future".into())
        );
        assert_eq!(
            HostToMod::decode(r#"{"type":"pong","nonce":4}"#),
            Decode::UnknownType("pong".into())
        );
        for invalid in [
            r#"[]"#,
            r#"["pong"]"#,
            "{}",
            r#"{"type":1}"#,
            r#"{"type":"pong","type":"future","nonce":1}"#,
            r#"{"type":"pong","nonce":0,"extra":false}"#,
            r#"{"type":"pong"}"#,
            r#"{"type":"pong","nonce":"0"}"#,
            r#"{"type":"status","state":"capturing","lease":1}"#,
            r#"{"type":"error","code":"E_OTHER"}"#,
            r#"{"type":"status","state":"tts-suspended"}"#,
        ] {
            assert_invalid::<ModToHost>(invalid);
        }
        for invalid in [
            r#"{"type":"quit","extra":false}"#,
            r#"{"type":"lease_revoked","lease":9,"reason":"other"}"#,
        ] {
            assert_invalid::<HostToMod>(invalid);
        }
    }

    #[test]
    fn handshake_enforces_version_token_identity_and_closed_unique_capabilities() {
        let hello = HOST_VECTORS[0].1;
        let ready = MOD_VECTORS[0].1;
        for invalid in [
            hello.replace("\"protocol\":1", "\"protocol\":2"),
            hello.replace(TOKEN, "abcd"),
        ] {
            assert_invalid::<HostToMod>(&invalid);
        }
        for invalid in [
            ready.replace("\"protocol\":1", "\"protocol\":2"),
            ready.replace(TOKEN, &TOKEN.to_uppercase()),
            ready.replace("fixture.worker", "Fixture"),
            ready.replace("status.publish", "audio.frames"),
            ready.replace("status.publish", "bubble.visibility"),
        ] {
            assert_invalid::<ModToHost>(&invalid);
        }
    }

    #[test]
    fn numeric_and_utf8_byte_limits_are_enforced() {
        for score in ["NaN", "Infinity", "1e999", "-0.01", "1.01"] {
            assert_invalid::<ModToHost>(&MOD_VECTORS[2].1.replace("0.5", score));
            assert_invalid::<ModToHost>(&MOD_VECTORS[3].1.replace("1.0", score));
        }
        for value in [0.0, 1.0] {
            assert_known::<ModToHost>(&MOD_VECTORS[2].1.replace("0.5", &format!("{value:.1}")));
        }
        for (vector, original, limit) in [
            (MOD_VECTORS[2].1, "dummy", 64),
            (MOD_VECTORS[3].1, "hola", 8192),
        ] {
            assert_known::<ModToHost>(&vector.replace(original, &"é".repeat(limit / 2)));
            assert_invalid::<ModToHost>(&vector.replace(original, &"é".repeat(limit / 2 + 1)));
        }
        let granted = HOST_VECTORS[1].1;
        assert_known::<HostToMod>(&granted.replace("default", &"é".repeat(64)));
        assert_invalid::<HostToMod>(&granted.replace("default", &"é".repeat(65)));
        for rate in [8000, 48000] {
            assert_known::<HostToMod>(&granted.replace("16000", &rate.to_string()));
        }
        for rate in ["7999", "48001", "-1", "4294967296"] {
            assert_invalid::<HostToMod>(&granted.replace("16000", rate));
        }
        assert_eq!(
            ModToHost::WakeDetected {
                lease: 9,
                engine: "x".into(),
                score: f64::NAN,
                ts_ms: 0
            }
            .encode(),
            Err(ErrorCode::Protocol)
        );
    }

    fn assert_gate(gate: &mut Gate, json: &str, expected: Decision) {
        assert_eq!(gate.receive(ModToHost::decode(json)), expected, "{json}");
    }

    fn gate(approved: &[Capability]) -> Gate {
        Gate::new(7, TOKEN.into(), approved.to_vec())
    }

    #[test]
    fn pre_ready_accepts_only_a_matching_one_time_handshake() {
        let ready = MOD_VECTORS[0].1;
        for invalid in [
            MOD_VECTORS[6].1.into(),
            "{}".into(),
            r#"{"type":"future"}"#.into(),
            ready.replace("\"generation\":7", "\"generation\":6"),
            ready.replace(TOKEN, &"f".repeat(32)),
        ] {
            assert_eq!(
                gate(&ALL).receive(ModToHost::decode(&invalid)),
                Fatal(ErrorCode::Protocol)
            );
        }
        assert_eq!(
            gate(&ALL[..1]).receive(ModToHost::decode(ready)),
            Fatal(ErrorCode::Capability)
        );
        let mut gate = gate(&ALL);
        assert!(matches!(
            gate.receive(ModToHost::decode(ready)),
            Accept(ModToHost::Ready { .. })
        ));
        assert_gate(&mut gate, ready, Fatal(ErrorCode::Protocol));
    }

    #[test]
    fn inbound_capability_matrix_uses_negotiated_not_approved_capabilities() {
        for (index, (_, json)) in HOST_VECTORS.iter().enumerate() {
            let Decode::Known(message) = HostToMod::decode(json) else {
                panic!("{json}")
            };
            let expected = [1, 2].contains(&index).then_some(Capability::AudioFrames);
            assert_eq!(message.required_capability(), expected);
        }
        fn with_claims(allow: &str) -> Gate {
            let mut g = gate(&ALL);
            let tag = r#"["audio.frames","conversation.intent","status.publish"]"#;
            assert!(matches!(
                g.receive(ModToHost::decode(&MOD_VECTORS[0].1.replace(tag, allow))),
                Accept(_)
            ));
            g.set_current_lease(Some(9));
            g
        }
        for (index, capability) in [
            (1, "status.publish"),
            (2, "conversation.intent"),
            (3, "conversation.intent"),
            (4, "conversation.intent"),
            (5, "conversation.intent"),
            (8, "audio.frames"),
        ] {
            let json = MOD_VECTORS[index].1;
            assert_eq!(
                with_claims("[]").receive(ModToHost::decode(json)),
                Fatal(ErrorCode::Capability)
            );
            assert!(matches!(
                with_claims(&format!("[\"{capability}\"]")).receive(ModToHost::decode(json)),
                Accept(_)
            ));
        }
        for index in [6, 7] {
            assert!(matches!(
                with_claims("[]").receive(ModToHost::decode(MOD_VECTORS[index].1)),
                Accept(_)
            ));
        }
    }

    fn active_gate() -> Gate {
        let mut gate = gate(&ALL);
        assert!(matches!(
            gate.receive(ModToHost::decode(MOD_VECTORS[0].1)),
            Accept(_)
        ));
        gate
    }

    #[test]
    fn ready_gate_counts_unknown_stale_generation_and_stale_lease_with_reset() {
        let mut gate = active_gate();
        let stale_ready = MOD_VECTORS[0]
            .1
            .replace("\"generation\":7", "\"generation\":6");
        let unknown = r#"{"type":"future"}"#;
        let turn = MOD_VECTORS[4].1;
        assert_gate(&mut gate, turn, Discard(StaleLease));
        gate.set_current_lease(Some(10));
        assert_gate(&mut gate, turn, Discard(StaleLease));
        assert_gate(&mut gate, &stale_ready, Discard(StaleGeneration));
        for _ in 0..4 {
            assert_gate(&mut gate, unknown, Discard(UnknownType));
        }
        assert!(matches!(
            gate.receive(ModToHost::decode(MOD_VECTORS[6].1)),
            Accept(_)
        ));
        for _ in 0..7 {
            assert_gate(&mut gate, unknown, Discard(UnknownType));
        }
        assert_gate(&mut gate, turn, Fatal(ErrorCode::Protocol));
    }

    #[test]
    fn invalid_ready_input_is_fatal_not_a_discard() {
        let mut gate = active_gate();
        assert_gate(
            &mut gate,
            r#"{"type":"pong","nonce":null}"#,
            Fatal(ErrorCode::Protocol),
        );
    }

    #[test]
    fn arbitrary_byte_examples_fail_without_panicking() {
        for payload in [
            b"\xff\0".as_slice(),
            b"{",
            b"[}]\x1b",
            b"{\"type\":",
            b"\0",
            b"null",
        ] {
            let frame = [(payload.len() as u32).to_be_bytes().as_slice(), payload].concat();
            match read_frame(&mut frame.as_slice()) {
                Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::InvalidData),
                Ok(Some(text)) => assert_eq!(
                    ModToHost::decode(&text),
                    Decode::Invalid(ErrorCode::Protocol)
                ),
                Ok(None) => panic!("nonempty frame cannot be EOF"),
            }
        }
    }
}
