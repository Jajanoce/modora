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
