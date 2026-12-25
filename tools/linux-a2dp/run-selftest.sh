#!/usr/bin/env bash
#
# Build the opt-in A2DP compatibility tracer and assert its factory-property
# gating without touching PulseAudio/PipeWire audio state.
#
# The probe only constructs elements in NULL state and reads the
# "slave-method" property. There is no playback, no state change and no
# connection to an audio server.
#
# SPDX-License-Identifier: AGPL-3.0-or-later

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/modora-a2dp-selftest.XXXXXX")

cleanup () {
  rm -rf -- "$SCRATCH"
}
trap cleanup EXIT

fail () {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

if ! pkg-config --exists gstreamer-1.0 gstreamer-audio-1.0; then
  fail "pkg-config cannot find gstreamer-1.0 and gstreamer-audio-1.0 development files"
fi

CC=${CC:-cc}
CFLAGS=(-O2 -g -std=gnu11 -Wall -Wextra -Werror -Wno-missing-field-initializers)

mapfile -t GST_CFLAGS < <(pkg-config --cflags gstreamer-1.0 gstreamer-audio-1.0 | xargs -n1 printf '%s\n')
mapfile -t GST_LIBS < <(pkg-config --libs gstreamer-1.0 gstreamer-audio-1.0 | xargs -n1 printf '%s\n')

mkdir -p "$SCRATCH/tracer"
printf 'build: tracer plugin -> %s\n' "$SCRATCH/tracer/libgstmodoraa2dp.so"
"$CC" "${CFLAGS[@]}" -fPIC -shared \
  -o "$SCRATCH/tracer/libgstmodoraa2dp.so" \
  "$SCRIPT_DIR/gstmodoraa2dp.c" "${GST_CFLAGS[@]}" "${GST_LIBS[@]}"

printf 'build: property probe -> %s\n' "$SCRATCH/pulsesink-getter"
"$CC" "${CFLAGS[@]}" \
  -o "$SCRATCH/pulsesink-getter" \
  "$SCRIPT_DIR/pulsesink-getter.c" "${GST_CFLAGS[@]}" "${GST_LIBS[@]}"

PLUGIN_PATH="$SCRATCH/tracer"
PROBE_ARGS=(pulsesink)
if [[ -n "${PULSESINK_PLUGIN:-}" ]]; then
  [[ -f "$PULSESINK_PLUGIN" ]] ||
    fail "PULSESINK_PLUGIN is set but not a file: $PULSESINK_PLUGIN"
  pulse_plugin=$(realpath -e -- "$PULSESINK_PLUGIN") ||
    fail "cannot resolve PULSESINK_PLUGIN: $PULSESINK_PLUGIN"
  mkdir -p "$SCRATCH/pulse-plugin"
  ln -s -- "$pulse_plugin" "$SCRATCH/pulse-plugin/libgstpulseaudio.so"
  PROBE_ARGS+=("$pulse_plugin")
  PLUGIN_PATH="$PLUGIN_PATH:$SCRATCH/pulse-plugin"
fi
if [[ -n "${GST_PLUGIN_PATH:-}" ]]; then
  PLUGIN_PATH="$PLUGIN_PATH:$GST_PLUGIN_PATH"
fi

export GST_PLUGIN_PATH="$PLUGIN_PATH"
export GST_REGISTRY_1_0="$SCRATCH/registry.bin"

# Preflight without tracer or opt-in. When a plugin was specified, the probe
# also verifies that the factory came from that file, not a fallback.
if ! env -u GST_TRACERS -u MODORA_GST_A2DP_COMPAT -u PULSE_SINK -u MODORA_GST_A2DP_SINK \
    "$SCRATCH/pulsesink-getter" "${PROBE_ARGS[@]}" \
    >"$SCRATCH/preflight.out" 2>"$SCRATCH/preflight.err"; then
  cat "$SCRATCH/preflight.err" >&2
  if [[ -n "${pulse_plugin:-}" ]]; then
    fail "pulsesink preflight failed for PULSESINK_PLUGIN=$pulse_plugin"
  fi
  fail "pulsesink preflight failed; set PULSESINK_PLUGIN=/path/to/libgstpulseaudio.so or install gst-plugins-good"
fi
printf 'preflight: %s\n' "$(cat "$SCRATCH/preflight.out")"

parse_value () {
  local out=$1
  local count
  count=$(grep -c '^factory=pulsesink slave-method=' "$out" || true)
  [[ "$count" == "1" ]] || return 1
  awk -F'[=()]' '/^factory=pulsesink slave-method=/ { printf "%s(%s)", $3, $4 }' "$out"
}

probe_value () {
  local name=$1
  local opt_in=$2
  local pulse_sink=$3
  local tracer=$4
  local tracer_sink=${5:-unset}
  local -a case_env=(
    "GST_PLUGIN_PATH=$PLUGIN_PATH"
    "GST_REGISTRY_1_0=$SCRATCH/registry.bin"
    "GST_DEBUG=modora-a2dp-compat:4"
    "GST_DEBUG_NO_COLOR=1"
  )
  local out="$SCRATCH/$name.out"
  local err="$SCRATCH/$name.err"

  [[ "$tracer" == "on" ]] && case_env+=("GST_TRACERS=modoraa2dp")
  [[ "$opt_in" == "unset" ]] || case_env+=("MODORA_GST_A2DP_COMPAT=$opt_in")
  [[ "$pulse_sink" == "unset" ]] || case_env+=("PULSE_SINK=$pulse_sink")
  [[ "$tracer_sink" == "unset" ]] || case_env+=("MODORA_GST_A2DP_SINK=$tracer_sink")

  if ! env -u GST_TRACERS -u MODORA_GST_A2DP_COMPAT -u PULSE_SINK -u MODORA_GST_A2DP_SINK -u GST_DEBUG_FILE \
      "${case_env[@]}" "$SCRATCH/pulsesink-getter" "${PROBE_ARGS[@]}" >"$out" 2>"$err"; then
    printf 'FAIL: %s probe exited nonzero\n' "$name" >&2
    cat "$err" >&2
    return 1
  fi

  if [[ "$pulse_sink" != "unset" ]] && grep -Fq -- "$pulse_sink" "$err"; then
    fail "$name logged the raw PULSE_SINK value"
  fi
  if [[ "$tracer_sink" != "unset" ]] && grep -Fq -- "$tracer_sink" "$err"; then
    fail "$name logged the raw MODORA_GST_A2DP_SINK value"
  fi

  local diagnostic
  case "$name" in
    control_gate_off) diagnostic='inactive (opt-in=unset,' ;;
    baseline_opt_in_not_exactly_1) diagnostic='inactive (opt-in=rejected,' ;;
    target_opt_in_bt) diagnostic='active for a matching Bluetooth sink name;' ;;
    target_opt_in_tracer_sink) diagnostic='active for a matching Bluetooth sink name;' ;;
    *) diagnostic='' ;;
  esac
  if [[ -n "$diagnostic" ]] && ! grep -Fq -- "$diagnostic" "$err"; then
    fail "$name did not log the expected tracer diagnostic: $diagnostic"
  fi

  parse_value "$out" || {
    printf 'FAIL: %s produced unexpected output\n' "$name" >&2
    cat "$out" >&2
    return 1
  }
}

assert_case () {
  local name=$1
  local expected=$2
  local actual
  shift 2
  actual=$(probe_value "$name" "$@") || return 1

  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL: %-32s expected %s, got %s\n' "$name" "$expected" "$actual" >&2
    return 1
  fi
  printf 'PASS: %-32s %s\n' "$name" "$actual"
}

# Synthetic names with the same shape as the observed PipeWire/PulseAudio
# bluez routes. No device MAC or user-specific sink is embedded here.
BT="bluez_output.00_11_22_33_44_55.1"
BT_PULSE="bluez_sink.00_11_22_33_44_55.a2dp_sink"
BT_HFP="bluez_sink.00_11_22_33_44_55.headset-head-unit"
USB="alsa_output.usb-Generic_USB_Audio-00.analog-stereo"

BASELINE=$(probe_value control_no_tracer 1 "$BT" off)
[[ "$BASELINE" != "none(2)" ]] ||
  fail "stock pulsesink already reports none(2); the target assertion would be vacuous"
printf 'INFO: stock pulsesink baseline (no tracer, opt-in BT env): %s\n' "$BASELINE"

assert_case control_gate_off "$BASELINE" unset "$BT" on
assert_case target_opt_in_bt "none(2)" 1 "$BT" on
assert_case target_opt_in_tracer_sink "none(2)" 1 unset on "$BT"
assert_case baseline_opt_in_usb "$BASELINE" 1 "$USB" on
assert_case baseline_opt_in_no_pulse_sink "$BASELINE" 1 unset on
assert_case target_opt_in_pulse_naming "none(2)" 1 "$BT_PULSE" on
assert_case baseline_hfp_not_matched "$BASELINE" 1 "$BT_HFP" on
assert_case baseline_opt_in_not_exactly_1 "$BASELINE" 0 "$BT" on

printf 'RESULT: PASS (8 gating cases; no playback, no state change)\n'
