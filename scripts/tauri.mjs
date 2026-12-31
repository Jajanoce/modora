#!/usr/bin/env node
// `pnpm tauri` wrapper. Runs the real Tauri CLI and, after a Linux build that
// creates an AppImage, strips the bundled WebKitGTK/JSC libraries, helpers and
// host GTK/GLib/libsoup/GStreamer stack so the AppImage uses the host stack.
// The Tauri updater signature is regenerated afterwards when signing is enabled.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processAppImage } from './appimage-host-webkit.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_TAURI_BIN = join(ROOT, 'node_modules', '.bin', 'tauri');
const FLAGS_WITH_VALUE = new Set([
  '--bundles',
  '-b',
  '--profile',
  '--target',
  '--config',
  '--features',
  '-f',
]);

function argumentValues(args, flag) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === flag && index + 1 < args.length) {
      values.push(args[index + 1]);
      index += 1;
    } else if (arg.startsWith(`${flag}=`)) {
      values.push(arg.slice(flag.length + 1));
    }
  }
  return values;
}

function hasFlag(args, flag) {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

export function findCommand(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') break;
    if (arg.startsWith('-')) {
      if (FLAGS_WITH_VALUE.has(arg)) index += 1;
      continue;
    }
    return arg;
  }
  return undefined;
}

function bundleValues(args) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--bundles' || arg === '-b') {
      if (index + 1 < args.length) {
        values.push(args[index + 1]);
        index += 1;
      }
    } else if (arg.startsWith('--bundles=')) {
      values.push(arg.slice('--bundles='.length));
    } else if (arg.startsWith('-b=')) {
      values.push(arg.slice(3));
    } else if (arg.startsWith('-b') && !arg.startsWith('--') && arg.length > 2) {
      values.push(arg.slice(2));
    }
  }
  return values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

export function bundlesAppImage(args) {
  if (hasFlag(args, '--no-bundle')) return false;
  const bundles = bundleValues(args);
  if (bundles.length === 0) return true;
  return bundles.some((value) => value === 'appimage');
}

export function outputDirectories(args, env = process.env) {
  const targetRoot = env.CARGO_TARGET_DIR
    ? resolve(env.CARGO_TARGET_DIR)
    : join(ROOT, 'src-tauri', 'target');
  const profiles = [];
  if (hasFlag(args, '--debug')) profiles.push('debug');
  profiles.push(...argumentValues(args, '--profile'));
  if (profiles.length === 0) profiles.push('release');
  const targets = argumentValues(args, '--target');
  const bases = targets.length
    ? targets.map((triple) => join(targetRoot, triple))
    : [targetRoot];
  return bases.flatMap((base) =>
    profiles.map((profile) => join(base, profile, 'bundle', 'appimage')),
  );
}

function scanAppImages(directories) {
  const found = new Map();
  for (const dir of directories) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.AppImage')) continue;
      const path = join(dir, entry);
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      found.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino });
    }
  }
  return found;
}

export function selectProducedAppImages(before, directories) {
  const after = scanAppImages(directories);
  const produced = [];
  for (const [path, stat] of after) {
    const previous = before.get(path);
    if (
      !previous ||
      previous.mtimeMs !== stat.mtimeMs ||
      previous.size !== stat.size ||
      previous.ino !== stat.ino
    ) {
      produced.push(path);
    }
  }
  return produced.sort();
}

function configVersion() {
  try {
    const config = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    return typeof config.version === 'string' ? config.version : null;
  } catch {
    return null;
  }
}

export function runTauriWrapper(argv, runtime = {}) {
  const {
    tauriBin = DEFAULT_TAURI_BIN,
    env: baseEnv = process.env,
    cwd = process.cwd(),
    runCli = (cliArgs, env) =>
      spawnSync(tauriBin, cliArgs, {
        cwd,
        env,
        stdio: 'inherit',
      }),
    processAppImage: processAppImageFn = processAppImage,
    configVersionFn = configVersion,
    platform = process.platform,
    log = console.log,
    errorLog = console.error,
    onSignal = (signal) => process.kill(process.pid, signal),
  } = runtime;

  const command = findCommand(argv);
  const isBuild = command === 'build' || command === 'bundle';
  const env = { ...baseEnv };
  if (platform === 'linux' && isBuild) {
    const excluded = [
      'libwebkit2gtk-*',
      'libjavascriptcoregtk-*',
      'libwebkit2gtkinjectedbundle.so',
    ];
    env.LINUXDEPLOY_EXCLUDED_LIBRARIES = [
      env.LINUXDEPLOY_EXCLUDED_LIBRARIES,
      ...excluded,
    ]
      .filter(Boolean)
      .join(';');
  }

  const shouldPostProcess = platform === 'linux' && isBuild && bundlesAppImage(argv);
  const outputDirectoriesForBuild = shouldPostProcess
    ? outputDirectories(argv, env)
    : [];
  const before = shouldPostProcess
    ? scanAppImages(outputDirectoriesForBuild)
    : new Map();

  const result = runCli(argv, env);
  if (result.error) {
    errorLog(`[tauri-wrapper] failed to start Tauri CLI: ${result.error.message}`);
    return 1;
  }
  if (result.signal) {
    onSignal(result.signal);
    return 1;
  }
  if (result.status !== 0) return result.status ?? 1;
  if (!shouldPostProcess) return 0;

  const produced = selectProducedAppImages(before, outputDirectoriesForBuild);
  for (const appImage of produced) {
    try {
      const postprocessed = processAppImageFn(appImage);
      log(
        `[tauri-wrapper] AppImage host WebKit postprocess: ${appImage} (removed ${postprocessed.removed.length} bundled paths)`,
      );
    } catch (error) {
      errorLog(`[tauri-wrapper] AppImage postprocess failed: ${error.message}`);
      return 1;
    }
    const signature = `${appImage}.sig`;
    if (existsSync(signature)) {
      const version = configVersionFn();
      const signArgs = ['signer', 'sign'];
      if (version) signArgs.push('--app-version', version);
      signArgs.push(appImage);
      const signed = runCli(signArgs, baseEnv);
      if (signed.error || signed.status !== 0) {
        const reason = signed.error ? signed.error.message : `status ${signed.status}`;
        errorLog(`[tauri-wrapper] failed to re-sign ${appImage}: ${reason}`);
        return 1;
      }
    }
  }
  return 0;
}

function main() {
  const code = runTauriWrapper(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
