import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceDir = join(root, 'src-tauri/appimage');

let mod;
try {
  mod = await import('./appimage-host-webkit.mjs');
} catch (error) {
  console.error('FAIL: missing or unreadable scripts/appimage-host-webkit.mjs');
  console.error(error.message);
  process.exit(1);
}

const { sanitizeAppDir, installHostWebKitLauncher } = mod;

function touch(path, contents = '') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

const tmp = mkdtempSync(join(tmpdir(), 'modora-appimage-postprocess-test-'));
try {
  const appDir = join(tmp, 'squashfs-root');
  touch(join(appDir, 'usr/bin/modora'), '#!/bin/sh\necho app\n');
  touch(join(appDir, 'usr/lib/Modora/libgstmodoraa2dp.so'), 'modora-a2dp-plugin');
  touch(join(appDir, 'usr/share/applications/Modora.desktop'), '[Desktop Entry]\nExec=modora\n');

  // Bundled host stack libraries and plugins from a Tauri/linuxdeploy build.
  for (const bundled of [
    'usr/lib/libgtk-3.so.0',
    'usr/lib/libglib-2.0.so.0',
    'usr/lib/libgobject-2.0.so.0',
    'usr/lib/libsoup-3.0.so.0',
    'usr/lib/libgstreamer-1.0.so.0',
    'usr/lib/libgstbase-1.0.so.0',
    'usr/lib/libicudata.so.78',
    'usr/lib/libxml2.so.16',
    'usr/lib/libsqlite3.so.0',
    'usr/lib/libcrypto.so.4',
    'usr/lib/libwebkit2gtk-4.1.so.0',
    'usr/lib/libwebkit2gtk-4.1.so.0.24.7',
    'usr/lib/x86_64-linux-gnu/libjavascriptcoregtk-4.1.so.0.11.11',
    'usr/lib/gstreamer-1.0/libgstcoreelements.so',
    'usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstpulse.so',
    'usr/lib/gio/modules/libgiognutls.so',
    'usr/lib/gtk-3.0/modules/libcanberra-gtk3-module.so',
    'usr/lib/gdk-pixbuf-2.0/2.10.0/loaders/libpixbufloader-png.so',
    'usr/lib/girepository-1.0/Gtk-3.0.typelib',
    'usr/share/glib-2.0/schemas/gschemas.compiled',
    'usr/lib/webkit2gtk-4.1/WebKitWebProcess',
    'usr/lib/webkit2gtk-4.1/WebKitNetworkProcess',
    'usr/lib/webkit2gtk-4.1/injected-bundle/libwebkit2gtkinjectedbundle.so',
    'usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess',
    'usr/bin/WebKitWebProcess',
    'apprun-hooks/linuxdeploy-plugin-gtk.sh',
    'apprun-hooks/linuxdeploy-plugin-gstreamer.sh',
    'AppRun',
    'AppRun.wrapped',
  ]) {
    touch(join(appDir, bundled), 'bundled');
  }
  symlinkSync(
    'gdk-pixbuf-2.0/2.10.0/loaders/libpixbufloader-png.so',
    join(appDir, 'usr/lib/io-wmf.so'),
  );
  chmodSync(join(appDir, 'AppRun'), 0o755);
  chmodSync(join(appDir, 'AppRun.wrapped'), 0o755);
  writeFileSync(join(appDir, 'AppRun'), '#!/usr/bin/env bash\nexec "$this_dir/AppRun.wrapped" "$@"\n');

  sanitizeAppDir(appDir);

  assert.equal(existsSync(join(appDir, 'usr/bin/modora')), true, 'main binary stays');
  assert.equal(
    existsSync(join(appDir, 'usr/lib/Modora/libgstmodoraa2dp.so')),
    true,
    'Modora A2DP plugin stays',
  );
  assert.equal(
    existsSync(join(appDir, 'usr/share/applications/Modora.desktop')),
    true,
    'desktop metadata stays',
  );
  for (const removed of [
    'usr/lib/libgtk-3.so.0',
    'usr/lib/libglib-2.0.so.0',
    'usr/lib/libgobject-2.0.so.0',
    'usr/lib/libsoup-3.0.so.0',
    'usr/lib/libgstreamer-1.0.so.0',
    'usr/lib/libgstbase-1.0.so.0',
    'usr/lib/libicudata.so.78',
    'usr/lib/libxml2.so.16',
    'usr/lib/libsqlite3.so.0',
    'usr/lib/libcrypto.so.4',
    'usr/lib/libwebkit2gtk-4.1.so.0',
    'usr/lib/libwebkit2gtk-4.1.so.0.24.7',
    'usr/lib/x86_64-linux-gnu/libjavascriptcoregtk-4.1.so.0.11.11',
    'usr/lib/gstreamer-1.0',
    'usr/lib/x86_64-linux-gnu/gstreamer-1.0',
    'usr/lib/gio',
    'usr/lib/gtk-3.0',
    'usr/lib/gdk-pixbuf-2.0',
    'usr/lib/girepository-1.0',
    'usr/share/glib-2.0',
    'usr/lib/io-wmf.so',
    'usr/lib/webkit2gtk-4.1',
    'usr/lib/x86_64-linux-gnu/webkit2gtk-4.1',
    'usr/bin/WebKitWebProcess',
    'apprun-hooks/linuxdeploy-plugin-gtk.sh',
    'apprun-hooks/linuxdeploy-plugin-gstreamer.sh',
  ]) {
    assert.equal(existsSync(join(appDir, removed)), false, `${removed} must be removed`);
  }

  installHostWebKitLauncher(appDir, sourceDir);

  const hook = join(appDir, 'apprun-hooks/00-modora-webkit-check.sh');
  const message = join(appDir, 'usr/share/modora/webkit-requirement-message.txt');
  assert.equal(existsSync(hook), true, 'AppRun hook is installed');
  assert.equal(existsSync(message), true, 'warning text is installed');
  const appRun = readFileSync(join(appDir, 'AppRun'), 'utf8');
  assert.ok(
    appRun.indexOf('00-modora-webkit-check.sh') < appRun.indexOf('usr/bin/modora'),
    'AppRun sources the WebKit check before executing Modora directly',
  );
  assert.ok(!appRun.includes('AppRun.wrapped'), 'AppRun must not execute the linuxdeploy wrapper');
  assert.ok(!appRun.includes('linuxdeploy-plugin-gstreamer.sh'), 'AppRun must not source the bundled GStreamer hook');
  assert.ok(!appRun.includes('linuxdeploy-plugin-gtk.sh'), 'AppRun must not source the bundled GTK hook');
  assert.ok(!appRun.includes('LD_LIBRARY_PATH'), 'AppRun must not inject AppDir library paths');

  // The generated AppRun wrapper must stop a missing-WebKit launch before Modora runs.
  mkdirSync(join(tmp, 'bin'), { recursive: true });
  writeFileSync(join(tmp, 'bin/zenity'), '#!/usr/bin/env bash\nexit 0\n');
  chmodSync(join(tmp, 'bin/zenity'), 0o755);
  writeFileSync(join(appDir, 'usr/bin/modora'), '#!/bin/sh\necho ran > "$RAN_MARKER"\n');
  chmodSync(join(appDir, 'usr/bin/modora'), 0o755);
  const { spawnSync } = await import('node:child_process');
  const marker = join(tmp, 'ran');
  const result = spawnSync(join(appDir, 'AppRun'), [], {
    env: {
      ...process.env,
      MODORA_WEBKIT_VERSION_OVERRIDE: 'missing',
      PATH: `${join(tmp, 'bin')}:${process.env.PATH}`,
      RAN_MARKER: marker,
      HOME: tmp,
      XDG_CONFIG_HOME: join(tmp, 'config'),
      XDG_DATA_HOME: join(tmp, 'data'),
      XDG_CACHE_HOME: join(tmp, 'cache'),
    },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0, 'missing WebKit must abort before exec');
  assert.equal(existsSync(marker), false, 'Modora must not run when WebKit is missing');

  // With a supported host version the wrapper proceeds to Modora.
  const ok = spawnSync(join(appDir, 'AppRun'), [], {
    env: {
      ...process.env,
      MODORA_WEBKIT_VERSION_OVERRIDE: '2.54.4',
      PATH: `${join(tmp, 'bin')}:${process.env.PATH}`,
      RAN_MARKER: marker,
      HOME: tmp,
      XDG_CONFIG_HOME: join(tmp, 'config'),
      XDG_DATA_HOME: join(tmp, 'data'),
      XDG_CACHE_HOME: join(tmp, 'cache'),
    },
    encoding: 'utf8',
  });
  assert.equal(ok.status, 0, `supported version should pass: ${ok.stderr}`);
  assert.equal(readFileSync(marker, 'utf8').trim(), 'ran');

  // Idempotent install must not duplicate wrapper lines.
  installHostWebKitLauncher(appDir, sourceDir);
  const second = readFileSync(join(appDir, 'AppRun'), 'utf8');
  assert.equal(
    second.split('00-modora-webkit-check.sh').length - 1,
    1,
    're-running the installer must not duplicate the hook line',
  );

  // No shared libraries remain in a sanitized AppDir except Modora's own plugin.
  console.log('PASS: AppImage host WebKit postprocess tests');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
