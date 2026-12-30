#!/usr/bin/env bash
# Build the Modora AppImage inside an ubuntu-22.04 container equivalent to
# .github/workflows/release.yml, without publishing anything.
#
# - Prefers rootless podman, then docker, then a rootless bwrap backend backed
#   by the official Ubuntu 22.04 base rootfs.
# - Uses the same apt packages, Node 22 major, pnpm 10.28.2 (packageManager),
#   Rust stable and the `pnpm tauri build` wrapper path as the release workflow.
# - Keeps all container caches and build output under
#   <workspace>/.build-cache/target/alpha4-ci-container/ by default.
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
IMAGE="${MODORA_CI_IMAGE:-ubuntu:22.04}"
PNPM_VERSION="10.28.2"
UBUNTU_BASE_URL="${MODORA_CI_UBUNTU_BASE_URL:-https://cdimage.ubuntu.com/ubuntu-base/releases/22.04/release}"

usage() {
	cat <<'EOF'
Usage: scripts/build-appimage-ci-container.sh [--help|--print-backend]

Builds the AppImage in an ubuntu-22.04 container matching
.github/workflows/release.yml, without signing, releasing or pushing.
Uses rootless podman, then docker, then a rootless bwrap backend with the
official Ubuntu 22.04 base rootfs (downloaded and SHA256-verified under
.build-cache/ci-rootfs/). With bwrap, MODORA_CI_BUILD_REF (default HEAD)
selects the commit exported into the build cache, so the script can be
re-run after new commits without recreating the rootfs or caches. Outputs
stay under .build-cache/target/alpha4-ci-container/target/release/bundle/appimage/.
EOF
}

PRINT_BACKEND=0
if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
	usage
	exit 0
fi
if [ "${1:-}" = "--print-backend" ]; then
	PRINT_BACKEND=1
	shift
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

detect_bwrap() {
	command -v bwrap >/dev/null 2>&1 || return 1
	command -v unshare >/dev/null 2>&1 || return 1
	bwrap --unshare-user --uid 0 --gid 0 --die-with-parent \
		--ro-bind / / --dev /dev --proc /proc /bin/true >/dev/null 2>&1
}

select_backend() {
	local engine
	if engine=$(detect_engine); then
		printf '%s\n' "$engine"
		return 0
	fi
	if detect_bwrap; then
		printf '%s\n' bwrap
		return 0
	fi
	return 1
}

if ! BACKEND=$(select_backend); then
	echo "error: no usable rootless podman, docker or bwrap backend found; cannot build the ubuntu-22.04 AppImage in a container (bwrap requires unprivileged user namespaces)" >&2
	exit 1
fi
if [ "$PRINT_BACKEND" = 1 ]; then
	printf '%s\n' "$BACKEND"
	exit 0
fi
echo "[ci-container] backend=${BACKEND} image=${IMAGE}"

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
	"$CONTAINER_CACHE/xdg-data" \
	"$CONTAINER_CACHE/xdg-config" \
	"$CONTAINER_CACHE/xdg-state" \
	"$CONTAINER_CACHE/home" \
	"$CONTAINER_CACHE/tmp"

container_build_script() {
	cat <<'EOF'
		# Keep apt from dropping privileges in the rootless user namespace.
		printf '%s\n' 'APT::Sandbox::User "root";' > /etc/apt/apt.conf.d/99-modora-rootless-sandbox

		apt-get update
		apt-get install -y --no-install-recommends ca-certificates curl file git xz-utils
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
EOF
}

run_bwrap_build() {
	local rootfs_cache="$BUILD_CACHE/ci-rootfs"
	local downloads="$rootfs_cache/downloads"
	local rootfs="$rootfs_cache/ubuntu-22.04-amd64"
	local marker="$rootfs_cache/ubuntu-22.04-amd64.ready"
	local sha_file="$downloads/SHA256SUMS"
	mkdir -p "$downloads" "$rootfs"

	if [ -f "$marker" ] && [ -x "$rootfs/bin/bash" ]; then
		echo "[ci-container] rootfs cached: $rootfs"
	else
		echo "[ci-container] fetching Ubuntu 22.04 base SHA256SUMS"
		curl -fsSL "$UBUNTU_BASE_URL/SHA256SUMS" -o "$sha_file"
		local line filename expected_sha tarball
		line=$(grep -E ' \*?ubuntu-base-22\.04(\.[0-9]+)?-base-amd64\.tar\.gz$' "$sha_file" | sort -k2 -V | tail -n 1)
		if [ -z "$line" ]; then
			echo "error: no ubuntu-base 22.04 amd64 tarball listed in $sha_file" >&2
			return 1
		fi
		expected_sha="${line%% *}"
		filename="${line#* }"
		filename="${filename#\*}"
		tarball="$downloads/$filename"
		if [ ! -f "$tarball" ] || ! (cd "$downloads" && printf '%s  %s\n' "$expected_sha" "$filename" | sha256sum -c - >/dev/null 2>&1); then
			echo "[ci-container] downloading $UBUNTU_BASE_URL/$filename"
			curl -fsSL "$UBUNTU_BASE_URL/$filename" -o "$tarball.part"
			mv -- "$tarball.part" "$tarball"
		else
			echo "[ci-container] using cached $filename"
		fi
		echo "[ci-container] verifying SHA256 of $filename"
		(cd "$downloads" && printf '%s  %s\n' "$expected_sha" "$filename" | sha256sum -c -)
		echo "[ci-container] extracting $filename to $rootfs"
		tar --no-same-owner -xzf "$tarball" -C "$rootfs"
		printf '%s %s\n' "$filename" "$expected_sha" > "$marker"
	fi

	local source_dir="${MODORA_CI_SOURCE_DIR:-$CONTAINER_CACHE/source}"
	local build_ref="${MODORA_CI_BUILD_REF:-HEAD}"
	local build_commit
	build_commit=$(git -C "$REPO_ROOT" rev-parse --verify "${build_ref}^{commit}")
	mkdir -p "$source_dir"
	echo "[ci-container] exporting ${build_ref} (${build_commit:0:12}) to $source_dir"
	git -C "$REPO_ROOT" archive --format=tar "$build_commit" | tar -x -C "$source_dir"

	mkdir -p \
		"$rootfs/work" \
		"$rootfs/cache" \
		"$rootfs/tmp" \
		"$rootfs/proc" \
		"$rootfs/dev" \
		"$rootfs/sys" \
		"$rootfs/etc"
	[ -e "$rootfs/etc/resolv.conf" ] || : > "$rootfs/etc/resolv.conf"
	[ -e "$rootfs/etc/hosts" ] || : > "$rootfs/etc/hosts"

	local uid gid subuid subgid substart subcount subgstart subgcount
	uid=$(id -u)
	gid=$(id -g)
	subuid=$(awk -F: -v n="$(id -un)" -v id="$uid" '$1 == n || $1 == id { print $2 ":" $3; exit }' /etc/subuid)
	subgid=$(awk -F: -v n="$(id -un)" -v id="$gid" '$1 == n || $1 == id { print $2 ":" $3; exit }' /etc/subgid)
	if [ -z "$subuid" ] || [ -z "$subgid" ]; then
		echo "error: bwrap backend requires /etc/subuid and /etc/subgid ranges for $(id -un) to map package uids/gids" >&2
		return 1
	fi
	substart="${subuid%%:*}"
	subcount="${subuid#*:}"
	subgstart="${subgid%%:*}"
	subgcount="${subgid#*:}"
	if [ "$subcount" -gt 65535 ]; then subcount=65535; fi
	if [ "$subgcount" -gt 65535 ]; then subgcount=65535; fi

	echo "[ci-container] running ubuntu-22.04 build in bwrap (rootfs=$rootfs)"
	unshare --user \
		--map-users="0:$uid:1" \
		--map-users="1:$substart:$subcount" \
		--map-groups="0:$gid:1" \
		--map-groups="1:$subgstart:$subgcount" \
		-- \
	bwrap \
		--unshare-pid \
		--die-with-parent \
		--clearenv \
		--setenv HOME /cache/home \
		--setenv PATH /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
		--setenv TMPDIR /tmp \
		--setenv LANG C.UTF-8 \
		--setenv LC_ALL C.UTF-8 \
		--setenv CARGO_TARGET_DIR /cache/target \
		--setenv CARGO_HOME /cache/cargo-home \
		--setenv RUSTUP_HOME /cache/rustup \
		--setenv PNPM_STORE_DIR /cache/pnpm-store \
		--setenv npm_config_cache /cache/npm-cache \
		--setenv XDG_CACHE_HOME /cache/xdg-cache \
		--setenv XDG_DATA_HOME /cache/xdg-data \
		--setenv XDG_CONFIG_HOME /cache/xdg-config \
		--setenv XDG_STATE_HOME /cache/xdg-state \
		--setenv PNPM_VERSION "$PNPM_VERSION" \
		--setenv CI true \
		--setenv DEBIAN_FRONTEND noninteractive \
		--setenv APPIMAGE_EXTRACT_AND_RUN 1 \
		--bind "$rootfs" / \
		--dev /dev \
		--proc /proc \
		--ro-bind-try /sys /sys \
		--ro-bind /etc/resolv.conf /etc/resolv.conf \
		--ro-bind /etc/hosts /etc/hosts \
		--bind "$CONTAINER_CACHE" /cache \
		--bind "$source_dir" /work \
		--bind "$CONTAINER_CACHE/tmp" /tmp \
		--chdir /work \
		/bin/bash -euxo pipefail -c "$(container_build_script)"
}

if [ "$BACKEND" = "bwrap" ]; then
	run_bwrap_build
else
	"$BACKEND" run --rm \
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
		-e APPIMAGE_EXTRACT_AND_RUN=1 \
		-w /work \
		"$IMAGE" bash -euxo pipefail -c "$(container_build_script)"
fi

echo "[ci-container] AppImage output:"
find "$CONTAINER_CACHE/target/release/bundle/appimage" -maxdepth 1 -type f -name '*.AppImage' -print
