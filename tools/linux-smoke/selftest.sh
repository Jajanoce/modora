#!/usr/bin/env bash
#
# Lightweight self-test for the Linux smoke-test tooling. Runs without the
# Modora app, Xvfb or a GUI; only Node syntax checks, pure summary/threshold
# logic, the WebKit inspector target parser and the mock LLM/TTS server.
#
# SPDX-License-Identifier: AGPL-3.0-or-later

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

for file in lib.mjs inspector.mjs mock-server.mjs smoke.mjs selftest.mjs; do
	if [[ -f "$SCRIPT_DIR/$file" ]]; then
		node --check "$SCRIPT_DIR/$file"
	fi
done

for file in run.sh selftest.sh; do
	[[ -f "$SCRIPT_DIR/$file" ]] && bash -n "$SCRIPT_DIR/$file"
done

exec node "$SCRIPT_DIR/selftest.mjs"
