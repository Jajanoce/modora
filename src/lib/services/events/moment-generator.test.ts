import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import type { EventDefinition } from '../../types/events.ts';
import type { ProviderConfig } from '../../types/index.ts';
import type { SpeechSettings } from '../modules/settings.ts';

test('moment generation keeps the bound turn snapshot after the live persona changes', async () => {
	const root = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/\/$/, '');
	const fixture = {
		personaStore: { activeCard: { name: 'LIVE', systemPrompt: 'Live personality.', customSystemPrompt: '' } },
		captured: null as { system: string; user: string } | null
	};
	(globalThis as Record<string, unknown>).__momentSnapshotTest = fixture;
	const stubs: Record<string, string> = {
		'$lib/stores/character.svelte': "export const characterStore = { state: { appMode: 'dating_sim', relationshipStage: 'friends', mood: { primary: 'neutral', intensity: 50 }, daysKnown: 1, totalInteractions: 1 } };",
		'$lib/stores/persona.svelte': 'export const personaStore = globalThis.__momentSnapshotTest.personaStore;',
		'$lib/stores/display.svelte': 'export const displayStore = { generatedMoments: true };',
		'$lib/services/llm/active-llm': "export const resolveActiveLLM = () => ({ provider: 'openai-compatible', model: 'test-model', baseUrl: 'https://x.invalid/v1', apiKey: 'k' });",
		'$lib/services/llm/transport': 'export const completeJson = async (req) => { globalThis.__momentSnapshotTest.captured = { system: req.system, user: req.user }; return null; };',
		'$lib/engine/memory': 'export const memoryApi = { getFacts: async () => [] };',
		'$lib/engine/memory-session': 'export const getRecentTurns = () => [];',
		'$lib/engine/moments': "export const buildMomentPrompt = (_template, ctx) => ({ system: ctx.companionName + '|' + ctx.personality, user: ctx.eventName }); export const parseMoment = () => null; export const selectMomentMemories = () => [];"
	};
	const server = await createServer({
		root, configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error',
		resolve: { alias: [
			...Object.keys(stubs).map((key) => ({ find: key, replacement: '\0moment-test:' + key })),
			{ find: '$lib', replacement: `${root}/src/lib` }
		] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [{
			name: 'moment-test-stubs',
			enforce: 'pre',
			resolveId(id: string) {
				if (id.startsWith('\0moment-test:')) return id;
				if (id in stubs) return '\0moment-test:' + id;
			},
			load(id: string) { if (id.startsWith('\0moment-test:')) return stubs[id.slice('\0moment-test:'.length)]; }
		}]
	});
	try {
		const snapshotModule = (await server.ssrLoadModule('/src/lib/services/chat/companion-turn-snapshot.ts')) as {
			bindCompanionSnapshot: (event: EventDefinition, snapshot: unknown) => EventDefinition;
			captureCompanionTurnSnapshot: (sources: Record<string, unknown>) => unknown;
		};
		const { generateMoment } = (await server.ssrLoadModule('/src/lib/services/events/moment-generator.ts')) as {
			generateMoment: (event: EventDefinition) => Promise<unknown>;
		};
		const snapshot = snapshotModule.captureCompanionTurnSnapshot({
			view: { revision: 7, roles: { name: 'Aki', personality: 'Snapshot personality.' }, warnings: [] },
			persona: fixture.personaStore.activeCard,
			speech: { settings: {} as SpeechSettings, enabled: true, config: {} as ProviderConfig },
			avatarActions: []
		});
		const event = snapshotModule.bindCompanionSnapshot(
			{ id: 'moment-snapshot-event', name: 'Festival', type: 'random', conditions: [], scene: { id: 'scene-1' }, oneTime: true, priority: 0 },
			snapshot
		);
		fixture.personaStore.activeCard = { name: 'LIVE', systemPrompt: 'Live personality.', customSystemPrompt: '' };
		assert.equal(await generateMoment(event), null);
		assert.deepEqual(fixture.captured, { system: 'Aki|Snapshot personality.', user: 'Festival' });
	} finally {
		delete (globalThis as Record<string, unknown>).__momentSnapshotTest;
		await server.close();
	}
});
