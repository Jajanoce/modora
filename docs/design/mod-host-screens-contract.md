# Mod Host v3 screens: contract notes

Screen reads and writes are synchronous Tauri commands, like the other Mod Host administrative commands. This note records that dispatch behavior, the Unix store-root permission rule, the boundary between symlink-swap protection and external changes to the app-private store, the document size bound, and schema 1 compatibility.

## Synchronous screen commands

`mod_host_screen_load`, `mod_host_screen_create`, `mod_host_screen_edit`, `mod_host_screen_delete`, and `mod_host_screen_select` are declared with `#[tauri::command]` in [`runtime.rs`](../../src-tauri/src/mod_host/runtime.rs), matching the other administrative commands (`mod_host_get_snapshot`, `mod_host_list`, `mod_host_install`, `mod_host_set_settings`, and others). Only the `mod_host_process_*` commands use `#[tauri::command(async)]`.

Synchronous Rust dispatch is separate from the frontend API: Tauri's `invoke()` still returns a Promise, which settles when the command returns its result or error. Because the command body performs package revalidation and record file I/O during synchronous dispatch on the main thread, potentially blocking filesystem work can hold up native event handling until it completes. No asynchronous or off-thread screen IPC is part of this contract.

## Unix store root

On Unix, the app creates the store root (`mods/v1` under the per-user app-data directory) with mode `0700` and rejects group or other permission bits on it. In [`store.rs`](../../src-tauri/src/mod_host/store.rs), the Unix record path opens that root for reading and walks `data/<mod>/screens` one component at a time with `O_NOFOLLOW`; each opened descendant directory must be owned by the current user and have mode `0700`.

A store root without owner read permission, such as mode `0300` (write and search, not read), is not a supported setup: under ordinary unprivileged execution, Unix record loads and saves need owner read permission to open the root and fail closed with `E_STORAGE` instead of succeeding or treating the data as absent.

## Private directories and relocation

The record store folders are app-private. External changes, live moves or renames, and restores of those folders while the app is running are unsupported and outside the threat model.

On Unix, the record path pins verified directories by descriptor and performs reads, directory creation, staging, rename, and cleanup relative to those descriptors. That closes symlink swaps of the root, `data/<mod>/screens` ancestors, and the record file; it is not live-relocation protection. If another process renames or moves the verified `screens` directory while a save is in progress, the pinned save can still finish successfully in the moved directory and report success.

## Document size bound and legacy headroom

The schema-1 host wrote at most 1 MiB (`1,048,576` bytes) per document. The current host reads and serializes up to exactly 1 MiB + 30 bytes (`1,048,606` bytes); the store also rejects a file larger than that before reading it in full. The 30 bytes are exactly the widest `nextId` field, `,"nextId":18446744073709551615`, independent of how an exhausted counter is handled. Those 30 bytes provide room for the added field itself when the other serialized content is unchanged, not for growth introduced by a write operation. A document over the cap is reported on load as incompatible with reason `E_RECORD_LIMIT`, and serialization refuses an over-cap result with `E_RECORD_LIMIT`.

A document inside the widened bound can still load, but a later explicit write that composes a larger serialized result can hit `E_RECORD_LIMIT`. Serialization happens before publication, so that failure leaves the existing stored bytes unchanged. The widened bound is not a promise that every near-limit document can be rewritten; only a write whose serialized result fits is published.

## Schema 4 companion declaration and capability

Schema 4 keeps the v3 screen/list/editor/select model unchanged and adds a required static `companion` role map with the closed capability set `ui.screens` plus `companion.profile`, each exactly once in either order. The scalar roles pinned here are `name` and `personality` (`string` or `text`), and `voice`, `avatar`, and `animations.thinking` (`string` or `enum`). Each role names one field id declared by the same screen, no field serves two roles, and unknown role keys, undeclared fields, non-string references, duplicate mappings, or incompatible field types are schema errors. Missing roles mean the mod does not project that aspect; reference-set roles and animation/pose mappings belong to the later role-mapping unit. The v4 key budget is the v3 budget plus the companion object and its five scalar role keys (294); v1-v3 keep their exact parsers, key limits and errors, including v3's refusal of `companion.profile` and of any `companion` key.

The v4 variant reuses the existing exact-byte approval, digest, capability-consent and revocation paths unchanged: a v3 approval does not authorize v4 bytes or its added capability without fresh consent, and digest mismatch still returns `E_DIGEST`. Companion field values remain record data only; manifest defaults never seed writes or global settings.

## Schema 1 compatibility and rollback

Schema 1 conversion is in memory only. Loading does not rewrite the file: it converts the document in memory, retaining the existing records and selection and initializing the counter from the highest stored `r{n}` suffix (the schema 1 host had no delete). A write refused before publication (stale revision, validation failure, or size limit) leaves the schema 1 bytes in place. A real explicit write applies its requested effects to that document and, if it publishes, stores schema 2 at the next revision.

A schema-1-only binary cannot read schema 2 documents. Rolling the binary back after a schema 2 save therefore does not downgrade or restore the saved data. This contract defines no downgrade or live-restore procedure, and rolling back the binary alone rewrites no stored data.
