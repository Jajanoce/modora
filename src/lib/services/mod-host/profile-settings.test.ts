import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	BUILTIN_ANIMATIONS,
	BUILTIN_IDLES,
	type AnimationEntry,
} from '../../stores/animation-library-parser.ts';
import {
	modHasCompanionProfileCapability,
	PROFILE_MAX_PREVIEW_URL_LENGTH,
	profileCatalogIndex,
	profileSettingsFingerprint,
	profileTtsIsTextOnly,
	sanitizePreviewUrl,
	sanitizeProfileCatalogs,
	sanitizeSettingsSnapshot,
	shapeAnimationCatalog,
	shapeAvatarCatalog,
	shapeCurrentSettings,
	shapeTtsProviderCatalog,
	validateProfileSettings,
	type AnimationCatalogSource,
	type AvatarCatalogSource,
	type ModUiAnimationCatalog,
	type ModUiCurrentSettings,
	type ModUiProfileCatalogs,
	type ModUiProfileSettings,
	type ProfileCatalogIndex,
	type TtsProviderCatalogSource,
} from './profile-settings.ts';

const avatarSources: AvatarCatalogSource[] = [
	{
		id: 'default-vita',
		name: 'Yuki',
		isDefault: true,
		previewUrl: 'data:image/png;base64,AAAA',
		url: 'blob:avatar',
		path: '/models/Vita.vrm',
	} as AvatarCatalogSource,
	{
		id: 'custom-1',
		name: 'Custom',
		isDefault: false,
		previewUrl: '/previews/custom.png',
	},
	{ id: 'no-preview', name: 'No Preview', isDefault: false },
	{
		id: 'bad-preview',
		name: 'Bad Preview',
		isDefault: false,
		previewUrl: 'blob:http://evil.invalid/x',
	},
];

const animationSources: AnimationCatalogSource[] = [
	...BUILTIN_ANIMATIONS,
	...BUILTIN_IDLES,
	{
		id: 'anim-1',
		name: 'Custom Wave',
		kind: 'custom',
		description: 'A custom wave',
		llmEnabled: true,
	},
];

function buildCatalogs(): ModUiProfileCatalogs {
	return {
		avatars: shapeAvatarCatalog(avatarSources),
		ttsProviders: shapeTtsProviderCatalog(
			[
				{ id: 'elevenlabs', name: 'ElevenLabs', models: [{ id: 'v2', name: 'V2' }] },
				{ id: 'local-tts', name: 'Local TTS', models: [{ id: 'kokoro', name: 'Kokoro' }] },
			],
			{ isConfigured: (id) => id === 'elevenlabs' || id === 'local-tts' },
		),
		animations: shapeAnimationCatalog(animationSources),
	};
}

function buildIndex(): ProfileCatalogIndex {
	return profileCatalogIndex(buildCatalogs());
}

const validInput: ModUiProfileSettings = {
	companionName: 'Aki',
	personality: 'Calm and curious.',
	systemPrompt: 'Custom framing.',
	avatarId: 'default-vita',
	tts: { providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy' },
	animations: {
		idlePool: ['idle_1', 'anim-1'],
		thinkingId: 'vrma_01',
		enabledEmotes: ['vrma_01', 'anim-1'],
	},
};

test('avatar shaping exposes only safe avatar fields and safe preview URLs', () => {
	const shaped = shapeAvatarCatalog(avatarSources);
	assert.deepEqual(shaped, [
		{ id: 'default-vita', name: 'Yuki', isCustom: false, previewUrl: 'data:image/png;base64,AAAA' },
		{ id: 'custom-1', name: 'Custom', isCustom: true, previewUrl: '/previews/custom.png' },
		{ id: 'no-preview', name: 'No Preview', isCustom: true, previewUrl: null },
		{ id: 'bad-preview', name: 'Bad Preview', isCustom: true, previewUrl: null },
	]);
	for (const entry of shaped) {
		assert.deepEqual(Object.keys(entry).sort(), ['id', 'isCustom', 'name', 'previewUrl']);
	}
	const serialized = JSON.stringify(shaped);
	for (const forbidden of ['blob:', '/models/', 'Vita.vrm', 'evil.invalid']) {
		assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
	}
	assert.equal(sanitizePreviewUrl('javascript:alert(1)'), null);
	assert.equal(sanitizePreviewUrl('https://example.invalid/a.png'), null);
	assert.equal(sanitizePreviewUrl('/models/../secret.png'), null);
	assert.equal(sanitizePreviewUrl('//cdn.invalid/a.png'), null);
	assert.equal(sanitizePreviewUrl('data:image/svg+xml;base64,AAAA'), null);
	assert.equal(sanitizePreviewUrl('data:image/webp;base64,AAAA'), 'data:image/webp;base64,AAAA');
	assert.equal(sanitizePreviewUrl('/previews/a.webp'), '/previews/a.webp');
});

// Bundled Tsuki/Yuki/Momo meta thumbnails are 2048×2048 PNGs. As data URLs they are
// 2,721,778–2,988,558 characters; a zlib-6 canvas re-encode of Tsuki is ~2,340,062.
const BUNDLED_THUMBNAIL_DATA_URL_CHARS = 2_988_558;

function canvasThumbnailDataUrl(mime: string, chars = BUNDLED_THUMBNAIL_DATA_URL_CHARS): string {
	const prefix = `data:${mime};base64,`;
	const marker = '+/9';
	const padding = '=';
	const fillLength = chars - prefix.length - marker.length - padding.length;
	return `${prefix}${marker}${'A'.repeat(fillLength)}${padding}`;
}

test('sanitizePreviewUrl keeps canvas thumbnail data URLs Character shows for built-in avatars', () => {
	for (const mime of ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']) {
		const url = canvasThumbnailDataUrl(mime);
		assert.equal(url.length, BUNDLED_THUMBNAIL_DATA_URL_CHARS);
		assert.equal(
			sanitizePreviewUrl(url) === url,
			true,
			`rejected ${mime} thumbnail data URL length ${url.length}`,
		);
	}
	assert.equal(sanitizePreviewUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
	assert.equal(sanitizePreviewUrl('data:image/svg+xml;base64,AAAA'), null);
	assert.equal(sanitizePreviewUrl('blob:http://localhost/preview'), null);
	assert.equal(sanitizePreviewUrl('javascript:alert(1)'), null);
	assert.equal(sanitizePreviewUrl(canvasThumbnailDataUrl('image/png', PROFILE_MAX_PREVIEW_URL_LENGTH + 1)), null);
});

test('TTS provider shaping exposes only safe metadata and never secrets', () => {
	const secret = {
		apiKey: 'sk-secret-value',
		baseUrl: 'https://user:password@example.invalid/v1',
		headers: { Authorization: 'Bearer secret-token' },
		token: 'secret-token',
	};
	const providers: TtsProviderCatalogSource[] = [
		{
			...secret,
			id: 'elevenlabs',
			name: 'ElevenLabs',
			models: [{ id: 'v2', name: 'V2', apiKey: 'model-secret' } as { id: string; name?: string }],
		} as TtsProviderCatalogSource,
		{ ...secret, id: 'local-tts', name: 'Local TTS', models: [{ id: 'kokoro', name: 'Kokoro' }] } as TtsProviderCatalogSource,
		{
			...secret,
			id: 'openai-tts',
			name: 'OpenAI TTS',
			models: [
				{ id: 'tts-1', name: 'TTS-1' },
				{ id: 'tts-1', name: 'Duplicate ignored' },
			],
		} as TtsProviderCatalogSource,
	];
	const shaped = shapeTtsProviderCatalog(providers, {
		isConfigured: (id) => id === 'elevenlabs' || id === 'local-tts',
		cachedModels: (id) =>
			id === 'openai-tts'
				? [{ id: 'tts-1-hd', name: 'TTS-1 HD', apiKey: 'cached-secret' } as { id: string; name?: string }]
				: null,
	});
	assert.deepEqual(shaped, [
		{
			id: 'elevenlabs',
			label: 'ElevenLabs',
			configured: true,
			models: [{ id: 'v2', label: 'V2' }],
			defaultModel: 'v2',
		},
		{
			id: 'local-tts',
			label: 'Local TTS',
			configured: true,
			models: [{ id: 'kokoro', label: 'Kokoro' }],
			defaultModel: 'kokoro',
		},
		{
			id: 'openai-tts',
			label: 'OpenAI TTS',
			configured: false,
			models: [
				{ id: 'tts-1', label: 'TTS-1' },
				{ id: 'tts-1-hd', label: 'TTS-1 HD' },
			],
			defaultModel: 'tts-1',
		},
	]);
	for (const provider of shaped) {
		assert.deepEqual(Object.keys(provider).sort(), ['configured', 'defaultModel', 'id', 'label', 'models']);
		for (const model of provider.models) assert.deepEqual(Object.keys(model).sort(), ['id', 'label']);
	}
	const serialized = JSON.stringify(shaped);
	for (const forbidden of [
		'sk-secret-value',
		'password',
		'secret-token',
		'model-secret',
		'cached-secret',
		'apiKey',
		'baseUrl',
		'Authorization',
		'headers',
	]) {
		assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
	}
	assert.deepEqual(
		shapeTtsProviderCatalog([{ id: 'empty', name: 'Empty' }], { isConfigured: () => false })[0],
		{ id: 'empty', label: 'Empty', configured: false, models: [], defaultModel: '' },
	);
});

test('animation shaping mirrors the library: idle candidates, thinking options and emotes', () => {
	const catalog = shapeAnimationCatalog(animationSources);
	assert.equal(catalog.idleCandidates.length, [...BUILTIN_IDLES, animationSources.at(-1)!].length);
	assert.equal(catalog.thinkingOptions.length, BUILTIN_ANIMATIONS.length + BUILTIN_IDLES.length + 1);
	assert.equal(catalog.emotes.length, BUILTIN_ANIMATIONS.length + 1);
	assert.deepEqual(
		catalog.idleCandidates.map((entry) => entry.id),
		[...BUILTIN_IDLES.map((entry) => entry.id), 'anim-1'],
	);
	assert.deepEqual(
		catalog.emotes.map((entry) => entry.id),
		[...BUILTIN_ANIMATIONS.map((entry) => entry.id), 'anim-1'],
	);
	assert.deepEqual(catalog.idleCandidates[0], {
		id: 'idle_1',
		name: 'Idle 1',
		kind: 'idle',
		isCustom: false,
		description: 'Built-in idle loop',
		enabled: false,
	});
	assert.deepEqual(catalog.emotes[0], {
		id: 'vrma_01',
		name: 'Show Full Body',
		kind: 'emote',
		isCustom: false,
		description: 'Step back and present the full avatar body',
		enabled: true,
	});
	assert.deepEqual(catalog.emotes.at(-1), {
		id: 'anim-1',
		name: 'Custom Wave',
		kind: 'custom',
		isCustom: true,
		description: 'A custom wave',
		enabled: true,
	});
	for (const group of [catalog.idleCandidates, catalog.thinkingOptions, catalog.emotes]) {
		for (const entry of group) {
			assert.deepEqual(Object.keys(entry).sort(), [
				'description',
				'enabled',
				'id',
				'isCustom',
				'kind',
				'name',
			]);
		}
	}
});

test('current settings shaping copies all six blocks and the derived default prompt', () => {
	const source = {
		companionName: 'Aki',
		personality: 'Calm',
		systemPrompt: 'Custom',
		defaultSystemPrompt: 'Default Aki',
		avatarId: 'default-vita',
		tts: { providerId: 'omnivoice', model: 'omnivoice', voiceId: 'alloy', apiKey: 'leak' },
		animations: {
			idlePool: ['idle_1'],
			thinkingId: null,
			enabledEmotes: ['vrma_01'],
			extra: 'leak',
		},
		extra: 'leak',
	} as unknown as Parameters<typeof shapeCurrentSettings>[0];
	const shaped = shapeCurrentSettings(source);
	assert.deepEqual(shaped, {
		companionName: 'Aki',
		personality: 'Calm',
		systemPrompt: 'Custom',
		defaultSystemPrompt: 'Default Aki',
		avatarId: 'default-vita',
		tts: { providerId: 'omnivoice', model: 'omnivoice', voiceId: 'alloy' },
		animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['vrma_01'] },
	});
	shaped.animations.idlePool.push('later');
	assert.deepEqual(source.animations.idlePool, ['idle_1']);
	assert.ok(!JSON.stringify(shaped).includes('leak'));
	assert.deepEqual(
		shapeCurrentSettings({
			companionName: 'Aki',
			personality: '',
			systemPrompt: '',
			defaultSystemPrompt: '',
			avatarId: '',
			tts: { providerId: '' },
			animations: { idlePool: [], enabledEmotes: [] },
		}),
		{
			companionName: 'Aki',
			personality: '',
			systemPrompt: '',
			defaultSystemPrompt: '',
			avatarId: '',
			tts: { providerId: '', model: '', voiceId: '' },
			animations: { idlePool: [], thinkingId: null, enabledEmotes: [] },
		},
	);
});

test('fingerprint is stable, order-insensitive for sets, and changes for every controlled block', () => {
	const fingerprint = profileSettingsFingerprint(validInput);
	assert.match(fingerprint, /^[0-9a-f]{16}$/);
	assert.equal(
		fingerprint,
		profileSettingsFingerprint({
			...validInput,
			animations: {
				...validInput.animations,
				idlePool: [...validInput.animations.idlePool].reverse(),
				enabledEmotes: [...validInput.animations.enabledEmotes].reverse(),
			},
		}),
	);
	assert.equal(
		fingerprint,
		profileSettingsFingerprint({ ...validInput, defaultSystemPrompt: 'ignored' } as ModUiProfileSettings),
	);
	const variants: ModUiProfileSettings[] = [
		{ ...validInput, companionName: 'Other' },
		{ ...validInput, personality: 'Different' },
		{ ...validInput, systemPrompt: 'Different' },
		{ ...validInput, avatarId: 'custom-1' },
		{ ...validInput, tts: { ...validInput.tts, providerId: 'local-tts' } },
		{ ...validInput, tts: { ...validInput.tts, model: 'other' } },
		{ ...validInput, tts: { ...validInput.tts, voiceId: 'nova' } },
		{ ...validInput, animations: { ...validInput.animations, idlePool: ['idle_2'] } },
		{ ...validInput, animations: { ...validInput.animations, thinkingId: null } },
		{ ...validInput, animations: { ...validInput.animations, enabledEmotes: ['vrma_02'] } },
	];
	for (const variant of variants) {
		assert.notEqual(profileSettingsFingerprint(variant), fingerprint);
	}
});

test('validation normalizes a valid profile and supports text-only TTS and unset thinking', () => {
	const index = buildIndex();
	const validated = validateProfileSettings(
		{
			...validInput,
			companionName: ' Aki ',
			avatarId: ' default-vita ',
			tts: { providerId: ' elevenlabs ', model: ' v2 ', voiceId: ' alloy ' },
			animations: {
				idlePool: ['idle_1', 'anim-1'],
				thinkingId: ' vrma_01 ',
				enabledEmotes: ['vrma_01', 'anim-1'],
			},
		},
		index,
	);
	assert.deepEqual(validated, {
		ok: true,
		value: {
			...validInput,
			tts: { providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy' },
		},
	});
	const noneProvider = validateProfileSettings(
		{ ...validInput, tts: { providerId: 'none', model: 'v2', voiceId: 'alloy' } },
		index,
	);
	assert.deepEqual(noneProvider, {
		ok: true,
		value: { ...validInput, tts: { providerId: '', model: '', voiceId: '' } },
	});
	const emptyProvider = validateProfileSettings(
		{ ...validInput, tts: { providerId: '', model: '', voiceId: '' } },
		index,
	);
	assert.deepEqual(emptyProvider, {
		ok: true,
		value: { ...validInput, tts: { providerId: '', model: '', voiceId: '' } },
	});
	const blankVoice = validateProfileSettings(
		{ ...validInput, tts: { providerId: 'elevenlabs', model: 'v2', voiceId: '  ' } },
		index,
	);
	assert.deepEqual(blankVoice, {
		ok: true,
		value: { ...validInput, tts: { providerId: 'elevenlabs', model: 'v2', voiceId: '' } },
	});
	for (const thinkingId of [null, '', 'none', ' NONE '] as const) {
		const result = validateProfileSettings(
			{ ...validInput, animations: { ...validInput.animations, thinkingId } },
			index,
		);
		assert.deepEqual(result, {
			ok: true,
			value: { ...validInput, animations: { ...validInput.animations, thinkingId: null } },
		});
	}
	assert.equal(profileTtsIsTextOnly({ providerId: 'elevenlabs', model: 'v2', voiceId: '' }), true);
	assert.equal(profileTtsIsTextOnly({ providerId: '', model: '', voiceId: '' }), true);
	assert.equal(profileTtsIsTextOnly({ providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy' }), false);
});

test('validation rejects unknown avatar, provider and animation ids with clear errors', () => {
	const index = buildIndex();
	const rejected = (input: unknown, message: string) => {
		assert.deepEqual(validateProfileSettings(input, index), { ok: false, message });
	};
	rejected({ ...validInput, avatarId: 'ghost-avatar' }, 'Unknown avatar id: ghost-avatar');
	rejected({ ...validInput, avatarId: '' }, 'Avatar id is required');
	rejected(
		{ ...validInput, tts: { ...validInput.tts, providerId: 'ghost-tts' } },
		'Unknown TTS provider id: ghost-tts',
	);
	rejected(
		{ ...validInput, animations: { ...validInput.animations, idlePool: ['idle_1', 'ghost-idle'] } },
		'Unknown animation id: ghost-idle',
	);
	rejected(
		{ ...validInput, animations: { ...validInput.animations, idlePool: ['vrma_01'] } },
		'Unknown animation id: vrma_01',
	);
	rejected(
		{ ...validInput, animations: { ...validInput.animations, thinkingId: 'ghost-think' } },
		'Unknown animation id: ghost-think',
	);
	rejected(
		{ ...validInput, animations: { ...validInput.animations, enabledEmotes: ['ghost-emote'] } },
		'Unknown animation id: ghost-emote',
	);
	rejected(
		{ ...validInput, animations: { ...validInput.animations, enabledEmotes: ['idle_1'] } },
		'Unknown animation id: idle_1',
	);
});

test('validation enforces the 64-item limits, duplicates and strict field shapes', () => {
	const manyIdles = Array.from({ length: 65 }, (_, index) => `idle_${index + 1}`);
	const manyEmotes = Array.from({ length: 65 }, (_, index) => `emote_${index + 1}`);
	const index: ProfileCatalogIndex = {
		avatarIds: ['default-vita'],
		ttsProviderIds: ['elevenlabs'],
		idleIds: [...new Set([...validInput.animations.idlePool, ...manyIdles])],
		thinkingIds: ['vrma_01'],
		emoteIds: [...new Set([...validInput.animations.enabledEmotes, ...manyEmotes])],
	};
	const atLimit = validateProfileSettings(
		{
			...validInput,
			animations: {
				idlePool: manyIdles.slice(0, 64),
				thinkingId: 'vrma_01',
				enabledEmotes: manyEmotes.slice(0, 64),
			},
		},
		index,
	);
	assert.equal(atLimit.ok, true);
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, animations: { ...validInput.animations, idlePool: manyIdles } },
			index,
		),
		{ ok: false, message: 'idlePool supports at most 64 items' },
	);
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, animations: { ...validInput.animations, enabledEmotes: manyEmotes } },
			index,
		),
		{ ok: false, message: 'enabledEmotes supports at most 64 items' },
	);
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, animations: { ...validInput.animations, idlePool: ['idle_1', 'idle_1'] } },
			index,
		),
		{ ok: false, message: 'Duplicate animation id: idle_1' },
	);
	assert.deepEqual(validateProfileSettings(null, index), {
		ok: false,
		message: 'Profile settings must be an object',
	});
	assert.deepEqual(validateProfileSettings({ ...validInput, display: { x: 1 } }, index), {
		ok: false,
		message: 'Unknown profile field: display',
	});
	const missing = { ...validInput } as Record<string, unknown>;
	delete missing.avatarId;
	assert.deepEqual(validateProfileSettings(missing, index), {
		ok: false,
		message: 'Missing profile field: avatarId',
	});
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, tts: { ...validInput.tts, apiKey: 'secret' } },
			index,
		),
		{ ok: false, message: 'Unknown TTS field: apiKey' },
	);
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, tts: { ...validInput.tts, providerId: 5 } },
			index,
		),
		{ ok: false, message: 'TTS provider id must be a string' },
	);
	assert.deepEqual(validateProfileSettings({ ...validInput, companionName: '   ' }, index), {
		ok: false,
		message: 'Companion name is required',
	});
	assert.deepEqual(validateProfileSettings({ ...validInput, companionName: 'x'.repeat(256) }, index), {
		ok: false,
		message: 'Companion name is too long',
	});
	assert.deepEqual(
		validateProfileSettings({ ...validInput, personality: 'x'.repeat(8193) }, index),
		{ ok: false, message: 'Personality is too long' },
	);
	assert.deepEqual(
		validateProfileSettings({ ...validInput, systemPrompt: 'x'.repeat(8193) }, index),
		{ ok: false, message: 'System prompt is too long' },
	);
	assert.deepEqual(
		validateProfileSettings(
			{ ...validInput, animations: { ...validInput.animations, idlePool: 'idle_1' } },
			index,
		),
		{ ok: false, message: 'idlePool must be a list' },
	);
});

test('catalog index and permission helper expose capability checks', () => {
	const catalogs = buildCatalogs();
	const index = profileCatalogIndex(catalogs);
	assert.deepEqual(index.avatarIds, ['default-vita', 'custom-1', 'no-preview', 'bad-preview']);
	assert.deepEqual(index.ttsProviderIds, ['elevenlabs', 'local-tts']);
	assert.equal(index.idleIds.length, 6);
	assert.equal(index.thinkingIds.length, 13);
	assert.equal(index.emoteIds.length, 8);
	assert.equal(modHasCompanionProfileCapability(['ui.screens', 'companion.profile']), true);
	assert.equal(modHasCompanionProfileCapability(['companion.profile']), true);
	assert.equal(modHasCompanionProfileCapability(['ui.screens']), false);
	assert.equal(modHasCompanionProfileCapability([]), false);
	assert.equal(modHasCompanionProfileCapability(null), false);
	assert.equal(modHasCompanionProfileCapability(undefined), false);
	assert.equal(modHasCompanionProfileCapability(['ui.screens', 5] as unknown as string[]), false);
});

test('bridge sanitizers strip extra fields and reject malformed settings snapshots', () => {
	const snapshot = {
		currentSettings: {
			companionName: 'Aki',
			personality: 'Calm',
			systemPrompt: '',
			defaultSystemPrompt: 'Default',
			avatarId: 'default-vita',
			tts: { providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy', apiKey: 'secret' },
			animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['vrma_01'], secret: 'x' },
			extra: 'secret',
		},
		standby: {
			active: true,
			standby: false,
			manualOverride: false,
			revision: 2,
			updatedAt: 123,
			fingerprint: 'secret-fingerprint',
		},
		extra: 'secret',
	};
	const clean = sanitizeSettingsSnapshot(snapshot);
	assert.ok(clean);
	assert.deepEqual(clean, {
		currentSettings: {
			companionName: 'Aki',
			personality: 'Calm',
			systemPrompt: '',
			defaultSystemPrompt: 'Default',
			avatarId: 'default-vita',
			tts: { providerId: 'elevenlabs', model: 'v2', voiceId: 'alloy' },
			animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['vrma_01'] },
		},
		standby: {
			active: true,
			standby: false,
			manualOverride: false,
			revision: 2,
			updatedAt: 123,
		},
	});
	assert.ok(!JSON.stringify(clean).includes('secret'));
	assert.equal(sanitizeSettingsSnapshot({ currentSettings: {}, standby: {} }), null);
	assert.equal(sanitizeSettingsSnapshot(null), null);

	const catalogs = {
		avatars: [
			{ id: 'a1', name: 'One', isCustom: false, previewUrl: 'data:image/png;base64,AAAA', url: 'blob:hidden' },
			{ id: 'a2', name: 'Two', isCustom: true, previewUrl: 'blob:hidden' },
		],
		ttsProviders: [
			{
				id: 'elevenlabs',
				label: 'ElevenLabs',
				configured: true,
				models: [{ id: 'v2', label: 'V2', apiKey: 'hidden' }],
				defaultModel: 'v2',
				apiKey: 'hidden',
				baseUrl: 'https://hidden.invalid',
			},
		],
		animations: {
			idleCandidates: [
				{ id: 'idle_1', name: 'Idle 1', kind: 'idle', isCustom: false, description: '', enabled: false, extra: 'hidden' },
			],
			thinkingOptions: [],
			emotes: [
				{ id: 'vrma_01', name: 'Greeting', kind: 'emote', isCustom: false, description: 'Hi', enabled: true },
			],
		},
		secret: 'hidden',
	};
	const cleanCatalogs = sanitizeProfileCatalogs(catalogs);
	assert.deepEqual(cleanCatalogs, {
		avatars: [
			{ id: 'a1', name: 'One', isCustom: false, previewUrl: 'data:image/png;base64,AAAA' },
			{ id: 'a2', name: 'Two', isCustom: true, previewUrl: null },
		],
		ttsProviders: [
			{
				id: 'elevenlabs',
				label: 'ElevenLabs',
				configured: true,
				models: [{ id: 'v2', label: 'V2' }],
				defaultModel: 'v2',
			},
		],
		animations: {
			idleCandidates: [
				{ id: 'idle_1', name: 'Idle 1', kind: 'idle', isCustom: false, description: '', enabled: false },
			],
			thinkingOptions: [],
			emotes: [{ id: 'vrma_01', name: 'Greeting', kind: 'emote', isCustom: false, description: 'Hi', enabled: true }],
		},
	});
	assert.ok(!JSON.stringify(cleanCatalogs).includes('hidden'));
	assert.equal(sanitizeProfileCatalogs(null), null);
});

test('animation catalog source accepts library entries without leaking URLs', () => {
	const entry: AnimationEntry = {
		id: 'anim-2',
		name: 'Secret URL',
		url: '/animations/secret.vrma',
		description: 'clip',
		llmEnabled: false,
		kind: 'custom',
	};
	const catalog: ModUiAnimationCatalog = shapeAnimationCatalog([entry]);
	assert.equal(JSON.stringify(catalog).includes('/animations/secret.vrma'), false);
	assert.deepEqual(catalog.idleCandidates, [
		{ id: 'anim-2', name: 'Secret URL', kind: 'custom', isCustom: true, description: 'clip', enabled: false },
	]);
	assert.deepEqual(catalog.emotes, catalog.idleCandidates);
	assert.deepEqual(catalog.thinkingOptions, catalog.idleCandidates);
});

test('shapeCurrentSettings re-exports the current settings type used by snapshots', () => {
	const current: ModUiCurrentSettings = shapeCurrentSettings({
		companionName: 'Aki',
		personality: 'Calm',
		systemPrompt: '',
		defaultSystemPrompt: 'Default',
		avatarId: 'default-vita',
		tts: { providerId: 'omnivoice', model: 'omnivoice', voiceId: 'alloy' },
		animations: { idlePool: ['idle_1'], thinkingId: null, enabledEmotes: ['vrma_01'] },
	});
	assert.equal(current.tts.providerId, 'omnivoice');
});
