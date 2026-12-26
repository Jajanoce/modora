import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompanionRoles, CompanionView } from '../mod-host/types.ts';
import {
	bindCompanionSnapshot, captureCompanionTurnSnapshot, companionEventName,
	momentPersonaFields, resolveEffectivePersona, snapshotForEvent, type CompanionSnapshotSources
} from './companion-turn-snapshot.ts';
const basePersona = { id: 'default', name: 'Modora', systemPrompt: 'Warm, playful.', customSystemPrompt: '', extensions: {} };
const speech = { activeProvider: 'omnivoice', activeVoiceId: 'voice-1', activeLanguage: 'en', altLanguage: 'es', enableAltLanguage: true, enableToolCalling: true, altVoiceId: '', altInstructions: '', altSpeed: 1, altNumStep: 1, altPositionTemperature: 0, altClassTemperature: 0, speed: 1, numStep: 1, positionTemperature: 0, classTemperature: 0 };
const view = (revision: number, roles: CompanionRoles | null): CompanionView => ({ revision, roles, warnings: [] });
function sources(roles: CompanionRoles | null, overrides: Partial<CompanionSnapshotSources> = {}): CompanionSnapshotSources {
	return {
		view: view(3, roles), persona: basePersona,
		speech: { settings: speech, enabled: true, config: { apiKey: 'k', baseUrl: 'https://x.invalid' } },
		avatarActions: [{ id: 'vrma_02', description: 'Greet' }], ...overrides
	};
}
test('captures one immutable copy per turn without mutating base persona or inputs', () => {
	const roles: CompanionRoles = { name: 'Aki', personality: 'Calm.', 'animations.gesture': ['vrma_02'] };
	const snapshot = captureCompanionTurnSnapshot(sources(roles));
	for (const value of [snapshot, snapshot.roles, snapshot.roles?.['animations.gesture'], snapshot.persona, snapshot.speech, snapshot.speech.settings, snapshot.speech.config, snapshot.avatarActions]) assert.equal(Object.isFrozen(value), true);
	roles.name = 'Changed'; (roles['animations.gesture'] as string[]).push('vrma_03'); speech.activeVoiceId = 'voice-2';
	assert.equal(snapshot.revision, 3); assert.equal(snapshot.persona.name, 'Aki'); assert.equal(snapshot.persona.editorName, 'Modora');
	assert.deepEqual(snapshot.roles?.['animations.gesture'], ['vrma_02']); assert.equal(snapshot.speech.settings.activeVoiceId, 'voice-1');
	assert.equal(basePersona.name, 'Modora'); assert.equal(basePersona.systemPrompt, 'Warm, playful.');
});
test('resolves absence, explicit unset, blank and resolved roles distinctly', () => {
	const absent = resolveEffectivePersona(basePersona, null);
	assert.equal(absent.name, 'Modora'); assert.equal(absent.personality, 'Warm, playful.');
	assert.deepEqual(resolveEffectivePersona(basePersona, { name: null, personality: null }), { name: null, personality: null, customSystemPrompt: '', editorName: 'Modora' });
	const blank = resolveEffectivePersona(basePersona, { name: '   ', personality: '' });
	assert.equal(blank.name, null); assert.equal(blank.personality, null);
	const resolved = resolveEffectivePersona(basePersona, { name: 'Aki', personality: 'Quiet.' });
	assert.equal(resolved.name, 'Aki'); assert.equal(resolved.personality, 'Quiet.'); assert.equal(resolved.editorName, 'Modora');
	const partial = resolveEffectivePersona(basePersona, { name: 'Aki' });
	assert.equal(partial.name, 'Aki'); assert.equal(partial.personality, 'Warm, playful.');
});
test('moment persona and bound overlay event name read the same turn snapshot', () => {
	const base = captureCompanionTurnSnapshot({ ...sources(null), view: null });
	assert.deepEqual(momentPersonaFields(base, basePersona), { companionName: 'Modora', personality: 'Warm, playful.' });
	const resolved = captureCompanionTurnSnapshot({ ...sources(null), view: view(4, { name: 'Aki', personality: 'No layer.' }) });
	assert.deepEqual(momentPersonaFields(resolved, basePersona), { companionName: 'Aki', personality: 'No layer.' });
	const macros = captureCompanionTurnSnapshot({ ...sources(null), view: view(5, { name: 'Aki', personality: '{{char}} speaks to {{user}}.' }) });
	assert.deepEqual(momentPersonaFields(macros, basePersona), { companionName: 'Aki', personality: 'Aki speaks to the user.' });
	const unset = captureCompanionTurnSnapshot({ ...sources(null), view: view(6, { name: null, personality: null }) });
	assert.deepEqual(momentPersonaFields(unset, basePersona), {
		companionName: 'the companion',
		personality: 'No character personality layer is projected; use the base application rules only.'
	});
	const event = { id: 'evt' };
	assert.equal(companionEventName(event, 'Modora'), 'Modora');
	bindCompanionSnapshot(event, resolved);
	assert.equal(snapshotForEvent(event), resolved); assert.equal(companionEventName(event, 'Modora'), 'Aki');
	assert.equal(companionEventName(bindCompanionSnapshot({ id: 'hidden' }, unset), 'Modora'), undefined);
	assert.equal(companionEventName(null, 'Modora'), 'Modora');
});
