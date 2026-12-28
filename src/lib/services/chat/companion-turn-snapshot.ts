// One immutable snapshot captured at the start of a companion turn. Prompt
// construction, TTS options, animation/gesture requests, moment generation and
// the overlay event name all read this value, so a mid-turn projection change
// only affects the next turn.
import type { EffectivePersona } from '../../stores/persona.svelte.ts';
import type { CompanionRoles, CompanionView, CompanionWarning } from '../mod-host/types.ts';
import type { SpeechSettings } from '../modules/settings.ts';
import type { ProviderConfig } from '$lib/types';
import { applyPromptMacros } from '../../ai/prompt-builder.ts';
export interface CompanionTurnSnapshot {
	readonly revision: number;
	readonly roles: Readonly<CompanionRoles> | null;
	readonly warnings: readonly CompanionWarning[];
	readonly persona: EffectivePersona;
	readonly speech: { readonly settings: SpeechSettings; readonly enabled: boolean; readonly config: ProviderConfig };
	readonly avatarActions: readonly { readonly id: string; readonly description: string }[];
}
export interface SnapshotPersonaSource { name: string; systemPrompt: string; customSystemPrompt?: string }
export interface CompanionSnapshotSources {
	view: CompanionView | null | undefined;
	persona: SnapshotPersonaSource;
	speech: { settings: SpeechSettings; enabled: boolean; config: ProviderConfig };
	avatarActions: readonly { readonly id: string; readonly description: string }[];
}
export const NO_CHARACTER_LAYER =
	'No character personality layer is projected; use the base application rules only.';
const presentText = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value : null;
/** Layer a projection over the global persona without mutating either input. */
export function resolveEffectivePersona(base: SnapshotPersonaSource, roles: Readonly<CompanionRoles> | null | undefined): EffectivePersona {
	const hasName = roles != null && 'name' in roles;
	const hasPersonality = roles != null && 'personality' in roles;
	return {
		name: hasName ? presentText(roles.name) : base.name,
		personality: hasPersonality ? presentText(roles.personality) : base.systemPrompt,
		customSystemPrompt: base.customSystemPrompt ?? '',
		editorName: base.name
	};
}
function freezeRoles(roles: CompanionRoles | null | undefined): Readonly<CompanionRoles> | null {
	if (!roles) return null;
	const copy: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(roles)) copy[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
	return Object.freeze(copy) as Readonly<CompanionRoles>;
}
export function captureCompanionTurnSnapshot(sources: CompanionSnapshotSources): CompanionTurnSnapshot {
	const view = sources.view;
	const roles = freezeRoles(view?.roles);
	return Object.freeze({
		revision: view?.revision ?? 0,
		roles,
		warnings: Object.freeze([...(view?.warnings ?? [])]),
		persona: Object.freeze(resolveEffectivePersona(sources.persona, roles)),
		speech: Object.freeze({
			settings: Object.freeze({ ...sources.speech.settings }) as SpeechSettings,
			enabled: sources.speech.enabled,
			config: Object.freeze({ ...sources.speech.config }) as ProviderConfig
		}),
		avatarActions: Object.freeze(sources.avatarActions.map((action) => Object.freeze({ ...action })))
	});
}
const boundSnapshots = new WeakMap<object, CompanionTurnSnapshot>();
/** Attach the turn snapshot to a triggered event so later consumers read that turn. */
export function bindCompanionSnapshot<T extends object>(event: T, snapshot: CompanionTurnSnapshot): T {
	boundSnapshots.set(event, snapshot);
	return event;
}
export function snapshotForEvent(event: object | null | undefined): CompanionTurnSnapshot | undefined {
	return event ? boundSnapshots.get(event) : undefined;
}
/** Overlay/EventScene companion name from the event's turn snapshot or base behavior. */
export function companionEventName(event: object | null | undefined, fallbackName: string): string | undefined {
	const snapshot = snapshotForEvent(event);
	return snapshot ? (snapshot.persona.name ?? undefined) : fallbackName;
}
/** Moment prompt persona fields from the captured snapshot (or base persona). */
export function momentPersonaFields(snapshot: CompanionTurnSnapshot | undefined, base: SnapshotPersonaSource): { companionName: string; personality: string } {
	const persona = snapshot?.persona ?? resolveEffectivePersona(base, null);
	return {
		companionName: persona.name ?? 'the companion',
		personality: persona.personality === null ? NO_CHARACTER_LAYER : applyPromptMacros(persona.personality, persona.name)
	};
}
