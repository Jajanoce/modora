# Linux bluez A2DP GStreamer compatibility tracer

Process-local workaround for **INC-AUDIO-BT-001** (specs S3/S8): the isolated
GStreamer `clocksync`/`pulsesink` clock-slaving failure on a PipeWire Bluetooth
A2DP route. It changes one property (`slave-method=none`) on `pulsesink`
creation and nothing else. It does not change global configuration, install
system services or perform playback.

## Default-on behavior in the app

The tracer ships **by default** inside the Linux app bundles (AppImage, deb,
rpm) and is wired into startup automatically; the user needs no manual steps.
It is still gated, so only the affected A2DP environment is changed:

1. **Environment gate**: `a2dpCompatEligible` from
   `src-tauri/src/platform_env.rs` is true. That flag is computed from the
   single start-up detection: CachyOS (`/etc/os-release` `ID`/`ID_LIKE`) **or**
   PipeWire (`$XDG_RUNTIME_DIR/pipewire-0` or `PIPEWIRE_REMOTE`).
   `MODORA_ENV_WORKAROUNDS=0|1` is the diagnostic A/B override for the flags;
   `0` disables the workaround.
2. **Selected output gate**: the effective sink is an explicit `PULSE_SINK`
   when set, otherwise `pactl get-default-sink`. It must report a Bluetooth
   A2DP sink name (`bluez_output.*`, or `bluez_sink.*.a2dp_sink`) and its
   active profile is verified as A2DP (for example PipeWire
   `api.bluez5.profile = "a2dp-sink"` or PulseAudio
   `device.profile.name = "a2dp_sink"`, with `pactl list cards` active profile
   as fallback). The default-sink probe output is trimmed before matching.
   USB/ALSA, HFP/headset profiles, an unset sink, a missing `pactl` or a
   command failure/timeout leave the environment untouched. Each probe keeps
   its own 1.2-second timeout capped by a shared 3.9-second startup budget
   (the three probe timeouts plus a 0.3-second margin for spawn/poll
   overhead), and stays bounded even if a killed command leaves a descendant
   holding stdout open, so an unresponsive audio server cannot stack
   timeouts before the first window.
3. **Plugin present**: the bundled `libgstmodoraa2dp.so` resource must be
   found next to the executable (cargo target layout), in
   `$APPDIR/usr/lib/<product>` (AppImage) or `/usr/lib/<product>` (deb/rpm).

When all gates pass, `src-tauri/src/linux_a2dp.rs` sets, before the Tauri
builder creates any WebKit process:

- `GST_PLUGIN_PATH_1_0=<plugin dir>[:<existing value>]` (existing
  `GST_PLUGIN_PATH_1_0`, or else `GST_PLUGIN_PATH`, is appended)
- `GST_TRACERS=<existing [;…]>;modoraa2dp` (existing tracers preserved, no
  duplicate entry)
- `MODORA_GST_A2DP_COMPAT=1`
- `MODORA_GST_A2DP_SINK=<effective verified Bluetooth A2DP sink>` (the
  detected default sink or the explicit `PULSE_SINK`, overriding any inherited
  value so tracer and app agree); `PULSE_SINK` itself is left untouched and
  never pinned.

Existing `GST_*` variables are preserved (the plugin directory is prepended and
the tracer is appended); an explicit `PULSE_SINK` is never modified. On every
other environment no environment variable is set; the process environment
stays byte-for-byte unchanged. Only the variables the planner reads
(`PULSE_SINK`, `GST_PLUGIN_PATH_1_0`, `GST_PLUGIN_PATH`, `GST_TRACERS`) are
decoded, so unrelated non-Unicode values cannot crash startup;
if one of those relevant variables has a non-Unicode value, the workaround is
skipped (`reason=non-unicode-environment`) and the environment stays untouched.
One info line (`[linux_a2dp] INFO a2dpCompat=...`) records the decision at
startup.

**Caveat:** detection and the environment are applied once at startup. If you
switch the system default output to Bluetooth A2DP in the middle of a session,
restart Modora for the tracer to activate. Switching away from Bluetooth during
a session also keeps the startup environment until the next restart.

**AppImage scanner repair (S11).** Before the A2DP environment is applied,
`src-tauri/src/gst_env.rs` runs at startup and repairs a broken AppImage
GStreamer plugin scanner pointer: when `APPDIR` is set and
`GST_PLUGIN_SCANNER_1_0` or `GST_PLUGIN_SCANNER` points to a non-existent file,
it points that variable at the bundled scanner that exists (for example
`$APPDIR/usr/lib/gstreamer-1.0/gst-plugin-scanner` in an Arch-built AppImage or
`$APPDIR/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner` in the Debian
layout). It only touches those two scanner variables, leaves an existing
scanner path untouched and does nothing outside an AppImage, so the
`GST_PLUGIN_PATH_1_0` and `GST_TRACERS` environment set here is preserved and
the tracer stays discoverable. Scanner and registry paths are handled as
`OsString`/`PathBuf` end-to-end, so a non-UTF-8 `APPDIR` or `XDG_CACHE_HOME` is
preserved byte-for-byte.

**AppImage registry cache and background warmup (S11).** In an AppImage
(`APPDIR` set) and when neither `GST_REGISTRY_1_0` nor `GST_REGISTRY` has a
user value, startup sets `GST_REGISTRY_1_0` to a stable app-specific cache:
`$XDG_CACHE_HOME/com.modora.app/gstreamer-1.0/registry.<arch>.bin` (falling
back to `$HOME/.cache` when `XDG_CACHE_HOME` is unset, empty or relative). The
cache directory is created before use. Other `GST_REGISTRY_*` flags do not
disable this (the AppImage hook itself sets
`GST_REGISTRY_REUSE_PLUGIN_SCANNER=no`). This keeps the bundled plugin set in
its own cache instead of the shared default registry that system GStreamer apps
rewrite, and a user `GST_REGISTRY*` file override is always preserved. After
the complete startup environment (scanner, A2DP, registry) is final,
`gst_env::start_registry_warmup` spawns a background thread of the UI process
that calls `gst_init_check` (linked through the `gstreamer-1.0` pkg-config
probe in `src-tauri/build.rs`) so the registry cache is written before the
first WebProcess audio pipeline needs it. The warmup runs on every Linux
launch, never blocks startup, and logs and ignores failures
(`[gst_env] INFO registryWarm=completed ...` or
`WARN registryWarm=failed ...`).

## Tracer-internal gates

The tracer itself remains inert unless **all** of these are true before the
GStreamer process starts (the app's startup code satisfies them only under the
gates above):

1. `GST_TRACERS` contains `modoraa2dp`.
2. `MODORA_GST_A2DP_COMPAT=1`. Any other value (including `0`, `true`, or
   unset) leaves the stock behavior.
3. `MODORA_GST_A2DP_SINK`, or else `PULSE_SINK` when the former is unset,
   matches one of these Bluetooth sink name patterns, case-insensitively
   after trimming:
   - `bluez_output.*` — PipeWire's bluez output naming, e.g.
     `bluez_output.00_11_22_33_44_55.1`
   - `bluez_sink.*.a2dp_sink` — PulseAudio's A2DP sink naming, e.g.
     `bluez_sink.00_11_22_33_44_55.a2dp_sink`

USB/ALSA, numeric indexes, `@DEFAULT_SINK@`, and non-A2DP `bluez_sink.*`
names do not match. `bluez_output.*` alone does not prove the active profile;
the app verifies the profile through `pactl` before enabling the tracer.

When those gates pass, the tracer registers one GStreamer `element-new` hook.
For each created element it checks the element factory name first and returns
unless the factory is exactly `pulsesink`. Only then is `slave-method` set to
`none` (enum value 2). `pipewiresink`, `clocksync` and every other element are
untouched.

Because `element-new` is dispatched after the element and factory exist but
before factory construction properties are applied, a property explicitly
passed by the application at construction time still wins. An application
setting applied after creation also wins. This is a compatibility default, not
an override of an application's explicit choice.

## Evidence this follows

- L4/L5 reproduced the Bluetooth-only dropout outside Core with a GStreamer
  `clocksync` + `pulsesink` pipeline.
- L6 narrowed the failure to the interaction with `clocksync`; the rate and
  block-size changes were inconclusive.
- L7 changed only the Pulse sink to `slave-method=none` and restored both BT
  monitor captures to 16 tone-positive windows; native `pipewiresink` also
  worked, while disabling the Pulse clock provider alone did not.

That isolates the failing interaction to GStreamer clock synchronization and
Pulse sink slaving on this A2DP route. This tracer applies the narrowest
process-local version of that setting. It does not assign upstream ownership
and is not offered as a root-cause fix.

## Files

- `gstmodoraa2dp.c` — the tracer plugin (`modoraa2dp` tracer in
  `libgstmodoraa2dp.so`).
- `pulsesink-getter.c` — static probe: creates a factory element in NULL state
  and prints its `slave-method` enum. If an explicit plugin file is supplied,
  it verifies that the factory came from that file.
- `run-selftest.sh` — builds both in a fresh temp directory outside the
  worktree, runs the 8-case gating matrix and removes its temp directory. CI
  and the release workflow run it after installing the GStreamer development
  packages.

## Build integration and packaging

`src-tauri/build.rs` compiles `gstmodoraa2dp.c` as part of the normal cargo
build using the `cc` crate and `pkg-config` probing `gstreamer-1.0` and
`gstreamer-audio-1.0` (development packages are required; the build fails with
a clear message if they are missing). The compiled library is written to
`src-tauri/resources/libgstmodoraa2dp.so` (gitignored generated artifact) and
is copied/bundled by Tauri as the resource `libgstmodoraa2dp.so` via
`bundle.resources` in `src-tauri/tauri.conf.json`.

Installed resource locations on Linux match Tauri's resource directory:

- cargo target / development: `<exe dir>/libgstmodoraa2dp.so`
- AppImage: `$APPDIR/usr/lib/Modora/libgstmodoraa2dp.so`
- deb/rpm: `/usr/lib/Modora/libgstmodoraa2dp.so`

`src-tauri/src/linux_a2dp.rs` resolves those paths from the executable
directory, `APPDIR` and `/usr/lib/<product>` without needing a Tauri app
handle. The release and CI workflows install `libgstreamer1.0-dev`,
`libgstreamer-plugins-base1.0-dev` and `gstreamer1.0-plugins-good` (Ubuntu
names) and run the self-test.

## Self-test

The self-test only constructs elements, reads properties and exits. There is no
`gst_element_set_state()` call, no PulseAudio/PipeWire connection, no playback
and no audible test. On hosts where `pulsesink` lives in an extracted
`gst-plugins-good` plugin directory, point the test at it:

```bash
PULSESINK_PLUGIN=/path/to/libgstpulseaudio.so ./run-selftest.sh
```

`PULSESINK_PLUGIN` accepts absolute paths and paths relative to the calling
shell's directory. When set, the test fails if a probe loads a different plugin.
If `pulsesink` is installed in the normal GStreamer plugin path, omit the
variable. The script builds into `mktemp -d`, checks the tracer diagnostics
for raw sink-name leaks, and cleans up after itself.

Observed on GStreamer 1.28.9 with the extracted
`gst-plugins-good` 1.28.9 pulse plugin:

```text
preflight: factory=pulsesink slave-method=skew(1)
INFO: stock pulsesink baseline (no tracer, opt-in BT env): skew(1)
PASS: control_gate_off                 skew(1)
PASS: target_opt_in_bt                 none(2)
PASS: target_opt_in_tracer_sink        none(2)
PASS: baseline_opt_in_usb              skew(1)
PASS: baseline_opt_in_no_pulse_sink    skew(1)
PASS: target_opt_in_pulse_naming       none(2)
PASS: baseline_hfp_not_matched         skew(1)
PASS: baseline_opt_in_not_exactly_1    skew(1)
RESULT: PASS (8 gating cases; no playback, no state change)
```

The RED run before the hook was implemented failed exactly at the target case
with `expected none(2), got skew(1)`; every baseline case already matched.
The stock `pulsesink` default on this version is `skew(1)`, so the target
assertion is not vacuous.

## Manual diagnostic wrapper

The same plugin can still be exercised manually outside the app for diagnosis;
this is not required for normal operation and does not modify global state:

```bash
cc -O2 -fPIC -shared -o /path/to/libgstmodoraa2dp.so gstmodoraa2dp.c \
  $(pkg-config --cflags --libs gstreamer-1.0 gstreamer-audio-1.0)

GST_PLUGIN_PATH_1_0=/path/to \
GST_TRACERS=modoraa2dp \
GST_DEBUG=modora-a2dp-compat:4 \
MODORA_GST_A2DP_COMPAT=1 \
MODORA_GST_A2DP_SINK=bluez_output.00_11_22_33_44_55.1 \
  ./target
```

`GST_DEBUG` is optional. Use the debug category `modora-a2dp-compat`, not the
tracer name `modoraa2dp`. Look for `active for a matching Bluetooth sink name`
and, when the hook changes a property, `set … slave-method`. Inactive messages
distinguish an unset opt-in from a rejected value; the tracer does not log the
raw sink name or opt-in value.

## Verified GStreamer API details

Verified against GStreamer 1.28.9 headers and runtime behavior:

- `gst_tracing_register_hook()` must be called on the tracer instance from the
  tracer's `init` function. Passing `GST_TRACER_CLASS(klass)` from `class_init`
  does not compile in 1.28.9 because the parameter is `GstTracer *`.
- The `element-new` hook signature is
  `(GstTracer *tracer, GstClockTime ts, GstElement *element)`. A throwaway
  probe received `GST_IS_ELEMENT(element) == 1`, the expected element name and
  `factory=pulsesink`, and a valid `GstClockTime`, which confirms the argument
  order at runtime.
- `element-new` is dispatched before `gst_element_factory_create_with_properties`
  applies its construction properties, and after `pulsesink` has its default
  `slave-method=skew(1)`.
- `GstAudioBaseSinkSlaveMethod` values on this version are `resample(0)`,
  `skew(1)`, `none(2)`, `custom(3)`; `gst_util_set_object_arg(...,
  "slave-method", "none")` yields `none(2)` and persists after the factory
  returns.
- Multiple `GST_TRACERS` entries are separated with `;` (for example
  `leaks;modoraa2dp`).

## Limitations

- This only covers the GStreamer `pulsesink` factory. WebKit's autodetected
  native `pipewiresink` path, GStreamer's system-wide plugin ranking and any
  non-GStreamer playback are deliberately unchanged.
- The workaround applies to every `pulsesink` created in that process,
  including a `pulsesink` explicitly pointed at another device.
- The startup decision is made once per process and requires an app restart
  after switching the default output to or from Bluetooth A2DP; mid-session
  route switches are not detected.
- The `pactl list cards` profile fallback matches the card name derived from
  the sink and does not separately re-check that the sink is present in
  `pactl list sinks`.
- The bluez name match is a static heuristic, combined with the runtime
  `pactl` profile check. `bluez_output.*` alone does not encode the profile;
  the app's profile verification gates automatic activation.
- No audible/transducer verification is performed here. Physical playback
  verification of Bluetooth and USB remains manual (T7).
- The hook is registered once at tracer initialization; changing
  `MODORA_GST_A2DP_COMPAT`, `GST_TRACERS`, `MODORA_GST_A2DP_SINK` or
  `PULSE_SINK` after `gst_init()` has no effect.
