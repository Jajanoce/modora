#!/usr/bin/env bash
#
# Modora Linux/CachyOS regression smoke test (S9).
#
# Runs the REAL WebKitGTK app on an invisible Xvfb display with an isolated
# HOME/XDG profile and local mock LLM/TTS servers, then checks:
#   1. Settings open/back N round trips without crashing (S1)
#   2. Overlay composited output has no ghost trail (S2)
#   3. Bluetooth A2DP startup tracer + GStreamer self-test (S3)
#   4. Developer Tools preview FPS versus the main stage (S4)
#   5. Mic click without a main-thread hang (S5)
#   6. First message on a clean profile without a freeze (S6)
#
# SPDX-License-Identifier: AGPL-3.0-or-later

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd -- "$SCRIPT_DIR/../.." && pwd)

usage() {
	cat <<'EOF'
Usage: tools/linux-smoke/run.sh [options] [app-path]

Runs the Modora Linux regression smoke test against a built app. app-path can
be a binary (for example src-tauri/target/release/modora) or an extracted
AppImage AppRun. Use --build to build the current worktree first.

Options:
  --build                         Run `pnpm tauri build --no-bundle` first
  --app PATH                      Built app binary or AppImage AppRun
  --json PATH                     Write the machine-readable JSON summary here
  --roundtrips N                  Settings round trips (default 3)
  --mic-stall-ms N                Max main-thread stall after mic click (default 1000)
  --first-message-stall-ms N      Max main-thread stall during first reply (default 2000)
  --developer-fps-ratio F         Required Developer/main FPS ratio (default 0.8)
  --developer-fps-floor F         Required Developer median FPS floor (default 20)
  --fps-sample-ms N               FPS sampling window in ms (default 3000)
  --overlay-ghost-max-fraction F  Max residual old-avatar pixel fraction (default 0.05)
  --startup-timeout-ms N          App/inspector startup timeout (default 45000)
  --keep-state                    Keep the temporary profile/log directory
  --wayland                       Opt-in: run on an invisible headless sway (Wayland/GBM EGL path)
  --verbose                       Print captured command output on failures
  -h, --help                      Show this help

Environment equivalents: SMOKE_ROUNDTRIPS, SMOKE_MIC_STALL_MS,
SMOKE_FIRST_MESSAGE_STALL_MS, SMOKE_DEVELOPER_FPS_RATIO,
SMOKE_DEVELOPER_FPS_FLOOR, SMOKE_FPS_SAMPLE_MS, SMOKE_JSON,
SMOKE_OVERLAY_GHOST_MAX_FRACTION, SMOKE_STARTUP_TIMEOUT_MS,
SMOKE_WAYLAND=1 (opt-in invisible headless sway compositor; same as --wayland),
SMOKE_USE_REAL_DISPLAY=1 (opt-in real Hyprland/grim capture),
SMOKE_WAYLAND_RENDERER=gles2 (sway renderer, default gles2),
SMOKE_NO_HOST_AUDIO=1 (do not use the host PulseAudio/PipeWire socket),
SMOKE_ALLOW_NETWORK=1 (do not block external network), MODORA_ENV_WORKAROUNDS=0|1.

Exit status: 0 when no case FAILs (SKIP is allowed), 1 when any case FAILs,
2 when a required prerequisite or argument is missing.

The script never installs packages and never opens the app on the user's real
screens. It uses Xvfb by default, or an invisible headless sway compositor with
--wayland / SMOKE_WAYLAND=1; SMOKE_USE_REAL_DISPLAY=1 is the only opt-in to the
current real session.
EOF
}

die() {
	echo "[linux-smoke] ERROR: $*" >&2
	exit 2
}

warn() {
	echo "[linux-smoke] WARN: $*" >&2
}

have() {
	command -v "$1" >/dev/null 2>&1
}

is_number() {
	[[ "${1:-}" =~ ^[0-9]+([.][0-9]+)?$ ]]
}

APP=""
BUILD=0
JSON_PATH="${SMOKE_JSON:-}"
KEEP_STATE="${SMOKE_KEEP_STATE:-0}"
VERBOSE="${SMOKE_VERBOSE:-0}"
WAYLAND="${SMOKE_WAYLAND:-0}"

set_env_flag() {
	local name=$1
	local value=$2
	local flag=$3
	local kind=${4:-number}
	if [ "$kind" = "integer" ]; then
		[[ "$value" =~ ^[0-9]+$ ]] || die "$flag expects a non-negative integer, got: $value"
	else
		is_number "$value" || die "$flag expects a non-negative number, got: $value"
	fi
	export "$name=$value"
}

while [ $# -gt 0 ]; do
	case "$1" in
		-h|--help)
			usage
			exit 0
			;;
		--build)
			BUILD=1
			shift
			;;
		--app)
			[ $# -ge 2 ] || die "--app requires a path"
			APP=$2
			shift 2
			;;
		--app=*)
			APP=${1#*=}
			shift
			;;
		--json)
			[ $# -ge 2 ] || die "--json requires a path"
			JSON_PATH=$2
			shift 2
			;;
		--json=*)
			JSON_PATH=${1#*=}
			shift
			;;
		--roundtrips)
			[ $# -ge 2 ] || die "--roundtrips requires a number"
			set_env_flag SMOKE_ROUNDTRIPS "$2" --roundtrips integer
			shift 2
			;;
		--mic-stall-ms)
			[ $# -ge 2 ] || die "--mic-stall-ms requires a number"
			set_env_flag SMOKE_MIC_STALL_MS "$2" --mic-stall-ms
			shift 2
			;;
		--first-message-stall-ms)
			[ $# -ge 2 ] || die "--first-message-stall-ms requires a number"
			set_env_flag SMOKE_FIRST_MESSAGE_STALL_MS "$2" --first-message-stall-ms
			shift 2
			;;
		--developer-fps-ratio)
			[ $# -ge 2 ] || die "--developer-fps-ratio requires a number"
			set_env_flag SMOKE_DEVELOPER_FPS_RATIO "$2" --developer-fps-ratio
			shift 2
			;;
		--developer-fps-floor)
			[ $# -ge 2 ] || die "--developer-fps-floor requires a number"
			set_env_flag SMOKE_DEVELOPER_FPS_FLOOR "$2" --developer-fps-floor
			shift 2
			;;
		--fps-sample-ms)
			[ $# -ge 2 ] || die "--fps-sample-ms requires a number"
			set_env_flag SMOKE_FPS_SAMPLE_MS "$2" --fps-sample-ms
			shift 2
			;;
		--overlay-ghost-max-fraction)
			[ $# -ge 2 ] || die "--overlay-ghost-max-fraction requires a number"
			set_env_flag SMOKE_OVERLAY_GHOST_MAX_FRACTION "$2" --overlay-ghost-max-fraction
			shift 2
			;;
		--startup-timeout-ms)
			[ $# -ge 2 ] || die "--startup-timeout-ms requires a number"
			set_env_flag SMOKE_STARTUP_TIMEOUT_MS "$2" --startup-timeout-ms
			shift 2
			;;
		--keep-state)
			KEEP_STATE=1
			shift
			;;
		--wayland)
			WAYLAND=1
			shift
			;;
		--verbose)
			VERBOSE=1
			shift
			;;
		--)
			shift
			if [ $# -gt 1 ]; then
				die "unexpected arguments after --: $*"
			fi
			if [ $# -eq 1 ]; then
				[ -z "$APP" ] || die "app path provided twice"
				APP=$1
			fi
			shift
			;;
		-*)
			die "unknown option: $1 (use --help)"
			;;
		*)
			[ -z "$APP" ] || die "unexpected extra argument: $1"
			APP=$1
			shift
			;;
	esac
done

if [ "$BUILD" = 1 ] && [ -n "$APP" ]; then
	die "--build cannot be combined with an explicit app path"
fi

if [ "$WAYLAND" = "1" ] && [ "${SMOKE_USE_REAL_DISPLAY:-0}" = "1" ]; then
	die "--wayland / SMOKE_WAYLAND=1 cannot be combined with SMOKE_USE_REAL_DISPLAY=1"
fi
export SMOKE_WAYLAND="$WAYLAND"

# ---------------------------------------------------------------------------
# Prerequisite checks: report clearly, never install anything.
# ---------------------------------------------------------------------------
MISSING_REQUIRED=()
if ! have node; then
	MISSING_REQUIRED+=("node >= 22 with built-in WebSocket (install Node.js 22+)")
else
	if ! node -e 'if (typeof WebSocket !== "function" || Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' >/dev/null 2>&1; then
		MISSING_REQUIRED+=("Node.js >= 22 with global WebSocket (found $(node -v))")
	fi
fi
if [ "$WAYLAND" = "1" ]; then
	have sway || MISSING_REQUIRED+=("sway (headless Wayland compositor for --wayland; CachyOS/Arch: sudo pacman -S sway; Ubuntu: sudo apt-get install sway)")
	have grim || MISSING_REQUIRED+=("grim (Wayland screen capture for --wayland; CachyOS/Arch: sudo pacman -S grim; Ubuntu: sudo apt-get install grim)")
	if ! have magick && ! have convert; then
		MISSING_REQUIRED+=("ImageMagick (magick/convert to decode grim PNG captures for --wayland; CachyOS/Arch: sudo pacman -S imagemagick; Ubuntu: sudo apt-get install imagemagick)")
	fi
elif [ "${SMOKE_USE_REAL_DISPLAY:-0}" != "1" ] && ! have Xvfb; then
	MISSING_REQUIRED+=("Xvfb (CachyOS/Arch: sudo pacman -S xorg-server-xvfb; Ubuntu: sudo apt-get install xvfb)")
fi
if [ "$BUILD" = 1 ]; then
	for tool in pnpm cargo rustc pkg-config cc; do
		have "$tool" || MISSING_REQUIRED+=("$tool (needed for --build)")
	done
	if have pkg-config && ! pkg-config --exists gstreamer-1.0 gstreamer-audio-1.0 >/dev/null 2>&1; then
		MISSING_REQUIRED+=("GStreamer development packages for the A2DP tracer build (CachyOS: sudo pacman -S gstreamer gst-plugins-base pkgconf; Ubuntu: sudo apt-get install libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev)")
	fi
else
	if [ -z "$APP" ]; then
		APP="$ROOT/src-tauri/target/release/modora"
	fi
	if [ ! -x "$APP" ]; then
		MISSING_REQUIRED+=("app executable not found or not executable: $APP (build with --build or pass a binary / AppImage AppRun path)")
	fi
fi

if [ ${#MISSING_REQUIRED[@]} -gt 0 ]; then
	echo "[linux-smoke] missing required prerequisites:" >&2
	for item in "${MISSING_REQUIRED[@]}"; do
		echo "  - $item" >&2
	done
	echo "[linux-smoke] this script does not install packages; install the prerequisites above and retry." >&2
	exit 2
fi

echo "[linux-smoke] prerequisites:"
if have node; then
	echo "  node: $(node -v)"
fi
if [ "$WAYLAND" = "1" ]; then
	echo "  display: headless sway (SMOKE_WAYLAND=1, renderer ${SMOKE_WAYLAND_RENDERER:-gles2}), capture: $(have grim && echo grim || echo missing-grim)"
elif [ "${SMOKE_USE_REAL_DISPLAY:-0}" = "1" ]; then
	echo "  display: current session opt-in (SMOKE_USE_REAL_DISPLAY=1), capture: $(have grim && echo grim || echo missing-grim)"
else
	echo "  display: Xvfb ($(command -v Xvfb))"
fi
if [ "$WAYLAND" = "1" ]; then
	if have grim && (have magick || have convert); then
		echo "  capture: grim + ImageMagick"
	else
		echo "  capture: missing (case 2 will SKIP; install grim and imagemagick)"
	fi
elif have import; then
	echo "  capture: ImageMagick import"
elif have ffmpeg; then
	echo "  capture: ffmpeg x11grab"
elif [ "${SMOKE_USE_REAL_DISPLAY:-0}" = "1" ] && have grim; then
	echo "  capture: grim"
else
	echo "  capture: missing (case 2 will SKIP; install imagemagick or ffmpeg)"
fi
if have pactl; then
	echo "  pactl: $(command -v pactl) (default sink $(pactl get-default-sink 2>/dev/null || echo unavailable))"
else
	warn "pactl not found; Bluetooth A2DP case will SKIP with reason (install libpulse / pipewire-pulse tools)"
fi
if have coredumpctl; then
	echo "  coredumpctl: $(command -v coredumpctl)"
else
	warn "coredumpctl not found; crash evidence will rely on exit status and app logs"
fi
if have pkg-config && pkg-config --exists gstreamer-1.0 gstreamer-audio-1.0 >/dev/null 2>&1 && have cc; then
	echo "  A2DP self-test: pkg-config gstreamer-1.0/gstreamer-audio-1.0 + cc"
else
	warn "A2DP self-test prerequisites missing (need cc, pkg-config and GStreamer development packages); case 3 will FAIL"
fi
have xdotool && echo "  xdotool: $(command -v xdotool)" || true
if [ "$WAYLAND" = "1" ]; then
	have grim || warn "grim not found; overlay capture will SKIP in headless Wayland mode (install grim)"
	have magick || have convert || warn "ImageMagick convert not found; grim PNG decoding will fail and case 2 will SKIP"
elif [ "${SMOKE_USE_REAL_DISPLAY:-0}" = "1" ]; then
	have grim || warn "grim not found; overlay capture will SKIP in real-display mode (install grim)"
	have magick || have convert || warn "ImageMagick convert not found; grim PNG decoding will fail and case 2 will SKIP"
fi

if [ "$BUILD" = 1 ]; then
	echo "[linux-smoke] building app: pnpm tauri build --no-bundle"
	(
		cd "$ROOT"
		pnpm tauri build --no-bundle
	) || {
		echo "[linux-smoke] ERROR: pnpm tauri build --no-bundle failed" >&2
		exit 1
	}
	APP="$ROOT/src-tauri/target/release/modora"
	[ -x "$APP" ] || die "build finished but $APP is missing or not executable"
fi

APP=$(realpath -e -- "$APP") || die "cannot resolve app path"
[ -x "$APP" ] || die "app path is not executable: $APP"

if [ -z "$JSON_PATH" ]; then
	JSON_PATH="${TMPDIR:-/tmp}/modora-linux-smoke-$(date +%Y%m%d-%H%M%S).json"
fi
mkdir -p "$(dirname -- "$JSON_PATH")"
JSON_PATH=$(realpath -m -- "$JSON_PATH")
export SMOKE_JSON="$JSON_PATH"
export SMOKE_KEEP_STATE="$KEEP_STATE"
export SMOKE_VERBOSE="$VERBOSE"
export SMOKE_APP="$APP"

if [ "${SMOKE_USE_REAL_DISPLAY:-0}" = "1" ]; then
	echo "[linux-smoke] WARNING: running against the current real display because SMOKE_USE_REAL_DISPLAY=1" >&2
fi
if [ "$WAYLAND" = "1" ]; then
	echo "[linux-smoke] display: invisible headless sway (SMOKE_WAYLAND=1)" >&2
fi

echo "[linux-smoke] app: $APP"
echo "[linux-smoke] json: $JSON_PATH"

NODE_ARGS=(--app "$APP" --json "$JSON_PATH")
if [ "$KEEP_STATE" = "1" ]; then
	NODE_ARGS+=(--keep-state)
fi
exec node "$SCRIPT_DIR/smoke.mjs" "${NODE_ARGS[@]}"
