import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

let wrapper;
try {
  wrapper = await import('./tauri.mjs');
} catch (error) {
  console.error('FAIL: missing or unreadable scripts/tauri.mjs');
  console.error(error.message);
  process.exit(1);
}

test('parses AppImage bundle arguments including -bappimage and --bundles=appimage', () => {
  assert.equal(wrapper.findCommand(['build', '-b', 'appimage']), 'build');
  assert.equal(wrapper.findCommand(['-bappimage', 'build']), 'build');
  assert.equal(wrapper.bundlesAppImage(['build', '-bappimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '--bundles=appimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '--bundles', 'appimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '-b', 'appimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '-b=appimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '--bundles', 'deb,appimage']), true);
  assert.equal(wrapper.bundlesAppImage(['build', '-b', 'deb']), false);
  assert.equal(wrapper.bundlesAppImage(['build', '-bdeb']), false);
  assert.equal(wrapper.bundlesAppImage(['build', '-bappimage', '--no-bundle']), false);
  assert.equal(wrapper.bundlesAppImage(['build']), true);
});

test('post-processes and re-signs only the AppImage produced by this build', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'modora-tauri-wrapper-test-'));
  try {
    const target = join(tmp, 'target');
    const bundleDir = join(target, 'release', 'bundle', 'appimage');
    mkdirSync(bundleDir, { recursive: true });
    const stale = join(bundleDir, 'Modora_0.1.0-alpha.1_amd64.AppImage');
    const fresh = join(bundleDir, 'Modora_0.1.0-alpha.2_amd64.AppImage');
    writeFileSync(stale, 'stale-appimage');
    writeFileSync(`${stale}.sig`, 'stale-signature');

    const calls = [];
    const processed = [];
    const runCli = (cliArgs, env) => {
      calls.push({
        args: [...cliArgs],
        excluded: env.LINUXDEPLOY_EXCLUDED_LIBRARIES || '',
      });
      if (cliArgs[0] === 'build') {
        writeFileSync(fresh, 'fresh-appimage');
        writeFileSync(`${fresh}.sig`, 'fresh-signature');
      }
      return { status: 0 };
    };

    const exitCode = wrapper.runTauriWrapper(['build', '-bappimage'], {
      tauriBin: '/fake/tauri',
      env: { ...process.env, CARGO_TARGET_DIR: target },
      runCli,
      processAppImage: (appImage) => {
        processed.push(appImage);
        return { removed: [] };
      },
      configVersion: () => '0.1.0-alpha.2',
      platform: 'linux',
      cwd: tmp,
    });

    assert.equal(exitCode, 0);
    assert.deepEqual(processed, [fresh], 'only the freshly built AppImage is post-processed');
    assert.ok(
      calls[0].excluded.includes('libwebkit2gtk-*'),
      'linux build still excludes bundled WebKit libraries',
    );
    const signCalls = calls.filter((call) => call.args[0] === 'signer');
    assert.equal(signCalls.length, 1, 'only the freshly built AppImage is re-signed');
    assert.equal(signCalls[0].args[signCalls[0].args.length - 1], fresh);
    assert.ok(
      !signCalls[0].args.includes(stale),
      'the stale AppImage signature is never touched',
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('does not post-process stale AppImages when this build creates none', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'modora-tauri-wrapper-stale-'));
  try {
    const target = join(tmp, 'target');
    const bundleDir = join(target, 'release', 'bundle', 'appimage');
    mkdirSync(bundleDir, { recursive: true });
    const stale = join(bundleDir, 'Stale.AppImage');
    writeFileSync(stale, 'stale-appimage');
    writeFileSync(`${stale}.sig`, 'stale-signature');

    const calls = [];
    const processed = [];
    const exitCode = wrapper.runTauriWrapper(['build', '--bundles=appimage'], {
      tauriBin: '/fake/tauri',
      env: { ...process.env, CARGO_TARGET_DIR: target },
      runCli: (cliArgs) => {
        calls.push([...cliArgs]);
        return { status: 0 };
      },
      processAppImage: (appImage) => {
        processed.push(appImage);
        return { removed: [] };
      },
      configVersion: () => '0.1.0-alpha.2',
      platform: 'linux',
      cwd: tmp,
    });

    assert.equal(exitCode, 0);
    assert.deepEqual(processed, []);
    assert.deepEqual(calls, [['build', '--bundles=appimage']]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('skips post-processing when the build does not target AppImage', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'modora-tauri-wrapper-deb-'));
  try {
    const target = join(tmp, 'target');
    const bundleDir = join(target, 'release', 'bundle', 'appimage');
    mkdirSync(bundleDir, { recursive: true });
    const fresh = join(bundleDir, 'Modora_0.1.0-alpha.2_amd64.AppImage');
    const processed = [];
    const exitCode = wrapper.runTauriWrapper(['build', '-bdeb'], {
      tauriBin: '/fake/tauri',
      env: { ...process.env, CARGO_TARGET_DIR: target },
      runCli: (cliArgs) => {
        if (cliArgs[0] === 'build') writeFileSync(fresh, 'fresh-appimage');
        return { status: 0 };
      },
      processAppImage: (appImage) => {
        processed.push(appImage);
        return { removed: [] };
      },
      configVersion: () => '0.1.0-alpha.2',
      platform: 'linux',
      cwd: tmp,
    });

    assert.equal(exitCode, 0);
    assert.deepEqual(processed, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('pnpm test includes the AppImage script tests', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const testScript = pkg.scripts?.test || '';
  assert.match(testScript, /scripts\/appimage-host-webkit\.test\.mjs/);
  assert.match(testScript, /scripts\/tauri-wrapper\.test\.mjs/);
  assert.match(testScript, /bash scripts\/test-webkit-apprun-check\.sh/);
});
