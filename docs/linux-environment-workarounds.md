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

Raw detection (`isCachyos`, `hyprland`, `pipewire`) is kept alongside the flags
for diagnostics, and one info line with the detection and resulting flags is
logged at startup.

Only the five detection variables are decoded (`HYPRLAND_INSTANCE_SIGNATURE`,
`XDG_CURRENT_DESKTOP`, `XDG_RUNTIME_DIR`, `PIPEWIRE_REMOTE`,
`MODORA_ENV_WORKAROUNDS`); unrelated non-Unicode environment values are ignored,
and a non-Unicode value of one of those variables is treated as unset.

## Flags

| Flag | Gate | Consumed by |
|---|---|---|
| `webkitCompositing` | CachyOS **or** Hyprland | WebKitGTK compositing workarounds: View Transitions guard (T1) and overlay clear / no `preserveDrawingBuffer` (T4) |
| `a2dpCompatEligible` | CachyOS **or** PipeWire | Bluetooth A2DP compatibility tracer, combined with the A2DP sink check in T3 |

Other Linux distributions (Arch, Fedora, Ubuntu, …) that are not on Hyprland or
PipeWire keep both flags off, so no workaround alters them. Plain application
bugs are fixed directly instead of being gated here.

## Override

`MODORA_ENV_WORKAROUNDS` is a diagnostic A/B switch for the workaround flags:

- `MODORA_ENV_WORKAROUNDS=0` forces all flags false.
- `MODORA_ENV_WORKAROUNDS=1` forces all flags true.
- Unset or any other value keeps the detected flags.

The raw detection values stay unchanged under the override.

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

### Overlay renderer (S2 / T4)

`src/lib/components/vrm/VrmScene.svelte` waits for `getPlatformWorkarounds()`
before mounting the overlay `<Canvas>`, because the renderer options are fixed
when the WebGL context is created. Only when `overlay` is true and
`webkitCompositing` is set, the renderer is created with
`preserveDrawingBuffer: false`, `premultipliedAlpha: true`, a transparent
`(0, 0, 0, 0)` clear color and `autoClear = true` (color, depth and stencil)
before the first frame, so WebKitGTK stops retaining the previous avatar
position as a ghost trail. Threlte's render task calls `renderer.render()` on
each frame, which with `autoClear` clears color, depth and stencil before
drawing; no separate frame-clear task is needed. The main stage, Developer
preview and non-flagged environments keep `preserveDrawingBuffer: true`.

Photo capture in `src/lib/components/vrm/Scene.svelte` still works without
`preserveDrawingBuffer`: it re-renders the scene and calls `ctx.drawImage` on
the GL canvas synchronously in the same task, before any await.

The pure option selector lives in `src/lib/components/vrm/renderer-options.ts`
with unit coverage in `renderer-options.test.ts`. The browser flow is covered
in `tests/browser/overlay-ghosting.spec.ts` using the override above to assert
the context attributes and transparent pixel clearing/capture.
