#!/usr/bin/env bash
# Tests the AppImage pre-exec host WebKitGTK check hook.
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
HOOK="$ROOT/src-tauri/appimage/apprun-hooks/00-modora-webkit-check.sh"
MODULE="$ROOT/src-tauri/appimage/webkit-requirement-message.txt"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/modora-webkit-hook-test.XXXXXX")
trap 'rm -rf -- "$TMP"' EXIT

fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}

[ -f "$HOOK" ] || fail "missing AppRun hook: $HOOK"
[ -f "$MODULE" ] || fail "missing warning body: $MODULE"

mkdir -p "$TMP/bin"
cat > "$TMP/bin/zenity" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$ZENITY_LOG"
exit 0
SH
chmod +x "$TMP/bin/zenity"

run_hook() {
	local override=$1
	ZENITY_LOG="$TMP/zenity.log" \
		MODORA_WEBKIT_VERSION_OVERRIDE="$override" \
		PATH="$TMP/bin:$PATH" \
		bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"
}

# A present host WebKit passes silently and does not show a dialog.
: > "$TMP/zenity.log"
run_hook 2.54.4 || fail "2.54.4 should pass the AppRun presence check"
[ ! -s "$TMP/zenity.log" ] || fail "2.54.4 should not show a warning dialog"
[ ! -s "$TMP/stderr" ] || fail "2.54.4 should not write a warning to stderr"

# The pre-window message is shown before exec when WebKit is missing or fails to load.
: > "$TMP/zenity.log"
if run_hook missing; then
	fail "missing WebKit should fail the AppRun check"
fi
grep -qi 'WebKitGTK 4\.1' "$TMP/zenity.log" || fail "dialog does not name WebKitGTK 4.1"
grep -qi 'missing\|failed to load' "$TMP/zenity.log" || fail "dialog does not explain missing/failed WebKit"
grep -qi 'install\|update\|repair' "$TMP/zenity.log" || fail "dialog does not tell the user to install or repair WebKit"
if grep -q '2\.52\.0' "$TMP/zenity.log"; then
	fail "missing WebKit message must not present 2.52.0 as a threshold"
fi
grep -qi 'WebKitGTK 4\.1' "$TMP/stderr" || fail "stderr fallback does not include the message"

# A failing zenity falls through to kdialog, then notify-send, then stderr.
mkdir -p "$TMP/fallback-bin"
cat > "$TMP/fallback-bin/zenity" <<'SH'
#!/usr/bin/env bash
exit 1
SH
cat > "$TMP/fallback-bin/kdialog" <<'SH'
#!/usr/bin/env bash
exit 127
SH
cat > "$TMP/fallback-bin/notify-send" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$NOTIFY_LOG"
exit 0
SH
chmod +x "$TMP/fallback-bin/"*
: > "$TMP/notify.log"
if NOTIFY_LOG="$TMP/notify.log" \
	MODORA_WEBKIT_VERSION_OVERRIDE=missing \
	PATH="$TMP/fallback-bin:$PATH" \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "missing WebKit should still fail with fallback dialogs"
fi
grep -qi 'WebKitGTK 4\.1' "$TMP/notify.log" || fail "notify-send fallback did not receive the message"

# A present library that fails to load (ldd reports a missing dependency) also stops pre-window.
mkdir -p "$TMP/appdir/usr/bin" "$TMP/lddfail"
printf '#!/bin/sh\nexit 0\n' > "$TMP/appdir/usr/bin/modora"
chmod +x "$TMP/appdir/usr/bin/modora"
cat > "$TMP/lddfail/ldd" <<'SH'
#!/usr/bin/env bash
printf '\tlibwebkit2gtk-4.1.so.0 => not found\n'
exit 1
SH
chmod +x "$TMP/lddfail/ldd"
: > "$TMP/zenity.log"
if this_dir="$TMP/appdir" \
	ZENITY_LOG="$TMP/zenity.log" \
	PATH="$TMP/lddfail:$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "unloadable WebKit should fail the AppRun check"
fi
grep -qi 'missing\|failed to load' "$TMP/zenity.log" || fail "load failure did not show the pre-window message"

printf 'PASS: AppRun WebKit check tests\n'
