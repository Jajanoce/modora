import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	applyProfileSettings,
	readProfileSettingsSnapshot,
	readProfileStandbyState,
	setProfileStandby,
	type ProfileSettingsSource,
} from './profile-settings-service.ts';
import {
	profileSettingsFingerprint,
	shapeAnimationCatalog,
	shapeAvatarCatalog,
	shapeCurrentSettings,
	shapeTtsProviderCatalog,
	type ModUiCurrentSettings,
	type ModUiProfileCatalogs,
	type ModUiProfileSettings,
} from './profile-settings.ts';
import {
	createProfileStandbyController,
	type ProfileStandbyStorage,
} from './profile-standby.ts';

const KEY = 'test-service-standby';

function memoryStorage(): ProfileStandbyStorage {
	const values = new Map<string, string>();
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
	};
}

function buildCatalogs(): ModUiProfileCatalogs {
	const idles = Array.from({ length: 65 }, (_, index) => `idle_${index + 1}`).map((id) => ({
		id,
		name: id,
		kind: 'idle' as const,
		isCustom: false,
		description: '',
		enabled: false,
	}));
	const emotes = Array.from({ length: 65 }, (_, index) => `emote_${index + 1}`).map((id) => ({
		id,
		name: id,
		kind: 'emote' as const,
		isCustom: false,
		description: '',
		enabled: true,
	}));
	const custom = { id: 'anim-1', name: 'Custom', kind: 'custom' as const, isCustom: true, description: '', enabled: false };
	return {
		avatars: shapeAvatarCatalog([
			{ id: 'default-vita', name: 'Yuki', isDefault: true, previewUrl: 'data:image/png;base64,AAAA' },
			{ id: 'custom-1', name: 'Custom', isDefault: false },
		]),
		ttsProviders: shapeTtsProviderCatalog(
			[
				{ id: 'elevenlabs', name: 'ElevenLabs', models: [{ id: 'v2', name: 'V2' }] },
				{ id: 'local-tts', name: 'Local TTS', models: [{ id: 'kokoro', name: 'Kokoro' }] },
			],
			{ isConfigured: (id) => id === 'elevenlabs' || id === 'local-tts' },
		),
		animations: shapeAnimationCatalog([...idles, ...emotes, custom]),
	};
}

function createFakeSource(options: { now?: () => number } = {}) {
	const catalogs = buildCatalogs();
	let clock = 1;
	const storage = memoryStorage();
	const standby = createProfileStandbyController({
		storage,
		storageKey: KEY,
		now: options.now ?? (() => clock++),
	});
	let current: ModUiCurrentSettings = shapeCurrentSettings({
		companionName: 'Modora',
		personality: 'Warm and playful.',
		systemPrompt: '',
		defaultSystemPrompt: 'You are Modora, a helpful AI companion.',
		avatarId: 'default-vita',
		tts: { providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy' },
		animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['emote_1'] },
	});
	const untouched = {
		display: { mode: 'full' },
		experience: { appMode: 'companion' },
		llm: { activeProvider: 'openai', activeModel: 'gpt' },
		stt: { activeProvider: 'local-stt' },
		mcp: { servers: ['one'] },
		memory: { items: 3 },
	};
	const writes: ModUiProfileSettings[] = [];
	const source: ProfileSettingsSource = {
		readCatalogs: () => structuredClone(catalogs),
		readCurrentSettings: () => structuredClone(current),
		writeProfile: async (settings) => {
			writes.push(settings);
			// Simulate the store hooks firing during the mod's own write.
			standby.recordManualEdit('store-write');
			current = {
				...current,
				...settings,
				tts: { ...settings.tts },
				animations: { ...settings.animations },
				// Derived from app mode/name, recomputed after the write.
				defaultSystemPrompt: `Default for ${settings.companionName}`,
			};
		},
		standby,
	};
	return {
		catalogs,
		source,
		standby,
		storage,
		writes,
		untouched,
		getCurrent: () => current,
		setCurrent: (next: ModUiCurrentSettings) => {
			current = next;
		},
	};
}

const validProfile: ModUiProfileSettings = {
	companionName: 'Aki',
	personality: 'Calm and observant.',
	systemPrompt: 'Speak softly.',
	avatarId: 'custom-1',
	tts: { providerId: 'local-tts', model: 'kokoro', voiceId: 'af_bella' },
	animations: {
		idlePool: ['idle_1', 'anim-1'],
		thinkingId: 'emote_2',
		enabledEmotes: ['emote_1', 'anim-1'],
	},
};

test('readProfileSettingsSnapshot syncs the fingerprint and exposes standby state', () => {
	const fixture = createFakeSource();
	const initial = readProfileSettingsSnapshot(fixture.source);
	assert.deepEqual(initial, {
		currentSettings: fixture.getCurrent(),
		standby: {
			active: false,
			standby: false,
			manualOverride: false,
			revision: 0,
			updatedAt: 0,
		},
	});
	const fingerprint = profileSettingsFingerprint(initial.currentSettings);
	fixture.standby.markApplied(fingerprint);
	assert.equal(readProfileSettingsSnapshot(fixture.source).standby.active, true);

	// Simulate an external edit that bypassed store hooks.
	const edited = {
		...fixture.getCurrent(),
		personality: 'Changed outside the stores',
	};
	fixture.setCurrent(edited);
	const afterExternal = readProfileSettingsSnapshot(fixture.source);
	assert.deepEqual(afterExternal.standby, {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: afterExternal.standby.updatedAt,
	});
	assert.ok(afterExternal.standby.updatedAt >= 1);
	assert.equal(readProfileStandbyState(fixture.source).standby, true);
});

test('applyProfileSettings validates before writing and returns clear errors unchanged', async () => {
	const fixture = createFakeSource();
	const before = fixture.getCurrent();
	const unknownAvatar = await applyProfileSettings(
		{ ...validProfile, avatarId: 'ghost-avatar' },
		fixture.source,
	);
	assert.deepEqual(unknownAvatar, { status: 'invalid', message: 'Unknown avatar id: ghost-avatar' });
	const unknownAnimation = await applyProfileSettings(
		{ ...validProfile, animations: { ...validProfile.animations, enabledEmotes: ['ghost-emote'] } },
		fixture.source,
	);
	assert.deepEqual(unknownAnimation, { status: 'invalid', message: 'Unknown animation id: ghost-emote' });
	const unknownProvider = await applyProfileSettings(
		{ ...validProfile, tts: { ...validProfile.tts, providerId: 'ghost-tts' } },
		fixture.source,
	);
	assert.deepEqual(unknownProvider, { status: 'invalid', message: 'Unknown TTS provider id: ghost-tts' });
	assert.equal(fixture.writes.length, 0);
	assert.deepEqual(fixture.getCurrent(), before);
	assert.deepEqual(fixture.standby.snapshot(), {
		active: false,
		standby: false,
		manualOverride: false,
		revision: 0,
		updatedAt: 0,
	});
	assert.deepEqual(fixture.untouched, {
		display: { mode: 'full' },
		experience: { appMode: 'companion' },
		llm: { activeProvider: 'openai', activeModel: 'gpt' },
		stt: { activeProvider: 'local-stt' },
		mcp: { servers: ['one'] },
		memory: { items: 3 },
	});
});

test('applyProfileSettings writes all six blocks, marks active, and keeps the apply guard active', async () => {
	const fixture = createFakeSource();
	const result = await applyProfileSettings(validProfile, fixture.source);
	assert.equal(result.status, 'ok');
	assert.equal(fixture.writes.length, 1);
	assert.deepEqual(fixture.writes[0], validProfile);
	assert.deepEqual(fixture.untouched, {
		display: { mode: 'full' },
		experience: { appMode: 'companion' },
		llm: { activeProvider: 'openai', activeModel: 'gpt' },
		stt: { activeProvider: 'local-stt' },
		mcp: { servers: ['one'] },
		memory: { items: 3 },
	});
	assert.equal(fixture.standby.snapshot().active, true);
	assert.equal(fixture.standby.snapshot().standby, false);
	assert.equal(fixture.standby.snapshot().manualOverride, false);
	assert.equal(
		fixture.standby.fingerprint(),
		profileSettingsFingerprint(fixture.getCurrent()),
	);
	if (result.status === 'ok') {
		assert.deepEqual(result.value.currentSettings, fixture.getCurrent());
		assert.equal(result.value.standby.active, true);
		assert.equal(result.value.standby.standby, false);
	}
});

test('applyProfileSettings supports 64 idle and emote items and text-only TTS normalization', async () => {
	const fixture = createFakeSource();
	const idlePool = Array.from({ length: 64 }, (_, index) => `idle_${index + 1}`);
	const enabledEmotes = Array.from({ length: 64 }, (_, index) => `emote_${index + 1}`);
	const result = await applyProfileSettings(
		{
			...validProfile,
			tts: { providerId: 'none', model: 'v2', voiceId: 'alloy' },
			animations: { idlePool, thinkingId: null, enabledEmotes },
		},
		fixture.source,
	);
	assert.equal(result.status, 'ok');
	assert.deepEqual(fixture.writes[0]?.tts, { providerId: '', model: '', voiceId: '' });
	assert.deepEqual(fixture.writes[0]?.animations, { idlePool, thinkingId: null, enabledEmotes });
	if (result.status === 'ok') {
		assert.deepEqual(result.value.currentSettings.tts, { providerId: '', model: '', voiceId: '' });
		assert.deepEqual(result.value.currentSettings.animations.idlePool, idlePool);
		assert.deepEqual(result.value.currentSettings.animations.enabledEmotes, enabledEmotes);
	}
});

test('a manual edit after apply enters standby while leaving applied values intact, and a new apply resets it', async () => {
	const fixture = createFakeSource();
	await applyProfileSettings(validProfile, fixture.source);
	const applied = fixture.getCurrent();

	fixture.standby.recordManualEdit('tts');
	const afterManual = readProfileSettingsSnapshot(fixture.source);
	assert.deepEqual(fixture.getCurrent(), applied);
	assert.equal(afterManual.standby.active, false);
	assert.equal(afterManual.standby.standby, true);
	assert.equal(afterManual.standby.manualOverride, true);
	assert.equal(afterManual.standby.revision, fixture.standby.snapshot().revision);

	await applyProfileSettings(validProfile, fixture.source);
	const reapplied = readProfileSettingsSnapshot(fixture.source);
	assert.equal(reapplied.standby.active, true);
	assert.equal(reapplied.standby.standby, false);
	assert.equal(reapplied.standby.manualOverride, false);
});

test('setProfileStandby validates strictly, does not write settings, survives a recreated controller, and apply clears it', async () => {
	const fixture = createFakeSource();
	const applied = await applyProfileSettings(validProfile, fixture.source);
	assert.equal(applied.status, 'ok');
	const settingsAfterApply = fixture.getCurrent();
	const writesAfterApply = fixture.writes.length;
	const untouched = structuredClone(fixture.untouched);

	for (const input of [null, [], { standby: 'true' }, { standby: 1 }, { standby: true, extra: 1 }, {}, { active: false }]) {
		const before = fixture.standby.snapshot();
		assert.deepEqual(setProfileStandby(input, fixture.source), {
			status: 'invalid',
			message: 'Standby must be a boolean',
		});
		assert.deepEqual(fixture.standby.snapshot(), before);
		assert.equal(fixture.writes.length, writesAfterApply);
		assert.deepEqual(fixture.getCurrent(), settingsAfterApply);
	}

	const changes: Array<{ source: string; standbyChanged: boolean }> = [];
	fixture.standby.subscribe((change) => changes.push(change));
	const entered = setProfileStandby({ standby: true }, fixture.source);
	assert.equal(entered.status, 'ok');
	if (entered.status === 'ok') {
		assert.equal(entered.value.active, false);
		assert.equal(entered.value.standby, true);
		assert.equal(entered.value.manualOverride, true);
		assert.equal('fingerprint' in entered.value, false);
	}
	assert.equal(fixture.writes.length, writesAfterApply);
	assert.deepEqual(fixture.getCurrent(), settingsAfterApply);
	assert.deepEqual(fixture.untouched, untouched);
	assert.ok(changes.some((change) => change.source === 'manual' && change.standbyChanged));

	const reloaded = createProfileStandbyController({ storage: fixture.storage, storageKey: KEY });
	assert.equal(reloaded.snapshot().standby, true);
	assert.equal(reloaded.snapshot().manualOverride, true);
	assert.equal(reloaded.snapshot().active, false);

	const matching = setProfileStandby({ standby: false }, fixture.source);
	assert.equal(matching.status, 'ok');
	if (matching.status === 'ok') {
		assert.equal(matching.value.standby, false);
		assert.equal(matching.value.manualOverride, false);
		assert.equal(matching.value.active, true);
	}
	assert.deepEqual(fixture.getCurrent(), settingsAfterApply);

	assert.equal(setProfileStandby({ standby: true }, fixture.source).status, 'ok');
	fixture.setCurrent({
		...fixture.getCurrent(),
		personality: 'Manually overridden personality',
	});
	const diverged = setProfileStandby({ standby: false }, fixture.source);
	assert.equal(diverged.status, 'ok');
	if (diverged.status === 'ok') {
		assert.equal(diverged.value.standby, false);
		assert.equal(diverged.value.manualOverride, false);
		assert.equal(diverged.value.active, false);
	}
	assert.equal(fixture.getCurrent().personality, 'Manually overridden personality');
	assert.equal(fixture.writes.length, writesAfterApply);

	assert.equal(setProfileStandby({ standby: true }, fixture.source).status, 'ok');
	changes.length = 0;
	const clearedByApply = await applyProfileSettings(validProfile, fixture.source);
	assert.equal(clearedByApply.status, 'ok');
	if (clearedByApply.status === 'ok') {
		assert.equal(clearedByApply.value.standby.standby, false);
		assert.equal(clearedByApply.value.standby.active, true);
		assert.equal(clearedByApply.value.standby.manualOverride, false);
	}
	assert.ok(changes.some((change) => change.source === 'apply' && change.standbyChanged));
	assert.equal(fixture.writes.length, writesAfterApply + 1);
});

test('a failed profile write does not mark the profile active or throw', async () => {
	const fixture = createFakeSource();
	const failing: ProfileSettingsSource = {
		...fixture.source,
		writeProfile: async () => {
			throw new Error('storage unavailable');
		},
	};
	const result = await applyProfileSettings(validProfile, failing);
	assert.deepEqual(result, { status: 'unavailable' });
	assert.equal(fixture.standby.snapshot().active, false);
	assert.equal(fixture.standby.snapshot().standby, false);
});
