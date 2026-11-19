# Linux bluez A2DP GStreamer compatibility prototype

Scoped prototype for **INC-AUDIO-BT-001** task T2 (specs S4/S6/S7). It is an
optional, process-local workaround for the isolated GStreamer
`clocksync`/`pulsesink` clock-slaving failure on a PipeWire A2DP route. It is
not part of Utsuwa Core, does not change global configuration, does not install
anything and does not perform playback.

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

## Opt-in contract

The tracer is inert unless **all** of these are true before the process starts:

1. `GST_TRACERS=utsuwaa2dp` explicitly enables this tracer.
2. `UTSUWA_GST_A2DP_COMPAT=1` explicitly opts in. Any other value (including
   `0`, `true`, or unset) leaves the stock behavior.
3. `PULSE_SINK` matches one of these Bluetooth sink name patterns,
   case-insensitively after trimming:
   - `bluez_output.*` — PipeWire's bluez output naming, e.g.
     `bluez_output.00_11_22_33_44_55.1`
   - `bluez_sink.*.a2dp_sink` — PulseAudio's A2DP sink naming, e.g.
     `bluez_sink.00_11_22_33_44_55.a2dp_sink`

USB/ALSA, numeric indexes, `@DEFAULT_SINK@`, and non-A2DP `bluez_sink.*`
names do not match. `bluez_output.*` alone does not prove the active profile;
only opt in after confirming that the selected PipeWire output uses A2DP.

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

## Files

- `gstutsuwaa2dp.c` — the tracer plugin (`utsuwaa2dp` tracer in
  `libgstutsuwaa2dp.so`).
- `pulsesink-getter.c` — static probe: creates a factory element in NULL state
  and prints its `slave-method` enum. If an explicit plugin file is supplied,
  it verifies that the factory came from that file.
- `run-selftest.sh` — builds both in a fresh temp directory outside the
  worktree, runs the gating matrix and removes its temp directory.

## Build and self-test

The self-test only constructs elements, reads properties and exits. There is no
`gst_element_set_state()` call, no PulseAudio/PipeWire connection, no playback
and no audible test. On this host `pulsesink` lives in an extracted
`gst-plugins-good` plugin directory, so point the test at it:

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
PASS: baseline_opt_in_usb              skew(1)
PASS: baseline_opt_in_no_pulse_sink    skew(1)
PASS: target_opt_in_pulse_naming       none(2)
PASS: baseline_hfp_not_matched         skew(1)
PASS: baseline_opt_in_not_exactly_1    skew(1)
RESULT: PASS (7 gating cases; no playback, no state change)
```

The RED run before the hook was implemented failed exactly at the target case
with `expected none(2), got skew(1)`; every baseline case already matched.
The stock `pulsesink` default on this version is `skew(1)`, so the target
assertion is not vacuous.

To build a plugin for a wrapper without the self-test:

```bash
cc -O2 -fPIC -shared -o /path/to/libgstutsuwaa2dp.so gstutsuwaa2dp.c \
  $(pkg-config --cflags --libs gstreamer-1.0 gstreamer-audio-1.0)
```

Then launch the target process with, for example:

```bash
GST_PLUGIN_PATH=/path/to \
GST_TRACERS=utsuwaa2dp \
GST_DEBUG=utsuwa-a2dp-compat:4 \
UTSUWA_GST_A2DP_COMPAT=1 \
PULSE_SINK=bluez_output.00_11_22_33_44_55.1 \
  ./target
```

`GST_DEBUG` is optional. Use the debug category `utsuwa-a2dp-compat`, not the
tracer name `utsuwaa2dp`. Look for `active for a matching Bluetooth sink name`
and, when the hook changes a property, `set … slave-method`. Inactive messages
distinguish an unset opt-in from a rejected value; the tracer does not log the
raw sink name or opt-in value.

This is documentation of a process-local wrapper only. Integrating it into
Core startup, packaging or defaults is outside this task and remains a
parent/human decision (S6).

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

## Limitations

- This only covers the GStreamer `pulsesink` factory. WebKit's autodetected
  native `pipewiresink` path, GStreamer's system-wide plugin ranking and any
  non-GStreamer playback are deliberately unchanged.
- The opt-in applies to every `pulsesink` created in that process, including a
  pulsesink explicitly pointed at a different device. It is intended for a
  process whose audio output is the selected A2DP route, not as a general
  multi-device policy.
- It requires an explicit wrapper environment and a process restart. It does
  not modify Core, PipeWire, WirePlumber, PulseAudio or global GStreamer
  configuration.
- The bluez name match is a static heuristic. PipeWire's `bluez_output.*` name
  does not encode the profile; the user's explicit `PULSE_SINK` + opt-in is
  the assertion that this is the intended A2DP output.
- No audible/transducer verification is performed here. T3 remains responsible
  for physical playback verification of BT and USB and for documenting it.
- The hook is registered once at tracer initialization; changing
  `UTSUWA_GST_A2DP_COMPAT` or `PULSE_SINK` after `gst_init()` has no effect.
