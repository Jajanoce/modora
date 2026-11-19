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
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/utsuwa-a2dp-selftest.XXXXXX")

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
printf 'build: tracer plugin -> %s\n' "$SCRATCH/tracer/libgstutsuwaa2dp.so"
"$CC" "${CFLAGS[@]}" -fPIC -shared \
  -o "$SCRATCH/tracer/libgstutsuwaa2dp.so" \
  "$SCRIPT_DIR/gstutsuwaa2dp.c" "${GST_CFLAGS[@]}" "${GST_LIBS[@]}"

printf 'build: property probe -> %s\n' "$SCRATCH/pulsesink-getter"
"$CC" "${CFLAGS[@]}" \
  -o "$SCRATCH/pulsesink-getter" \
  "$SCRIPT_DIR/pulsesink-getter.c" "${GST_CFLAGS[@]}" "${GST_LIBS[@]}"

PLUGIN_PATH="$SCRATCH/tracer"
if [[ -n "${PULSESINK_PLUGIN:-}" ]]; then
  [[ -f "$PULSESINK_PLUGIN" ]] ||
    fail "PULSESINK_PLUGIN is set but not a file: $PULSESINK_PLUGIN"
  mkdir -p "$SCRATCH/pulse-plugin"
  ln -s -- "$PULSESINK_PLUGIN" "$SCRATCH/pulse-plugin/libgstpulseaudio.so"
  PLUGIN_PATH="$PLUGIN_PATH:$SCRATCH/pulse-plugin"
fi
if [[ -n "${GST_PLUGIN_PATH:-}" ]]; then
  PLUGIN_PATH="$PLUGIN_PATH:$GST_PLUGIN_PATH"
fi

export GST_PLUGIN_PATH="$PLUGIN_PATH"
export GST_REGISTRY_1_0="$SCRATCH/registry.bin"

# Preflight without tracer or opt-in. This also proves a pulsesink factory is
# reachable before the behavioural cases run.
if ! env -u GST_TRACERS -u UTSUWA_GST_A2DP_COMPAT -u PULSE_SINK \
    "$SCRATCH/pulsesink-getter" \
    >"$SCRATCH/preflight.out" 2>"$SCRATCH/preflight.err"; then
  cat "$SCRATCH/preflight.err" >&2
  fail "pulsesink factory unavailable; set PULSESINK_PLUGIN=/path/to/libgstpulseaudio.so or install gst-plugins-good"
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
  local -a case_env=(
    "GST_PLUGIN_PATH=$PLUGIN_PATH"
    "GST_REGISTRY_1_0=$SCRATCH/registry.bin"
  )
  local out="$SCRATCH/$name.out"
  local err="$SCRATCH/$name.err"

  [[ "$tracer" == "on" ]] && case_env+=("GST_TRACERS=utsuwaa2dp")
  [[ "$opt_in" == "unset" ]] || case_env+=("UTSUWA_GST_A2DP_COMPAT=$opt_in")
  [[ "$pulse_sink" == "unset" ]] || case_env+=("PULSE_SINK=$pulse_sink")

  if ! env -u GST_TRACERS -u UTSUWA_GST_A2DP_COMPAT -u PULSE_SINK \
      "${case_env[@]}" "$SCRATCH/pulsesink-getter" >"$out" 2>"$err"; then
    printf 'FAIL: %s probe exited nonzero\n' "$name" >&2
    cat "$err" >&2
    return 1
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
  local actual=$3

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

assert_case control_gate_off \
  "$BASELINE" "$(probe_value control_gate_off unset "$BT" on)"
assert_case target_opt_in_bt \
  "none(2)" "$(probe_value target_opt_in_bt 1 "$BT" on)"
assert_case baseline_opt_in_usb \
  "$BASELINE" "$(probe_value baseline_opt_in_usb 1 "$USB" on)"
assert_case baseline_opt_in_no_pulse_sink \
  "$BASELINE" "$(probe_value baseline_opt_in_no_pulse_sink 1 unset on)"
assert_case target_opt_in_pulse_naming \
  "none(2)" "$(probe_value target_opt_in_pulse_naming 1 "$BT_PULSE" on)"
assert_case baseline_hfp_not_matched \
  "$BASELINE" "$(probe_value baseline_hfp_not_matched 1 "$BT_HFP" on)"
assert_case baseline_opt_in_not_exactly_1 \
  "$BASELINE" "$(probe_value baseline_opt_in_not_exactly_1 0 "$BT" on)"

printf 'RESULT: PASS (7 gating cases; no playback, no state change)\n'
