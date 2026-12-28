import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyProfileSettings, type ProfileSettingsSource } from './profile-settings-service.ts';
import {
	profileCatalogIndex,
	sanitizeProfileCatalogs,
	sanitizeSettingsSnapshot,
	shapeAvatarCatalog,
	shapeCurrentSettings,
	shapeTtsProviderCatalog,
	type ModUiProfileCatalogs,
} from './profile-settings.ts';
import { createProfileStandbyController } from './profile-standby.ts';

const SECRET = 'sk-live-SECRETKEY';
const CRED = 'https://user:pass@example.invalid/v1';

test('TTS catalog metadata cannot carry credentialed URLs, file or blob ids', () => {
	const shaped = shapeTtsProviderCatalog(
		[{ id: 'elevenlabs', name: 'ElevenLabs', apiKey: SECRET, baseUrl: CRED,
			headers: { Authorization: `Bearer ${SECRET}` }, models: [{ id: CRED, name: CRED }] }] as never,
		{ isConfigured: () => true, cachedModels: () => [{ id: 'file:///etc/passwd', name: 'blob:http://localhost/x' }] as never },
	);
	const cleaned = sanitizeProfileCatalogs({
		avatars: [], ttsProviders: shaped, animations: { idleCandidates: [], thinkingOptions: [], emotes: [] },
	});
	const json = JSON.stringify(cleaned);
	for (const leak of [SECRET, 'user:pass', 'file:', 'blob:', 'Authorization']) {
		assert.equal(json.includes(leak), false, leak);
	}
});

test('TTS provider/model ids, labels and defaultModel reject unsafe strings', () => {
	const shaped = shapeTtsProviderCatalog(
		[
			{ id: CRED, name: 'Unsafe id', models: [{ id: 'safe', name: 'Safe' }] },
			{ id: 'safe-provider', name: 'blob:http://localhost/label', models: [{ id: 'safe', name: 'Safe' }] },
			{
				id: 'elevenlabs',
				name: 'ElevenLabs',
				models: [
					{ id: 'v2', name: 'V2' },
					{ id: CRED, name: 'Credentialed voice' },
					{ id: 'file:///etc/passwd', name: 'File model' },
					{ id: 'blob:http://localhost/x', name: 'Blob model' },
					{ id: 'safe-model', name: `Bearer ${SECRET}` },
					{ id: 'secret-model', name: 'Authorization: Bearer token' },
				],
			},
		] as never,
		{ isConfigured: () => true },
	);
	assert.deepEqual(shaped, [
		{
			id: 'elevenlabs',
			label: 'ElevenLabs',
			configured: true,
			models: [{ id: 'v2', label: 'V2' }],
			defaultModel: 'v2',
		},
	]);
	const cleaned = sanitizeProfileCatalogs({
		avatars: [],
		ttsProviders: [
			{ id: CRED, label: 'Unsafe id', configured: true, models: [], defaultModel: '' },
			{ id: 'safe-provider', label: 'blob:http://localhost/label', configured: true, models: [], defaultModel: '' },
			{
				id: 'elevenlabs',
				label: 'ElevenLabs',
				configured: true,
				models: [
					{ id: 'v2', label: 'V2' },
					{ id: 'file:///etc/passwd', label: 'File model' },
					{ id: 'blob:http://localhost/x', label: 'Blob model' },
					{ id: CRED, label: CRED },
					{ id: 'safe-model', label: `Bearer ${SECRET}` },
				],
				defaultModel: CRED,
			},
		],
		animations: { idleCandidates: [], thinkingOptions: [], emotes: [] },
	});
	assert.deepEqual(cleaned?.ttsProviders, [
		{
			id: 'elevenlabs',
			label: 'ElevenLabs',
			configured: true,
			models: [{ id: 'v2', label: 'V2' }],
			defaultModel: '',
		},
	]);
	const json = JSON.stringify({ shaped, cleaned });
	for (const leak of [SECRET, 'user:pass', 'file:', 'blob:', 'Authorization', 'Bearer']) {
		assert.equal(json.includes(leak), false, leak);
	}
});

test('current settings snapshots blank unsafe TTS values without mutating the stored setting', () => {
	const raw = {
		providerId: 'elevenlabs',
		model: CRED,
		voiceId: 'file:///etc/passwd',
	};
	const shaped = shapeCurrentSettings({
		companionName: 'Aka',
		personality: 'Calm',
		systemPrompt: '',
		defaultSystemPrompt: '',
		avatarId: 'default-vita',
		tts: raw,
		animations: { idlePool: [], thinkingId: null, enabledEmotes: [] },
	});
	assert.deepEqual(shaped.tts, { providerId: 'elevenlabs', model: '', voiceId: '' });
	assert.deepEqual(raw, { providerId: 'elevenlabs', model: CRED, voiceId: 'file:///etc/passwd' });

	const snapshot = sanitizeSettingsSnapshot({
		currentSettings: {
			companionName: 'Aka',
			personality: 'Calm',
			systemPrompt: '',
			defaultSystemPrompt: '',
			avatarId: 'default-vita',
			tts: { providerId: 'sk-live-SECRETKEY', model: 'blob:http://localhost/x', voiceId: CRED },
			animations: { idlePool: [], thinkingId: null, enabledEmotes: [] },
		},
		standby: { active: true, standby: false, manualOverride: false, revision: 1, updatedAt: 1 },
	});
	assert.deepEqual(snapshot?.currentSettings.tts, { providerId: '', model: '', voiceId: '' });
	const json = JSON.stringify(snapshot);
	for (const leak of [SECRET, 'user:pass', 'file:', 'blob:']) {
		assert.equal(json.includes(leak), false, leak);
	}
});

test('avatar previewUrl drops blob, file and userinfo URLs', () => {
	const avatars = shapeAvatarCatalog([
		{ id: 'a', name: 'A', isDefault: true, previewUrl: 'blob:http://localhost/x', apiKey: SECRET },
		{ id: 'b', name: 'B', isCustom: true, previewUrl: CRED },
	] as never);
	const json = JSON.stringify(avatars);
	assert.equal(json.includes(SECRET), false);
	assert.equal(json.includes('blob:'), false);
	assert.equal(json.includes('user:pass'), false);
	assert.equal(avatars.every((item) => item.previewUrl === null), true);
});

test('unknown ids do not write', async () => {
	const catalogs: ModUiProfileCatalogs = {
		avatars: [{ id: 'default-vita', name: 'Yuki', isCustom: false, previewUrl: null }],
		ttsProviders: [{ id: 'elevenlabs', label: 'ElevenLabs', configured: true, models: [], defaultModel: '' }],
		animations: { idleCandidates: [{ id: 'idle_1', name: 'Idle', kind: 'idle', isCustom: false, description: '', enabled: false }],
			thinkingOptions: [], emotes: [{ id: 'vrma_01', name: 'Wave', kind: 'emote', isCustom: false, description: '', enabled: true }] },
	};
	let writes = 0;
	const source: ProfileSettingsSource = {
		readCatalogs: () => catalogs,
		readCurrentSettings: () => ({ companionName: 'M', personality: '', systemPrompt: '', defaultSystemPrompt: '', avatarId: 'default-vita', tts: { providerId: '', model: '', voiceId: '' }, animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: [] } }),
		writeProfile: () => { writes += 1; },
		standby: createProfileStandbyController(),
	};
	const base = { companionName: 'Aki', personality: 'Calm', systemPrompt: '', avatarId: 'default-vita', tts: { providerId: 'elevenlabs', model: '', voiceId: '' }, animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['vrma_01'] } };
	assert.equal(profileCatalogIndex(catalogs).avatarIds.includes('ghost'), false);
	assert.equal((await applyProfileSettings({ ...base, avatarId: 'ghost' }, source)).status, 'invalid');
	assert.equal((await applyProfileSettings({ ...base, tts: { ...base.tts, providerId: 'nope' } }, source)).status, 'invalid');
	assert.equal((await applyProfileSettings({ ...base, animations: { ...base.animations, idlePool: ['missing'] } }, source)).status, 'invalid');
	assert.equal(writes, 0);
});
