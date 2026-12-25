#!/usr/bin/env node
// Modora Linux/CachyOS regression smoke test.
//
// Launches the REAL built WebKitGTK app (binary or extracted AppImage AppRun)
// on an invisible Xvfb display, with isolated HOME/XDG profile directories and
// local mock LLM/TTS servers. Drives the app through WebKitGTK's remote
// inspector (WEBKIT_INSPECTOR_HTTP_SERVER) instead of Chromium/Playwright.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	thresholdsFromEnv,
	summarizeIntervals,
	evaluateStall,
	combineStall,
	verboseFailureOutputs,
	evaluateDeveloperFps,
	evaluateOverlayGhosting,
	buildSummary,
	formatHumanSummary
} from './lib.mjs';
import { waitForInspectorTarget, connectInspectorTarget } from './inspector.mjs';
import { startMockServer, REPLY_DIALOGUE_MARKER } from './mock-server.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '../..');
const DISPLAY_WIDTH = 1280;
const DISPLAY_HEIGHT = 800;

const CASE_TITLES = {
	1: 'Settings open/back (first-run clean profile)',
	2: 'Overlay ghosting',
	3: 'Bluetooth A2DP',
	4: 'Developer Tools FPS',
	5: 'Microphone without hang',
	6: 'First message without freeze'
};

const startedAt = new Date();
const thresholdsInfo = thresholdsFromEnv(process.env);
const thresholds = thresholdsInfo.thresholds;
const verbose = process.env.SMOKE_VERBOSE === '1';
for (const warning of thresholdsInfo.warnings) {
	console.error(`[linux-smoke] warning: ${warning}`);
}

function parseArgValue(argv, index, flag) {
	if (index + 1 >= argv.length) throw new Error(`${flag} requires a value`);
	return argv[index + 1];
}

const args = process.argv.slice(2);
let appPath = process.env.SMOKE_APP || '';
let jsonPath = process.env.SMOKE_JSON || '';
let keepState = process.env.SMOKE_KEEP_STATE === '1';
for (let i = 0; i < args.length; i += 1) {
	const arg = args[i];
	if (arg === '--app') {
		appPath = parseArgValue(args, i, arg);
		i += 1;
	} else if (arg.startsWith('--app=')) {
		appPath = arg.slice('--app='.length);
	} else if (arg === '--json') {
		jsonPath = parseArgValue(args, i, arg);
		i += 1;
	} else if (arg.startsWith('--json=')) {
		jsonPath = arg.slice('--json='.length);
	} else if (arg === '--keep-state') {
		keepState = true;
	} else if (arg === '--wayland') {
		process.env.SMOKE_WAYLAND = '1';
	} else if (arg === '--help' || arg === '-h') {
		console.log('Usage: tools/linux-smoke/smoke.mjs --app <binary-or-AppRun> [--json <path>] [--keep-state] [--wayland]');
		process.exit(0);
	} else {
		console.error(`[linux-smoke] unknown argument: ${arg}`);
		process.exit(2);
	}
}

if (!jsonPath) {
	jsonPath = path.join(os.tmpdir(), `modora-linux-smoke-${Date.now()}.json`);
}
jsonPath = path.resolve(jsonPath);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'modora-linux-smoke-'));
const caseResults = new Map();
const notes = [];
const artifacts = {};
const sessions = [];
let xvfbProcess = null;
let xvfbDisplay = null;
let swayProcess = null;
const extraTempDirs = [];
let mockServer = null;
let fatalError = null;
let displayInfo = null;
let captureTool = null;
let selftestResult = null;
let sinkInfo = { sink: null, profile: null, error: 'not checked yet' };
let platformLog = null;
let a2dpLog = null;

function pathExists(executable) {
	for (const directory of (process.env.PATH || '').split(':')) {
		if (!directory) continue;
		const candidate = path.join(directory, executable);
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

function runCmd(command, commandArgs, { env = process.env, cwd, timeoutMs = 10000 } = {}) {
	const result = spawnSync(command, commandArgs, {
		env,
		cwd,
		encoding: 'utf8',
		timeout: timeoutMs,
		maxBuffer: 16 * 1024 * 1024
	});
	return {
		ok: !result.error && result.status === 0,
		status: result.status,
		signal: result.signal,
		error: result.error,
		stdout: result.stdout || '',
		stderr: result.stderr || ''
	};
}

function readOsRelease() {
	try {
		const content = fs.readFileSync('/etc/os-release', 'utf8');
		const values = {};
		for (const line of content.split('\n')) {
			const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
			if (!match) continue;
			values[match[1]] = match[2].replace(/^["']|["']$/g, '');
		}
		return {
			prettyName: values.PRETTY_NAME || values.NAME || 'unknown',
			id: values.ID || 'unknown',
			idLike: values.ID_LIKE || ''
		};
	} catch {
		return { prettyName: 'unknown', id: 'unknown', idLike: '' };
	}
}

function getFreePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

function recordCase(id, result) {
	caseResults.set(id, { id, title: CASE_TITLES[id], ...result });
}

function persistArtifact(name, content) {
	try {
		const base = jsonPath.replace(/\.json$/i, '');
		const file = `${base}-${name}`;
		fs.writeFileSync(file, content);
		artifacts[name] = file;
		return file;
	} catch {
		return null;
	}
}

function readFileSafe(file) {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return '';
	}
}

function parseLogSummary(logText) {
	const platformMatches = [...logText.matchAll(/^\[platform_env\] INFO (.+)$/gm)];
	const a2dpMatches = [...logText.matchAll(/^\[linux_a2dp\] INFO (.+)$/gm)];
	return {
		platform: platformMatches.length ? `[platform_env] INFO ${platformMatches.at(-1)[1]}` : null,
		a2dp: a2dpMatches.length ? `[linux_a2dp] INFO ${a2dpMatches.at(-1)[1]}` : null
	};
}

async function pollUntil(fn, { timeoutMs = 15000, intervalMs = 200, description = 'condition', session = null } = {}) {
	const deadline = Date.now() + timeoutMs;
	let lastError = null;
	let lastValue = null;
	while (Date.now() < deadline) {
		if (session && session.unexpectedExit) {
			throw new Error(
				`app exited unexpectedly (code=${session.exitInfo?.code}, signal=${session.exitInfo?.signal}) while waiting for ${description}`
			);
		}
		try {
			const value = await fn();
			lastValue = value;
			if (value) return value;
		} catch (error) {
			lastError = error;
			if (session && session.unexpectedExit) {
				throw new Error(
					`app exited unexpectedly (code=${session.exitInfo?.code}, signal=${session.exitInfo?.signal}) while waiting for ${description}: ${error.message}`
				);
			}
		}
		await sleep(intervalMs);
	}
	const detail = lastError ? `: ${lastError.message}` : ` (last value: ${JSON.stringify(lastValue)})`;
	throw new Error(`timed out after ${timeoutMs} ms waiting for ${description}${detail}`);
}

async function evaluate(session, expression, options = {}) {
	if (!session.main) throw new Error('main inspector connection is unavailable');
	try {
		return await session.main.evaluate(expression, options);
	} catch (error) {
		if (session.unexpectedExit) {
			throw new Error(
				`app exited unexpectedly (code=${session.exitInfo?.code}, signal=${session.exitInfo?.signal}) during evaluate: ${error.message}`
			);
		}
		throw error;
	}
}

function findCaptureTool() {
	if (process.env.SMOKE_WAYLAND === '1' || process.env.SMOKE_USE_REAL_DISPLAY === '1') {
		if (pathExists('grim') && (pathExists('magick') || pathExists('convert'))) return 'grim';
		return null;
	}
	if (pathExists('import')) return 'import';
	if (pathExists('ffmpeg')) return 'ffmpeg';
	return null;
}

function createShortWaylandRuntimeDir() {
	const local = path.join(scratch, 'sway-runtime');
	// sway creates both wayland-1 and sway-ipc.<uid>.<pid>.sock; both must fit
	// in sockaddr_un.sun_path (108 bytes), so use a short /tmp dir if the
	// scratch path is long.
	const longestIpc = path.join(local, 'sway-ipc.1000.2147483647.sock');
	if (longestIpc.length < 100) {
		fs.mkdirSync(local, { recursive: true });
		fs.chmodSync(local, 0o700);
		return { dir: local, temp: false };
	}
	const dir = fs.mkdtempSync('/tmp/modora-sway-');
	fs.chmodSync(dir, 0o700);
	extraTempDirs.push(dir);
	return { dir, temp: true };
}

async function startHeadlessSway() {
	const sway = pathExists('sway');
	if (!sway) throw new Error('sway is not installed (needed for SMOKE_WAYLAND=1)');
	const runtime = createShortWaylandRuntimeDir();
	const swayHome = path.join(scratch, 'sway-home');
	const configHome = path.join(swayHome, 'config');
	fs.mkdirSync(configHome, { recursive: true });
	const configPath = path.join(scratch, 'sway.conf');
	fs.writeFileSync(
		configPath,
		[
			`output HEADLESS-1 mode ${DISPLAY_WIDTH}x${DISPLAY_HEIGHT}`,
			'xwayland disable',
			'for_window [title="Modora Companion"] floating enable',
			'for_window [title="Modora Companion"] resize set 400 600',
			'for_window [title="Modora Companion"] move position 0 0',
			''
		].join('\n')
	);
	const renderer = process.env.SMOKE_WAYLAND_RENDERER || 'gles2';
	const logPath = path.join(scratch, 'sway.log');
	const logFd = fs.openSync(logPath, 'a');
	const env = { ...process.env };
	delete env.WAYLAND_DISPLAY;
	delete env.DISPLAY;
	delete env.DBUS_SESSION_BUS_ADDRESS;
	delete env.NOTIFY_SOCKET;
	env.HOME = swayHome;
	env.XDG_CONFIG_HOME = configHome;
	env.XDG_RUNTIME_DIR = runtime.dir;
	env.WLR_BACKENDS = 'headless';
	env.WLR_HEADLESS_OUTPUTS = '1';
	env.WLR_RENDERER = renderer;
	env.WLR_LIBINPUT_NO_DEVICES = '1';
	swayProcess = spawn(sway, ['-c', configPath, '-d'], {
		env,
		stdio: ['ignore', logFd, logFd]
	});
	fs.closeSync(logFd);
	swayProcess.on('error', () => {});
	let socketName = null;
	for (let i = 0; i < 60; i += 1) {
		if (swayProcess.exitCode !== null) {
			throw new Error(`sway exited early: ${readFileSafe(logPath).trim()}`);
		}
		try {
			const found = fs
				.readdirSync(runtime.dir)
				.find((name) => name.startsWith('wayland-') && !name.endsWith('.lock'));
			if (found) {
				socketName = found;
				break;
			}
		} catch {
			// runtime directory may not be ready yet
		}
		await sleep(100);
	}
	if (!socketName) {
		throw new Error(`sway did not create a Wayland socket: ${readFileSafe(logPath).trim()}`);
	}
	await sleep(300);
	if (swayProcess.exitCode !== null) {
		throw new Error(`sway exited during startup: ${readFileSafe(logPath).trim()}`);
	}
	const waylandDisplay = path.join(runtime.dir, socketName);
	return {
		mode: 'sway-headless',
		display: null,
		waylandDisplay,
		runtimeDir: runtime.dir,
		renderer,
		width: DISPLAY_WIDTH,
		height: DISPLAY_HEIGHT,
		description: `headless sway (${renderer}) ${DISPLAY_WIDTH}x${DISPLAY_HEIGHT} (${waylandDisplay}, invisible)`
	};
}

async function startXvfb() {
	const xvfb = pathExists('Xvfb');
	if (!xvfb) throw new Error('Xvfb is not installed (Xvfb missing from PATH)');
	let displayNumber = null;
	for (let n = 90; n <= 160; n += 1) {
		if (!fs.existsSync(`/tmp/.X11-unix/X${n}`) && !fs.existsSync(`/tmp/.X${n}-lock`)) {
			displayNumber = n;
			break;
		}
	}
	if (displayNumber === null) throw new Error('could not find a free Xvfb display number (90-160)');
	const logPath = path.join(scratch, 'xvfb.log');
	const logFd = fs.openSync(logPath, 'a');
	xvfbProcess = spawn(xvfb, [`:${displayNumber}`, '-screen', '0', `${DISPLAY_WIDTH}x${DISPLAY_HEIGHT}x24`, '-nolisten', 'tcp', '-ac'], {
		stdio: ['ignore', logFd, logFd]
	});
	fs.closeSync(logFd);
	xvfbProcess.on('error', () => {});
	for (let i = 0; i < 50; i += 1) {
		if (fs.existsSync(`/tmp/.X11-unix/X${displayNumber}`)) break;
		if (xvfbProcess.exitCode !== null) {
			throw new Error(`Xvfb exited early: ${readFileSafe(logPath).trim()}`);
		}
		await sleep(100);
	}
	if (!fs.existsSync(`/tmp/.X11-unix/X${displayNumber}`)) {
		throw new Error(`Xvfb :${displayNumber} did not create its X socket: ${readFileSafe(logPath).trim()}`);
	}
	xvfbDisplay = `:${displayNumber}`;
	return {
		mode: 'xvfb',
		display: xvfbDisplay,
		width: DISPLAY_WIDTH,
		height: DISPLAY_HEIGHT,
		description: `Xvfb ${xvfbDisplay} ${DISPLAY_WIDTH}x${DISPLAY_HEIGHT} (invisible)`
	};
}

function currentDisplayInfo() {
	return {
		mode: 'current',
		display: process.env.DISPLAY || null,
		width: null,
		height: null,
		description: `current Hyprland session (display=${process.env.DISPLAY ?? 'unset'}, wayland=${process.env.WAYLAND_DISPLAY ?? 'unset'})`
	};
}

function pngDimensions(buffer) {
	if (buffer.length < 24) return null;
	if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
	return {
		width: buffer.readUInt32BE(16),
		height: buffer.readUInt32BE(20)
	};
}

function captureScreen(info, frameName = 'frame') {
	if (info.mode === 'current' || info.mode === 'sway-headless') {
		const grim = pathExists('grim');
		const convert = pathExists('magick') || pathExists('convert');
		if (!grim || !convert) return null;
		const pngFile = path.join(scratch, `${frameName}.png`);
		const captureEnv = { ...process.env };
		if (info.mode === 'sway-headless') {
			captureEnv.WAYLAND_DISPLAY = info.waylandDisplay;
			captureEnv.XDG_RUNTIME_DIR = info.runtimeDir;
			delete captureEnv.DISPLAY;
		}
		const grimResult = runCmd(grim, [pngFile], { env: captureEnv, timeoutMs: 10000 });
		if (!grimResult.ok) return null;
		const png = fs.readFileSync(pngFile);
		const dims = pngDimensions(png);
		if (!dims) return null;
		const raw = spawnSync(convert, [pngFile, '-depth', '8', 'rgb:-'], {
			env: process.env,
			maxBuffer: dims.width * dims.height * 3 + 1024 * 1024,
			timeout: 15000
		});
		if (raw.error || raw.status !== 0) return null;
		if (raw.stdout.length !== dims.width * dims.height * 3) return null;
		return { width: dims.width, height: dims.height, pixels: raw.stdout, method: 'grim' };
	}

	const env = { ...process.env, DISPLAY: info.display };
	if (captureTool === 'import') {
		const result = spawnSync('import', ['-window', 'root', '-depth', '8', 'rgb:-'], {
			env,
			maxBuffer: info.width * info.height * 3 + 1024 * 1024,
			timeout: 15000
		});
		if (!result.error && result.status === 0 && result.stdout.length === info.width * info.height * 3) {
			return { width: info.width, height: info.height, pixels: result.stdout, method: 'import' };
		}
	}
	if (captureTool === 'ffmpeg' || captureTool === 'import') {
		const result = spawnSync(
			'ffmpeg',
			[
				'-loglevel',
				'error',
				'-f',
				'x11grab',
				'-video_size',
				`${info.width}x${info.height}`,
				'-i',
				info.display,
				'-frames:v',
				'1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			],
			{ env, maxBuffer: info.width * info.height * 3 + 1024 * 1024, timeout: 15000 }
		);
		if (!result.error && result.status === 0 && result.stdout.length === info.width * info.height * 3) {
			return { width: info.width, height: info.height, pixels: result.stdout, method: 'ffmpeg' };
		}
	}
	return null;
}

function pixelDifference(a, b, offset) {
	return (
		Math.abs(a[offset] - b[offset]) +
		Math.abs(a[offset + 1] - b[offset + 1]) +
		Math.abs(a[offset + 2] - b[offset + 2])
	);
}

function analyzeGhosting(before, background, after, rect, diffThreshold = 30) {
	if (
		!before ||
		!background ||
		!after ||
		before.width !== after.width ||
		before.height !== after.height ||
		before.width !== background.width ||
		before.height !== background.height
	) {
		return { oldAvatarPixels: 0, residualPixels: 0, bbox: null };
	}
	const x0 = Math.max(0, rect.x);
	const y0 = Math.max(0, rect.y + Math.floor(rect.height * 0.03));
	const x1 = Math.min(before.width, rect.x + rect.width);
	const y1 = Math.min(before.height, rect.y + rect.height - 140);
	let oldAvatarPixels = 0;
	let residualPixels = 0;
	let minX = before.width;
	let minY = before.height;
	let maxX = -1;
	let maxY = -1;
	for (let y = y0; y < y1; y += 1) {
		for (let x = x0; x < x1; x += 1) {
			const offset = (y * before.width + x) * 3;
			if (pixelDifference(before.pixels, background.pixels, offset) > diffThreshold) {
				oldAvatarPixels += 1;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
				if (pixelDifference(after.pixels, background.pixels, offset) > diffThreshold) {
					residualPixels += 1;
				}
			}
		}
	}
	return {
		oldAvatarPixels,
		residualPixels,
		bbox: oldAvatarPixels > 0 ? [minX, minY, maxX, maxY] : null
	};
}

function countChangedPixels(a, b, rect, threshold = 20) {
	if (!a || !b) return 0;
	const x0 = Math.max(0, rect.x);
	const y0 = Math.max(0, rect.y + Math.floor(rect.height * 0.03));
	const x1 = Math.min(a.width, rect.x + rect.width);
	const y1 = Math.min(a.height, rect.y + rect.height - 140);
	let changed = 0;
	for (let y = y0; y < y1; y += 1) {
		for (let x = x0; x < x1; x += 1) {
			const offset = (y * a.width + x) * 3;
			if (pixelDifference(a.pixels, b.pixels, offset) > threshold) changed += 1;
		}
	}
	return changed;
}

function buildAppEnv(dirs, inspectorPort) {
	const env = { ...process.env };
	delete env.WAYLAND_DISPLAY;
	delete env.DBUS_SESSION_BUS_ADDRESS;
	delete env.PULSE_SERVER;
	if (displayInfo.mode === 'sway-headless') {
		delete env.DISPLAY;
		env.WAYLAND_DISPLAY = displayInfo.waylandDisplay;
		env.GDK_BACKEND = 'wayland';
		env.XDG_SESSION_TYPE = 'wayland';
	} else if (displayInfo.mode === 'xvfb') {
		env.DISPLAY = displayInfo.display;
		env.GDK_BACKEND = 'x11';
		env.WINIT_UNIX_BACKEND = 'x11';
	} else {
		env.GDK_BACKEND = env.GDK_BACKEND || 'x11';
	}
	env.HOME = dirs.home;
	env.XDG_CONFIG_HOME = dirs.config;
	env.XDG_DATA_HOME = dirs.data;
	env.XDG_CACHE_HOME = dirs.cache;
	env.XDG_STATE_HOME = dirs.state;
	env.XDG_RUNTIME_DIR = dirs.runtime;
	env.NO_AT_BRIDGE = '1';
	env.WEBKIT_INSPECTOR_HTTP_SERVER = `127.0.0.1:${inspectorPort}`;
	env.GST_DEBUG_NO_COLOR = '1';
	if (!env.GST_DEBUG) env.GST_DEBUG = 'modora-a2dp-compat:4';
	else if (!env.GST_DEBUG.includes('modora-a2dp-compat')) env.GST_DEBUG = `${env.GST_DEBUG},modora-a2dp-compat:4`;

	if (process.env.SMOKE_ALLOW_NETWORK !== '1') {
		env.HTTPS_PROXY = 'http://127.0.0.1:9';
		env.HTTP_PROXY = 'http://127.0.0.1:9';
		env.https_proxy = 'http://127.0.0.1:9';
		env.http_proxy = 'http://127.0.0.1:9';
		env.NO_PROXY = '127.0.0.1,localhost,::1';
		env.no_proxy = '127.0.0.1,localhost,::1';
	}

	const hostRuntime = process.env.XDG_RUNTIME_DIR;
	const hostPulseSocket = hostRuntime ? path.join(hostRuntime, 'pulse', 'native') : null;
	if (process.env.SMOKE_NO_HOST_AUDIO !== '1' && hostPulseSocket && fs.existsSync(hostPulseSocket)) {
		env.PULSE_SERVER = `unix:${hostPulseSocket}`;
	}
	return env;
}

function makeIsolatedDirs(name) {
	const base = path.join(scratch, name);
	const dirs = {
		base,
		home: path.join(base, 'home'),
		config: path.join(base, 'config'),
		data: path.join(base, 'data'),
		cache: path.join(base, 'cache'),
		state: path.join(base, 'state'),
		runtime: path.join(base, 'runtime')
	};
	for (const directory of Object.values(dirs)) fs.mkdirSync(directory, { recursive: true });
	fs.chmodSync(dirs.runtime, 0o700);
	return dirs;
}

async function launchApp(name) {
	const inspectorPort = await getFreePort();
	const dirs = makeIsolatedDirs(name);
	const logPath = path.join(scratch, `${name}.log`);
	const env = buildAppEnv(dirs, inspectorPort);
	const fd = fs.openSync(logPath, 'a');
	const child = spawn(appPath, [], {
		cwd: ROOT,
		env,
		detached: true,
		stdio: ['ignore', fd, fd]
	});
	fs.closeSync(fd);

	const session = {
		name,
		dirs,
		logPath,
		inspectorPort,
		child,
		pid: child.pid,
		exited: false,
		exitInfo: null,
		terminating: false,
		unexpectedExit: false,
		main: null,
		connections: []
	};
	sessions.push(session);
	child.on('exit', (code, signal) => {
		session.exited = true;
		session.exitInfo = { code, signal, at: Date.now() };
		if (!session.terminating) session.unexpectedExit = true;
	});
	child.on('error', (error) => {
		session.exited = true;
		session.exitInfo = { code: null, signal: null, error: error.message, at: Date.now() };
		if (!session.terminating) session.unexpectedExit = true;
	});

	session.isAlive = () => !session.exited;
	session.terminate = async () => {
		session.terminating = true;
		for (const connection of session.connections) {
			try {
				connection.close();
			} catch {
				// ignore
			}
		}
		if (session.exited) return session.exitInfo;
		try {
			process.kill(-session.pid, 'SIGTERM');
		} catch {
			try {
				session.child.kill('SIGTERM');
			} catch {
				// ignore
			}
		}
		for (let i = 0; i < 30 && !session.exited; i += 1) await sleep(100);
		if (!session.exited) {
			try {
				process.kill(-session.pid, 'SIGKILL');
			} catch {
				// ignore
			}
			for (let i = 0; i < 20 && !session.exited; i += 1) await sleep(100);
		}
		return session.exitInfo;
	};

	const mainTarget = await waitForInspectorTarget(inspectorPort, '/app', {
		timeoutMs: thresholds.startupTimeoutMs
	});
	const mainConn = await connectInspectorTarget({
		port: inspectorPort,
		path: mainTarget.path,
		timeoutMs: thresholds.startupTimeoutMs
	});
	session.connections.push(mainConn);
	session.main = mainConn;
	await pollUntil(
		async () => (await evaluate(session, `document.readyState === 'complete' && document.body.innerText.length > 0`)) === true,
		{ description: 'main window to finish loading', timeoutMs: 20000, session }
	);
	return session;
}

async function waitForOnboardingTitle(session, expected, { prefix = false } = {}) {
	await pollUntil(
		async () => {
			const title = await evaluate(session, `(document.querySelector('.ob-title')?.textContent || '').trim()`);
			return prefix ? title.startsWith(expected) : title === expected;
		},
		{ description: `onboarding step "${expected}"`, timeoutMs: 10000, session }
	);
}

async function clickButtonByText(session, text, { exact = true, includes = false } = {}) {
	const expression = `(() => {
		const buttons = [...document.querySelectorAll('button')];
		const b = buttons.find((el) => {
			const label = (el.textContent || '').trim();
			${includes ? `return label.includes(${JSON.stringify(text)});` : exact ? `return label === ${JSON.stringify(text)};` : `return label.includes(${JSON.stringify(text)});`}
		});
		if (!b) throw new Error('button not found: ' + ${JSON.stringify(text)});
		if (b.disabled) throw new Error('button is disabled: ' + ${JSON.stringify(text)});
		b.click();
		return 'clicked';
	})()`;
	await evaluate(session, expression);
	await sleep(120);
}

async function clickAria(session, label) {
	const expression = `(() => {
		const list = [...document.querySelectorAll(${JSON.stringify(`[aria-label=${JSON.stringify(label)}]`)})];
		if (list.length === 0) throw new Error('element not found: ' + ${JSON.stringify(label)});
		const visible = list.find((el) => !el.closest('[inert]') && el.getClientRects().length > 0) || list[0];
		const labelNow = visible.getAttribute('aria-label');
		const canClick = visible.getAttribute('aria-disabled');
		if (visible.disabled || canClick === 'true') throw new Error('element is disabled: ' + labelNow);
		visible.click();
		return 'clicked';
	})()`;
	await evaluate(session, expression);
	await sleep(120);
}

async function setInputValue(session, selector, value) {
	const expression = `(() => {
		const el = document.querySelector(${JSON.stringify(selector)});
		if (!el) throw new Error('input not found: ' + ${JSON.stringify(selector)});
		const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
		setter.call(el, ${JSON.stringify(value)});
		el.dispatchEvent(new Event('input', { bubbles: true }));
		el.dispatchEvent(new Event('change', { bubbles: true }));
		return el.value;
	})()`;
	return evaluate(session, expression);
}

async function selectProvider(session, name) {
	await evaluate(
		session,
		`(() => {
			const b = document.querySelector('.services-step .dropdown-trigger');
			if (!b) throw new Error('provider dropdown trigger not found');
			b.click();
			return 'opened';
		})()`
	);
	await pollUntil(
		async () =>
			(await evaluate(
				session,
				`[...document.querySelectorAll('[role="menuitem"], .provider-item')].some((el) => (el.textContent || '').includes(${JSON.stringify(name)}))`
			)) === true,
		{ description: `provider option "${name}"`, timeoutMs: 5000, session }
	);
	await evaluate(
		session,
		`(() => {
			const item = [...document.querySelectorAll('[role="menuitem"], .provider-item')].find((el) => (el.textContent || '').includes(${JSON.stringify(name)}));
			if (!item) throw new Error('provider option not found: ' + ${JSON.stringify(name)});
			item.click();
			return 'selected';
		})()`
	);
	await sleep(350);
}

async function completeOnboarding(session, { mockUrl = null } = {}) {
	await pollUntil(
		async () => (await evaluate(session, `document.body.innerText.includes('Get started')`)) === true,
		{ description: 'clean-profile onboarding modal', timeoutMs: 15000, session }
	);
	await clickButtonByText(session, 'Get started');
	await waitForOnboardingTitle(session, 'Choose your avatar');
	await clickButtonByText(session, 'Next');
	await waitForOnboardingTitle(session, 'Name your companion');
	await clickButtonByText(session, 'Next');
	await waitForOnboardingTitle(session, 'Choose your mode');
	await clickButtonByText(session, 'Next');
	await waitForOnboardingTitle(session, 'Connect a chat model');

	if (mockUrl) {
		await selectProvider(session, 'OpenAI-Compatible');
		await setInputValue(session, '.services-step input[placeholder^="https://api.openai.com"]', `${mockUrl}/v1`);
		await setInputValue(session, '.services-step input[placeholder^="Model (e.g."]', 'mock-chat');
		await sleep(150);
		const chatNext = JSON.parse(
			await evaluate(
				session,
				`(() => { const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim().startsWith('Next')); return JSON.stringify({ disabled: !b || b.disabled }); })()`
			)
		);
		if (chatNext.disabled) throw new Error('onboarding chat Next stayed disabled after configuring the mock LLM');
		await clickButtonByText(session, 'Next');
		await waitForOnboardingTitle(session, 'Want to hear them?');
		await evaluate(
			session,
			`(() => {
				const sw = document.querySelector('[role="switch"][aria-label="Spoken replies"]');
				if (!sw) throw new Error('Spoken replies switch not found');
				sw.click();
				return 'toggled';
			})()`
		);
		await pollUntil(
			async () => (await evaluate(session, `Boolean(document.querySelector('.services-step .dropdown-trigger'))`)) === true,
			{ description: 'TTS provider dropdown', timeoutMs: 5000, session }
		);
		await selectProvider(session, 'Local TTS');
		await setInputValue(
			session,
			'.services-step input[placeholder^="http://localhost:8880"]',
			`${mockUrl}/v1/`
		);
		await sleep(150);
		const voiceNext = JSON.parse(
			await evaluate(
				session,
				`(() => { const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim().startsWith('Next')); return JSON.stringify({ disabled: !b || b.disabled }); })()`
			)
		);
		if (voiceNext.disabled) throw new Error('onboarding voice Next stayed disabled after configuring the mock TTS');
		await clickButtonByText(session, 'Next');
	} else {
		await clickButtonByText(session, 'Set up later');
		await waitForOnboardingTitle(session, 'Want to hear them?');
		await clickButtonByText(session, 'Set up later');
	}

	await waitForOnboardingTitle(session, 'Meet ', { prefix: true });
	await evaluate(
		session,
		`(() => {
			const b = [...document.querySelectorAll('button')].find((el) => {
				const text = (el.textContent || '').trim();
				return text.includes('Start chatting') || text.includes('Open companion');
			});
			if (!b) throw new Error('onboarding completion button not found');
			b.click();
			return 'completed';
		})()`
	);
	await pollUntil(
		async () => {
			const state = JSON.parse(
				await evaluate(
					session,
					`JSON.stringify({ dialog: Boolean(document.querySelector('[role="dialog"]')), composer: Boolean(document.querySelector('textarea[aria-label="Message"]')) })`
				)
			);
			return !state.dialog && state.composer;
		},
		{ description: 'main composer after onboarding', timeoutMs: 12000, session }
	);
	await sleep(300);
}

async function waitForStageLoaded(session, { timeoutMs = 30000 } = {}) {
	await pollUntil(
		async () =>
			(await evaluate(
				session,
				`(() => {
					const canvas = document.querySelector('.stage-container canvas');
					const stage = document.querySelector('.vrm-stage');
					return Boolean(canvas && (canvas.getAttribute('data-engine') || '').includes('three.js') && !stage?.classList.contains('is-loading'));
				})()`
			)) === true,
		{ description: 'main VRM stage to load', timeoutMs, session }
	);
	await sleep(800);
}

function checkCoredumps(sinceEpochSec) {
	const coredumpctl = pathExists('coredumpctl');
	if (!coredumpctl) return { available: false, hits: 0, lines: [], error: 'coredumpctl not installed' };
	const result = runCmd(coredumpctl, ['--no-pager', '--since', `@${Math.floor(sinceEpochSec)}`, 'list'], {
		timeoutMs: 8000
	});
	const combined = `${result.stdout}\n${result.stderr}`.trim();
	// coredumpctl can exit non-zero while still reporting the normal empty result.
	if (!combined || /No coredumps found/i.test(combined)) return { available: true, hits: 0, lines: [] };
	if (result.error || !result.ok) {
		return {
			available: false,
			hits: 0,
			lines: [],
			error: result.error?.message || combined || `exit ${result.status}`
		};
	}
	const lines = combined.split('\n').filter(Boolean);
	const relevant = lines.filter((line) => /modora|WebKit/i.test(line));
	return { available: true, hits: relevant.length, lines: relevant.slice(0, 5), allLineCount: lines.length };
}

function scanCrashLog(logText) {
	const matches = [];
	for (const line of logText.split('\n')) {
		if (/SIGSEGV|Segmentation fault|SEGV|core dumped|SIGABRT|SIGBUS/i.test(line)) matches.push(line.trim());
	}
	return matches.slice(0, 5);
}

async function runCase1Settings(session) {
	const caseStartSec = Date.now() / 1000;
	const metrics = { roundtrips: thresholds.roundtrips, durationsMs: [], openMs: [] };
	try {
		await completeOnboarding(session);
		await waitForStageLoaded(session);
		await evaluate(session, `localStorage.setItem('modora-smoke-marker', 'settings-case')`);

		for (let round = 1; round <= thresholds.roundtrips; round += 1) {
			const roundStart = Date.now();
			await clickAria(session, 'Controls');
			await pollUntil(
				async () =>
					(await evaluate(
						session,
						`[...document.querySelectorAll('button')].some((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === 'Settings')`
					)) === true,
				{ description: 'Settings menu item', timeoutMs: 5000, session }
			);
			await evaluate(
				session,
				`(() => {
					const b = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || (el.textContent || '').trim()) === 'Settings');
					if (!b) throw new Error('Settings button not found');
					b.click();
					return 'clicked';
				})()`
			);
			const openStart = Date.now();
			await pollUntil(
				async () =>
					(await evaluate(
						session,
						`location.pathname === '/app/settings/persona' && Boolean(document.querySelector('h2')) && document.body.innerText.includes('Character')`
					)) === true,
				{ description: `Settings page on round trip ${round}`, timeoutMs: 10000, session }
			);
			const openMs = Date.now() - openStart;
			metrics.openMs.push(openMs);
			await sleep(250);
			await evaluate(
				session,
				`(() => {
					const back = document.querySelector('a[aria-label="Back"]');
					if (!back) throw new Error('Settings Back link not found');
					back.click();
					return 'clicked';
				})()`
			);
			await pollUntil(
				async () =>
					(await evaluate(
						session,
						`location.pathname === '/app' && Boolean(document.querySelector('textarea[aria-label="Message"]'))`
					)) === true,
				{ description: `back on /app after round trip ${round}`, timeoutMs: 10000, session }
			);
			await sleep(250);
			metrics.durationsMs.push(Date.now() - roundStart);
			if (!session.isAlive()) {
				throw new Error(`app process exited during Settings round trip ${round}: ${JSON.stringify(session.exitInfo)}`);
			}
		}

		const logText = readFileSafe(session.logPath);
		const crashMatches = scanCrashLog(logText);
		const coredumps = checkCoredumps(caseStartSec);
		const avgMs = metrics.durationsMs.reduce((a, b) => a + b, 0) / metrics.durationsMs.length;
		const maxMs = Math.max(...metrics.durationsMs);
		Object.assign(metrics, {
			avgRoundTripMs: avgMs,
			maxRoundTripMs: maxMs,
			processAlive: session.isAlive(),
			processExit: session.exitInfo,
			coredumpAvailable: coredumps.available,
			coredumpHits: coredumps.hits,
			coredumpLines: coredumps.lines,
			coredumpError: coredumps.error,
			crashLogMatches: crashMatches
		});
		const failures = [];
		if (!session.isAlive()) failures.push('app process is not alive');
		if (coredumps.hits > 0) failures.push(`coredumpctl reported ${coredumps.hits} modora/WebKit coredump(s)`);
		if (crashMatches.length > 0) failures.push(`app log contains crash marker(s): ${crashMatches.join('; ')}`);
		const summaryParts = [
			`${thresholds.roundtrips} round trips`,
			`avg ${avgMs.toFixed(0)} ms (max ${maxMs} ms)`,
			`process ${session.isAlive() ? 'alive' : 'DEAD'}`,
			coredumps.available ? `coredumps ${coredumps.hits}` : `coredumpctl unavailable (${coredumps.error})`
		];
		recordCase(1, {
			status: failures.length === 0 ? 'PASS' : 'FAIL',
			summary: summaryParts.join(', '),
			reason: failures.length ? failures.join('; ') : undefined,
			metrics
		});
	} catch (error) {
		metrics.processAlive = session.isAlive();
		metrics.processExit = session.exitInfo;
		recordCase(1, {
			status: 'FAIL',
			summary: `failed before completing ${thresholds.roundtrips} round trips`,
			reason: error.message,
			metrics
		});
	}
}

async function runCase5Mic(session) {
	const metrics = { clicked: false };
	try {
		await waitForStageLoaded(session);
		await evaluate(
			session,
			`(() => {
				window.__modoraSmokeGap = { last: performance.now(), gaps: [], running: true };
				function tick(now) {
					if (!window.__modoraSmokeGap.running) return;
					const start = window.__modoraSmokeGap.last;
					window.__modoraSmokeGap.gaps.push({ start, end: now, duration: now - start });
					window.__modoraSmokeGap.last = now;
					requestAnimationFrame(tick);
				}
				requestAnimationFrame(tick);
				return 'started';
			})()`
		);
		await sleep(120);
		const wallStart = Date.now();
		let clickInfo;
		try {
			const raw = await evaluate(
				session,
				`(() => {
					const list = [...document.querySelectorAll('button[aria-label="Voice input"]')];
					const b = list.find((el) => !el.closest('[inert]') && el.getClientRects().length > 0) || list[0];
					if (!b) throw new Error('main mic button not found');
					const t0 = performance.now();
					b.click();
					return JSON.stringify({ t0, handlerMs: performance.now() - t0 });
				})()`,
				{ timeoutMs: 12000 }
			);
			clickInfo = JSON.parse(raw);
			metrics.clicked = true;
		} catch (error) {
			recordCase(5, {
				status: 'FAIL',
				summary: 'mic click did not return within 12 s',
				reason: error.message,
				metrics
			});
			return;
		}
		const remaining = Math.max(0, 3000 - (Date.now() - wallStart));
		await sleep(remaining);
		const rawState = await evaluate(
			session,
			`(() => {
				const s = window.__modoraSmokeGap;
				s.running = false;
				const end = performance.now();
				const alert = (document.querySelector('[role="alert"]')?.textContent || '').trim();
				return JSON.stringify({ end, last: s.last, gaps: s.gaps, alert });
			})()`
		);
		const state = JSON.parse(rawState);
		const windowStart = clickInfo.t0;
		const windowEnd = clickInfo.t0 + 3000;
		let maxGapMs = 0;
		const notable = [];
		let frameCount = 0;
		for (const gap of state.gaps) {
			if (gap.end <= windowStart || gap.start >= windowEnd) continue;
			frameCount += 1;
			const overlap = Math.min(gap.end, windowEnd) - Math.max(gap.start, windowStart);
			if (overlap > maxGapMs) maxGapMs = overlap;
			if (overlap > 100) {
				notable.push({
					startMs: Math.round(gap.start - windowStart),
					endMs: Math.round(gap.end - windowStart),
					durationMs: Math.round(overlap)
				});
			}
		}
		maxGapMs = combineStall({
			maxGapMs, openStart: state.last, readTime: state.end, windowStart, windowEnd, handlerMs: clickInfo.handlerMs
		});
		const stall = evaluateStall({ maxGapMs, thresholdMs: thresholds.micStallMs });
		const expectedAlert =
			'Add a Groq key or a local STT server in Settings > STT for voice input on desktop.';
		const alertPresent = state.alert.includes(expectedAlert);
		const failures = [...stall.failures];
		if (!alertPresent) failures.push(`unsupported STT message missing (alert=${JSON.stringify(state.alert)})`);
		Object.assign(metrics, {
			maxGapMs,
			thresholdMs: thresholds.micStallMs,
			clickHandlerMs: clickInfo.handlerMs,
			frames: frameCount,
			alertText: state.alert,
			alertPresent,
			notableGaps: notable.slice(0, 5)
		});
		recordCase(5, {
			status: failures.length === 0 ? 'PASS' : 'FAIL',
			summary: `max rAF gap ${maxGapMs.toFixed(0)} ms <= ${thresholds.micStallMs} ms, unsupported toast ${alertPresent ? 'shown' : 'missing'} (click handler ${clickInfo.handlerMs.toFixed(0)} ms)`,
			reason: failures.length ? failures.join('; ') : undefined,
			metrics
		});
	} catch (error) {
		recordCase(5, {
			status: 'FAIL',
			summary: 'mic case could not complete',
			reason: error.message,
			metrics
		});
	}
}

async function sampleFps(session, ms) {
	await evaluate(
		session,
		`(() => {
			window.__modoraSmokeFps = { deltas: [], running: true };
			let last = performance.now();
			function tick(now) {
				if (!window.__modoraSmokeFps.running) return;
				window.__modoraSmokeFps.deltas.push(now - last);
				last = now;
				requestAnimationFrame(tick);
			}
			requestAnimationFrame(tick);
			return 'sampling';
		})()`
	);
	await sleep(ms);
	const raw = await evaluate(
		session,
		`(() => {
			const s = window.__modoraSmokeFps;
			s.running = false;
			return JSON.stringify(s.deltas.slice(1));
		})()`,
		{ timeoutMs: 20000 }
	);
	return summarizeIntervals(JSON.parse(raw));
}

async function runCase4Fps(session) {
	const metrics = {};
	try {
		await waitForStageLoaded(session);
		await sleep(500);
		const mainStats = await sampleFps(session, thresholds.fpsSampleMs);
		metrics.main = mainStats;

		await clickAria(session, 'Controls');
		await evaluate(
			session,
			`(() => {
				const b = [...document.querySelectorAll('button')].find((el) => (el.getAttribute('aria-label') || (el.textContent || '').trim()) === 'Settings');
				if (!b) throw new Error('Settings button not found');
				b.click();
				return 'clicked';
			})()`
		);
		await pollUntil(
			async () =>
				(await evaluate(session, `location.pathname === '/app/settings/persona'`)) === true,
			{ description: 'Settings route before Developer', timeoutMs: 10000, session }
		);
		await evaluate(
			session,
			`(() => {
				const link = document.querySelector('a[href$="/settings/developer"]');
				if (!link) throw new Error('Developer nav link not found');
				link.click();
				return 'clicked';
			})()`
		);
		await pollUntil(
			async () =>
				(await evaluate(
					session,
					`location.pathname === '/app/settings/developer' && Boolean(document.querySelector('.viewport canvas[data-engine]'))`
				)) === true,
			{ description: 'Developer preview canvas', timeoutMs: 15000, session }
		);
		await pollUntil(
			async () =>
				(await evaluate(
					session,
					`(() => {
						const text = document.querySelector('.developer-settings')?.innerText || '';
						const match = text.match(/Available Expressions \\((\\d+)\\)/);
						return Boolean(match && Number(match[1]) > 0);
					})()`
				)) === true,
			{ description: 'Developer VRM preview expressions to load', timeoutMs: 20000, session }
		);
		await sleep(800);
		const developerStats = await sampleFps(session, thresholds.fpsSampleMs);
		metrics.developer = developerStats;
		const evaluation = evaluateDeveloperFps({
			mainFps: mainStats.medianFps,
			developerFps: developerStats.medianFps,
			ratioThreshold: thresholds.developerFpsRatio,
			floorFps: thresholds.developerFpsFloor
		});
		Object.assign(metrics, {
			evaluation,
			ratioThreshold: thresholds.developerFpsRatio,
			floorFps: thresholds.developerFpsFloor,
			sampleMs: thresholds.fpsSampleMs
		});
		recordCase(4, {
			status: evaluation.status,
			summary: `main ${mainStats.medianFps.toFixed(1)} fps (${mainStats.frames} frames), Developer ${developerStats.medianFps.toFixed(1)} fps (${developerStats.frames} frames), ratio ${(evaluation.ratio * 100).toFixed(0)}% (need >= ${(thresholds.developerFpsRatio * 100).toFixed(0)}% and >= ${thresholds.developerFpsFloor} fps)`,
			reason: evaluation.failures.length ? evaluation.failures.join('; ') : undefined,
			metrics
		});
		await evaluate(
			session,
			`(() => {
				const back = document.querySelector('a[aria-label="Back"]');
				if (back) back.click();
				return 'back';
			})()`
		);
		await pollUntil(
			async () => (await evaluate(session, `location.pathname === '/app'`)) === true,
			{ description: 'back to /app after Developer measurement', timeoutMs: 10000, session }
		);
	} catch (error) {
		recordCase(4, {
			status: 'FAIL',
			summary: 'FPS measurement could not complete',
			reason: error.message,
			metrics
		});
	}
}

async function setOverlayPan(session, panX) {
	const panelOpen = await evaluate(session, `Boolean(document.querySelector('.camera-panel'))`);
	if (!panelOpen) {
		await evaluate(
			session,
			`(() => {
				const b = document.querySelector('button[aria-label="Camera settings"]');
				if (!b) throw new Error('overlay Camera settings button not found');
				b.click();
				return 'open';
			})()`
		);
		await pollUntil(
			async () => (await evaluate(session, `Boolean(document.querySelector('.camera-panel'))`)) === true,
			{ description: 'overlay camera panel', timeoutMs: 5000, session }
		);
	}
	await evaluate(
		session,
		`(() => {
			const labels = [...document.querySelectorAll('.camera-panel label.control')];
			const panLabel = labels.find((label) => (label.textContent || '').includes('Horizontal pan'));
			if (!panLabel) throw new Error('overlay Horizontal pan slider not found');
			const input = panLabel.querySelector('input');
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
			setter.call(input, ${JSON.stringify(String(panX))});
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
			return input.value;
		})()`
	);
	await sleep(200);
	await evaluate(
		session,
		`(() => {
			const close = document.querySelector('button[aria-label="Close camera settings"]');
			if (close) close.click();
			return 'closed';
		})()`
	);
	await pollUntil(
		async () => (await evaluate(session, `!document.querySelector('.camera-panel')`)) === true,
		{ description: 'overlay camera panel to close', timeoutMs: 5000, session }
	);
}

async function runCase2Overlay(session) {
	const metrics = {};
	if (!captureTool) {
		recordCase(2, {
			status: 'SKIP',
			reason: 'no compositor/X11 capture tool available (need ImageMagick import or ffmpeg on Xvfb, grim + ImageMagick convert on headless Wayland/Hyprland)',
			metrics
		});
		return;
	}
	try {
		await evaluate(
			session,
			`(() => {
				const b = document.querySelector('button[aria-label="Launch overlay"]');
				if (!b) throw new Error('Launch overlay button not found');
				b.click();
				return 'launched';
			})()`
		);
		await sleep(800);
		const overlayTarget = await waitForInspectorTarget(session.inspectorPort, '/overlay', {
			timeoutMs: 15000
		});
		const overlayConn = await connectInspectorTarget({
			port: session.inspectorPort,
			path: overlayTarget.path,
			timeoutMs: 15000
		});
		session.connections.push(overlayConn);
		const overlay = { ...session, main: overlayConn };
		const overlayStateExpr = `JSON.stringify({
			visible: document.visibilityState === 'visible',
			canvas: Boolean(document.querySelector('.scene-container canvas[data-engine]')),
			fallback: Boolean(document.querySelector('.vrm-scene-fallback')) ||
				(document.body?.textContent || '').includes('WebGL is unavailable'),
			webglStatus: (document.body?.textContent || '').includes('WebGL is unavailable')
				? 'WebGL is unavailable on this device or browser'
				: null
		})`;
		const overlayState = await pollUntil(
			async () => {
				const state = JSON.parse(await evaluate(overlay, overlayStateExpr));
				return state.visible && (state.canvas || state.fallback) ? state : false;
			},
			{ description: 'overlay WebGL canvas or fallback', timeoutMs: 15000, session }
		);
		if (overlayState.fallback || !overlayState.canvas) {
			recordCase(2, {
				status: 'FAIL',
				summary: 'overlay WebGL is unavailable',
				reason: overlayState.webglStatus || 'overlay mounted the WebGL fallback instead of the VRM canvas',
				metrics: { ...metrics, overlayWebgl: overlayState }
			});
			return;
		}
		const webglState = JSON.parse(
			await evaluate(
				overlay,
				`(() => {
					const canvas = document.querySelector('.scene-container canvas[data-engine]');
					let hasContext = false;
					let contextLost = null;
					if (canvas) {
						try {
							const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
							hasContext = Boolean(gl);
							contextLost = gl ? gl.isContextLost() : null;
						} catch {
							hasContext = false;
						}
					}
					return JSON.stringify({
						hasCanvas: Boolean(canvas),
						hasContext,
						contextLost,
						fallback: Boolean(document.querySelector('.vrm-scene-fallback')) ||
							(document.body?.textContent || '').includes('WebGL is unavailable')
					});
				})()`
			)
		);
		if (!webglState.hasCanvas || !webglState.hasContext || webglState.contextLost || webglState.fallback) {
			recordCase(2, {
				status: 'FAIL',
				summary: 'overlay WebGL canvas does not have a live context',
				reason: JSON.stringify(webglState),
				metrics: { ...metrics, overlayWebgl: webglState }
			});
			return;
		}
		metrics.overlayWebgl = webglState;
		const rectRaw = await evaluate(
			overlay,
			`JSON.stringify({ x: screenX, y: screenY, width: innerWidth, height: innerHeight })`
		);
		const overlayRect = JSON.parse(rectRaw);
		if (displayInfo.mode === 'sway-headless') {
			// The sway config anchors the floating companion window at 0,0.
			overlayRect.x = 0;
			overlayRect.y = 0;
		}
		const captureWidth = displayInfo.width || overlayRect.width;
		const captureHeight = displayInfo.height || overlayRect.height;
		const rect = {
			x: Math.max(0, Math.round(overlayRect.x)),
			y: Math.max(0, Math.round(overlayRect.y)),
			width: Math.min(overlayRect.width, captureWidth - Math.max(0, Math.round(overlayRect.x))),
			height: Math.min(overlayRect.height, captureHeight - Math.max(0, Math.round(overlayRect.y)))
		};
		if (rect.width < 50 || rect.height < 50) {
			rect.x = 0;
			rect.y = 0;
			rect.width = captureWidth;
			rect.height = captureHeight;
		}
		metrics.overlayRect = rect;

		// Move the avatar out of view with the overlay camera, capture the clean
		// transparent background, then bring it back and capture the avatar.
		await setOverlayPan(overlay, 1.5);
		await sleep(500);
		const background = captureScreen(displayInfo, 'overlay-background');
		if (!background) {
			recordCase(2, {
				status: 'SKIP',
				reason: 'composited screen capture failed (capture command returned no frame)',
				metrics
			});
			return;
		}
		await setOverlayPan(overlay, 0);
		let before = null;
		let avatarPixels = 0;
		const avatarDeadline = Date.now() + 30000;
		while (Date.now() < avatarDeadline) {
			await sleep(350);
			const frame = captureScreen(displayInfo, 'overlay-before');
			if (!frame) continue;
			const diff = analyzeGhosting(frame, background, frame, rect).oldAvatarPixels;
			if (diff > 500) {
				before = frame;
				avatarPixels = diff;
				break;
			}
		}
		if (!before) {
			recordCase(2, {
				status: 'FAIL',
				summary: 'avatar pixels never appeared in the overlay capture',
				reason: 'could not detect the avatar after switching overlay pan back to 0',
				metrics
			});
			return;
		}
		await setOverlayPan(overlay, 1.5);
		await sleep(700);
		const after = captureScreen(displayInfo, 'overlay-after');
		if (!after) {
			recordCase(2, {
				status: 'SKIP',
				reason: 'composited screen capture failed after moving the avatar',
				metrics
			});
			return;
		}
		const analysis = analyzeGhosting(before, background, after, rect);
		const evaluation = evaluateOverlayGhosting({
			oldAvatarPixels: analysis.oldAvatarPixels,
			residualPixels: analysis.residualPixels,
			maxGhostFraction: thresholds.overlayGhostMaxFraction
		});
		Object.assign(metrics, {
			captureMethod: background.method,
			oldAvatarPixels: analysis.oldAvatarPixels,
			residualPixels: analysis.residualPixels,
			ghostFraction: evaluation.ghostFraction,
			maxGhostFraction: thresholds.overlayGhostMaxFraction,
			avatarBbox: analysis.bbox,
			panBefore: 0,
			panAfter: 1.5,
			detectedAvatarPixels: avatarPixels
		});
		recordCase(2, {
			status: evaluation.status,
			summary: `${analysis.residualPixels}/${analysis.oldAvatarPixels} old avatar pixels remained (${(evaluation.ghostFraction * 100).toFixed(1)}%, max ${(thresholds.overlayGhostMaxFraction * 100).toFixed(1)}%); capture ${background.method} via ${displayInfo.mode}`,
			reason: evaluation.failures.length ? evaluation.failures.join('; ') : undefined,
			metrics
		});
	} catch (error) {
		recordCase(2, {
			status: 'FAIL',
			summary: 'overlay ghosting check could not complete',
			reason: error.message,
			metrics
		});
	}
}

function runA2dpSelftest() {
	const script = path.join(ROOT, 'tools', 'linux-a2dp', 'run-selftest.sh');
	if (!fs.existsSync(script)) {
		return {
			ok: false,
			exitCode: null,
			passCount: 0,
			output: `missing ${script}`
		};
	}
	const result = runCmd('bash', [script], {
		cwd: ROOT,
		env: { ...process.env, TMPDIR: process.env.TMPDIR || os.tmpdir() },
		timeoutMs: 120000
	});
	const combined = `${result.stdout}\n${result.stderr}`.trim();
	const passCount = (combined.match(/^PASS:/gm) || []).length;
	const ok = result.ok && /^RESULT: PASS/m.test(combined);
	return {
		ok,
		exitCode: result.status,
		signal: result.signal,
		passCount,
		resultLine: (combined.match(/^RESULT:.*$/m) || [''])[0],
		output: combined,
		error: result.error?.message || null,
		script
	};
}

function isBluetoothA2dpName(sink) {
	const normalized = String(sink || '').trim().toLowerCase();
	return (
		normalized.startsWith('bluez_output.') ||
		(normalized.startsWith('bluez_sink.') && normalized.endsWith('.a2dp_sink'))
	);
}

function parseSinkProfile(listSinks, sink) {
	const blocks = [];
	let current = [];
	for (const line of listSinks.split('\n')) {
		if (line.startsWith('Sink #') && current.length > 0) {
			blocks.push(current);
			current = [];
		}
		current.push(line);
	}
	if (current.length > 0) blocks.push(current);
	for (const block of blocks) {
		const isTarget = block.some((line) => line.trim() === `Name: ${sink}`);
		if (!isTarget) continue;
		let apiProfile = null;
		let deviceProfile = null;
		let activeProfile = null;
		for (const line of block) {
			const trimmed = line.trim();
			const active = trimmed.match(/^Active Profile:\s*(.+)$/);
			if (active) activeProfile = active[1].trim();
			const pair = trimmed.split('=');
			if (pair.length === 2) {
				const key = pair[0].trim();
				const value = pair[1].trim().replace(/^"|"$/g, '');
				if (key === 'api.bluez5.profile') apiProfile = value;
				if (key === 'device.profile.name') deviceProfile = value;
			}
		}
		return apiProfile || deviceProfile || activeProfile;
	}
	return null;
}

function detectDefaultSink() {
	const pactl = pathExists('pactl');
	if (!pactl) return { sink: null, profile: null, error: 'pactl not installed' };
	const sinkResult = runCmd(pactl, ['get-default-sink'], { timeoutMs: 5000 });
	if (!sinkResult.ok) {
		return {
			sink: null,
			profile: null,
			error: sinkResult.error?.message || sinkResult.stderr.trim() || `pactl exit ${sinkResult.status}`
		};
	}
	const sink = sinkResult.stdout.trim();
	if (!sink) return { sink: null, profile: null, error: 'pactl returned an empty default sink' };
	let profile = null;
	const listResult = runCmd(pactl, ['list', 'sinks'], { timeoutMs: 5000 });
	if (listResult.ok) profile = parseSinkProfile(listResult.stdout, sink);
	return {
		sink,
		profile,
		error: null,
		candidate: isBluetoothA2dpName(sink),
		profileIsA2dp: profile ? /^(a2dp-sink|a2dp_sink|api\.bluez5\.a2dp\.sink)/i.test(profile) : null
	};
}

async function triggerSilentWebAudio(session) {
	await evaluate(
		session,
		`(() => {
			try {
				const C = window.AudioContext || window.webkitAudioContext;
				const ctx = new C();
				window.__modoraSmokeAudioCtx = ctx;
				const buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * 0.2)), ctx.sampleRate);
				const source = ctx.createBufferSource();
				source.buffer = buffer;
				source.connect(ctx.destination);
				source.start();
				Promise.resolve(ctx.resume?.()).catch(() => {});
				return 'started';
			} catch (error) {
				return 'error:' + (error?.message || String(error));
			}
		})()`
	);
	await sleep(2000);
}

async function runCase6FirstMessage(session, mock) {
	const metrics = {};
	const mockStartIndex = mock.requests.length;
	try {
		await completeOnboarding(session, { mockUrl: mock.url });
		await waitForStageLoaded(session, { timeoutMs: 30000 });
		await sleep(250);
		await evaluate(
			session,
			`(() => {
				window.__modoraSmokeGap = { last: performance.now(), gaps: [], running: true };
				function tick(now) {
					if (!window.__modoraSmokeGap.running) return;
					const start = window.__modoraSmokeGap.last;
					window.__modoraSmokeGap.gaps.push({ start, end: now, duration: now - start });
					window.__modoraSmokeGap.last = now;
					requestAnimationFrame(tick);
				}
				requestAnimationFrame(tick);
				return 'started';
			})()`
		);
		await sleep(150);
		await setInputValue(session, 'textarea[aria-label="Message"]', 'Hello Modora');
		await pollUntil(
			async () => {
				const state = JSON.parse(
					await evaluate(
						session,
						`(() => {
							const list = [...document.querySelectorAll('button[aria-label="Send message"]')];
							const b = list.find((el) => !el.closest('[inert]') && el.getClientRects().length > 0) || list[0];
							return JSON.stringify({ present: Boolean(b), disabled: !b || b.disabled });
						})()`
					)
				);
				return state.present && !state.disabled;
			},
			{ description: 'Send message button enabled', timeoutMs: 5000, session }
		);
		const wallStart = Date.now();
		let clickInfo;
		try {
			const raw = await evaluate(
				session,
				`(() => {
					const list = [...document.querySelectorAll('button[aria-label="Send message"]')];
					const b = list.find((el) => !el.closest('[inert]') && el.getClientRects().length > 0) || list[0];
					if (!b) throw new Error('Send message button not found');
					const t0 = performance.now();
					b.click();
					return JSON.stringify({ t0, handlerMs: performance.now() - t0 });
				})()`,
				{ timeoutMs: 30000 }
			);
			clickInfo = JSON.parse(raw);
		} catch (error) {
			recordCase(6, {
				status: 'FAIL',
				summary: 'first message send click did not return within 30 s',
				reason: error.message,
				metrics
			});
			return;
		}

		const alertsSeen = new Set();
		let replyComplete = false;
		let replyCompleteMs = null;
		let replyText = '';
		const replyDeadline = Date.now() + 30000;
		while (Date.now() < replyDeadline) {
			await sleep(200);
			let state;
			try {
				state = JSON.parse(
					await evaluate(
						session,
						`(() => {
							const stopCount = document.querySelectorAll('button[aria-label="Stop reply"]').length;
							const bubbles = [...document.querySelectorAll('.chat-window .message.assistant .bubble')];
							const reply = bubbles.length ? (bubbles[bubbles.length - 1].textContent || '') : '';
							const alert = (document.querySelector('[role="alert"]')?.textContent || '').trim();
							return JSON.stringify({ stopCount, reply, alert });
						})()`
					)
				);
			} catch (error) {
				if (!session.isAlive()) throw error;
				continue;
			}
			if (state.alert && !state.alert.includes('Add a Groq key')) alertsSeen.add(state.alert);
			replyText = state.reply || replyText;
			if (state.reply.includes(REPLY_DIALOGUE_MARKER) && state.stopCount === 0) {
				replyComplete = true;
				replyCompleteMs = Date.now() - wallStart;
				break;
			}
		}

		let ttsObserved = false;
		const ttsDeadline = Date.now() + 8000;
		while (Date.now() < ttsDeadline) {
			const ttsCount = mock.requests.slice(mockStartIndex).filter((request) => request.kind === 'tts').length;
			if (ttsCount > 0) {
				ttsObserved = true;
				break;
			}
			await sleep(150);
		}
		await sleep(1200);
		const remainingWindow = Math.max(0, 3000 - (Date.now() - wallStart));
		// Keep the measurement window ending at reply completion plus TTS settle,
		// not waiting a fixed 3 s when the turn was faster.
		void remainingWindow;

		const rawState = await evaluate(
			session,
			`(() => {
				const s = window.__modoraSmokeGap;
				s.running = false;
				const stop = performance.now();
				return JSON.stringify({ stop, last: s.last, gaps: s.gaps, alert: (document.querySelector('[role="alert"]')?.textContent || '').trim() });
			})()`,
			{ timeoutMs: 10000 }
		);
		const state = JSON.parse(rawState);
		if (state.alert && !state.alert.includes('Add a Groq key')) alertsSeen.add(state.alert);
		const windowStart = clickInfo.t0;
		const windowEnd = Math.max(windowStart + 1, state.stop);
		let maxGapMs = 0;
		const notable = [];
		let frameCount = 0;
		for (const gap of state.gaps) {
			if (gap.end <= windowStart || gap.start >= windowEnd) continue;
			frameCount += 1;
			const overlap = Math.min(gap.end, windowEnd) - Math.max(gap.start, windowStart);
			if (overlap > maxGapMs) maxGapMs = overlap;
			if (overlap > 100) {
				notable.push({
					startMs: Math.round(gap.start - windowStart),
					endMs: Math.round(gap.end - windowStart),
					durationMs: Math.round(overlap)
				});
			}
		}
		maxGapMs = combineStall({
			maxGapMs, openStart: state.last, readTime: state.stop, windowStart, windowEnd, handlerMs: clickInfo.handlerMs
		});
		const stall = evaluateStall({ maxGapMs, thresholdMs: thresholds.firstMessageStallMs });
		const failures = [...stall.failures];
		if (!replyComplete) failures.push('assistant reply did not complete within 30 s');
		const llmRequests = mock.requests.slice(mockStartIndex).filter((request) => ['chat', 'moment', 'extract'].includes(request.kind)).length;
		const chatRequests = mock.requests.slice(mockStartIndex).filter((request) => request.kind === 'chat').length;
		const ttsRequests = mock.requests.slice(mockStartIndex).filter((request) => request.kind === 'tts').length;
		if (chatRequests < 1) failures.push('mock LLM did not receive the first chat request');
		if (ttsRequests < 1) failures.push('mock TTS did not receive any speech request');
		if (alertsSeen.size > 0) failures.push(`error toast shown: ${[...alertsSeen].join(' | ')}`);
		if (!session.isAlive()) failures.push(`app exited during first message: ${JSON.stringify(session.exitInfo)}`);
		Object.assign(metrics, {
			maxGapMs,
			thresholdMs: thresholds.firstMessageStallMs,
			clickHandlerMs: clickInfo.handlerMs,
			sendToReplyCompleteMs: replyCompleteMs,
			totalWindowMs: Math.round(windowEnd - windowStart),
			frames: frameCount,
			notableGaps: notable.slice(0, 8),
			replyComplete,
			replyTextLength: replyText.length,
			llmRequests,
			chatRequests,
			ttsRequests,
			ttsObserved,
			alertsSeen: [...alertsSeen],
			mockRequests: mock.requests.slice(mockStartIndex).map((request) => ({
				seq: request.seq,
				kind: request.kind,
				url: request.url,
				atMs: request.at - wallStart
			}))
		});
		recordCase(6, {
			status: failures.length === 0 ? 'PASS' : 'FAIL',
			summary: `max rAF gap ${maxGapMs.toFixed(0)} ms <= ${thresholds.firstMessageStallMs} ms; click handler ${clickInfo.handlerMs.toFixed(0)} ms; reply ${replyComplete ? `complete in ${replyCompleteMs} ms` : 'INCOMPLETE'}; mock LLM ${chatRequests}, TTS ${ttsRequests}; gaps >100 ms: ${notable.length}`,
			reason: failures.length ? failures.join('; ') : undefined,
			metrics
		});
	} catch (error) {
		recordCase(6, {
			status: 'FAIL',
			summary: 'first-message case could not complete',
			reason: error.message,
			metrics
		});
	}
}

function evaluateCase3(selftest, sink, logs) {
	const metrics = {
		selftest: {
			ok: selftest?.ok ?? false,
			exitCode: selftest?.exitCode ?? null,
			passCount: selftest?.passCount ?? 0,
			resultLine: selftest?.resultLine ?? '',
			error: selftest?.error ?? null,
			outputTail: (selftest?.output || '').split('\n').slice(-12).join('\n')
		},
		defaultSink: sink?.sink ?? null,
		defaultSinkError: sink?.error ?? null,
		profile: sink?.profile ?? null
	};
	const selftestSummary = selftest?.ok
		? `selftest PASS (${selftest.passCount}/8)`
		: `selftest FAIL (exit ${selftest?.exitCode ?? 'n/a'})`;
	if (!selftest?.ok) {
		recordCase(3, {
			status: 'FAIL',
			summary: selftestSummary,
			reason: `run-selftest.sh failed: ${selftest?.error || selftest?.outputTail || 'unknown error'}`,
			metrics
		});
		return;
	}
	if (!sink?.sink) {
		recordCase(3, {
			status: 'SKIP',
			summary: selftestSummary,
			reason: `cannot determine default sink via pactl (${sink?.error || 'not installed'}); Bluetooth A2DP hardware check skipped`,
			metrics
		});
		return;
	}
	if (!isBluetoothA2dpName(sink.sink)) {
		recordCase(3, {
			status: 'SKIP',
			summary: selftestSummary,
			reason: `default sink "${sink.sink}" is not a Bluetooth A2DP output`,
			metrics
		});
		return;
	}
	if (sink.profile && !/^(a2dp-sink|a2dp_sink|api\.bluez5\.a2dp\.sink)/i.test(sink.profile)) {
		recordCase(3, {
			status: 'SKIP',
			summary: selftestSummary,
			reason: `default sink "${sink.sink}" is Bluetooth but its active profile is "${sink.profile}", not A2DP`,
			metrics
		});
		return;
	}

	const decisionLines = [...logs.matchAll(/^\[linux_a2dp\] INFO a2dpCompat=(.+)$/gm)].map((match) => match[0]);
	const decisionLine = decisionLines.at(-1) || null;
	const tracerActiveLine =
		(logs.match(/^.*modora-a2dp-compat.*active for a matching Bluetooth sink name.*$/m) || [null])[0];
	const tracerPropertyLine =
		(logs.match(/^.*modora-a2dp-compat.*(?:set .*slave-method: \d+ -> 2|already has slave-method=none).*$/m) || [null])[0];
	Object.assign(metrics, {
		decisionLine,
		tracerActiveLine,
		tracerPropertyLine
	});
	if (decisionLine && /^\[linux_a2dp\] INFO a2dpCompat=disabled reason=profile-not-a2dp/.test(decisionLine)) {
		recordCase(3, {
			status: 'SKIP',
			summary: selftestSummary,
			reason: `default sink "${sink.sink}" is Bluetooth but the app verified its active profile is not A2DP (${decisionLine})`,
			metrics
		});
		return;
	}
	const failures = [];
	if (!decisionLine || !/a2dpCompat=enabled\b/.test(decisionLine)) {
		failures.push(`app decision log is not active (${decisionLine || 'no [linux_a2dp] INFO line found'})`);
	}
	if (!tracerActiveLine) failures.push('GStreamer tracer did not log "active for a matching Bluetooth sink name"');
	if (!tracerPropertyLine) {
		failures.push('GStreamer tracer did not log pulsesink slave-method=none (no "set ... slave-method: ... -> 2" line)');
	}
	recordCase(3, {
		status: failures.length === 0 ? 'PASS' : 'FAIL',
		summary:
			failures.length === 0
				? `${selftestSummary}; sink ${sink.sink}; ${decisionLine}; tracer active and pulsesink slave-method set to none`
				: `${selftestSummary}; sink ${sink.sink}`,
		reason: failures.length ? failures.join('; ') : undefined,
		metrics
	});
}

async function cleanup() {
	for (const session of sessions) {
		try {
			await session.terminate();
		} catch {
			// ignore
		}
	}
	if (mockServer) {
		try {
			await mockServer.close();
		} catch {
			// ignore
		}
	}
	for (const processRef of [xvfbProcess, swayProcess]) {
		if (processRef && processRef.exitCode === null) {
			try {
				processRef.kill('SIGTERM');
			} catch {
				// ignore
			}
			for (let i = 0; i < 20 && processRef.exitCode === null; i += 1) await sleep(50);
			if (processRef.exitCode === null) {
				try {
					processRef.kill('SIGKILL');
				} catch {
					// ignore
				}
			}
		}
	}
	for (const dir of extraTempDirs) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}
}

async function main() {
	try {
		// Always run the A2DP plugin self-test, even if the app cannot launch.
		selftestResult = runA2dpSelftest();
		sinkInfo = detectDefaultSink();
		if (!appPath) throw new Error('missing app path; use --app <binary-or-AppRun> or --build');
		appPath = path.resolve(appPath);
		try {
			fs.accessSync(appPath, fs.constants.X_OK);
			if (!fs.statSync(appPath).isFile()) throw new Error('not a file');
		} catch {
			throw new Error(`app is not an executable file: ${appPath}`);
		}
		fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
		captureTool = findCaptureTool();
		mockServer = await startMockServer();
		if (process.env.SMOKE_WAYLAND === '1') {
			displayInfo = await startHeadlessSway();
		} else if (process.env.SMOKE_USE_REAL_DISPLAY === '1') {
			displayInfo = currentDisplayInfo();
		} else {
			displayInfo = await startXvfb();
		}

		let sessionA = null;
		try {
			sessionA = await launchApp('a');
			await runCase1Settings(sessionA);
			await runCase5Mic(sessionA);
			await runCase4Fps(sessionA);
			await runCase2Overlay(sessionA);
			const logA = readFileSafe(sessionA.logPath);
			const parsedA = parseLogSummary(logA);
			platformLog = parsedA.platform || platformLog;
			a2dpLog = parsedA.a2dp || a2dpLog;
			await sessionA.terminate();
		} catch (error) {
			if (sessionA) await sessionA.terminate();
			throw error;
		}

		let sessionB = null;
		try {
			sessionB = await launchApp('b');
			await runCase6FirstMessage(sessionB, mockServer);
			if (sinkInfo?.candidate) await triggerSilentWebAudio(sessionB);
			const logB = readFileSafe(sessionB.logPath);
			const parsedB = parseLogSummary(logB);
			platformLog = parsedB.platform || platformLog;
			a2dpLog = parsedB.a2dp || a2dpLog;
			await sessionB.terminate();
		} catch (error) {
			if (sessionB) await sessionB.terminate();
			throw error;
		}
	} catch (error) {
		fatalError = error;
	} finally {
		const combinedLogs = sessions.map((session) => readFileSafe(session.logPath)).join('\n');
		const parsedLogs = parseLogSummary(combinedLogs);
		platformLog = parsedLogs.platform || platformLog;
		a2dpLog = parsedLogs.a2dp || a2dpLog;
		if (!caseResults.has(3)) evaluateCase3(selftestResult, sinkInfo, combinedLogs);
		for (const id of [1, 2, 3, 4, 5, 6]) {
			if (!caseResults.has(id)) {
				recordCase(id, {
					status: 'FAIL',
					summary: 'not run because the smoke test aborted',
					reason: fatalError ? fatalError.message : 'unknown setup failure',
					metrics: {}
				});
			}
		}
		await cleanup();
	}
}

await main();

const cases = [1, 2, 3, 4, 5, 6].map((id) => caseResults.get(id));
for (const session of sessions) {
	const log = readFileSafe(session.logPath);
	if (log) persistArtifact(`app-${session.name}.log`, log);
}
const host = readOsRelease();
const environment = {
	os: host.prettyName,
	osId: host.id,
	kernel: `${os.type()} ${os.release()} ${os.arch()}`,
	display: displayInfo?.description || 'unavailable',
	captureTool: captureTool || 'unavailable',
	defaultSink: sinkInfo?.sink ?? null,
	defaultSinkProfile: sinkInfo?.profile ?? null,
	defaultSinkError: sinkInfo?.error ?? null,
	hostAudioServer:
		process.env.SMOKE_NO_HOST_AUDIO === '1'
			? 'isolated'
			: process.env.XDG_RUNTIME_DIR && fs.existsSync(path.join(process.env.XDG_RUNTIME_DIR, 'pulse', 'native'))
				? `unix:${path.join(process.env.XDG_RUNTIME_DIR, 'pulse', 'native')} (host audio server, silent mock audio)`
				: 'isolated (no host PulseAudio/PipeWire socket)',
	externalNetwork: process.env.SMOKE_ALLOW_NETWORK === '1' ? 'allowed' : 'blocked via dead localhost proxy; mock servers on 127.0.0.1',
	workaroundsOverride: process.env.MODORA_ENV_WORKAROUNDS ?? null,
	platformLog,
	a2dpLog,
	selftest: selftestResult
		? { ok: selftestResult.ok, exitCode: selftestResult.exitCode, passCount: selftestResult.passCount, resultLine: selftestResult.resultLine }
		: null
};
if (fatalError) notes.push(`fatal: ${fatalError.message}`);
if (keepState) notes.push(`scratch state kept at ${scratch}`);
const finishedAt = new Date();
const summary = buildSummary({
	app: appPath,
	environment,
	thresholds,
	cases,
	startedAt,
	finishedAt,
	artifacts: {
		json: jsonPath,
		...artifacts,
		...(keepState ? { scratch } : {})
	},
	notes
});
try {
	fs.writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`);
} catch (error) {
	console.error(`[linux-smoke] could not write JSON summary to ${jsonPath}: ${error.message}`);
}
console.log(formatHumanSummary(summary));
const verboseOutputs = verboseFailureOutputs({
	verbose,
	failed: cases.some((item) => item.status === 'FAIL') || Boolean(fatalError),
	outputs: [
		{ label: 'a2dp selftest', output: selftestResult?.output },
		...sessions.map((session) => ({ label: `app ${session.name} log`, output: readFileSafe(session.logPath) }))
	]
});
for (const block of verboseOutputs) console.error(block);
if (fatalError) console.error(`[linux-smoke] fatal: ${fatalError.message}`);
if (keepState) console.error(`[linux-smoke] state kept at ${scratch}`);
if (!keepState) {
	try {
		fs.rmSync(scratch, { recursive: true, force: true });
	} catch {
		// ignore teardown errors
	}
}
process.exit(summary.exitCode);
