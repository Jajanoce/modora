import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, 'scripts', 'build-appimage-ci-container.sh');

function makeBin(files) {
  const bin = mkdtempSync(join(tmpdir(), 'modora-ci-backend-bin-'));
  symlinkSync('/usr/bin/dirname', join(bin, 'dirname'));
  for (const [name, target] of Object.entries(files)) {
    const path = join(bin, name);
    if (target.startsWith('/')) {
      symlinkSync(target, path);
    } else {
      writeFileSync(path, target);
      chmodSync(path, 0o755);
    }
  }
  return bin;
}

function runPrintBackend(bin) {
  return spawnSync('/bin/bash', [script, '--print-backend'], {
    env: { PATH: bin, TMPDIR: tmpdir() },
    encoding: 'utf8',
  });
}

test('selects rootless podman when available', () => {
  const bin = makeBin({
    podman: `#!/bin/sh
if [ "$1" = "info" ]; then
  if [ "$2" = "--format" ]; then printf 'true\\n'; fi
  exit 0
fi
exit 1
`,
  });
  try {
    const result = runPrintBackend(bin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'podman');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('falls back to docker when podman is unavailable', () => {
  const bin = makeBin({
    docker: `#!/bin/sh
[ "$1" = "info" ] && exit 0
exit 1
`,
  });
  try {
    const result = runPrintBackend(bin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'docker');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('falls back to the rootless bwrap backend when no container engine exists', () => {
  const bin = makeBin({ bwrap: '/usr/bin/bwrap', unshare: '/usr/bin/unshare' });
  try {
    const result = runPrintBackend(bin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'bwrap');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('fails with an actionable error when no backend is usable', () => {
  const bin = makeBin({});
  try {
    const result = runPrintBackend(bin);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /podman/);
    assert.match(result.stderr, /docker/);
    assert.match(result.stderr, /bwrap/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
