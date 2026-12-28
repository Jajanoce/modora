import test from 'node:test';
import assert from 'node:assert/strict';

import { parseDisplaySettings, sanitizeCamera } from './display-parser.ts';
import { PHYSICS_INTENSITY_DEFAULT } from '../engine/spring-physics.ts';
import { LIPSYNC_INTENSITY_DEFAULT, LIPSYNC_INTENSITY_MAX, LIPSYNC_INTENSITY_MIN } from '../services/lipsync/analyzer.ts';
import {
	CAMERA_DEFAULTS,
	CAMERA_LIMITS,
	DEFAULT_CHAT_DISPLAY_MODE,
	DEFAULT_SIDEBAR_POSITION,
	DEFAULT_TYPING_INDICATOR_DELAY_MS,
	DEFAULT_WAIT_TONE_ENABLED,
	DEFAULT_TEXT_REVEAL_SPEED,
	DEFAULT_CHAT_BAR_ALIGNMENT,
	REVEAL_SPEED_MS
} from './display-types.ts';

test('returns defaults for null input', () => {
	const result = parseDisplaySettings(null);
	assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	assert.deepEqual(result.overlayCamera, CAMERA_DEFAULTS);
	assert.equal(result.physicsIntensity, PHYSICS_INTENSITY_DEFAULT);
	assert.equal(result.chatDisplayMode, 'sidebar');
	assert.equal(result.sidebarPosition, 'right');
	assert.equal(result.textRevealSpeed, 'normal');
	assert.equal(result.chatWindowSplit, '70-30');
	assert.equal(result.waitToneEnabled, DEFAULT_WAIT_TONE_ENABLED);
	assert.equal(result.typingIndicatorDelayMs, DEFAULT_TYPING_INDICATOR_DELAY_MS);
});

test('returns defaults for invalid JSON string', () => {
	const originalWarn = console.warn;
	console.warn = () => {};
	try {
		const result = parseDisplaySettings('not-json');
		assert.equal(result.chatDisplayMode, 'bubble');
		assert.equal(result.sidebarPosition, DEFAULT_SIDEBAR_POSITION);
	} finally {
		console.warn = originalWarn;
	}
});

test('returns defaults for JSON null', () => {
	const result = parseDisplaySettings('null');
	assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	assert.deepEqual(result.overlayCamera, CAMERA_DEFAULTS);
});

test('returns defaults for JSON array', () => {
	const result = parseDisplaySettings('[1,2,3]');
	assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	assert.deepEqual(result.overlayCamera, CAMERA_DEFAULTS);
});

test('parses valid settings object', () => {
	const result = parseDisplaySettings({
		camera: { fov: 45, zoom: 1.5, height: 0.1 },
		overlayCamera: { fov: 30, zoom: 0.8, height: -0.1 },
		physicsIntensity: 0.75,
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'left'
	});
	assert.deepEqual(result.camera, { fov: 45, zoom: 1.5, height: 0.1, panX: 0 });
	assert.deepEqual(result.overlayCamera, { fov: 30, zoom: 0.8, height: -0.1, panX: 0 });
	assert.equal(result.physicsIntensity, 0.75);
	assert.equal(result.chatDisplayMode, 'sidebar');
	assert.equal(result.sidebarPosition, 'left');
});

test('parses valid settings from JSON string', () => {
	const raw = JSON.stringify({
		camera: { fov: 40, zoom: 1.2, height: 0 },
		chatDisplayMode: 'both',
		sidebarPosition: 'right'
	});
	const result = parseDisplaySettings(raw);
	assert.equal(result.chatDisplayMode, 'sidebar');
	assert.equal(result.sidebarPosition, 'right');
});

test('falls back to defaults for missing fields', () => {
	const result = parseDisplaySettings({});
	assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	assert.deepEqual(result.overlayCamera, CAMERA_DEFAULTS);
	assert.equal(result.physicsIntensity, PHYSICS_INTENSITY_DEFAULT);
	assert.equal(result.chatDisplayMode, 'bubble');
	assert.equal(result.chatWindowSplit, '70-30');
	assert.equal(result.sidebarPosition, DEFAULT_SIDEBAR_POSITION);
	assert.equal(result.waitToneEnabled, DEFAULT_WAIT_TONE_ENABLED);
	assert.equal(result.typingIndicatorDelayMs, DEFAULT_TYPING_INDICATOR_DELAY_MS);
});

test('keeps the legacy layout fallback without losing independent valid fields', () => {
	for (const chatDisplayMode of ['floating', {}, null, undefined]) {
		const result = parseDisplaySettings({ chatDisplayMode, chatWindowSplit: 'full',
			sidebarPosition: 'left', textRevealSpeed: 'fast', keepScreenAwake: true });
		assert.equal(result.chatDisplayMode, 'bubble');
		assert.equal(result.chatWindowSplit, 'full');
		assert.equal(result.sidebarPosition, 'left');
		assert.equal(result.textRevealSpeed, 'fast');
		assert.equal(result.keepScreenAwake, true);
	}
});

test('ignores invalid sidebar position values', () => {
	const result = parseDisplaySettings({ sidebarPosition: 'top' });
	assert.equal(result.sidebarPosition, DEFAULT_SIDEBAR_POSITION);
});

test('clamps out-of-range camera values', () => {
	const result = parseDisplaySettings({
		camera: { fov: 999, zoom: 999, height: 999 }
	});
	assert.equal(result.camera.fov, 60);
	assert.equal(result.camera.zoom, 2.5);
	assert.equal(result.camera.height, 0.5);
});

test('migrates legacy cameraDistance setting', () => {
	const result = parseDisplaySettings({ cameraDistance: 2.0 });
	assert.equal(result.camera.zoom, 1);
	assert.deepEqual(result.overlayCamera, result.camera);
});

test('uses main camera for overlay camera when overlay camera is missing', () => {
	const result = parseDisplaySettings({
		camera: { fov: 45, zoom: 1.5, height: 0.1 }
	});
	assert.deepEqual(result.overlayCamera, { fov: 45, zoom: 1.5, height: 0.1, panX: 0 });
});

test('returns defaults for undefined input', () => {
	const result = parseDisplaySettings(undefined);
	assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	assert.deepEqual(result.overlayCamera, CAMERA_DEFAULTS);
	assert.equal(result.physicsIntensity, PHYSICS_INTENSITY_DEFAULT);
	assert.equal(result.chatDisplayMode, DEFAULT_CHAT_DISPLAY_MODE);
	assert.equal(result.sidebarPosition, DEFAULT_SIDEBAR_POSITION);
});

test('sanitizeCamera isolates and clamps camera values independently', () => {
	const raw = { fov: 999, zoom: -10, height: 2 };
	const sanitized = sanitizeCamera(raw);
	assert.deepEqual(sanitized, {
		fov: CAMERA_LIMITS.fov.max,
		zoom: CAMERA_LIMITS.zoom.min,
		height: CAMERA_LIMITS.height.max,
		panX: 0
	});
	// Original object must not be mutated
	assert.deepEqual(raw, { fov: 999, zoom: -10, height: 2 });
});

test('sanitizeCamera fills missing values from defaults', () => {
	const sanitized = sanitizeCamera({ zoom: 2.0 });
	assert.equal(sanitized.fov, CAMERA_DEFAULTS.fov);
	assert.equal(sanitized.zoom, 2.0);
	assert.equal(sanitized.height, CAMERA_DEFAULTS.height);
});

test('defaults waitToneEnabled to false when missing', () => {
	const result = parseDisplaySettings({});
	assert.equal(result.waitToneEnabled, DEFAULT_WAIT_TONE_ENABLED);
});

test('parses waitToneEnabled when present', () => {
	const enabled = parseDisplaySettings({ waitToneEnabled: true });
	assert.equal(enabled.waitToneEnabled, true);

	const disabled = parseDisplaySettings({ waitToneEnabled: false });
	assert.equal(disabled.waitToneEnabled, false);
});

test('ignores non-boolean waitToneEnabled values', () => {
	const result = parseDisplaySettings({ waitToneEnabled: 'yes' });
	assert.equal(result.waitToneEnabled, DEFAULT_WAIT_TONE_ENABLED);
});

test('defaults typingIndicatorDelayMs to 0 when missing', () => {
	const result = parseDisplaySettings({});
	assert.equal(result.typingIndicatorDelayMs, DEFAULT_TYPING_INDICATOR_DELAY_MS);
});

test('parses and clamps typingIndicatorDelayMs', () => {
	const result = parseDisplaySettings({ typingIndicatorDelayMs: 1500 });
	assert.equal(result.typingIndicatorDelayMs, 1500);

	const negative = parseDisplaySettings({ typingIndicatorDelayMs: -500 });
	assert.equal(negative.typingIndicatorDelayMs, 0);

	const tooLarge = parseDisplaySettings({ typingIndicatorDelayMs: 999999 });
	assert.equal(tooLarge.typingIndicatorDelayMs, 10000);
});

test('ignores invalid typingIndicatorDelayMs values', () => {
	const result = parseDisplaySettings({ typingIndicatorDelayMs: 'fast' });
	assert.equal(result.typingIndicatorDelayMs, DEFAULT_TYPING_INDICATOR_DELAY_MS);
});

test('ignores NaN typingIndicatorDelayMs', () => {
	const result = parseDisplaySettings({ typingIndicatorDelayMs: NaN });
	assert.equal(result.typingIndicatorDelayMs, DEFAULT_TYPING_INDICATOR_DELAY_MS);
});

test('parses text reveal speed and bar alignment', () => {
	const result = parseDisplaySettings({ textRevealSpeed: 'fast', chatBarAlignment: 'left' });
	assert.equal(result.textRevealSpeed, 'fast');
	assert.equal(result.chatBarAlignment, 'left');
});

test('falls back to defaults for unknown reveal speed and alignment', () => {
	const result = parseDisplaySettings({ textRevealSpeed: 'warp', chatBarAlignment: 'top' });
	assert.equal(result.textRevealSpeed, DEFAULT_TEXT_REVEAL_SPEED);
	assert.equal(result.chatBarAlignment, DEFAULT_CHAT_BAR_ALIGNMENT);
});

test('falls back to defaults for non-string reveal speed and alignment', () => {
	const result = parseDisplaySettings({ textRevealSpeed: 42, chatBarAlignment: null });
	assert.equal(result.textRevealSpeed, DEFAULT_TEXT_REVEAL_SPEED);
	assert.equal(result.chatBarAlignment, DEFAULT_CHAT_BAR_ALIGNMENT);
});

test('defaults reveal speed and alignment when absent', () => {
	const result = parseDisplaySettings({ chatDisplayMode: 'bubble' });
	assert.equal(result.textRevealSpeed, DEFAULT_TEXT_REVEAL_SPEED);
	assert.equal(result.chatBarAlignment, DEFAULT_CHAT_BAR_ALIGNMENT);
});


test('pan persists independently for both camera profiles and clamps to limits', () => {
	const settings = parseDisplaySettings(JSON.stringify({
		camera: { panX: -0.3 }, overlayCamera: { panX: 0.6 }
	}));
	assert.equal(settings.camera.panX, -0.3);
	assert.equal(settings.overlayCamera.panX, 0.6);
	assert.equal(sanitizeCamera({ panX: -100 }).panX, CAMERA_LIMITS.panX.min);
	assert.equal(sanitizeCamera({ panX: 100 }).panX, CAMERA_LIMITS.panX.max);
	assert.equal(parseDisplaySettings({ cameraDistance: 2 }).camera.panX, 0);
});

test('camera settings reject malformed and non-finite persisted values', () => {
	for (const bad of [NaN, Infinity, -Infinity, '0.5', null, {}, []]) {
		const result = parseDisplaySettings({ camera: { panX: bad, zoom: bad, fov: bad, height: bad } });
		assert.deepEqual(result.camera, CAMERA_DEFAULTS);
	}
});


test('obsolete floating layout does not change the remaining display preferences', () => {
 const saved = { chatDisplayMode: 'sidebar', sidebarPosition: 'left', camera: { panX: 0.25 } };
 assert.deepEqual(parseDisplaySettings({ ...saved, chatWindowLayout: 'floating' }), parseDisplaySettings(saved));
});

test('keep-awake requires an explicit boolean opt-in', () => {
	for (const value of [undefined, null, false, 'true', 1, {}]) {
		assert.equal(parseDisplaySettings({ keepScreenAwake: value }).keepScreenAwake, false);
	}
	assert.equal(parseDisplaySettings(JSON.stringify({ keepScreenAwake: true })).keepScreenAwake, true);
});

test('mood expressions default on and only an explicit false turns them off', () => {
	assert.equal(parseDisplaySettings(null).moodExpressions, true);
	assert.equal(parseDisplaySettings({}).moodExpressions, true);
	for (const value of [undefined, null, true, 'false', 0, {}]) {
		assert.equal(parseDisplaySettings({ moodExpressions: value }).moodExpressions, true);
	}
	assert.equal(parseDisplaySettings(JSON.stringify({ moodExpressions: false })).moodExpressions, false);
});

test('generated moments default on and only an explicit false turns them off', () => {
	assert.equal(parseDisplaySettings(null).generatedMoments, true);
	assert.equal(parseDisplaySettings({}).generatedMoments, true);
	for (const value of [undefined, null, true, 'false', 0, {}]) {
		assert.equal(parseDisplaySettings({ generatedMoments: value }).generatedMoments, true);
	}
	assert.equal(parseDisplaySettings(JSON.stringify({ generatedMoments: false })).generatedMoments, false);
});

test('legacy layouts keep their meaning and gain the split default', () => {
	for (const [legacy, mode] of [['off', 'bubble'], ['both', 'sidebar']]) {
		const result = parseDisplaySettings(JSON.stringify({ chatDisplayMode: legacy,
			chatWindowLayout: 'floating', cameraDistance: 1, sidebarPosition: 'left', textRevealSpeed: 'slow' }));
		assert.equal(result.chatDisplayMode, mode);
		assert.equal(result.chatWindowSplit, '70-30');
		assert.equal(result.sidebarPosition, 'left');
		assert.equal(result.textRevealSpeed, 'slow');
		assert.equal(result.camera.zoom, 2);
		assert.deepEqual(result.overlayCamera, result.camera);
	}
});

test('saved valid Chat Display values round trip without changing reveal cadence', () => {
	assert.deepEqual(REVEAL_SPEED_MS, { off: 0, slow: 110, normal: 60, fast: 30 });
	for (const [chatDisplayMode, sidebarPosition, textRevealSpeed, chatWindowSplit] of [
		['bubble', 'left', 'off', 'full'],
		['sidebar', 'right', 'slow', '50-50'],
		['sidebar', 'left', 'normal', '70-30'],
		['bubble', 'right', 'fast', '50-50']
	]) {
		const saved = { chatDisplayMode, sidebarPosition, textRevealSpeed, chatWindowSplit };
		const result = parseDisplaySettings(JSON.stringify(saved));
		for (const [key, value] of Object.entries(saved)) {
			assert.equal(result[key as keyof typeof result], value);
		}
		assert.deepEqual(parseDisplaySettings(JSON.stringify(result)), result);
	}
});

test('invalid split falls back independently', () => {
	for (const chatWindowSplit of ['floating', '70/30', 50, null, {}, []]) {
		const result = parseDisplaySettings({ chatWindowSplit, chatDisplayMode: 'sidebar',
			sidebarPosition: 'left', textRevealSpeed: 'off', waitToneEnabled: true });
		assert.equal(result.chatWindowSplit, '70-30');
		assert.equal(result.chatDisplayMode, 'sidebar');
		assert.equal(result.sidebarPosition, 'left');
		assert.equal(result.textRevealSpeed, 'off');
		assert.equal(result.waitToneEnabled, true);
	}
});

test('fresh default is Chat window while every stored record keeps legacy bubble', () => {
	assert.equal(parseDisplaySettings(null).chatDisplayMode, 'sidebar');
	assert.equal(parseDisplaySettings(undefined).chatDisplayMode, 'sidebar');
	for (const raw of [{}, '{}', '', '{', { chatDisplayMode: 'off' }]) {
		assert.equal(parseDisplaySettings(raw as unknown).chatDisplayMode, 'bubble');
	}
});

test('existing payload without chatWindowSplit and old-parser payload stay compatible', () => {
	const legacy = { chatDisplayMode: 'both', sidebarPosition: 'left', textRevealSpeed: 'fast' };
	const parsed = parseDisplaySettings(JSON.stringify(legacy));
	assert.equal(parsed.chatDisplayMode, 'sidebar');
	assert.equal(parsed.chatWindowSplit, '70-30');
	assert.deepEqual(parseDisplaySettings(JSON.stringify(parsed)), parsed);
});

test('mouth movement defaults, keeps valid values, and clamps the rest', () => {
	assert.equal(parseDisplaySettings(null).lipSyncIntensity, LIPSYNC_INTENSITY_DEFAULT);
	assert.equal(parseDisplaySettings({}).lipSyncIntensity, LIPSYNC_INTENSITY_DEFAULT);
	assert.equal(parseDisplaySettings({ lipSyncIntensity: 0.75 }).lipSyncIntensity, 0.75);
	assert.equal(parseDisplaySettings({ lipSyncIntensity: 9 }).lipSyncIntensity, LIPSYNC_INTENSITY_MAX);
	assert.equal(parseDisplaySettings({ lipSyncIntensity: 0 }).lipSyncIntensity, LIPSYNC_INTENSITY_MIN);
	assert.equal(parseDisplaySettings({ lipSyncIntensity: 'loud' }).lipSyncIntensity, LIPSYNC_INTENSITY_DEFAULT);
	assert.equal(parseDisplaySettings({ lipSyncIntensity: Number.NaN }).lipSyncIntensity, LIPSYNC_INTENSITY_DEFAULT);
});

test('overlay settings default false and accept only explicit booleans', () => {
	for (const raw of [null, undefined, '{}', {}]) {
		const result = parseDisplaySettings(raw as unknown);
		assert.equal(result.autoHideControls, false);
		assert.equal(result.disableBackgroundBlur, false);
		assert.equal(result.disableWindowBorder, false);
	}
	for (const value of [undefined, null, 1, 'true', {}, []]) {
		const result = parseDisplaySettings({
			autoHideControls: value,
			disableBackgroundBlur: value,
			disableWindowBorder: value
		});
		assert.equal(result.autoHideControls, false);
		assert.equal(result.disableBackgroundBlur, false);
		assert.equal(result.disableWindowBorder, false);
	}
	const parsed = parseDisplaySettings(JSON.stringify({
		autoHideControls: true,
		disableBackgroundBlur: true,
		disableWindowBorder: true,
		keepScreenAwake: true
	}));
	assert.equal(parsed.autoHideControls, true);
	assert.equal(parsed.disableBackgroundBlur, true);
	assert.equal(parsed.disableWindowBorder, true);
	assert.equal(parsed.keepScreenAwake, true);
	assert.deepEqual(parseDisplaySettings(JSON.stringify(parsed)), parsed);
});
