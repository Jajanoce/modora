import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettingsTarget, DEFAULT_SETTINGS_PATH } from './settings-nav.ts';

test('default target is the Settings root', () => {
	assert.equal(DEFAULT_SETTINGS_PATH, '/app/settings');
	assert.equal(resolveSettingsTarget(undefined), '/app/settings');
	assert.equal(resolveSettingsTarget({}), '/app/settings');
	assert.equal(resolveSettingsTarget({ path: '' }), '/app/settings');
});

test('in-app Settings paths (with query or hash) are accepted as-is', () => {
	for (const p of [
		'/app/settings',
		'/app/settings/',
		'/app/settings/persona',
		'/app/settings/persona?view=state',
		'/app/settings/display#theme'
	]) {
		assert.equal(resolveSettingsTarget({ path: p }), p);
	}
});

test('anything outside /app/settings falls back to the default', () => {
	for (const p of [
		'/app',
		'/app/settingsx',
		'/overlay',
		'/app/chat',
		'settings',
		'https://evil.example/app/settings',
		'//evil.example/app/settings',
		'javascript:alert(1)',
		'/app/settings/../chat',
		'/app/settings/%2e%2e/chat',
		'/app/settings\\..\\chat'
	]) {
		assert.equal(resolveSettingsTarget({ path: p }), '/app/settings', p);
	}
});

test('non-string or malformed payloads fall back to the default', () => {
	for (const payload of [null, 42, 'x', [], { path: 5 }, { path: null }, { path: {} }]) {
		assert.equal(resolveSettingsTarget(payload), '/app/settings');
	}
});
