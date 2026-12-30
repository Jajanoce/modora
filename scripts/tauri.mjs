#!/usr/bin/env node
// `pnpm tauri` wrapper. Runs the real Tauri CLI and, after a Linux build that
// creates an AppImage, strips the bundled WebKitGTK/JSC libraries and helpers
// so the AppImage uses the host WebKitGTK 4.1. The Tauri updater signature is
// regenerated afterwards when signing is enabled.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processAppImage } from './appimage-host-webkit.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tauriBin = join(root, 'node_modules', '.bin', 'tauri');
const args = process.argv.slice(2);

const command = args.find((arg) => !arg.startsWith('-'));
const isBuild = command === 'build' || command === 'bundle';

function argumentValues(flag) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === flag && index + 1 < args.length) {
      values.push(args[index + 1]);
    } else if (arg.startsWith(`${flag}=`)) {
      values.push(arg.slice(flag.length + 1));
    }
  }
  return values;
}

function hasFlag(flag) {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

function bundlesAppImage() {
  const bundles = argumentValues('--bundles').concat(argumentValues('-b'));
  if (hasFlag('--no-bundle')) return false;
  if (bundles.length === 0) return true;
  return bundles
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .some((value) => value === 'appimage');
}

function outputDirectories() {
  const targetRoot = process.env.CARGO_TARGET_DIR
    ? resolve(process.env.CARGO_TARGET_DIR)
    : join(root, 'src-tauri', 'target');
  const profiles = [];
  if (hasFlag('--debug')) profiles.push('debug');
  profiles.push(...argumentValues('--profile'));
  if (profiles.length === 0) profiles.push('release');
  const targets = argumentValues('--target');
  const bases = targets.length
    ? targets.map((triple) => join(targetRoot, triple))
    : [targetRoot];
  return bases.flatMap((base) =>
    profiles.map((profile) => join(base, profile, 'bundle', 'appimage')),
  );
}

function findAppImages() {
  const found = [];
  for (const dir of outputDirectories()) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.AppImage')) continue;
      const path = join(dir, entry);
      if (statSync(path).isFile()) found.push(path);
    }
  }
  return [...new Set(found)];
}

function configVersion() {
  try {
    const config = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    return typeof config.version === 'string' ? config.version : null;
  } catch {
    return null;
  }
}

function runCli(cliArgs, env) {
  return spawnSync(tauriBin, cliArgs, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
  });
}

const env = { ...process.env };
if (process.platform === 'linux' && isBuild) {
  const excluded = [
    'libwebkit2gtk-*',
    'libjavascriptcoregtk-*',
    'libwebkit2gtkinjectedbundle.so',
  ];
  env.LINUXDEPLOY_EXCLUDED_LIBRARIES = [env.LINUXDEPLOY_EXCLUDED_LIBRARIES, ...excluded]
    .filter(Boolean)
    .join(';');
}

const result = runCli(args, env);
if (result.error) {
  console.error(`[tauri-wrapper] failed to start Tauri CLI: ${result.error.message}`);
  process.exit(1);
}
if (result.signal) {
  process.kill(process.pid, result.signal);
}
if (result.status !== 0) process.exit(result.status ?? 1);

if (process.platform === 'linux' && isBuild && bundlesAppImage()) {
  const appImages = findAppImages();
  for (const appImage of appImages) {
    try {
      const postprocessed = processAppImage(appImage);
      console.log(
        `[tauri-wrapper] AppImage host WebKit postprocess: ${appImage} (removed ${postprocessed.removed.length} bundled WebKit paths)`,
      );
    } catch (error) {
      console.error(`[tauri-wrapper] AppImage postprocess failed: ${error.message}`);
      process.exit(1);
    }
    const signature = `${appImage}.sig`;
    if (existsSync(signature)) {
      const version = configVersion();
      const signArgs = ['signer', 'sign'];
      if (version) signArgs.push('--app-version', version);
      signArgs.push(appImage);
      const signed = runCli(signArgs, process.env);
      if (signed.error || signed.status !== 0) {
        const reason = signed.error ? signed.error.message : `status ${signed.status}`;
        console.error(`[tauri-wrapper] failed to re-sign ${appImage}: ${reason}`);
        process.exit(1);
      }
    }
  }
}
