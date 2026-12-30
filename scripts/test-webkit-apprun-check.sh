#!/usr/bin/env bash
# Tests the AppImage pre-exec host WebKitGTK check hook.
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
HOOK="$ROOT/src-tauri/appimage/apprun-hooks/00-modora-webkit-check.sh"
MODULE="$ROOT/src-tauri/appimage/webkit-requirement-message.txt"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/modora-apprun-check-test.XXXXXX")
trap 'rm -rf -- "$TMP"' EXIT
export XDG_STATE_HOME="$TMP/state"

fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}

[ -f "$HOOK" ] || fail "missing AppRun hook: $HOOK"
[ -f "$MODULE" ] || fail "missing warning body: $MODULE"
command -v cc >/dev/null 2>&1 || fail "cc is required to build fake libraries for hook tests"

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

# Helpers: compile small fake libraries for real `ldd -r` failure classes.
cat > "$TMP/empty.c" <<'C'
int modora_fake_symbol(void) { return 1; }
C
cat > "$TMP/main.c" <<'C'
int main(void) { return 0; }
C

# Undefined symbol in the main binary's dependency chain.
mkdir -p "$TMP/undef-lib" "$TMP/undef-app/usr/bin"
cat > "$TMP/undef.c" <<'C'
extern int gst_debug_log_id(void);
int call_missing(void) { return gst_debug_log_id(); }
C
cc -shared -fPIC -o "$TMP/undef-lib/libbadundefined.so.1" "$TMP/undef.c"
cc -o "$TMP/undef-app/usr/bin/modora" "$TMP/main.c" \
	-L"$TMP/undef-lib" -Wl,--no-as-needed -l:libbadundefined.so.1 \
	-Wl,--allow-shlib-undefined -Wl,-rpath,"$TMP/undef-lib"
: > "$TMP/zenity.log"
if this_dir="$TMP/undef-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE -u LD_LIBRARY_PATH \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "undefined symbol in main binary should fail the AppRun check"
fi
grep -q 'gst_debug_log_id' "$TMP/zenity.log" || fail "undefined-symbol dialog does not name the symbol"
grep -q 'gst_debug_log_id' "$TMP/stderr" || fail "undefined-symbol stderr does not name the symbol"
grep -qi 'unresolved symbol\|undefined symbol' "$TMP/zenity.log" || fail "dialog does not identify the symbol failure"
grep -qi 'libbadundefined\.so\.1' "$TMP/zenity.log" || fail "dialog does not name the library with the unresolved symbol"
if grep -qi 'WebKitGTK 4\.1' "$TMP/zenity.log"; then
	fail "undefined symbol must not be reported as missing WebKitGTK"
fi

# Undefined symbol referenced by WebKitGTK names the referrer as needing the
# symbol and points at the likely provider, not at WebKit as the cause.
mkdir -p "$TMP/wk-undef/wk" "$TMP/wk-undef/stub" "$TMP/wk-undef-app/usr/bin"
cat > "$TMP/wk-undef/appstub.c" <<'C'
int gst_app_other_symbol(void) { return 0; }
C
cc -shared -fPIC -Wl,-soname,libgstapp-1.0.so.0 \
	-o "$TMP/wk-undef/stub/libgstapp-1.0.so.0" "$TMP/wk-undef/appstub.c"
cat > "$TMP/wk-undef/webkit.c" <<'C'
extern int gst_app_sink_try_pull_sample(void);
int modora_webkit_use(void) { return gst_app_sink_try_pull_sample(); }
C
cc -shared -fPIC -Wl,-soname,libwebkit2gtk-4.1.so.0 \
	-o "$TMP/wk-undef/wk/libwebkit2gtk-4.1.so.0" "$TMP/wk-undef/webkit.c" \
	-L"$TMP/wk-undef/stub" -Wl,--no-as-needed -l:libgstapp-1.0.so.0 \
	-Wl,--allow-shlib-undefined
cc -o "$TMP/wk-undef-app/usr/bin/modora" "$TMP/main.c" \
	-L"$TMP/wk-undef/wk" -Wl,--no-as-needed -l:libwebkit2gtk-4.1.so.0 \
	-Wl,--allow-shlib-undefined -Wl,-rpath,"$TMP/wk-undef/wk"
: > "$TMP/zenity.log"
if this_dir="$TMP/wk-undef-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	LD_LIBRARY_PATH="$TMP/wk-undef/wk:$TMP/wk-undef/stub" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "undefined symbol referenced by WebKitGTK should fail the AppRun check"
fi
grep -q 'gst_app_sink_try_pull_sample' "$TMP/zenity.log" || fail "WebKit referrer dialog does not name the symbol"
grep -Eq 'libwebkit2gtk-4\.1\.so\.0 needs .*gst_app_sink_try_pull_sample' "$TMP/zenity.log" || \
	fail "dialog must say the WebKit referrer needs the symbol"
grep -q 'libgstapp-1\.0\.so\.0' "$TMP/zenity.log" || \
	fail "dialog does not name the likely provider library"
if grep -qi 'WebKitGTK 4\.1' "$TMP/zenity.log"; then
	fail "undefined symbol referenced by WebKitGTK must not blame WebKit as the cause"
fi
if grep -q 'libwebkit2gtk-4\.1\.so\.0 has an unresolved symbol' "$TMP/zenity.log"; then
	fail "dialog still claims the referrer library has the unresolved symbol"
fi

# Symbol-version mismatch (binary linked against FOO_2.0, runtime FOO_1.0).
mkdir -p "$TMP/ver-v2" "$TMP/ver-v1" "$TMP/ver-app/usr/bin"
cat > "$TMP/foo.c" <<'C'
int foo(void) { return 42; }
C
printf 'FOO_2.0 { global: foo; local: *; };\n' > "$TMP/v2.map"
printf 'FOO_1.0 { global: foo; local: *; };\n' > "$TMP/v1.map"
cc -shared -fPIC -Wl,--version-script="$TMP/v2.map" -Wl,-soname,libfoo.so.1 -o "$TMP/ver-v2/libfoo.so.1" "$TMP/foo.c"
ln -s libfoo.so.1 "$TMP/ver-v2/libfoo.so"
cc -shared -fPIC -Wl,--version-script="$TMP/v1.map" -Wl,-soname,libfoo.so.1 -o "$TMP/ver-v1/libfoo.so.1" "$TMP/foo.c"
cat > "$TMP/ver-main.c" <<'C'
extern int foo(void);
int main(void) { return foo(); }
C
cc -o "$TMP/ver-app/usr/bin/modora" "$TMP/ver-main.c" \
	-L"$TMP/ver-v2" -Wl,--no-as-needed -lfoo -Wl,-rpath,"$TMP/ver-v1"
: > "$TMP/zenity.log"
if this_dir="$TMP/ver-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE -u LD_LIBRARY_PATH \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "symbol-version mismatch should fail the AppRun check"
fi
grep -q 'FOO_2\.0' "$TMP/zenity.log" || fail "version-mismatch dialog does not name the missing version"
grep -q 'FOO_2\.0' "$TMP/stderr" || fail "version-mismatch stderr does not name the missing version"
grep -q 'libfoo\.so\.1' "$TMP/zenity.log" || fail "version-mismatch dialog does not name the library"
grep -qi 'version\|incompatible' "$TMP/zenity.log" || fail "dialog does not explain the version failure"
grep -Eq 'needs .*FOO_2\.0' "$TMP/zenity.log" || fail "version-mismatch dialog must say the referrer needs the version"
if grep -qi 'WebKitGTK 4\.1' "$TMP/zenity.log"; then
	fail "symbol-version mismatch must not be reported as missing WebKitGTK"
fi

# Many unresolved symbols: bound the dialog to at most five problems plus a
# count, while stderr and the log file keep the full list.
mkdir -p "$TMP/many-lib" "$TMP/many-app/usr/bin"
{
	for i in $(seq -w 0 19); do
		printf 'extern int modora_missing_symbol_%s(void);\n' "$i"
	done
	printf 'int modora_call_all(void) {\nint sum = 0;\n'
	for i in $(seq -w 0 19); do
		printf 'sum += modora_missing_symbol_%s();\n' "$i"
	done
	printf 'return sum; }\n'
} > "$TMP/many.c"
cc -shared -fPIC -Wl,-soname,libmany.so.1 -o "$TMP/many-lib/libmany.so.1" "$TMP/many.c"
cc -o "$TMP/many-app/usr/bin/modora" "$TMP/main.c" \
	-L"$TMP/many-lib" -Wl,--no-as-needed -l:libmany.so.1 \
	-Wl,--allow-shlib-undefined -Wl,-rpath,"$TMP/many-lib"
: > "$TMP/zenity.log"
if this_dir="$TMP/many-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE -u LD_LIBRARY_PATH \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "many undefined symbols should fail the AppRun check"
fi
dialog_symbols=$(grep -o 'modora_missing_symbol_[0-9][0-9]' "$TMP/zenity.log" | sort -u | wc -l)
[ "$dialog_symbols" -le 5 ] || fail "dialog lists $dialog_symbols symbols instead of at most 5"
grep -qi '15 more' "$TMP/zenity.log" || fail "dialog does not say there are 15 more problems"
stderr_symbols=$(grep -o 'modora_missing_symbol_[0-9][0-9]' "$TMP/stderr" | sort -u | wc -l)
[ "$stderr_symbols" -eq 20 ] || fail "stderr does not contain all 20 symbols (got $stderr_symbols)"
log_file="$TMP/state/com.modora.app/apprun-check.log"
[ -f "$log_file" ] || fail "full failure list was not written to $log_file"
log_symbols=$(grep -o 'modora_missing_symbol_[0-9][0-9]' "$log_file" | sort -u | wc -l)
[ "$log_symbols" -eq 20 ] || fail "log file does not contain all 20 symbols (got $log_symbols)"
grep -q "$log_file" "$TMP/zenity.log" || fail "dialog does not mention the log file path"

# Non-WebKit library missing must be reported distinctly and name the library, not WebKit.
mkdir -p "$TMP/gone-lib" "$TMP/gone-app/usr/bin"
cc -shared -fPIC -o "$TMP/gone-lib/libgone.so.1" "$TMP/empty.c"
cc -o "$TMP/gone-app/usr/bin/modora" "$TMP/main.c" \
	-L"$TMP/gone-lib" -Wl,--no-as-needed -l:libgone.so.1 -Wl,-rpath,"$TMP/gone-lib"
mv "$TMP/gone-lib/libgone.so.1" "$TMP/gone-lib/libgone.so.1.hidden"
: > "$TMP/zenity.log"
if this_dir="$TMP/gone-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE -u LD_LIBRARY_PATH \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "missing non-WebKit library should fail the AppRun check"
fi
grep -q 'libgone\.so\.1' "$TMP/zenity.log" || fail "missing dependency dialog does not name the missing library"
grep -q 'libgone\.so\.1' "$TMP/stderr" || fail "missing dependency stderr does not name the missing library"
if grep -qi 'webkit' "$TMP/zenity.log" || grep -qi 'webkit' "$TMP/stderr"; then
	fail "missing non-WebKit library must not blame WebKit"
fi

# The host WebKit helper processes are checked too (same environment as launch).
mkdir -p "$TMP/helper-wk/webkit2gtk-4.1" "$TMP/helper-app/usr/bin"
cp /bin/true "$TMP/helper-app/usr/bin/modora"
cc -shared -fPIC -o "$TMP/helper-wk/libwebkit2gtk-4.1.so.0" "$TMP/empty.c"
cc -o "$TMP/helper-wk/webkit2gtk-4.1/WebKitWebProcess" "$TMP/main.c" \
	-L"$TMP/undef-lib" -Wl,--no-as-needed -l:libbadundefined.so.1 \
	-Wl,--allow-shlib-undefined -Wl,-rpath,"$TMP/undef-lib"
cp /bin/true "$TMP/helper-wk/webkit2gtk-4.1/WebKitNetworkProcess"
: > "$TMP/zenity.log"
if this_dir="$TMP/helper-app" \
	ZENITY_LOG="$TMP/zenity.log" \
	LD_LIBRARY_PATH="$TMP/helper-wk" \
	PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "undefined symbol in host WebKit helper should fail the AppRun check"
fi
grep -q 'gst_debug_log_id' "$TMP/zenity.log" || fail "helper failure dialog does not name the symbol"
grep -q 'gst_debug_log_id' "$TMP/stderr" || fail "helper failure stderr does not name the symbol"
grep -q 'WebKitWebProcess' "$TMP/zenity.log" || fail "helper failure dialog does not name the helper"
if grep -qi 'WebKitGTK 4\.1.*missing' "$TMP/zenity.log"; then
	fail "helper symbol failure must not be reported as missing WebKitGTK"
fi

# Fedora-like layout: library in lib64 and helpers in a sibling libexec dir.
mkdir -p "$TMP/fedora/lib64" "$TMP/fedora/libexec/webkit2gtk-4.1" "$TMP/fedora-app/usr/bin"
cp /bin/true "$TMP/fedora-app/usr/bin/modora"
cc -shared -fPIC -o "$TMP/fedora/lib64/libwebkit2gtk-4.1.so.0" "$TMP/empty.c"
cp /bin/true "$TMP/fedora/libexec/webkit2gtk-4.1/WebKitWebProcess"
cp /bin/true "$TMP/fedora/libexec/webkit2gtk-4.1/WebKitNetworkProcess"
: > "$TMP/zenity.log"
if ! this_dir="$TMP/fedora-app" ZENITY_LOG="$TMP/zenity.log" \
	LD_LIBRARY_PATH="$TMP/fedora/lib64" PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "Fedora-like lib64/libexec WebKit layout should pass the AppRun check"
fi
[ ! -s "$TMP/zenity.log" ] || fail "Fedora-like layout should not show a warning dialog"
[ ! -s "$TMP/stderr" ] || fail "Fedora-like layout should not write to stderr"

# A found library with helpers nowhere passes with a stderr note and no dialog.
mkdir -p "$TMP/nohelper/lib" "$TMP/nohelper-app/usr/bin"
cp /bin/true "$TMP/nohelper-app/usr/bin/modora"
cc -shared -fPIC -o "$TMP/nohelper/lib/libwebkit2gtk-4.1.so.0" "$TMP/empty.c"
: > "$TMP/zenity.log"
if ! this_dir="$TMP/nohelper-app" ZENITY_LOG="$TMP/zenity.log" \
	LD_LIBRARY_PATH="$TMP/nohelper/lib" PATH="$TMP/bin:$PATH" \
	env -u MODORA_WEBKIT_VERSION_OVERRIDE \
	bash -c 'source "$1"' _ "$HOOK" >"$TMP/stdout" 2>"$TMP/stderr"; then
	fail "missing helpers should not abort the AppRun check when the library exists"
fi
[ ! -s "$TMP/zenity.log" ] || fail "missing helpers should not show a warning dialog"
grep -qi 'helper' "$TMP/stderr" || fail "missing helpers should leave a note on stderr"
if grep -qi 'WebKitGTK.*missing' "$TMP/stderr" "$TMP/zenity.log"; then
	fail "missing helpers must not be reported as missing WebKitGTK"
fi

printf 'PASS: AppRun WebKit check tests\n'
