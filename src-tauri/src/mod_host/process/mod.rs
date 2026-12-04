pub(super) mod framing;
#[allow(dead_code)] // The lifecycle and import increments will supply production callers.
pub(super) mod launcher;
#[allow(dead_code)] // Worker-side decoding and lease control are not wired yet.
pub(super) mod protocol;
