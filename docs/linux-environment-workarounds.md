# Linux environment workarounds

Modora is Linux-only. Workarounds that depend on the host stack are gated by one
detection module, `src-tauri/src/platform_env.rs`, computed once at startup and
exposed to the frontend by the `platform_workarounds` Tauri command and
`getPlatformWorkarounds()` in `src/lib/services/platform/platform-workarounds.ts`.

## Detection

- **CachyOS**: `/etc/os-release` has `ID=cachyos` or `ID_LIKE` contains `cachyos`
  (quoted values and whitespace are handled).
- **Hyprland session**: `HYPRLAND_INSTANCE_SIGNATURE` is set, or
  `XDG_CURRENT_DESKTOP` contains `Hyprland` (case-insensitive).
- **PipeWire**: `$XDG_RUNTIME_DIR/pipewire-0` exists, or `PIPEWIRE_REMOTE` is set.
- **NVIDIA**: `/proc/driver/nvidia/version` or `/dev/nvidiactl` exists. Used only
  to narrow the overlay WebGL workaround to the affected stack.

Raw detection (`isCachyos`, `hyprland`, `pipewire`, `nvidia`) is kept alongside
the flags for diagnostics, and one info line with the detection and resulting
flags is logged at startup.

Only the five detection variables are decoded (`HYPRLAND_INSTANCE_SIGNATURE`,
`XDG_CURRENT_DESKTOP`, `XDG_RUNTIME_DIR`, `PIPEWIRE_REMOTE`,
`MODORA_ENV_WORKAROUNDS`); unrelated non-Unicode environment values are ignored,
and a non-Unicode value of one of those variables is treated as unset.

## Flags

| Flag | Gate | Consumed by |
|---|---|---|
| `webkitCompositing` | CachyOS **or** Hyprland | WebKitGTK compositing workarounds: View Transitions guard (T1), overlay clear / no `preserveDrawingBuffer` (T4), and the NVIDIA WebGL GBM workaround (T8) |
| `a2dpCompatEligible` | CachyOS **or** PipeWire | Bluetooth A2DP compatibility tracer, combined with the A2DP sink check in T3 |

Other Linux distributions (Arch, Fedora, Ubuntu, …) that are not on Hyprland or
PipeWire keep both flags off, so no workaround alters them. Plain application
bugs are fixed directly instead of being gated here.

## Override

`MODORA_ENV_WORKAROUNDS` is a diagnostic A/B switch for the workaround flags:

- `MODORA_ENV_WORKAROUNDS=0` forces all flags false (the WebKit WebGL env
  workaround is not applied unless the user set it explicitly).
- `MODORA_ENV_WORKAROUNDS=1` forces all flags true (with NVIDIA present it also
  applies the WebKit WebGL env workaround).
- Unset or any other value keeps the detected flags.

The raw detection values stay unchanged under the override. An explicit
`WEBKIT_WEBGL_DISABLE_GBM` value in the environment is always preserved.

## Frontend behavior and tests

`getPlatformWorkarounds()` invokes `platform_workarounds` once and caches the
result. Outside Tauri (plain browser or unit tests) and when the invoke fails,
it resolves all-false flags without throwing.

Playwright tests can force flags before the first call by setting
`window.__MODORA_PLATFORM_WORKAROUNDS__` (for example
`{ webkitCompositing: true }`; omitted flags default to false). The override is
read only when not running inside Tauri.

### View Transitions (S1 / T1)

`src/routes/app/+layout.svelte` wraps app-side navigations (app <-> Settings)
in `document.startViewTransition` only when `shouldUseViewTransition()` in
`src/lib/utils/view-transition.ts` allows it. When `webkitCompositing` is true
(WebKitGTK on CachyOS or Hyprland) transitions are skipped, because snapshotting
the WebGL page can crash the WebKitGTK compositor when Settings first opens.
Other Linux environments and the browser keep transitions. The layout starts
`getPlatformWorkarounds()` right away and keeps a synchronous value; until it
resolves, transitions are skipped (a missing crossfade is harmless).

Unit coverage lives in `src/lib/utils/view-transition.test.ts`; the browser
flow is covered in `tests/browser/app-navigation.spec.ts` using the override
above to exercise both the skipped and default branches.

### Overlay renderer (S2 / T4 / S10 / T8)

`src/lib/components/vrm/VrmScene.svelte` waits for `getPlatformWorkarounds()`
and for the overlay window to be visible and stable before checking/creating
WebGL, because the renderer options are fixed when the WebGL context is
created. Only when `overlay` is true and `webkitCompositing` is set, the
renderer is created with `preserveDrawingBuffer: false`,
`premultipliedAlpha: true`, a transparent `(0, 0, 0, 0)` clear color and
`autoClear = true` (color, depth and stencil) before the first frame, so
WebKitGTK stops retaining the previous avatar position as a ghost trail.
Threlte's render task calls `renderer.render()` on each frame, which with
`autoClear` clears color, depth and stencil before drawing; no separate
frame-clear task is needed. The main stage, Developer preview and non-flagged
environments keep `preserveDrawingBuffer: true`.

The overlay no longer creates and immediately loses a throwaway WebGL probe
context while the window is hidden: `probeWebGLContext()` in
`src/lib/utils/webgl.ts` creates the probe with the final candidate attributes
and keeps it alive until the real renderer exists (then releases it). If the
flagged attributes are rejected, the overlay retries with the legacy
`preserveDrawingBuffer: true` options instead of showing the permanent "WebGL
is unavailable" fallback. Non-overlay scenes keep the cached availability
probe.

Photo capture in `src/lib/components/vrm/Scene.svelte` still works without
`preserveDrawingBuffer`: it re-renders the scene and calls `ctx.drawImage` on
the GL canvas synchronously in the same task, before any await.

The pure option selectors live in `src/lib/components/vrm/renderer-options.ts`
with unit coverage in `renderer-options.test.ts`; probe coverage lives in
`src/lib/utils/webgl.test.ts`. The browser flows are covered in
`tests/browser/overlay-ghosting.spec.ts` (including the flagged-options
rejection fallback) and `tests/browser/overlay-ui.spec.ts` using the override
above to assert the context attributes, rendered canvas, absence of the
fallback and transparent pixel clearing/capture.

### Overlay WebGL GBM / shared renderer (S10 / T8)

On WebKitGTK 2.54 + NVIDIA, the GBM WebGL path can fail to create its ANGLE
shared renderer (`DisplayEGL.cpp:554 (createContext): Failed to create a shared
renderer: eglCreateContext failed`), then log `Failed to create a graphics
context for WebGL using GBM, falling back to textures`. In the overlay this
left only the "WebGL is unavailable on this device or browser" fallback.

`src-tauri/src/webkit_env.rs` sets `WEBKIT_WEBGL_DISABLE_GBM=1` before WebKit
processes start, only when `webkitCompositing` is active (CachyOS or Hyprland)
**and** an NVIDIA driver is detected. This selects WebKitGTK's texture-backed
WebGL path directly instead of attempting the failing GBM shared-renderer
context. Other distributions and non-NVIDIA systems are untouched, and an
explicit `WEBKIT_WEBGL_DISABLE_GBM` value is never overwritten. The module logs
its decision as `[webkit_env] INFO ...`.

The headless-Wayland smoke mode (`tools/linux-smoke/run.sh --wayland`) runs the
real AppImage/binary on an invisible headless sway compositor using the real
GBM/EGL path and checks that the overlay canvas exists with a live WebGL
context and draws the avatar without the unavailable fallback.

### Overlay background blur (T11)

Display → Overlay `Disable background blur` persists in the display store and
syncs via `storage`; it calls `set_overlay_no_blur(enabled)` and also applies on
overlay init. It runs `hyprctl` on a blocking worker with a 2 s per-call timeout
(killing the child and returning `Err`), logs failures on the Rust side, returns
`Ok(true)` when applied and `Ok(false)` when no overlay window was found or the
session is not Linux/Hyprland (no-op). The overlay retries once shortly after
mount on false and reapplies on Tauri window focus after hide/show remaps.

To keep another Modora instance untouched, the command reads `hyprctl clients -j`
(fixed argv), selects the client whose `pid` is this process and whose `title` or
`initialTitle` is `Modora Companion`, and validates the address as `0x` plus
ASCII hex digits; no match returns `Ok(false)` without dispatch. Hyprland 0.57.2
needs the Lua form, one fixed
argv element (no shell; legacy `dispatch setprop` fails, top-level `setprop`
returns `unknown request`):

    hyprctl dispatch 'hl.dsp.window.set_prop({ prop = "no_blur", value = 1|0, window = "address:<address>" })'

### Overlay window border (T14)

Display → Overlay `Disable window border` persists in the display store
(default `false`, matching the other overlay switches) and syncs via `storage`.
It calls `set_overlay_no_border(enabled)` and reuses the same Linux/Hyprland gate,
`hyprctl clients -j` overlay address selection (same PID and `Modora Companion`
title), fixed argv and 2 s timeout worker as T11. On Linux/Hyprland the overlay
applies the saved value on mount (one retry when the window is not mapped yet)
and on focus, so hide/show remapping re-applies the current setting; pending
retries read the latest saved value and teardown clears timers and listeners.
Outside Hyprland it is a safe no-op.

Hyprland 0.57.2 has no `no_border` window property; the supported dynamic
property is `border_size`. A string value `"0"` overrides the border for the
overlay window only, and `"unset"` clears only the `PRIORITY_SET_PROP` override
so rules and the configured default border return. The one-argument Lua
dispatch (no shell, one fixed argv element):

    hyprctl dispatch 'hl.dsp.window.set_prop({ prop = "border_size", value = "0", window = "address:<address>" })'
    hyprctl dispatch 'hl.dsp.window.set_prop({ prop = "border_size", value = "unset", window = "address:<address>" })'

Native border invocations are admitted synchronously into one process-wide FIFO
queue at IPC command entry, and that worker runs the entire lookup plus dispatch
serially, so an earlier request cannot overwrite a later request across the
Settings and Overlay webviews.

This never changes the global Hyprland configuration, overlay opacity (T12) or
`no_blur` (T11).

## Host WebKitGTK, host dependency stack and version notice (T2a/S1f)

Modora is Linux-only, and its AppImage uses the host's WebKitGTK 4.1 and the
host's GTK 3, GLib, libsoup, GStreamer and every other dependency WebKit loads
instead of bundling them. `bundle.linux.appimage.bundleMediaFramework` is
`false`, so Tauri does not bundle the media framework. `scripts/tauri.mjs` runs
the real Tauri CLI (also from `tauri-action` through `pnpm tauri build`) and,
after a Linux AppImage build, runs `scripts/appimage-host-webkit.mjs`. That
post-process extracts the AppImage, removes every bundled
`libwebkit*`/`libjavascriptcoregtk*` library and `webkit2gtk-*` helper, removes
every other bundled shared library and the host stack's GStreamer/GTK plugin
and module directories, and removes the linuxdeploy GTK/GStreamer AppRun hooks.
It keeps Modora's own components (notably
`usr/lib/Modora/libgstmodoraa2dp.so`), installs the `AppRun` hook at
`apprun-hooks/00-modora-webkit-check.sh` plus its warning text, and repacks the
AppImage. Tauri's `LINUXDEPLOY_EXCLUDED_LIBRARIES` still excludes WebKit during
linking/bundling. The generated `AppRun` sources the hook and executes
`usr/bin/modora` directly; it does not inject AppDir `LD_LIBRARY_PATH`,
`GST_PLUGIN_SYSTEM_PATH*`, GTK data paths or schema paths. The main binary and
`WebKitWebProcess`/`WebKitNetworkProcess`/`WebKitGPUProcess` therefore load the
system `/usr/lib` (or distro multiarch) WebKit/GTK/GLib/libsoup/GStreamer
libraries. Host GStreamer uses its own system plugins. `linux_a2dp.rs` still
prepends the AppImage's `usr/lib/Modora` plugin directory to
`GST_PLUGIN_PATH_1_0` when the verified Bluetooth A2DP gate matches, so the
Modora tracer loads into host GStreamer. `gst_env.rs` still points the AppImage
at an app-specific registry cache under
`$XDG_CACHE_HOME/com.modora.app/gstreamer-1.0/` and warms it in the background;
with the host stack there is no bundled scanner or bundled plugin set to repair.

`scripts/tauri.mjs` post-processes and re-signs only the AppImage produced by
the current build (it snapshots the output directories before running the CLI),
so stale AppImages from earlier builds are ignored. It accepts
`--bundles appimage`, `--bundles=appimage`, `-b appimage`, `-b=appimage` and
`-bappimage`; `--no-bundle` still disables bundling.

### Missing or unloadable libraries (pre-window check)

The pre-exec `AppRun` hook checks the main binary and the host WebKit helpers
(`WebKitWebProcess`, `WebKitNetworkProcess` and, when present,
`WebKitGPUProcess` under the `webkit2gtk-4.1` directory next to the resolved
`libwebkit2gtk-4.1.so.0`) with `LC_ALL=C ldd -r` using the same environment as
the real launch. It detects a missing library (`=> not found` or a loader
`error while loading shared libraries`), a symbol-version mismatch
(`version ... not found`) and an unresolved/undefined symbol
(`undefined symbol: ...`). If WebKitGTK itself is missing or unloadable, the
user gets the pre-window WebKitGTK 4.1 message. If another library is missing,
a distinct message names that library and does not blame WebKit.
Symbol-version and undefined-symbol failures say that a system library is
incompatible or out of date and that the referring library needs the missing
symbol or symbol version; they do not blame the referrer as the cause, and they
never report WebKitGTK as missing or broken unless the missing or unloadable
library is `libwebkit2gtk`/`libjavascriptcoregtk` itself. When cheaply
determinable, the message names the likely provider instead of only the
referrer: for a loader `version X not found (required by A)` line the provider is
the library named before `version`, and for an undefined symbol the hook matches
the resolved non-referrer dependencies' soname prefixes against the symbol
prefix (for example `gst_app_*` to `libgstapp-1.0.so.0`), otherwise it says one
of the system libraries the referrer links against is older than expected. The
dialog shows at most five distinct problems plus `and N more` (with the log path
when available); the full list goes to stderr and to
`$XDG_STATE_HOME/com.modora.app/apprun-check.log` (or
`~/.local/state/com.modora.app/apprun-check.log`), and the dialog mentions that
path. Dialogs use `zenity`, falling back to `kdialog`, `notify-send`, and stderr,
then the hook aborts before exec, so a loader failure never lets the app die
silently before a window. It does not present 2.52.0 as a threshold.
`MODORA_WEBKIT_VERSION_OVERRIDE` (`missing` or `X.Y.Z`) remains the diagnostic
override used by tests.

### Version-mismatch notice

At startup, before any webview is created, `src-tauri/src/webkit_env.rs` compares
the installed host WebKitGTK 4.1 version (runtime
`webkit_get_major_version`/`minor`/`micro`) with Modora's explicit reference
version `REFERENCE_WEBKIT_VERSION` (currently **2.54.4** for this release). If
they differ in either direction (host newer or host older), Modora shows a
non-blocking informational notice stating both versions and which direction
differs. Equal versions show no notice. Each dialog helper is spawned
asynchronously with a short (200 ms) exit probe: a quick non-zero exit (for
example `zenity` failing on a minimal/headless session) falls through to
`kdialog`, then `notify-send`, plus stderr; a still-open dialog is treated as
shown and reaped on a background thread. Startup is never blocked even if no
dialog helper is available.

- **Reference version:** `REFERENCE_WEBKIT_VERSION` is a checked-in constant in
  `src-tauri/src/webkit_env.rs`. Update it explicitly for each release only after
  testing that release on a PC with the new WebKitGTK version, and update the
  docs mentioning the current value. Never derive it from the build/CI machine:
  CI builds on Ubuntu 22.04 with WebKitGTK 2.50.4, which would produce a
  misleading notice for users.
- **Frequency:** `WEBKIT_NOTICE_FREQUENCY` in the same file is a single switch:
  `EveryLaunch` (default) shows the notice on every launch while the versions
  differ; `OncePerVersionPair` shows it once per reference/host pair and stores
  the seen pair in `$XDG_STATE_HOME/com.modora.app/webkit-version-notice.last`
  (falling back to `~/.local/state/...`).
- **Diagnostic override:** `MODORA_WEBKIT_VERSION_OVERRIDE` (`missing` or an
  `X.Y.Z` version) simulates the detected host version in tests without changing
  the system; the notice itself always compares against the explicit reference.
- **Memory-format fact:** WebKitGTK 2.52.0 is the first stable release that reads
  and writes IndexedDB metadata format 2 (`Version 2 - Store database name as
  blob` in WebKit's `SQLiteIDBBackingStore.cpp`); 2.50.x only reads format 1.
  This is documented context for memory compatibility, not a threshold for the
  version-mismatch notice. The overlay-silhouette fix version is still pending:
  2.50.4 retained the previous overlay frame and 2.54.4 did not, with
  intermediate versions untested.
- **Tests:** Rust unit tests in `src-tauri/src/webkit_env.rs` cover equal, host
  newer, host older, missing message, both frequency modes, the zenity
  non-zero fallback and the bounded dialog probe.
  `scripts/test-webkit-apprun-check.sh` covers the pre-exec missing WebKit
  message, dialog fallbacks, non-WebKit missing library (distinct message),
  undefined-symbol and symbol-version failures on the main binary and on a host
  WebKit helper, an undefined symbol referenced by `libwebkit2gtk-4.1.so.0`
  (reports that library as needing the symbol and names the likely
  `libgstapp` provider instead of blaming WebKit), and 20 undefined symbols
  (bounded dialog with `and 15 more`, full list on stderr and in the log file).
  `scripts/appimage-host-webkit.test.mjs` covers AppDir
  host-stack/WebKit sanitization, A2DP plugin retention and clean AppRun wiring.
  `scripts/tauri-wrapper.test.mjs` covers `-bappimage`/`--bundles=appimage`,
  only-new AppImage processing/re-signing and stale AppImage skipping.
  `scripts/ci-container-backend.test.mjs` covers CI container backend selection
  (rootless podman, docker, bwrap fallback and the no-backend error).
  `pnpm test` runs the node unit suite plus all four script test files.

### Container build equivalent to release.yml

`scripts/build-appimage-ci-container.sh` builds the AppImage in an `ubuntu:22.04`
container equivalent to `.github/workflows/release.yml` without publishing,
signing or pushing anything. It prefers rootless podman, falls back to docker,
and then falls back to a rootless `bwrap` backend backed by the official Ubuntu
22.04 base rootfs; the script exits with an explicit error before creating
caches if no backend is usable (`--print-backend` prints the selected backend).
It uses the workflow's apt package list (plus base tools; `file` is included
because appimagetool needs it and the GitHub runner image provides it), Node 22,
pnpm 10.28.2 (from `packageManager`), Rust stable, runs
`tools/linux-a2dp/run-selftest.sh`, `pnpm install --frozen-lockfile` and
`pnpm tauri build --bundles appimage --no-sign` through the wrapper. Container
caches and output live under `.build-cache/target/alpha4-ci-container/`
(`target/`, `cargo-home/`, `rustup/`, `pnpm-store/`, `npm-cache/`, XDG dirs,
disk-backed `tmp/`); the AppImage is emitted under
`.build-cache/target/alpha4-ci-container/target/release/bundle/appimage/`.
`release.yml` is unchanged.

The rootless `bwrap` backend does not need a container engine or FUSE. It
downloads the latest `ubuntu-base-22.04*-base-amd64.tar.gz` listed in the
release `SHA256SUMS`, verifies the SHA256 and extracts it under
`.build-cache/ci-rootfs/ubuntu-22.04-amd64/` (with the tarball and checksum
file in `downloads/`). It runs the container with `unshare --user` mapping uid 0
to the current user plus the `/etc/subuid`/`/etc/subgid` subordinate ranges, so
apt and package post-install scripts can still chown to system users/gids, then
runs `bwrap` with the rootfs as `/`, the cache as `/cache`, host
`resolv.conf`/`hosts` read-only, and a disk-backed `/tmp` bound to the cache
(`TMPDIR`/`XDG_*` all stay under `.build-cache/`, never the host `/tmp`).
Inside the container script only, apt is configured with
`APT::Sandbox::User "root"` for the rootless user namespace, and
`APPIMAGE_EXTRACT_AND_RUN=1` lets linuxdeploy/appimagetool run without FUSE.
The source is a `git archive` export of `MODORA_CI_BUILD_REF` (default `HEAD`)
into `.build-cache/target/alpha4-ci-container/source`, so uncommitted changes
and regenerated `src-tauri/gen/schemas/*` are not built and the script can be
re-run from the same caches after new commits; plain
`scripts/build-appimage-ci-container.sh` rebuilds the current commit, or
`MODORA_CI_BUILD_REF=<commit> scripts/build-appimage-ci-container.sh` builds an
explicit commit. The podman/docker path keeps mounting the worktree directly.
