#[cfg(target_os = "linux")]
#[allow(dead_code)] // The broker drive lands with I6b-2.
pub(super) mod broker;
#[allow(dead_code)] // I6b supplies the runtime owner and its event feed.
pub(super) mod facade;
pub(super) mod framing;
#[allow(dead_code)] // The lifecycle and import increments will supply production callers.
pub(super) mod launcher;
#[allow(dead_code)] // Worker-side decoding and lease control are not wired yet.
pub(super) mod protocol;
#[cfg(target_os = "linux")]
#[allow(dead_code)] // Supervisor policy is exercised through the runtime owner.
pub(super) mod supervisor;
#[allow(dead_code)] // The I6b-2 command surface wires the runtime owner.
pub(crate) mod runtime;
