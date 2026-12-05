#[cfg(target_os = "linux")]
#[allow(dead_code)] // Host integration follows in I6.
pub(super) mod broker;
#[allow(dead_code)] // I6b supplies the runtime owner and its event feed.
pub(super) mod facade;
pub(super) mod framing;
#[allow(dead_code)] // The lifecycle and import increments will supply production callers.
pub(super) mod launcher;
#[allow(dead_code)] // Worker-side decoding and lease control are not wired yet.
pub(super) mod protocol;
#[cfg(target_os = "linux")]
#[allow(dead_code)] // Host integration follows in I6.
pub(super) mod supervisor;
