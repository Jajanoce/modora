#!/usr/bin/env node
// Lightweight self-test for tools/linux-smoke. Runs without the Modora app,
// Xvfb or any GUI. It exercises the pure summary/threshold logic, the inspector
// target listing parser and the local mock LLM/TTS server.

import assert from 'node:assert/strict';
import {
	DEFAULT_THRESHOLDS,
	thresholdsFromEnv,
	median,
	summarizeIntervals,
	evaluateStall,
	combineStall,
	verboseFailureOutputs,
	evaluateDeveloperFps,
	evaluateOverlayGhosting,
	summarizeCases,
	exitCodeFor,
	buildSummary,
	formatHumanSummary
} from './lib.mjs';
import { parseInspectorTargets } from './inspector.mjs';
import { REPLY_TEXT, silentWav, startMockServer } from './mock-server.mjs';

let passed = 0;
const failures = [];

function test(name, fn) {
	try {
		fn();
		passed += 1;
		console.log(`PASS: ${name}`);
	} catch (error) {
		failures.push({ name, error });
		console.log(`FAIL: ${name}: ${error.message}`);
	}
}

async function testAsync(name, fn) {
	try {
		await fn();
		passed += 1;
		console.log(`PASS: ${name}`);
	} catch (error) {
		failures.push({ name, error });
		console.log(`FAIL: ${name}: ${error.message}`);
	}
}

const closeTo = (actual, expected, epsilon = 1e-6) =>
	assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} is not within ${epsilon} of ${expected}`);

test('median computes odd and even medians', () => {
	assert.equal(median([3, 1, 2]), 2);
	assert.equal(median([4, 1, 3, 2]), 2.5);
	assert.equal(median([]), 0);
});

test('summarizeIntervals reports median FPS, mean FPS and max gap', () => {
	const stats = summarizeIntervals([16, 16, 16, 50]);
	assert.equal(stats.frames, 4);
	assert.equal(stats.medianDeltaMs, 16);
	closeTo(stats.medianFps, 62.5);
	closeTo(stats.meanDeltaMs, 24.5);
	closeTo(stats.meanFps, 1000 / 24.5);
	assert.equal(stats.maxGapMs, 50);
	assert.deepEqual(summarizeIntervals([]), {
		frames: 0,
		medianDeltaMs: 0,
		meanDeltaMs: 0,
		medianFps: 0,
		meanFps: 0,
		maxGapMs: 0
	});
});

test('evaluateStall passes at the threshold and fails above it', () => {
	const below = evaluateStall({ maxGapMs: 900, thresholdMs: 1000 });
	assert.equal(below.status, 'PASS');
	assert.equal(below.passed, true);
	assert.equal(below.marginMs, 100);

	const at = evaluateStall({ maxGapMs: 1000, thresholdMs: 1000 });
	assert.equal(at.status, 'PASS');

	const above = evaluateStall({ maxGapMs: 1000.5, thresholdMs: 1000 });
	assert.equal(above.status, 'FAIL');
	assert.equal(above.passed, false);
	assert.ok(above.marginMs < 0);

	const invalid = evaluateStall({ maxGapMs: Number.NaN, thresholdMs: 1000 });
	assert.equal(invalid.status, 'FAIL');
});

test('combineStall gates on closed max, open rAF interval and click handler duration', () => {
	assert.equal(
		combineStall({ maxGapMs: 12, openStart: 1200, readTime: 2100, windowStart: 100, windowEnd: 3100, handlerMs: 1900 }),
		1900
	);
	assert.equal(
		combineStall({ maxGapMs: 12, openStart: 90, readTime: 2100, windowStart: 100, windowEnd: 3100, handlerMs: 1900 }),
		2000
	);
	assert.equal(
		combineStall({ maxGapMs: 5, openStart: 2900, readTime: 5000, windowStart: 100, windowEnd: 3100, handlerMs: 0 }),
		200
	);
	assert.equal(
		combineStall({ maxGapMs: 4200, openStart: 100, readTime: 150, windowStart: 100, windowEnd: 3100, handlerMs: 80 }),
		4200
	);
});

test('verboseFailureOutputs prints captured command/app output only on failures when verbose', () => {
	const outputs = [
		{ label: 'a2dp selftest', output: 'line one\nRESULT: FAIL\n' },
		{ label: 'app a log', output: '  ' }
	];
	assert.deepEqual(verboseFailureOutputs({ verbose: false, failed: true, outputs }), []);
	assert.deepEqual(verboseFailureOutputs({ verbose: true, failed: false, outputs }), []);
	const blocks = verboseFailureOutputs({ verbose: true, failed: true, outputs });
	assert.equal(blocks.length, 1);
	assert.match(blocks[0], /verbose a2dp selftest/);
	assert.match(blocks[0], /RESULT: FAIL/);
});

test('evaluateDeveloperFps enforces ratio and floor independently', () => {
	const exact = evaluateDeveloperFps({ mainFps: 60, developerFps: 48, ratioThreshold: 0.8, floorFps: 20 });
	assert.equal(exact.status, 'PASS');
	closeTo(exact.ratio, 0.8);
	closeTo(exact.requiredFpsForRatio, 48);

	const belowRatio = evaluateDeveloperFps({ mainFps: 60, developerFps: 47.9, ratioThreshold: 0.8, floorFps: 20 });
	assert.equal(belowRatio.status, 'FAIL');
	assert.ok(belowRatio.failures.some((reason) => reason.includes('0.8')));

	// Ratio is fine (1.0) but the absolute floor is not met.
	const belowFloor = evaluateDeveloperFps({ mainFps: 15, developerFps: 15, ratioThreshold: 0.8, floorFps: 20 });
	assert.equal(belowFloor.status, 'FAIL');
	assert.ok(belowFloor.failures.some((reason) => reason.includes('floor')));

	const noMain = evaluateDeveloperFps({ mainFps: 0, developerFps: 30, ratioThreshold: 0.8, floorFps: 20 });
	assert.equal(noMain.status, 'FAIL');
});

test('evaluateOverlayGhosting uses residual fraction and minimum avatar pixels', () => {
	const clean = evaluateOverlayGhosting({ oldAvatarPixels: 10000, residualPixels: 0, maxGhostFraction: 0.05 });
	assert.equal(clean.status, 'PASS');
	assert.equal(clean.ghostFraction, 0);

	const tolerant = evaluateOverlayGhosting({ oldAvatarPixels: 10000, residualPixels: 200, maxGhostFraction: 0.05 });
	assert.equal(tolerant.status, 'PASS');
	closeTo(tolerant.ghostFraction, 0.02);

	const ghosted = evaluateOverlayGhosting({ oldAvatarPixels: 10000, residualPixels: 5000, maxGhostFraction: 0.05 });
	assert.equal(ghosted.status, 'FAIL');
	closeTo(ghosted.ghostFraction, 0.5);

	const noAvatar = evaluateOverlayGhosting({ oldAvatarPixels: 50, residualPixels: 0, maxGhostFraction: 0.05 });
	assert.equal(noAvatar.status, 'FAIL');
});

test('thresholdsFromEnv reads overrides and ignores invalid values with warnings', () => {
	const defaults = thresholdsFromEnv({});
	assert.deepEqual(defaults.thresholds, DEFAULT_THRESHOLDS);
	assert.deepEqual(defaults.warnings, []);

	const custom = thresholdsFromEnv({
		SMOKE_ROUNDTRIPS: '5',
		SMOKE_MIC_STALL_MS: '750',
		SMOKE_FIRST_MESSAGE_STALL_MS: '2500',
		SMOKE_DEVELOPER_FPS_RATIO: '0.9',
		SMOKE_DEVELOPER_FPS_FLOOR: '24',
		SMOKE_FPS_SAMPLE_MS: '4000',
		SMOKE_OVERLAY_GHOST_MAX_FRACTION: '0.02'
	});
	assert.equal(custom.warnings.length, 0);
	assert.equal(custom.thresholds.roundtrips, 5);
	assert.equal(custom.thresholds.micStallMs, 750);
	assert.equal(custom.thresholds.firstMessageStallMs, 2500);
	assert.equal(custom.thresholds.developerFpsRatio, 0.9);
	assert.equal(custom.thresholds.developerFpsFloor, 24);
	assert.equal(custom.thresholds.fpsSampleMs, 4000);
	assert.equal(custom.thresholds.overlayGhostMaxFraction, 0.02);

	const invalid = thresholdsFromEnv({
		SMOKE_ROUNDTRIPS: 'zero',
		SMOKE_MIC_STALL_MS: '-1',
		SMOKE_DEVELOPER_FPS_RATIO: '0'
	});
	assert.equal(invalid.warnings.length, 3);
	assert.equal(invalid.thresholds.roundtrips, DEFAULT_THRESHOLDS.roundtrips);
	assert.equal(invalid.thresholds.micStallMs, DEFAULT_THRESHOLDS.micStallMs);
	assert.equal(invalid.thresholds.developerFpsRatio, DEFAULT_THRESHOLDS.developerFpsRatio);
});

test('summary counts, exit code and human output reflect PASS/FAIL/SKIP', () => {
	const cases = [
		{ id: 1, title: 'Settings open/back', status: 'PASS', summary: '3 round trips, process alive', metrics: {} },
		{ id: 2, title: 'Overlay ghosting', status: 'SKIP', reason: 'no capture tool', metrics: {} },
		{ id: 3, title: 'Bluetooth A2DP', status: 'PASS', summary: 'selftest 8/8', metrics: {} }
	];
	const counts = summarizeCases(cases);
	assert.deepEqual(counts, { pass: 2, fail: 0, skip: 1 });
	assert.equal(exitCodeFor(cases), 0);

	const summary = buildSummary({
		app: '/tmp/modora',
		environment: { os: 'CachyOS' },
		thresholds: DEFAULT_THRESHOLDS,
		cases,
		startedAt: new Date('2026-01-01T00:00:00.000Z'),
		finishedAt: new Date('2026-01-01T00:00:05.000Z'),
		artifacts: { json: '/tmp/result.json' }
	});
	assert.equal(summary.schemaVersion, 1);
	assert.equal(summary.status, 'passed');
	assert.equal(summary.exitCode, 0);
	assert.equal(summary.durationMs, 5000);
	const text = formatHumanSummary(summary);
	assert.match(text, /PASS\s+1\. Settings open\/back/);
	assert.match(text, /SKIP\s+2\. Overlay ghosting.*no capture tool/);
	assert.match(text, /RESULT: PASS \(2 PASS, 1 SKIP, 0 FAIL\)/);

	const failedCases = [...cases, { id: 4, title: 'FPS', status: 'FAIL', summary: 'dev 20 < 48', metrics: {} }];
	assert.equal(exitCodeFor(failedCases), 1);
	const failedSummary = buildSummary({
		app: '/tmp/modora',
		environment: {},
		thresholds: DEFAULT_THRESHOLDS,
		cases: failedCases,
		startedAt: new Date('2026-01-01T00:00:00.000Z'),
		finishedAt: new Date('2026-01-01T00:00:05.000Z')
	});
	assert.equal(failedSummary.status, 'failed');
	assert.equal(failedSummary.exitCode, 1);
	assert.match(formatHumanSummary(failedSummary), /RESULT: FAIL \(2 PASS, 1 SKIP, 1 FAIL\)/);
});

test('parseInspectorTargets maps overlay and app WebSocket paths', () => {
	const html = `<div id='targetlist'><table><tbody><tr><td class="data"><div class="targetname">Modora</div><div class="targeturl">tauri://localhost/overlay</div></td><td class="input"><input type="button" value="Inspect" onclick="window.open('Main.html?ws=' + window.location.host + '/socket/1/2/WebPage', '_blank', 'location=no,menubar=no,status=no,toolbar=no');"></td></tr></tbody><tbody><tr><td class="data"><div class="targetname">Modora</div><div class="targeturl">tauri://localhost/app</div></td><td class="input"><input type="button" value="Inspect" onclick="window.open('Main.html?ws=' + window.location.host + '/socket/1/1/WebPage', '_blank', 'location=no,menubar=no,status=no,toolbar=no');"></td></tr></tbody></table></div>`;
	const targets = parseInspectorTargets(html);
	assert.deepEqual(targets, [
		{ url: 'tauri://localhost/overlay', path: '/socket/1/2/WebPage' },
		{ url: 'tauri://localhost/app', path: '/socket/1/1/WebPage' }
	]);
});

test('silentWav produces a valid mono 16-bit PCM WAV header', () => {
	const wav = silentWav(0.25, 24000);
	assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
	assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
	assert.equal(wav.readUInt16LE(20), 1);
	assert.equal(wav.readUInt16LE(22), 1);
	assert.equal(wav.readUInt32LE(24), 24000);
	assert.equal(wav.readUInt16LE(34), 16);
	assert.equal(wav.readUInt32LE(40), Math.round(0.25 * 24000) * 2);
	assert.equal(wav.length, 44 + Math.round(0.25 * 24000) * 2);
});

await testAsync('mock server serves models, streamed LLM reply, moment JSON and silent TTS', async () => {
	const mock = await startMockServer({ chunkDelayMs: 2, initialDelayMs: 2, ttsDelayMs: 1 });
	try {
		const models = await fetch(`${mock.url}/v1/models`);
		assert.equal(models.status, 200);
		const modelJson = await models.json();
		assert.equal(modelJson.data[0].id, 'mock-chat');

		const chat = await fetch(`${mock.url}/v1/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'mock-chat', stream: true, messages: [{ role: 'user', content: 'hi' }] })
		});
		assert.equal(chat.status, 200);
		assert.match(chat.headers.get('content-type') || '', /text\/event-stream/);
		const body = await chat.text();
		const chunks = body
			.split('\n')
			.filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
			.map((line) => JSON.parse(line.slice(6)).choices[0].delta.content);
		assert.equal(chunks.join(''), REPLY_TEXT);
		assert.match(chunks.join(''), /happy to chat with you/);

		const moment = await fetch(`${mock.url}/v1/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: 'mock-chat',
				stream: false,
				messages: [{ role: 'system', content: 'You write a short story moment for Modora' }]
			})
		});
		const momentJson = await moment.json();
		const scene = JSON.parse(momentJson.choices[0].message.content);
		assert.equal(typeof scene.dialogue, 'string');

		const speech = await fetch(`${mock.url}/v1/audio/speech`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: 'kokoro', input: 'Hello', voice: 'af_bella' })
		});
		assert.equal(speech.status, 200);
		assert.match(speech.headers.get('content-type') || '', /audio\/wav/);
		const wav = Buffer.from(await speech.arrayBuffer());
		assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
		assert.ok(wav.length > 128);

		const kinds = mock.requests.map((request) => request.kind);
		assert.ok(kinds.includes('models'));
		assert.ok(kinds.includes('chat'));
		assert.ok(kinds.includes('moment'));
		assert.ok(kinds.includes('tts'));
	} finally {
		await mock.close();
	}
});

if (failures.length > 0) {
	console.error(`RESULT: FAIL (${passed} passed, ${failures.length} failed)`);
	process.exit(1);
}
console.log(`RESULT: PASS (${passed} checks)`);
