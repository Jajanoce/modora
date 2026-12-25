#!/usr/bin/env node
// Real WebKitGTK navigation proof for companion turn-boundary authorization.
// Test-only external harness: runs the built Tauri/Wry/WebKitGTK binary and the
// untouched production companion-turn plugin on an owned invisible Xvfb display
// with isolated HOME/XDG. No IPC/ACL, test hook or test-only shipping code.
// Via the normal companion-turn command, each selected window (main/overlay)
// completes handshake + Start/End after a real reload and a real navigation,
// with the previous credential rejected before the new document registers.
// Fixture pages are unique per window and do not import the chat turn signal.
// Credentials, proofs and tokens stay in memory and are never printed.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { waitForInspectorTargets, connectInspectorTarget } from './inspector.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const COMMAND = 'plugin:companion-turn|companion_turn_boundary';
const WINDOWS = {
	main: { initial: '/app', fixture: '/app/settings/display' },
	overlay: { initial: '/overlay', fixture: '/app/settings/data' }
};
const DOC_INFO = `JSON.stringify({
	href: location.href, pathname: location.pathname, search: location.search, state: document.readyState,
	marker: window.__companionNavMarker === undefined ? null : window.__companionNavMarker,
	windowLabel: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || null,
	navType: (performance.getEntriesByType('navigation')[0] || {}).type || null,
	legacyType: performance.navigation ? performance.navigation.type : null,
	tauri: typeof window.__TAURI_INTERNALS__ !== 'undefined'
})`;

function usageError(message) { const error = new Error(message); error.exitCode = 2; return error; }

function parseArgs(argv) {
	let app = process.env.COMPANION_NAVIGATION_APP || '';
	let timeoutMs = 45000, overallTimeoutMs = 120000, keepState = false;
	let windows = ['main', 'overlay'], windowsArg = null;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const value = () => (++i < argv.length ? argv[i] : (() => { throw usageError(`${arg} requires a value`); })());
		if (arg === '--app') app = value();
		else if (arg === '--timeout-ms') timeoutMs = Number(value());
		else if (arg === '--overall-timeout-ms') overallTimeoutMs = Number(value());
		else if (arg === '--windows') windowsArg = value();
		else if (arg === '--keep-state') keepState = true;
		else if (arg === '--help' || arg === '-h') {
			console.log('Usage: companion-navigation.mjs --app <binary> [--windows main,overlay] [--timeout-ms N] [--keep-state]');
			process.exit(0);
		} else if (!arg.startsWith('-') && !app) app = arg;
		else throw usageError(`unknown argument: ${arg}`);
	}
	if (windowsArg !== null) {
		const selected = windowsArg.split(',');
		if (!selected.length || selected.some((label) => !label) || new Set(selected).size !== selected.length) {
			throw usageError('--windows requires unique, non-empty main/overlay labels');
		}
		windows = selected;
	}
	for (const label of windows) if (!['main', 'overlay'].includes(label)) throw usageError(`unknown window: ${label}`);
	if (!app) throw usageError('--app is required');
	if (!fs.existsSync(path.resolve(app))) throw usageError(`app binary not found: ${app}`);
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(overallTimeoutMs) || overallTimeoutMs <= 0) throw usageError('timeouts must be positive');
	return { app: path.resolve(app), timeoutMs, overallTimeoutMs, keepState, windows };
}

function getFreePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => { const port = server.address()?.port || 0; server.close(() => resolve(port)); });
	});
}

function makeScratch() {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'modora-companion-navigation-'));
	const dirs = {};
	for (const name of ['home', 'config', 'data', 'cache', 'state', 'runtime']) {
		dirs[name] = path.join(base, name); fs.mkdirSync(dirs[name], { recursive: true });
	}
	fs.chmodSync(dirs.runtime, 0o700);
	return { base, dirs };
}

async function startDisplay() {
	for (let n = 160; n >= 90; n -= 1) {
		if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
		const logPath = path.join(os.tmpdir(), `modora-companion-navigation-xvfb-${process.pid}-${n}.log`);
		const fd = fs.openSync(logPath, 'w');
		const child = spawn('Xvfb', [`:${n}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp', '-ac'], { stdio: ['ignore', fd, fd] });
		fs.closeSync(fd);
		child.on('error', () => {});
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			if (fs.existsSync(`/tmp/.X11-unix/X${n}`)) return { display: `:${n}`, child, logPath };
			if (child.exitCode !== null) break;
			await sleep(50);
		}
		try { child.kill('SIGTERM'); } catch {}
		throw new Error(`Xvfb :${n} did not start`);
	}
	throw new Error('could not find a free Xvfb display number (90-160)');
}

function buildEnv(dirs, inspectorPort, display) {
	const env = { ...process.env };
	for (const key of ['WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER']) delete env[key];
	Object.assign(env, {
		HOME: dirs.home, XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data,
		XDG_CACHE_HOME: dirs.cache, XDG_STATE_HOME: dirs.state, XDG_RUNTIME_DIR: dirs.runtime,
		DISPLAY: display, GDK_BACKEND: 'x11', WINIT_UNIX_BACKEND: 'x11',
		LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1', NO_AT_BRIDGE: '1',
		WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${inspectorPort}`,
		HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9',
		https_proxy: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9',
		NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1'
	});
	return env;
}

async function launchApp(options, scratch, display) {
	const inspectorPort = await getFreePort();
	const logPath = path.join(scratch.base, 'app.log');
	const logFd = fs.openSync(logPath, 'a');
	const child = spawn(options.app, [], { cwd: ROOT, env: buildEnv(scratch.dirs, inspectorPort, display), detached: true, stdio: ['ignore', logFd, logFd] });
	fs.closeSync(logFd);
	let exited = false;
	let exitInfo = null;
	child.on('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
	child.on('error', (error) => { exited = true; exitInfo = { error: error.message }; });
	return { inspectorPort, logPath, isAlive: () => !exited, exitInfo: () => exitInfo,
		terminate: async () => {
			if (exited) return;
			try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
			const deadline = Date.now() + 5000;
			while (!exited && Date.now() < deadline) await sleep(50);
			if (!exited) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} await sleep(100); }
		} };
}

function parseJson(value, label) {
	if (typeof value !== 'string') throw new Error(`${label}: expected JSON from page`);
	try { return JSON.parse(value); } catch { throw new Error(`${label}: invalid page JSON`); }
}

async function evalPage(conn, expression, timeoutMs, secret = false) {
	try { return await conn.evaluate(expression, { timeoutMs }); }
	catch { throw new Error(secret ? 'page evaluation failed (request details redacted)' : 'page evaluation failed'); }
}

async function connectForPath(port, targetPath, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let seen = 0;
	while (Date.now() < deadline) {
		try {
			const targets = await waitForInspectorTargets(port, { timeoutMs: Math.min(1000, Math.max(100, deadline - Date.now())), pollMs: 100 });
			seen = targets.length;
			const matches = targets.filter((target) => { try { return new URL(target.url).pathname === targetPath; } catch { return false; } });
			if (matches.length > 1) throw new Error(`ambiguous inspector target for ${targetPath}: ${matches.length} targets`);
			if (matches.length === 1) return await connectInspectorTarget({ port, path: matches[0].path, timeoutMs: Math.min(timeoutMs, 10000) });
		} catch (error) {
			if (/^ambiguous inspector target/.test(error.message)) throw error;
		}
		await sleep(100);
	}
	throw new Error(`no unique inspector target for ${targetPath} within ${timeoutMs} ms (targets seen: ${seen})`);
}

async function waitForReady(conn, label, timeoutMs, predicate) {
	const deadline = Date.now() + timeoutMs;
	let last = null;
	while (Date.now() < deadline) {
		const raw = await evalPage(conn, DOC_INFO, Math.min(3000, Math.max(500, deadline - Date.now())));
		last = parseJson(raw, label);
		if (predicate(last)) return last;
		await sleep(50);
	}
	throw new Error(`${label}: timed out waiting for page state (path=${last?.pathname ?? 'none'}, state=${last?.state ?? 'none'})`);
}

async function waitForReplacement(port, windowLabel, label, expectedPath, expectedSearch, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let conn = null;
	let last = null;
	while (Date.now() < deadline) {
		if (!conn) {
			try { conn = await connectForPath(port, expectedPath, Math.min(5000, Math.max(500, deadline - Date.now()))); }
			catch (error) { if (/^ambiguous inspector target/.test(error.message)) throw error; await sleep(100); continue; }
		}
		try {
			last = parseJson(await evalPage(conn, DOC_INFO, Math.min(2500, Math.max(500, deadline - Date.now()))), `${label} new document`);
			if (last.marker === null && last.windowLabel === windowLabel && last.pathname === expectedPath && last.search === expectedSearch && last.state === 'complete' && last.tauri) {
				return { conn, info: last };
			}
		} catch {
			try { conn.close(); } catch {}
			conn = null;
		}
		await sleep(50);
	}
	if (conn) { try { conn.close(); } catch {} }
	throw new Error(`${label}: timed out waiting for real document replacement at ${expectedPath}${expectedSearch} (last path=${last?.pathname ?? 'none'}, search=${last?.search ?? 'none'}, state=${last?.state ?? 'none'}, window=${last?.windowLabel ?? 'none'}, marker=${last?.marker === null ? 'none' : 'old'})`);
}

async function navigateOrReload(conn, port, windowLabel, label, options, current, kind, targetUrl) {
	const marker = `companion-nav-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const url = kind === 'reload' ? null : new URL(targetUrl, 'tauri://localhost');
	const expectedPath = kind === 'reload' ? current.pathname : url.pathname;
	const expectedSearch = kind === 'reload' ? current.search : url.search;
	await evalPage(conn, `window.__companionNavMarker = ${JSON.stringify(marker)}; true`, Math.min(options.timeoutMs, 5000));
	try {
		await evalPage(conn, kind === 'reload' ? 'location.reload(); true' : `location.assign(${JSON.stringify(targetUrl)}); true`, Math.min(options.timeoutMs, 5000));
	} catch {
		// Navigation destroys the old context; the replacement observer is authoritative.
	}
	try { conn.close(); } catch {}
	const next = await waitForReplacement(port, windowLabel, label, expectedPath, expectedSearch, options.timeoutMs);
	const expectedType = kind === 'reload' ? 'reload' : 'navigate';
	if (next.info.navType !== expectedType) throw new Error(`${label}: expected ${expectedType} navigation, got ${next.info.navType}`);
	return next;
}

function ipcExpression(request) {
	return `(function () {
		window.__companionNavIpc = null;
		try {
			Promise.resolve(window.__TAURI_INTERNALS__.invoke(${JSON.stringify(COMMAND)}, { request: ${JSON.stringify(request)} })).then(
				function (value) { window.__companionNavIpc = { ok: true, value: value }; },
				function (error) { window.__companionNavIpc = { ok: false, error: String(error && error.message ? error.message : error) }; }
			);
		} catch (error) {
			window.__companionNavIpc = { ok: false, error: String(error && error.message ? error.message : error) };
		}
		return true;
	})()`;
}

async function invoke(conn, request, label, timeoutMs) {
	try { await evalPage(conn, ipcExpression(request), Math.min(timeoutMs, 5000), true); }
	catch { throw new Error(`${label}: could not submit companion-turn request`); }
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const raw = await evalPage(conn, 'JSON.stringify(window.__companionNavIpc ?? null)', Math.min(2000, Math.max(500, deadline - Date.now())), true);
		const result = parseJson(raw, label);
		if (result !== null) {
			if (typeof result === 'object' && typeof result.ok === 'boolean') return result;
			throw new Error(`${label}: malformed companion-turn response`);
		}
		await sleep(25);
	}
	throw new Error(`${label}: companion-turn request timed out`);
}

const SAFE_HOST_CODES = new Set(['E_UNAUTHORIZED', 'E_STORAGE']);
function scrubHostError(value) { return SAFE_HOST_CODES.has(value) ? value : 'non-code error (details redacted)'; }

async function handshake(conn, label, timeoutMs) {
	const challenge = await invoke(conn, { action: 'challenge' }, `${label} challenge`, timeoutMs);
	if (!challenge.ok || challenge.value?.action !== 'challenge' || typeof challenge.value.proof !== 'string' || !challenge.value.proof) {
		throw new Error(`${label}: challenge rejected (${challenge.ok ? 'malformed' : scrubHostError(challenge.error)})`);
	}
	const confirm = await invoke(conn, { action: 'confirm', proof: challenge.value.proof }, `${label} confirm`, timeoutMs);
	if (!confirm.ok || confirm.value?.action !== 'confirm' || typeof confirm.value.credential !== 'string' || !confirm.value.credential) {
		throw new Error(`${label}: confirm rejected (${confirm.ok ? 'malformed' : scrubHostError(confirm.error)})`);
	}
	return confirm.value.credential;
}

async function startTurn(conn, credential, label, timeoutMs) {
	const start = await invoke(conn, { action: 'start', credential }, `${label} start`, timeoutMs);
	if (!start.ok || start.value?.action !== 'start' || typeof start.value.token !== 'string' || !start.value.token) {
		throw new Error(`${label}: start rejected (${start.ok ? 'malformed' : scrubHostError(start.error)})`);
	}
	return start.value.token;
}

async function endTurn(conn, credential, token, label, timeoutMs) {
	const end = await invoke(conn, { action: 'end', credential, token }, `${label} end`, timeoutMs);
	if (!end.ok || end.value?.action !== 'end') {
		throw new Error(`${label}: end rejected (${end.ok ? 'malformed' : scrubHostError(end.error)})`);
	}
}

async function expectRejected(conn, request, label, timeoutMs) {
	const result = await invoke(conn, request, label, timeoutMs);
	if (!result.ok) {
		const code = scrubHostError(result.error);
		if (code !== 'E_UNAUTHORIZED') throw new Error(`${label}: expected E_UNAUTHORIZED, got ${code}`);
		return;
	}
	throw new Error(`${label}: expected E_UNAUTHORIZED, but the host accepted the request`);
}

async function completeTurn(conn, credential, label, timeoutMs) {
	const token = await startTurn(conn, credential, label, timeoutMs);
	await endTurn(conn, credential, token, label, timeoutMs);
	return token;
}

async function verifyWindow(label, app, options, connections) {
	const fixturePath = WINDOWS[label].fixture;
	const initialPath = WINDOWS[label].initial;
	const connect = async (targetPath) => {
		const conn = await connectForPath(app.inspectorPort, targetPath, options.timeoutMs);
		connections.push(conn);
		return conn;
	};
	const initial = await connect(initialPath);
	await waitForReady(initial, `${label} initial`, options.timeoutMs, (info) => info.windowLabel === label && info.state === 'complete' && info.pathname === initialPath && info.tauri);
	let page = await navigateOrReload(initial, app.inspectorPort, label, `${label} fixture navigation`, options, { pathname: initialPath, search: '' }, 'navigate', fixturePath);
	await waitForReady(page.conn, `${label} fixture A`, options.timeoutMs, (info) => info.windowLabel === label && info.state === 'complete' && info.pathname === fixturePath && info.search === '' && info.marker === null);
	const credentialA = await handshake(page.conn, `${label} fixture A`, options.timeoutMs);
	await completeTurn(page.conn, credentialA, `${label} fixture A`, options.timeoutMs);

	const docA = page.info;
	page = await navigateOrReload(page.conn, app.inspectorPort, label, `${label} reload`, options, docA, 'reload', null);
	await expectRejected(page.conn, { action: 'start', credential: credentialA }, `${label} old credential after reload`, options.timeoutMs);
	const credentialB = await handshake(page.conn, `${label} reload fixture`, options.timeoutMs);
	if (credentialB === credentialA) throw new Error(`${label}: fresh document kept the retired credential`);
	await completeTurn(page.conn, credentialB, `${label} reload fixture`, options.timeoutMs);
	await expectRejected(page.conn, { action: 'start', credential: credentialA }, `${label} retired credential after fresh registration`, options.timeoutMs);

	// Confirmed navigation to another URL: old credential retired before registration.
	const docB = page.info;
	page = await navigateOrReload(page.conn, app.inspectorPort, label, `${label} navigation`, options, docB, 'navigate', `${fixturePath}?companion-nav=second`);
	await expectRejected(page.conn, { action: 'start', credential: credentialB }, `${label} old credential after navigation`, options.timeoutMs);
	const credentialC = await handshake(page.conn, `${label} navigation fixture`, options.timeoutMs);
	if (credentialC === credentialB || credentialC === credentialA) throw new Error(`${label}: navigation document did not rotate the credential`);
	await completeTurn(page.conn, credentialC, `${label} navigation fixture`, options.timeoutMs);
	return { label, reload: 'ok', navigation: 'ok', freshTurn: 'ok' };
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const scratch = makeScratch();
	let display = null, app = null;
	const connections = [];
	let watchdog = null;
	try {
		display = await startDisplay();
		app = await launchApp(options, scratch, display.display);
		const overall = new Promise((_, reject) => {
			watchdog = setTimeout(() => reject(new Error(`overall timeout after ${options.overallTimeoutMs} ms`)), options.overallTimeoutMs);
			watchdog.unref?.();
		});
		const run = (async () => {
			await waitForInspectorTargets(app.inspectorPort, { timeoutMs: options.timeoutMs, pollMs: 100 });
			const results = [];
			for (const label of options.windows) {
				if (!app.isAlive()) throw new Error(`app exited before ${label} checks (${JSON.stringify(app.exitInfo())})`);
				results.push(await verifyWindow(label, app, options, connections));
			}
			if (!app.isAlive()) throw new Error(`app exited during checks (${JSON.stringify(app.exitInfo())})`);
			return results;
		})();
		const results = await Promise.race([run, overall]);
		for (const result of results) console.log(`PASS ${result.label}: reload and navigation retirement, fresh handshake Start/End`);
		console.log(`companion-navigation: ${results.length}/${results.length} windows passed (WebKitGTK real page load)`);
	} catch (error) {
		console.error(`FAIL companion-navigation: ${error.message}`);
		if (app && !app.isAlive()) console.error(`app exit: ${JSON.stringify(app.exitInfo())}`);
		if (app?.logPath) console.error(`app log: ${app.logPath}`);
		process.exitCode = 1;
	} finally {
		if (watchdog) clearTimeout(watchdog);
		for (const conn of connections) { try { conn.close(); } catch {} }
		if (app) await app.terminate();
		if (display?.child) {
			try { display.child.kill('SIGTERM'); } catch {}
			await sleep(100);
			if (display.logPath) { try { fs.rmSync(display.logPath, { force: true }); } catch {} }
		}
		if (options.keepState) console.error(`kept scratch state: ${scratch.base}`);
		else { try { fs.rmSync(scratch.base, { recursive: true, force: true }); } catch {} }
	}
}

main().catch((error) => {
	console.error(`FAIL companion-navigation: ${error.message}`);
	process.exitCode = error.exitCode ?? 1;
});
