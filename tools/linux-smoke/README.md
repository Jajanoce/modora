# Linux/CachyOS regression smoke test

`tools/linux-smoke/` is the reproducible smoke test requested in S9 for built
Modora Linux/CachyOS releases. It launches the **real WebKitGTK app** (the
compiled binary or an extracted AppImage `AppRun`), not Chromium or a browser
dev server, and verifies the six user-visible regressions fixed in this worktree
before publishing. By default it uses an invisible Xvfb display; `--wayland`
(`SMOKE_WAYLAND=1`) opts into an invisible headless sway compositor so the real
Wayland/GBM/EGL path (including NVIDIA) is exercised, and case 2 explicitly
checks that the overlay canvas has a live WebGL context instead of showing
the WebGL-unavailable fallback:

1. Settings opens and goes back N times on a clean profile without closing or
   crashing (S1).
2. The transparent overlay mounts with a real WebGL canvas/context (no
   WebGL-unavailable fallback) and its composited output does not leave a ghost
   trail when the avatar moves (S2/S10).
3. The Bluetooth A2DP startup decision and GStreamer tracer are correct, and
   the A2DP plugin self-test passes (S3).
4. Developer Tools preview FPS is comparable to the main stage (S4).
5. Clicking the main mic button without STT does not hang the main thread and
   shows the unsupported message (S5).
6. The first message on a clean profile with a mock LLM/TTS does not freeze
   the main thread (S6).

Every case reports `PASS`, `FAIL` or `SKIP` with a reason and measured numbers.
The script prints a human summary and writes a machine-readable JSON summary.
Any `FAIL` makes the process exit non-zero; `SKIP` does not.

## How it works

- **Invisible display.** By default the script starts its own `Xvfb` display
  (1280x800) and never opens a window on the user's real screens. It unsets
  `WAYLAND_DISPLAY`/`DBUS_SESSION_BUS_ADDRESS` for the app, forces X11
  (`GDK_BACKEND=x11`), and keeps the host desktop/Host-os-release detection
  variables intact so the S8 workaround gates behave like the host.
  `--wayland` / `SMOKE_WAYLAND=1` instead starts an invisible headless `sway`
  compositor (`WLR_BACKENDS=headless`, `WLR_RENDERER=gles2`, its own private
  runtime directory) and runs the app with `GDK_BACKEND=wayland` against that
  socket; this exercises the real GBM/EGL/WebGL path X11 Xvfb does not. The
  only opt-in to a real session is `SMOKE_USE_REAL_DISPLAY=1` (see below).
- **Isolated profile.** Every launch gets fresh temporary `HOME`,
  `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME` and
  `XDG_RUNTIME_DIR` directories under `$TMPDIR` (or `/tmp`). The user's real
  Modora profile, WebKit cache, IndexedDB and localStorage are never touched.
- **Real app, no Chromium.** Automation uses WebKitGTK's built-in remote
  inspector HTTP/WebSocket server (`WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`)
  exposed by the real release binary, plus DOM calls inside the real main and
  overlay WebViews. `tauri-driver` and `WebKitWebDriver` are **not installed**
  on this machine and are **not required**; if they are installed this script
  does not depend on them. WebKitGTK's remote inspector serves both the main
  `/app` and `/overlay` windows and lets the script evaluate JavaScript,
  inspect the DOM, measure `requestAnimationFrame` gaps/FPS and drive the same
  handlers a click drives. No debug-only app hook is needed.
- **Local mock LLM/TTS.** An in-process Node HTTP server provides an
  OpenAI-compatible streamed chat endpoint (canned multi-line reply with one
  JSON state fence) and a local TTS endpoint returning a valid silent 16-bit
  mono WAV. External network is blocked with a dead localhost proxy
  (`HTTP_PROXY`/`HTTPS_PROXY`, `NO_PROXY=127.0.0.1,localhost`) so the first-load
  embedding model download cannot reach the internet and no API keys are
  needed. `SMOKE_ALLOW_NETWORK=1` disables that block for diagnostics.
- **Audio stack.** When the host has a PulseAudio/PipeWire socket at
  `$XDG_RUNTIME_DIR/pulse/native`, the app receives
  `PULSE_SERVER=unix:<that socket>` so the GStreamer/WebKit audio path and the
  A2DP sink probes see the same default sink a real user has. The mock TTS WAV
  is silent, so nothing audible is played. Set `SMOKE_NO_HOST_AUDIO=1` to keep
  the app's audio stack fully isolated as well (useful in CI).
- **Crash evidence.** Case 1 checks process liveness after every round trip,
  scans the app log for crash markers and queries `coredumpctl --since` when
  `coredumpctl` is available.

### Design decisions and trade-offs

- **WebKitGTK remote inspector instead of tauri-driver.** On the target
  machine neither `tauri-driver` nor `WebKitWebDriver` is installed and no
  package installation is allowed. `WEBKIT_INSPECTOR_HTTP_SERVER` is a native
  WebKitGTK feature available in the release build; it gives access to the
  real WebProcess of both the main and overlay windows with Node's built-in
  WebSocket (Node 22+), with no extra dependencies or app-source test hooks.
- **Clean-profile onboarding first.** The script completes the real onboarding
  modal (the "Set up later" path for cases 1/4/5/2, or selecting the local mock
  LLM/TTS through the real provider dropdowns for case 6), because that is what
  a fresh user does before the first Settings visit or first message.
- **Overlay move by camera pan.** On Xvfb/headless sway there is no window
  manager interaction, so Tauri's `startDragging()` window drag is not
  available. The overlay case uses the overlay's own Camera → Horizontal pan
  control, which moves the avatar through the same canvas/renderer update path,
  and compares composited screen frames against a clean-background frame
  captured with the avatar off-screen. This isolates canvas/compositor ghost
  retention without depending on a WM. Before ghosting, the case asserts that
  the overlay `.scene-container canvas[data-engine]` exists with a live WebGL
  context and fails explicitly if `.vrm-scene-fallback` or the WebGL-unavailable
  text appears. Headless sway places the floating companion at 0,0 (400x600)
  and captures with `grim` + ImageMagick; `SMOKE_USE_REAL_DISPLAY=1` on
  Hyprland also uses `grim` (+ ImageMagick), but that opt-in path was not
  exercised in the validation environment.
- **Page-wide rAF measurement.** FPS and stalls are measured with
  `requestAnimationFrame` in the real WebKitGTK page, which captures main-thread
  jank as well as renderer slowdown. It is not a GPU frame-time profiler, but
  it directly matches the user-visible freezes (S5/S6) and the relative
  Developer preview slowdown (S4).

## Prerequisites

The script checks prerequisites and prints found/missing items; it **never
installs packages**. Missing required prerequisites exit with status 2.

| Prerequisite | CachyOS / Arch | Ubuntu / Debian | Used by |
|---|---|---|---|
| Node.js >= 22 (built-in WebSocket) | `sudo pacman -S nodejs` | distro/NodeSource Node 22+ | driver, mock server |
| Xvfb | `sudo pacman -S xorg-server-xvfb` | `sudo apt-get install xvfb` | invisible display (default) |
| `sway` (for `--wayland`) | `sudo pacman -S sway` | `sudo apt-get install sway` | invisible headless Wayland compositor |
| `grim` + ImageMagick (for `--wayland`) | `sudo pacman -S grim imagemagick` | `sudo apt-get install grim imagemagick` | overlay capture on headless Wayland |
| ImageMagick (`import`) **or** FFmpeg | `sudo pacman -S imagemagick` / `ffmpeg` | `sudo apt-get install imagemagick` / `ffmpeg` | case 2 screen capture (otherwise SKIP) |
| `pactl` (libpulse / pipewire-pulse) | `sudo pacman -S libpulse` (usually present) | `sudo apt-get install pulseaudio-utils` | case 3 default-sink detection (otherwise SKIP) |
| `cc`, `pkg-config`, GStreamer dev | `sudo pacman -S gcc pkgconf gstreamer gst-plugins-base gst-plugins-good` | `sudo apt-get install build-essential pkg-config libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev gstreamer1.0-plugins-good` | `tools/linux-a2dp/run-selftest.sh` (case 3) |
| `coredumpctl` (optional) | `systemd` (present) | `systemd` | case 1 crash evidence |
| `xdotool` (optional) | `sudo pacman -S xdotool` | `sudo apt-get install xdotool` | only printed as available; not required |
| `grim` + ImageMagick (optional) | `sudo pacman -S grim imagemagick` | install matching packages | only for `SMOKE_USE_REAL_DISPLAY=1` |

`--wayland` does not require Xvfb; it requires `sway`, `grim` and ImageMagick
instead. For `--build` the script also requires `pnpm`, `cargo`, `rustc` and
the GStreamer development packages (the Rust build compiles the A2DP tracer
plugin in `src-tauri/build.rs`).

The A2DP self-test is always run. If its prerequisites are missing, the script
reports the missing packages and case 3 records the self-test failure.

`tools/linux-a2dp/run-selftest.sh` may need
`PULSESINK_PLUGIN=/path/to/libgstpulseaudio.so` on hosts where `pulsesink` is
not in the default GStreamer plugin path; export it in the environment before
running the smoke test if needed.

## Usage

```bash
# Build the current worktree first (requires pnpm/Rust), then run all cases:
tools/linux-smoke/run.sh --build

# Run against an existing release binary:
tools/linux-smoke/run.sh src-tauri/target/release/modora

# Or against an extracted AppImage (path to AppRun):
tools/linux-smoke/run.sh /path/to/squashfs-root/AppRun

# Opt-in: run on an invisible headless sway compositor (real Wayland/GBM/EGL)
tools/linux-smoke/run.sh --wayland /path/to/squashfs-root/AppRun
# equivalent: SMOKE_WAYLAND=1 tools/linux-smoke/run.sh ...

# Via the package.json alias:
pnpm smoke:linux -- src-tauri/target/release/modora
pnpm smoke:linux -- --build

# Write the JSON summary to a chosen path:
tools/linux-smoke/run.sh --json /tmp/modora-smoke.json src-tauri/target/release/modora

# Keep temporary profile/log directories for debugging:
tools/linux-smoke/run.sh --keep-state src-tauri/target/release/modora
```

Exit status: `0` when no case fails (all `PASS` and/or `SKIP`), `1` when any
case is `FAIL`, `2` when arguments or required prerequisites are missing.
`--help` prints all flags.

### Thresholds and flags

Flags override the environment variables, which override the defaults:

| Flag | Environment variable | Default | Meaning |
|---|---|---|---|
| `--roundtrips N` | `SMOKE_ROUNDTRIPS` | `3` | Settings open/back round trips in case 1 |
| `--mic-stall-ms N` | `SMOKE_MIC_STALL_MS` | `1000` | Max rAF gap in the 3 s after clicking the mic (case 5) |
| `--first-message-stall-ms N` | `SMOKE_FIRST_MESSAGE_STALL_MS` | `2000` | Max rAF gap during the first reply/TTS turn (case 6) |
| `--developer-fps-ratio F` | `SMOKE_DEVELOPER_FPS_RATIO` | `0.8` | Developer median FPS must be >= F × main stage median FPS |
| `--developer-fps-floor F` | `SMOKE_DEVELOPER_FPS_FLOOR` | `20` | Developer median FPS absolute floor |
| `--fps-sample-ms N` | `SMOKE_FPS_SAMPLE_MS` | `3000` | FPS sampling window per scene |
| `--overlay-ghost-max-fraction F` | `SMOKE_OVERLAY_GHOST_MAX_FRACTION` | `0.05` | Max fraction of old avatar pixels still showing after the move |
| `--startup-timeout-ms N` | `SMOKE_STARTUP_TIMEOUT_MS` | `45000` | App/inspector startup timeout |
| `--verbose` | `SMOKE_VERBOSE=1` | unset | On failures, print captured command output (A2DP self-test) and app logs to stderr |
| — | `MODORA_ENV_WORKAROUNDS=0\|1` | unset | Diagnostic A/B override passed through to the app |
| — | `SMOKE_NO_HOST_AUDIO=1` | unset | Do not connect the app to the host PulseAudio/PipeWire socket |
| — | `SMOKE_ALLOW_NETWORK=1` | unset | Do not block external network with the dead proxy |
| `--wayland` | `SMOKE_WAYLAND=1` | unset | Opt-in: invisible headless sway compositor (Wayland/GBM EGL path) instead of Xvfb |
| — | `SMOKE_WAYLAND_RENDERER` | `gles2` | Renderer passed to headless sway (`gles2`, etc.) |
| — | `SMOKE_USE_REAL_DISPLAY=1` | unset | Opt-in: run on the current session and capture with `grim` instead of Xvfb |

Invalid threshold values in the environment fall back to the default with a
warning; invalid CLI values exit with status 2. Do not lower thresholds to make
a release pass: a failure is a finding.

### JSON and human output

The JSON summary (`schemaVersion: 1`, `tool: "modora-linux-smoke"`) includes
`app`, `status`, `exitCode`, `durationMs`, `environment` (host OS, display,
platform/A2DP logs, default sink, audio/network isolation), `thresholds`,
`counts`, `artifacts` and `cases`. Each case has `id`, `title`, `status`,
`summary`, optional `reason` and `metrics` with measured numbers; case 6 also
records mock LLM/TTS request counts and notable rAF gaps. The app logs are
written next to the JSON as `<json-base>-app-a.log` and `<json-base>-app-b.log`.
Temporary profile state is removed unless `--keep-state` is used.

## What each case proves (and does not prove)

1. **Settings open/back — `PASS`/`FAIL`.** Clean isolated profile, onboarding
   completed through the real modal with "Set up later", then `Controls →
   Settings → Back` N times on the WebGL main page. Checks the main process
   stays alive after every trip, `coredumpctl --since` reports no
   modora/WebKit coredump, and the app log has no crash markers. Proves the
   known WebKitGTK View Transitions crash trigger (S1) is gone on the host
   gate and Settings survives repeated navigation. Does not prove every WebKit
   or GPU-driver crash class (for example unrelated EGL crashes), long
   sessions, or navigation paths other than app ↔ Settings.
2. **Overlay WebGL + ghosting — `PASS`/`FAIL`/`SKIP`.** Opens the real overlay
   window, verifies its VRM canvas has a live WebGL context and no
   WebGL-unavailable fallback (fails explicitly if the fallback is shown), then
   captures the composited output on Xvfb (`import` or `ffmpeg x11grab`) or on
   headless sway / an opted-in Hyprland session (`grim`), captures a clean
   background frame with the avatar panned off-screen, brings it back, moves it
   away again and counts old avatar pixels that failed to return to background.
   SKIPs with a reason when no capture tool is available. Proves the overlay
   creates a working WebGL context and clears old avatar pixels in the
   composited overlay frame on the tested display path. Under `--wayland` the
   real Wayland/GBM/EGL path is exercised; it does not prove Hyprland-specific
   compositor surface retention unless run on real Hyprland with
   `SMOKE_USE_REAL_DISPLAY=1`, nor OS-level pointer dragging (the test uses the
   overlay Camera pan control), nor other backdrop/window-manager combinations.
3. **Bluetooth A2DP — `PASS`/`FAIL`/`SKIP`.** Always runs
   `tools/linux-a2dp/run-selftest.sh` (the 8-case GStreamer gating matrix
   without playback). If the default sink is not a Bluetooth A2DP output the
   hardware check SKIPs with the observed sink and the self-test result. If it
   is a Bluetooth A2DP sink, requires the app's `[linux_a2dp] INFO
   a2dpCompat=enabled` decision, the tracer's "active for a matching Bluetooth
   sink name" line, and the `GST_DEBUG=modora-a2dp-compat:4` line showing
   `pulsesink` `slave-method` set to `2` (`none`). Proves the startup decision,
   bundled plugin and tracer hook for the host sink. Does not exercise audible
   Bluetooth playback or physical transducers, and on a non-Bluetooth host the
   hardware half is only a SKIP (the plugin self-test still runs).
4. **Developer Tools FPS — `PASS`/`FAIL`.** Samples `requestAnimationFrame`
   intervals for `fpsSampleMs` on the main VRM stage and on Settings →
   Developer after the preview VRM expressions have loaded, computes median
   FPS for both, and fails if Developer median FPS < `ratio × main` or <
   `floor`. Proves the relative preview slowdown (S4) is gone in the real
   WebKitGTK build at that moment. Does not measure GPU frame time directly,
   does not cover every avatar/animation or heavy scene, and is sensitive to
   overall host load (the relative ratio is the primary guard; the floor
   catches both scenes being unusably slow).
5. **Microphone without hang — `PASS`/`FAIL`.** With STT not configured (the
   clean-profile state), records rAF gaps around clicking the real main
   "Voice input" button, measures the longest gap overlapping the first 3 s,
   and requires the exact desktop unsupported message toast. Fails if the gap
   exceeds `micStallMs` or the toast is missing. Proves the S5 synchronous
   AudioContext/GStreamer hang on the unsupported path is gone. Does not test
   a configured STT provider or real microphone capture (by design, STT is
   unconfigured), nor audio drivers beyond the host's configured server.
6. **First message without freeze — `PASS`/`FAIL`.** Fresh clean profile
   configured through the real onboarding UI with the mock OpenAI-compatible
   LLM and Local TTS endpoints, sends the first message on the first load,
   waits for the streamed canned reply and mock TTS requests, and measures the
   longest rAF gap during the turn through the first TTS decode/settle. Fails
   if the gap exceeds `firstMessageStallMs`, the reply does not complete, mock
   LLM/TTS were not called, or an error toast appears. Proves the first-load
   first-message path with a local streamed reply and real WebKitGTK audio
   pipeline has no main-thread freeze over the threshold. Does not prove
   network/provider latency, real remote TTS audio, audible correctness, or
   that no intermittent first-load freeze can ever occur under other load;
   embeddings/network are intentionally blocked/silent.

## Companion turn-boundary navigation proof

`companion-navigation.mjs` is a test-only external harness for the companion
turn-boundary authorization retirement on real WebKitGTK page loads. It
launches the built binary (real Tauri/Wry/WebKitGTK and production
`companion-turn` plugin wiring) with an isolated HOME/XDG profile on an owned
invisible Xvfb display (`--display` is not supported, so it can never target a
user display); it adds no IPC, ACL entry, test mode or test-only code to the
shipping binary and never launches a mod or external provider.

For `main` and `overlay`, through the existing normal `companion-turn` command
only, it checks that a fresh document can handshake and complete Start/End of a
turn, and that a real reload and a confirmed same-origin navigation both retire
the previous document: the previous credential is rejected with
`E_UNAUTHORIZED` immediately after the new document is ready and before any new
registration, then the new document handshakes and completes Start/End with a
distinct credential. Each window uses a unique ordinary shell fixture route
(`/app/settings/display` for main, `/app/settings/data` for overlay) without
the chat turn signal's automatic handshake; target selection matches the exact
route and asserts the Tauri window label. Credentials, proofs and tokens stay in
memory and are never printed, and host errors are reduced to allowlisted codes.
Malformed `--windows` selections are rejected with exit 2 before display/app
launch; all waits are finite and runtime failures exit 1.

```bash
# From the repo root, after building the candidate binary in an isolated export:
node tools/linux-smoke/companion-navigation.mjs --app /path/to/modora
node tools/linux-smoke/companion-navigation.mjs --app /path/to/modora --windows main --keep-state
# Rejected before any GUI launch (exit 2, empty stdout):
node tools/linux-smoke/companion-navigation.mjs --app /path/to/modora --windows ,
node tools/linux-smoke/companion-navigation.mjs --app /path/to/modora --windows main,main
```

Scope/limits: this proves committed normal reload and same-origin navigation in
real WebKitGTK, not BFCache/back-forward restore or exact per-document
cryptographic identity. The overlay proof uses its own ordinary shell fixture
and existing permission; it requires no permission or IPC expansion. A one-off
isolated negative control that suppresses delivery of the `on_page_load`
retirement event fails the same test at the old-credential rejection probe;
that diagnostic patch is not versioned.

## CI and release usage

Run the smoke test after building the release artifact and before publishing:

```yaml
- name: Linux smoke test
  run: |
    tools/linux-smoke/run.sh --build --json artifacts/linux-smoke.json
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: linux-smoke
    path: |
      artifacts/linux-smoke.json
      artifacts/linux-smoke-app-*.log
```

- Use `--build` on a build runner or pass the already-built binary/AppImage
  `AppRun` path. The JSON file and sibling app logs are suitable CI artifacts.
- Exit code 1 fails the job; SKIPs are explicit in JSON (`counts.skip`, each
  case's `reason`) and do not fail the job. A release gate can additionally
  require `counts.skip == 0` for cases that must have hardware/capture on that
  runner, or accept the documented SKIPs for Bluetooth hardware and missing
  capture tools.
- On a headless Linux runner ensure `xvfb`, Node 22+, ImageMagick/ffmpeg,
  `pactl`, and GStreamer dev/plugin packages are installed (see the table
  above); for optional `--wayland` runs also install `sway`, `grim` and
  ImageMagick. The script only detects and reports missing tools, it never
  installs them.
- On a real Hyprland test machine, `SMOKE_USE_REAL_DISPLAY=1` uses `grim` for
  case 2. The default remains the invisible Xvfb display so automated runs do
  not touch user screens.
- The lightweight logic self-test runs in seconds without the app:

```bash
tools/linux-smoke/selftest.sh
```

It validates the threshold/summary logic, inspector target parser and mock
LLM/TTS server. Neither `run.sh` nor `selftest.sh` modifies the repository or
installs packages.

## Files

- `run.sh` — entry point: prerequisite check, optional `--build`, flags, then
  runs `smoke.mjs`.
- `smoke.mjs` — Xvfb/app/inspector/mock orchestration and the six cases.
- `lib.mjs` — pure thresholds, metrics, evaluations and summary formatting.
- `inspector.mjs` — WebKitGTK remote inspector HTTP target listing and
  WebSocket Target/Runtime.evaluate client.
- `mock-server.mjs` — local OpenAI-compatible mock LLM and silent-WAV TTS
  server.
- `selftest.sh` / `selftest.mjs` — lightweight non-GUI self-test of the above.
- `companion-navigation.mjs` — real WebKitGTK main/overlay reload and
  navigation retirement proof for the companion turn-boundary authorization.
