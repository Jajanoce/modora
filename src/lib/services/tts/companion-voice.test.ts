import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SPEECH_SETTINGS, type SpeechSettings } from '../modules/settings.ts';
import { buildTTSOptions } from './tts-options.ts';
import { getTTSProvider } from '../providers/registry.ts';
import { resolveSegmentVoice } from '../voice-orchestrator.ts';
import {
	loadDynamicVoiceCatalog,
	planCompanionVoiceTurn,
	resolveCompanionVoice,
	voiceCatalogForProvider,
	type DynamicVoiceCatalog
} from './companion-voice.ts';
import type { CompanionRoles } from '../mod-host/types.ts';
import type { ProviderConfig } from '$lib/types';

function speech(overrides: Partial<SpeechSettings> = {}): SpeechSettings {
	return { ...DEFAULT_SPEECH_SETTINGS, activeProvider: 'omnivoice', activeVoiceId: 'alloy', ...overrides };
}
function input(roles: CompanionRoles | null, options: { speech?: SpeechSettings; enabled?: boolean; config?: ProviderConfig } = {}) {
	return {
		roles,
		speech: {
			settings: options.speech ?? speech(),
			enabled: options.enabled ?? true,
			config: options.config ?? { apiKey: 'key', baseUrl: 'https://provider.invalid/v1/' }
		}
	};
}

const unavailable = { status: 'text-only', options: null, warning: 'E_VOICE_UNAVAILABLE' } as const;

test('absent voice role keeps base TTS options and active voice unchanged', () => {
	for (const roles of [null, { name: 'Aki' } as CompanionRoles]) {
		const fixture = input(roles);
		const plan = resolveCompanionVoice(fixture);
		const baseOptions = buildTTSOptions(fixture.speech.settings, 'omnivoice', fixture.speech.config, getTTSProvider('omnivoice'));
		assert.equal(plan.status, 'base');
		assert.equal(plan.warning, null);
		assert.deepEqual(plan.options, baseOptions);
		assert.equal(plan.options?.voiceId, 'alloy');
		assert.equal(fixture.speech.settings.activeVoiceId, 'alloy');
	}
});

test('blank or unset voice is explicit text-only without warning or substitution', () => {
	for (const voice of [null, '', '   '] as const) {
		assert.deepEqual(resolveCompanionVoice(input({ voice })), { status: 'text-only', options: null, warning: null });
	}
});

test('validated static voice overrides only turn options and keeps provider and settings', () => {
	const settings = speech({ activeProvider: 'openai-tts', activeVoiceId: 'alloy', activeModel: 'tts-1' });
	const config = { apiKey: 'key' };
	const plan = resolveCompanionVoice(input({ voice: 'nova' }, { speech: settings, config }));
	assert.equal(plan.status, 'resolved');
	assert.equal(plan.warning, null);
	assert.equal(plan.options?.provider, 'openai-tts');
	assert.equal(plan.options?.voiceId, 'nova');
	assert.equal(settings.activeVoiceId, 'alloy');
	assert.equal(settings.activeProvider, 'openai-tts');
	assert.deepEqual(config, { apiKey: 'key' });

	const crossProvider = resolveCompanionVoice(input({ voice: 'Rachel' }, { speech: settings, config }));
	assert.deepEqual(crossProvider, unavailable);
	const preset = resolveCompanionVoice(input({ voice: 'nova' }, { speech: speech({ activeProvider: 'omnivoice' }) }));
	assert.equal(preset.options?.voiceId, 'nova');
	assert.equal(preset.options?.provider, 'omnivoice');
});

test('resolved projected voice neutralizes the global alternative voice for the whole turn', () => {
	const settings = speech({
		enableAltLanguage: true,
		altLanguage: 'ja',
		altVoiceId: 'GLOBALALT',
		altInstructions: 'alt instructions',
		altSpeed: 1.7,
		altNumStep: 12,
		altPositionTemperature: 0.4,
		altClassTemperature: 0.8
	});
	const plan = resolveCompanionVoice(input({ voice: 'nova' }, { speech: settings }));
	assert.equal(plan.status, 'resolved');
	assert.equal(plan.options?.voiceId, 'nova');
	assert.equal(plan.options?.enableAltLanguage, false);
	for (const key of ['altLanguage', 'altVoiceId', 'altSpeed', 'altInstructions', 'altNumStep', 'altPositionTemperature', 'altClassTemperature'] as const) {
		assert.equal(plan.options?.[key], undefined, key);
	}
	const segment = { text: 'こんにちは。', language: 'ja' };
	const resolution = resolveSegmentVoice(segment, plan.options!, undefined);
	assert.equal(resolution.voiceId, undefined, 'a ja segment must not route to the alt selector');
	assert.equal(plan.options?.voiceId, 'nova');
	assert.equal(settings.enableAltLanguage, true);
	assert.equal(settings.altLanguage, 'ja');
	assert.equal(settings.altVoiceId, 'GLOBALALT');
	assert.equal(settings.altSpeed, 1.7);
});

test('base path without a voice role keeps the global alternative voice', () => {
	const settings = speech({ enableAltLanguage: true, altLanguage: 'ja', altVoiceId: 'GLOBALALT' });
	const plan = resolveCompanionVoice(input({ name: 'Aki' }, { speech: settings }));
	assert.equal(plan.status, 'base');
	assert.equal(plan.options?.voiceId, 'alloy');
	assert.equal(plan.options?.enableAltLanguage, true);
	assert.equal(plan.options?.altLanguage, 'ja');
	assert.equal(plan.options?.altVoiceId, 'GLOBALALT');
	const resolution = resolveSegmentVoice({ text: 'こんにちは。', language: 'ja' }, plan.options!, undefined);
	assert.equal(resolution.voiceId, 'alt');
});

test('unknown voice, unconfigured provider and missing api key warn and stay text-only', () => {
	const fixtures = [
		input({ voice: 'missing-voice' }, { speech: speech({ activeProvider: 'openai-tts' }), config: { apiKey: 'key' } }),
		input({ voice: 'nova' }, { speech: speech({ activeProvider: 'openai-tts' }), config: {} }),
		input({ voice: 'nova' }, { speech: speech({ activeProvider: 'not-a-provider' }) }),
		input({ voice: 'nova' }, { speech: speech({ activeProvider: '' }) })
	];
	for (const fixture of fixtures) {
		assert.deepEqual(resolveCompanionVoice(fixture), unavailable);
		assert.equal(fixture.speech.settings.activeVoiceId, 'alloy');
	}
});

test('custom, unready and unavailable dynamic voices warn until validated ready and available', () => {
	const fixture = input({ voice: 'clone:mine' });
	assert.deepEqual(resolveCompanionVoice(fixture), unavailable);
	assert.deepEqual(resolveCompanionVoice(fixture, { ready: false }), unavailable);
	assert.deepEqual(resolveCompanionVoice(fixture, { ready: true, entries: [{ id: 'clone:other', label: 'Other', available: true }] }), unavailable);
	assert.deepEqual(resolveCompanionVoice(fixture, { ready: true, entries: [{ id: 'clone:mine', label: 'Mine', available: false }] }), unavailable);
	const resolved = resolveCompanionVoice(fixture, { ready: true, entries: [{ id: 'clone:mine', label: 'Mine', available: true }] });
	assert.equal(resolved.status, 'resolved');
	assert.equal(resolved.options?.voiceId, 'clone:mine');
	assert.equal(resolved.options?.provider, 'omnivoice');
	assert.equal(resolveCompanionVoice(input({ voice: 'alloy' }), { ready: false }).status, 'resolved');
});

test('global speech disabled fails safe to text-only with warning and no provider change', () => {
	const settings = speech({ activeVoiceId: 'alloy' });
	const fixture = input({ voice: 'alloy' }, { speech: settings, enabled: false });
	assert.deepEqual(resolveCompanionVoice(fixture), unavailable);
	assert.equal(settings.activeProvider, 'omnivoice');
	assert.equal(fixture.speech.enabled, false);
	assert.deepEqual(resolveCompanionVoice(input({ voice: '' }, { enabled: false })), { status: 'text-only', options: null, warning: null });
});

test('catalog lookups expose only ids, labels and availability', async () => {
	assert.deepEqual(voiceCatalogForProvider('omnivoice').find((voice) => voice.id === 'alloy'), {
		id: 'alloy',
		label: 'Alloy',
		available: true
	});
	const original = globalThis.fetch;
	const calls: string[] = [];
	globalThis.fetch = (async (url: string | URL | Request) => {
		calls.push(String(url));
		return Response.json({ clones: [{ id: 'clone:a', name: 'A', token: 'secret', path: '/tmp/x' }] });
	}) as typeof fetch;
	try {
		const catalog = await loadDynamicVoiceCatalog('omnivoice', { baseUrl: 'http://localhost:8881/v1/', apiKey: 'secret-token' });
		assert.deepEqual(catalog, { ready: true, entries: [{ id: 'clone:a', label: 'A', available: true }] });
		assert.deepEqual(Object.keys((catalog as { entries: object[] }).entries[0]).sort(), ['available', 'id', 'label']);
		assert.equal(JSON.stringify(catalog).includes('secret'), false);
		assert.equal(calls[0], 'http://localhost:8881/v1/voices');
		globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
		assert.deepEqual(await loadDynamicVoiceCatalog('omnivoice', { baseUrl: 'http://localhost:8881/v1/' }), { ready: false });
		globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
		assert.deepEqual(await loadDynamicVoiceCatalog('omnivoice', { baseUrl: 'http://localhost:8881/v1/' }), { ready: false });
		globalThis.fetch = (async () => { throw new Error('should not fetch'); }) as typeof fetch;
		assert.deepEqual(await loadDynamicVoiceCatalog('openai-tts', { apiKey: 'k' }), { ready: true, entries: [] });
	} finally {
		globalThis.fetch = original;
	}
});

test('turn planner loads dynamic voices only when a projected id needs validation', async () => {
	let loads = 0;
	const loader = async (): Promise<DynamicVoiceCatalog> => {
		loads++;
		return { ready: true, entries: [{ id: 'clone:mine', label: 'Mine', available: true }] };
	};
	await planCompanionVoiceTurn(input(null), loader);
	await planCompanionVoiceTurn(input({ name: 'Aki' }), loader);
	await planCompanionVoiceTurn(input({ voice: null }), loader);
	await planCompanionVoiceTurn(input({ voice: '' }), loader);
	await planCompanionVoiceTurn(input({ voice: 'alloy' }), loader);
	await planCompanionVoiceTurn(input({ voice: 'clone:mine' }, { enabled: false }), loader);
	assert.equal(loads, 0);
	const resolved = await planCompanionVoiceTurn(input({ voice: 'clone:mine' }), loader);
	assert.equal(loads, 1);
	assert.equal(resolved.status, 'resolved');
	assert.equal(resolved.options?.voiceId, 'clone:mine');
	const failed = await planCompanionVoiceTurn(input({ voice: 'clone:mine' }), async () => { throw new Error('offline'); });
	assert.deepEqual(failed, unavailable);
});

function guarded<T>(work: Promise<T>, ms = 300): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('dynamic voice lookup was not bounded')), ms);
		work.then(
			(value) => { clearTimeout(timer); resolve(value); },
			(error) => { clearTimeout(timer); reject(error); }
		);
	});
}

test('a hanging dynamic lookup is bounded and resolves as unavailable text-only', async () => {
	const started = Date.now();
	const plan = await guarded(
		planCompanionVoiceTurn(input({ voice: 'clone:mine' }), () => new Promise<DynamicVoiceCatalog>(() => {}), 20)
	);
	assert.deepEqual(plan, unavailable);
	assert.ok(Date.now() - started < 250);
});
