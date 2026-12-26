import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { compileModule } from 'svelte/compiler';
import type { EventDefinition } from '../../types/events.ts';
import type { SpeechSettings } from '../modules/settings.ts';
import type { ProviderConfig } from '../../types/index.ts';
import { bindCompanionSnapshot, captureCompanionTurnSnapshot, companionEventName } from '../chat/companion-turn-snapshot.ts';

const dataUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

// Compile the real .svelte.ts module for the client so $state wraps objects in
// its reactive Proxy as the app does; the SSR compile keeps plain objects.
async function loadEventSession() {
	const source = stripTypeScriptTypes(readFileSync(new URL('./event-session.svelte.ts', import.meta.url), 'utf8'), { mode: 'strip' });
	const stubs: Record<string, string> = {
		'$lib/stores/character.svelte': 'export const characterStore = { applyUpdates() {}, markEventCompleted() {} };',
		'$lib/engine/events': 'export const eventsApi = { recordCompletedEvent: async () => ({}) };',
		'$lib/engine/event-completion': 'export const completionMarkers = () => [];',
		'$lib/services/events/moment-generator': 'export const canGenerateMoment = () => false; export const generateMoment = async () => null;'
	};
	let code = source;
	for (const [specifier, stub] of Object.entries(stubs)) code = code.replaceAll(`'${specifier}'`, `'${dataUrl(stub)}'`);
	const clientUrl = import.meta.resolve('svelte/internal/client');
	const compiled = compileModule(code, { generate: 'client', filename: 'event-session.svelte.js' }).js.code
		.replaceAll(`'svelte/internal/client'`, `'${clientUrl}'`);
	return (await import(dataUrl(compiled))) as { createEventSession: () => any };
}

const snapshot = (name: string | null, personality: string | null) =>
	captureCompanionTurnSnapshot({
		view: { revision: 1, roles: { name, personality }, warnings: [] },
		persona: { name: 'LIVE', systemPrompt: 'Live.', customSystemPrompt: '' },
		speech: { settings: {} as SpeechSettings, enabled: true, config: {} as ProviderConfig },
		avatarActions: []
	});
const baseEvent: EventDefinition = { id: 'evt', name: 'Festival', type: 'random', conditions: [], oneTime: true, priority: 0 };

test('overlay event name reads the turn snapshot bound to the active event', async () => {
	const { createEventSession } = await loadEventSession();
	const events = createEventSession();
	events.open(bindCompanionSnapshot({ ...baseEvent }, snapshot('Aki', 'Calm.')));
	assert.equal(companionEventName(events.activeEvent, 'LIVE'), 'Aki');
	// An explicit unset name stays unset instead of falling back to the live name.
	events.open(bindCompanionSnapshot({ ...baseEvent, id: 'evt-unset' }, snapshot(null, null)));
	assert.equal(companionEventName(events.activeEvent, 'LIVE'), undefined);
	// Unbound events keep the base behavior.
	events.open({ ...baseEvent, id: 'evt-base' });
	assert.equal(companionEventName(events.activeEvent, 'LIVE'), 'LIVE');
});
