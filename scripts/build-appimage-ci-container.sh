#!/usr/bin/env bash
# Build the Modora AppImage inside an ubuntu-22.04 container equivalent to
# .github/workflows/release.yml, without publishing anything.
#
# - Prefers rootless podman, then docker.
# - Uses the same apt packages, Node 22 major, pnpm 10.28.2 (packageManager),
#   Rust stable and the `pnpm tauri build` wrapper path as the release workflow.
# - Keeps all container caches and build output under
#   <workspace>/.build-cache/target/alpha4-ci-container/ by default.
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
IMAGE="${MODORA_CI_IMAGE:-ubuntu:22.04}"
PNPM_VERSION="10.28.2"

usage() {
	cat <<'EOF'
Usage: scripts/build-appimage-ci-container.sh [--help]

Builds the AppImage in an ubuntu-22.04 container matching
.github/workflows/release.yml, without signing, releasing or pushing.
Requires rootless podman or docker. Outputs stay under
.build-cache/target/alpha4-ci-container/target/release/bundle/appimage/.
EOF
}

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
	usage
	exit 0
fi
if [ "$#" -gt 0 ]; then
	echo "error: unexpected argument: $1 (try --help)" >&2
	exit 2
fi

detect_engine() {
	if command -v podman >/dev/null 2>&1 && podman info >/dev/null 2>&1; then
		if [ "$(podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null || true)" = "true" ]; then
			printf '%s\n' podman
			return 0
		fi
	fi
	if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
		printf '%s\n' docker
		return 0
	fi
	if command -v podman >/dev/null 2>&1 && podman info >/dev/null 2>&1; then
		printf '%s\n' podman
		return 0
	fi
	return 1
}

if ! ENGINE=$(detect_engine); then
	echo "error: no usable rootless podman or docker engine found; cannot build the ubuntu-22.04 AppImage in a container" >&2
	exit 1
fi
echo "[ci-container] engine=${ENGINE} image=${IMAGE}"

PARENT_ROOT=$(cd -- "$REPO_ROOT/.." && pwd -P)
if [ "$(basename "$PARENT_ROOT")" = "tasks" ]; then
	WORKSPACE_ROOT=$(cd -- "$PARENT_ROOT/.." && pwd -P)
else
	WORKSPACE_ROOT="$REPO_ROOT"
fi
BUILD_CACHE="${MODORA_BUILD_CACHE:-$WORKSPACE_ROOT/.build-cache}"
CONTAINER_CACHE="${MODORA_CI_CONTAINER_CACHE:-$BUILD_CACHE/target/alpha4-ci-container}"
mkdir -p \
	"$CONTAINER_CACHE/target" \
	"$CONTAINER_CACHE/cargo-home" \
	"$CONTAINER_CACHE/rustup" \
	"$CONTAINER_CACHE/pnpm-store" \
	"$CONTAINER_CACHE/npm-cache" \
	"$CONTAINER_CACHE/xdg-cache" \
	"$CONTAINER_CACHE/xdg-data"

"$ENGINE" run --rm \
	-v "$REPO_ROOT:/work" \
	-v "$CONTAINER_CACHE:/cache" \
	-e CARGO_TARGET_DIR=/cache/target \
	-e CARGO_HOME=/cache/cargo-home \
	-e RUSTUP_HOME=/cache/rustup \
	-e PNPM_STORE_DIR=/cache/pnpm-store \
	-e npm_config_cache=/cache/npm-cache \
	-e XDG_CACHE_HOME=/cache/xdg-cache \
	-e XDG_DATA_HOME=/cache/xdg-data \
	-e PNPM_VERSION="$PNPM_VERSION" \
	-e CI=true \
	-e DEBIAN_FRONTEND=noninteractive \
	-w /work \
	"$IMAGE" bash -euxo pipefail -c '
		apt-get update
		apt-get install -y --no-install-recommends ca-certificates curl git xz-utils
		# Same release.yml Linux build dependency package list (plus the base tools above).
		apt-get install -y \
			libwebkit2gtk-4.1-dev \
			librsvg2-dev \
			libayatana-appindicator3-dev \
			patchelf \
			libxdo-dev \
			libssl-dev \
			build-essential \
			pkg-config \
			gstreamer1.0-plugins-base \
			gstreamer1.0-plugins-good \
			libgstreamer1.0-dev \
			libgstreamer-plugins-base1.0-dev

		# Node 22 major (actions/setup-node node-version: 22), pnpm from packageManager.
		curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
		apt-get install -y --no-install-recommends nodejs
		npm install -g "pnpm@$PNPM_VERSION"

		# Rust stable (dtolnay/rust-toolchain@stable); toolchain/cargo cache lives in /cache.
		curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
		export PATH="$CARGO_HOME/bin:$PATH"
		rustc --version
		pnpm --version
		node --version

		tools/linux-a2dp/run-selftest.sh
		pnpm install --frozen-lockfile --store-dir /cache/pnpm-store
		pnpm tauri build --bundles appimage --no-sign
	'

echo "[ci-container] AppImage output:"
find "$CONTAINER_CACHE/target/release/bundle/appimage" -maxdepth 1 -type f -name '*.AppImage' -print
