#!/usr/bin/env node
// Post-process the Tauri-built AppImage so it uses the host WebKitGTK 4.1 and
// the host's GTK/GLib/libsoup/GStreamer stack instead of bundling them.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_APPDIR_SOURCE = join(ROOT, 'src-tauri', 'appimage');
const HOOK_FILENAME = '00-modora-webkit-check.sh';
const MESSAGE_RELATIVE = join('usr', 'share', 'modora', 'webkit-requirement-message.txt');
const MODORA_COMPONENT_LIBRARIES = new Set(['libgstmodoraa2dp.so']);
const HOST_STACK_HOOKS = new Set([
  'linuxdeploy-plugin-gtk.sh',
  'linuxdeploy-plugin-gstreamer.sh',
]);

function isRemovedFileName(name) {
  return (
    name.startsWith('libwebkit') ||
    name.startsWith('libjavascriptcoregtk') ||
    name === 'WebKitWebProcess' ||
    name === 'WebKitNetworkProcess' ||
    name === 'WebKitGPUProcess' ||
    name === 'MiniBrowser' ||
    name === 'jsc'
  );
}

function isHostStackDirectoryName(name) {
  return (
    name.startsWith('webkit2gtk-') ||
    name === 'gstreamer-1.0' ||
    name === 'gstreamer1.0' ||
    name === 'gtk-3.0' ||
    name === 'gdk-pixbuf-2.0' ||
    name === 'gio' ||
    name === 'girepository-1.0' ||
    name === 'glib-2.0'
  );
}

function isSharedLibraryName(name) {
  return name.endsWith('.so') || name.includes('.so.');
}

function removePath(path) {
  rmSync(path, { recursive: true, force: true });
}

function normalizePermissions(root) {
  walk(root, (path, stat) => {
    if (stat.isSymbolicLink()) return;
    const mode = stat.mode & 0o777;
    if (stat.isDirectory()) {
      chmodSync(path, mode | 0o555);
    } else if (stat.isFile()) {
      const executableBits = mode & 0o111 ? 0o111 : 0;
      chmodSync(path, mode | 0o444 | executableBits);
    }
  });
}

function walk(path, visitor) {
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (visitor(path, stat) === false) return;
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) {
      walk(join(path, entry), visitor);
    }
  }
}

/**
 * Remove every bundled WebKitGTK/JavaScriptCore artifact and the host stack
 * (GTK, GLib, libsoup, GStreamer and their plugins/modules) that the host
 * WebKitGTK and its helper processes must take from the system instead. Modora's
 * own components, such as the A2DP GStreamer tracer plugin, are preserved.
 */
export function sanitizeAppDir(appDir) {
  if (!existsSync(appDir)) throw new Error(`AppDir not found: ${appDir}`);
  const removals = [];
  walk(appDir, (path, stat) => {
    const name = basename(path);
    if (stat.isDirectory() && isHostStackDirectoryName(name)) {
      removals.push(path);
      return false;
    }
    if (stat.isSymbolicLink() || stat.isFile()) {
      if (HOST_STACK_HOOKS.has(name)) {
        removals.push(path);
      } else if (
        (isRemovedFileName(name) || isSharedLibraryName(name)) &&
        !MODORA_COMPONENT_LIBRARIES.has(name)
      ) {
        removals.push(path);
      }
    }
    return undefined;
  });
  // Sort deepest/longest first so removing a directory does not leave paths
  // that were collected inside it.
  removals.sort((a, b) => b.length - a.length);
  for (const path of removals) {
    // Remove directly (with force) so dangling symlinks left after removing
    // their target directory are removed too.
    removePath(path);
  }
  return removals;
}

function ensureExecutable(path, mode = 0o755) {
  chmodSync(path, mode);
}

/**
 * Install the AppRun pre-exec WebKit check hook and warning body, then write a
 * clean AppRun wrapper that sources the hook and executes Modora directly.
 * The original linuxdeploy AppRun injected AppDir LD_LIBRARY_PATH and GStreamer
 * paths that made host WebKit helpers load bundled libraries, so it is not
 * used. The bundled GStreamer/GTK hooks are removed.
 */
export function installHostWebKitLauncher(appDir, sourceDir = DEFAULT_APPDIR_SOURCE) {
  if (!existsSync(appDir)) throw new Error(`AppDir not found: ${appDir}`);
  const sourceHook = join(sourceDir, 'apprun-hooks', HOOK_FILENAME);
  const sourceMessage = join(sourceDir, 'webkit-requirement-message.txt');
  if (!existsSync(sourceHook)) throw new Error(`Missing WebKit AppRun hook source: ${sourceHook}`);
  if (!existsSync(sourceMessage)) throw new Error(`Missing WebKit warning body: ${sourceMessage}`);

  const hookDir = join(appDir, 'apprun-hooks');
  mkdirSync(hookDir, { recursive: true });
  for (const hook of HOST_STACK_HOOKS) {
    removePath(join(hookDir, hook));
  }
  const installedHook = join(hookDir, HOOK_FILENAME);
  copyFileSync(sourceHook, installedHook);
  ensureExecutable(installedHook);

  const installedMessage = join(appDir, MESSAGE_RELATIVE);
  mkdirSync(dirname(installedMessage), { recursive: true });
  copyFileSync(sourceMessage, installedMessage);

  const binary = join(appDir, 'usr', 'bin', 'modora');
  if (!existsSync(binary)) throw new Error(`Missing Modora binary in AppDir: ${binary}`);

  const appRun = join(appDir, 'AppRun');
  const lines = [
    '#! /usr/bin/env bash',
    'set -e',
    'this_dir="$(readlink -f "$(dirname "$0")")"',
    'export APPDIR="$this_dir"',
    `source "$this_dir"/apprun-hooks/${HOOK_FILENAME}`,
    'exec "$this_dir"/usr/bin/modora "$@"',
    '',
  ];
  writeFileSync(appRun, lines.join('\n'));
  ensureExecutable(appRun);
  removePath(join(appDir, 'AppRun.wrapped'));
}

function locateAppImagePlugin() {
  const candidates = [];
  if (process.env.MODORA_LINUXDEPLOY_PLUGIN_APPIMAGE) {
    candidates.push(process.env.MODORA_LINUXDEPLOY_PLUGIN_APPIMAGE);
  }
  const xdgCache = process.env.XDG_CACHE_HOME;
  if (xdgCache) candidates.push(join(xdgCache, 'tauri', 'linuxdeploy-plugin-appimage.AppImage'));
  candidates.push(join(process.env.HOME || tmpdir(), '.cache', 'tauri', 'linuxdeploy-plugin-appimage.AppImage'));
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    `linuxdeploy-plugin-appimage.AppImage not found (looked in: ${candidates.join(', ')}). ` +
      'Tauri normally downloads it into ~/.cache/tauri while bundling.',
  );
}

function appImageArch() {
  if (process.arch === 'x64') return 'x86_64';
  if (process.arch === 'arm64') return 'aarch64';
  if (process.arch === 'arm') return 'armhf';
  return process.arch;
}

function repackAppDir(appDir, outputPath) {
  const plugin = locateAppImagePlugin();
  const env = {
    ...process.env,
    APPIMAGE_EXTRACT_AND_RUN: '1',
    OUTPUT: outputPath,
    LDAI_OUTPUT: outputPath,
    ARCH: appImageArch(),
  };
  const result = spawnSync(plugin, [`--appdir=${appDir}`], {
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`linuxdeploy-plugin-appimage failed with status ${result.status}`);
  }
  if (!existsSync(outputPath)) {
    throw new Error(`linuxdeploy-plugin-appimage did not create ${outputPath}`);
  }
}

export function processAppImage(appImagePath, options = {}) {
  const sourceDir = options.sourceDir || DEFAULT_APPDIR_SOURCE;
  if (!existsSync(appImagePath)) throw new Error(`AppImage not found: ${appImagePath}`);
  const originalMode = statSync(appImagePath).mode & 0o777;
  if (!(originalMode & 0o111)) chmodSync(appImagePath, originalMode | 0o755);

  const workDir = mkdtempSync(join(tmpdir(), 'modora-appimage-host-webkit-'));
  const previousUmask = process.umask(0o022);
  try {
    const extract = spawnSync(appImagePath, ['--appimage-extract'], {
      cwd: workDir,
      stdio: 'inherit',
    });
    if (extract.error) throw extract.error;
    if (extract.status !== 0) {
      throw new Error(`AppImage extraction failed with status ${extract.status}`);
    }
    const appDir = join(workDir, 'squashfs-root');
    if (!existsSync(appDir)) throw new Error(`Extraction did not produce ${appDir}`);

    const removed = sanitizeAppDir(appDir);
    installHostWebKitLauncher(appDir, sourceDir);
    normalizePermissions(appDir);

    const repacked = join(workDir, basename(appImagePath));
    repackAppDir(appDir, repacked);
    copyFileSync(repacked, appImagePath);
    chmodSync(appImagePath, originalMode | 0o755);
    return { appImagePath, appDir, removed };
  } finally {
    process.umask(previousUmask);
    rmSync(workDir, { recursive: true, force: true });
  }
}

function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Usage: node scripts/appimage-host-webkit.mjs <AppImage>...');
    process.exit(2);
  }
  for (const file of files) {
    const absolute = resolve(file);
    const result = processAppImage(absolute);
    console.log(
      `[appimage-host-webkit] processed ${absolute} (removed ${result.removed.length} bundled host-stack/WebKit paths)`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[appimage-host-webkit] ERROR: ${error.message}`);
    process.exit(1);
  }
}
