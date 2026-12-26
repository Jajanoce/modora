import type { ModHostResult } from './client.ts';
import { mapModHostError, modHostErrorMessageKey } from './errors.ts';
import type { ScreenDeclaration, ScreenField, ScreenRecord } from './types.ts';

const MAX_STRING_BYTES = 2048;
const MAX_TEXT_BYTES = 8192;
const utf8 = new TextEncoder();

/** Raw editor form state keyed by field id: text controls hold strings, checkboxes booleans. */
export type ScreenFormState = Record<string, string | boolean>;

/** Why one value is rejected for a declared field. `'required'` means the key is absent. */
export type ScreenFieldIssue = 'required' | 'value';

/** One rejected key in a values object; `'unknown'` marks a key the screen does not declare. */
export interface ScreenValuesIssue {
	fieldId: string;
	issue: ScreenFieldIssue | 'unknown';
}

/** Per-field form errors plus whether any undeclared key was rejected. */
export interface ScreenIssueSummary {
	fieldIssues: Record<string, ScreenFieldIssue>;
	hasUnknown: boolean;
}

/** Row label: the declared titleField's non-empty string value, otherwise the record id. */
export function screenRecordLabel(screen: Pick<ScreenDeclaration, 'titleField'>, record: ScreenRecord): string {
	const value = record.values[screen.titleField];
	return typeof value === 'string' && value.length > 0 ? value : record.id;
}

/** Message key for a loaded view's non-null problem code; an unknown code falls back to the unknown message. */
export function screenProblemMessageKey(problem: string) {
	return modHostErrorMessageKey(mapModHostError(problem));
}

/** UTF-8 byte length of a string, matching Rust `str::len` used by the mod host limits. */
export function utf8ByteLength(value: string): number {
	return utf8.encode(value).length;
}

/**
 * Judge one value against its declared field exactly like the mod host:
 * required is key presence only, types are never coerced, integers must be safe
 * integers inside [min, max], enum choices must be unique and include the
 * value, and string/text lengths are UTF-8 bytes within both the declared
 * maxLength and the host ceiling. `undefined` means the key is absent.
 */
export function screenFieldIssue(field: ScreenField, value: unknown): ScreenFieldIssue | null {
	if (value === undefined) return field.required ? 'required' : null;
	switch (field.type) {
		case 'boolean':
			return typeof value === 'boolean' ? null : 'value';
		case 'integer':
			return typeof value === 'number'
				&& Number.isSafeInteger(value)
				&& value >= field.min
				&& value <= field.max
				? null
				: 'value';
		case 'string':
			return typeof value === 'string'
				&& field.maxLength <= MAX_STRING_BYTES
				&& utf8ByteLength(value) <= field.maxLength
				? null
				: 'value';
		case 'text':
			return typeof value === 'string'
				&& field.maxLength <= MAX_TEXT_BYTES
				&& utf8ByteLength(value) <= field.maxLength
				? null
				: 'value';
		case 'enum':
			return typeof value === 'string'
				&& new Set(field.values).size === field.values.length
				&& field.values.includes(value)
				? null
				: 'value';
	}
}

function integerFormValue(text: string): number | string {
	if (text.trim() === '') return text;
	const value = Number(text);
	return Number.isNaN(value) ? text : value;
}

/**
 * Turn raw editor form state into the values object for a screen write.
 * A cleared text-like field (empty string) is omitted, never stored as null and
 * never replaced by its default; a boolean is always present. Unknown raw keys
 * are ignored, and a non-empty bad integer string is kept so validation reports
 * it instead of clearing the field.
 */
export function screenFormToValues(
	fields: readonly ScreenField[],
	raw: Readonly<Record<string, string | boolean | undefined>>,
): Record<string, unknown> {
	const values: Record<string, unknown> = {};
	for (const field of fields) {
		const entry = raw[field.id];
		if (field.type === 'boolean') {
			values[field.id] = entry === true;
			continue;
		}
		const text = typeof entry === 'string' ? entry : '';
		if (text === '') continue;
		values[field.id] = field.type === 'integer' ? integerFormValue(text) : text;
	}
	return values;
}

/**
 * Seed raw editor form state from a record's values (edit) or the view draft
 * (create), keeping only declared fields. Strings keep their value, integers
 * become decimal text, booleans are true only when the stored value is true,
 * and missing or wrongly typed text-like values start empty.
 */
export function screenInitialValues(
	screen: Pick<ScreenDeclaration, 'fields'>,
	source: Readonly<Record<string, unknown>>,
): ScreenFormState {
	const raw: ScreenFormState = {};
	for (const field of screen.fields) {
		const value = source[field.id];
		if (field.type === 'boolean') raw[field.id] = value === true;
		else if (field.type === 'integer') {
			raw[field.id] = typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
		} else raw[field.id] = typeof value === 'string' ? value : '';
	}
	return raw;
}

/**
 * Judge a complete values object against a screen: declared fields in
 * declaration order, then every undeclared key as an `'unknown'` issue. An
 * absent optional field is fine; a missing required key is `'required'`.
 */
export function screenValuesIssues(
	screen: Pick<ScreenDeclaration, 'fields'>,
	values: Readonly<Record<string, unknown>>,
): ScreenValuesIssue[] {
	const issues: ScreenValuesIssue[] = [];
	const declared = new Set<string>();
	for (const field of screen.fields) {
		declared.add(field.id);
		const issue = screenFieldIssue(field, values[field.id]);
		if (issue !== null) issues.push({ fieldId: field.id, issue });
	}
	for (const key of Object.keys(values)) {
		if (!declared.has(key)) issues.push({ fieldId: key, issue: 'unknown' });
	}
	return issues;
}

/**
 * Split validation issues into per-field form errors and an unknown-key flag,
 * so an undeclared value blocks the write with a visible E_RECORD_FIELD error
 * instead of failing silently.
 */
export function classifyScreenIssues(issues: readonly ScreenValuesIssue[]): ScreenIssueSummary {
	const fieldIssues: Record<string, ScreenFieldIssue> = {};
	let hasUnknown = false;
	for (const item of issues) {
		if (item.issue === 'unknown') hasUnknown = true;
		else fieldIssues[item.fieldId] = item.issue;
	}
	return { fieldIssues, hasUnknown };
}

/**
 * Companion warning code to localized status message key. Restore failures share
 * the generic snapshot message, except `E_SNAPSHOT_STALE`, which has its own
 * message and must be matched before the generic `E_SNAPSHOT_` prefix.
 */
export type CompanionWarningMessageKey =
	| 'mod_host_companion_warning_snapshot' | 'mod_host_companion_warning_snapshot_stale' | 'mod_host_companion_warning_voice'
	| 'mod_host_companion_warning_animation' | 'mod_host_companion_warning_pose'
	| 'mod_host_companion_warning_avatar' | 'mod_host_companion_warning_asset';
const companionWarningKeys: Record<string, CompanionWarningMessageKey> = {
	E_VOICE_UNAVAILABLE: 'mod_host_companion_warning_voice',
	E_ANIMATION_UNAVAILABLE: 'mod_host_companion_warning_animation',
	E_POSE_UNAVAILABLE: 'mod_host_companion_warning_pose',
	E_AVATAR_MISSING: 'mod_host_companion_warning_avatar',
};
export function companionWarningMessageKey(code: string): CompanionWarningMessageKey {
	if (code === 'E_SNAPSHOT_STALE') return 'mod_host_companion_warning_snapshot_stale';
	return code.startsWith('E_SNAPSHOT_')
		? 'mod_host_companion_warning_snapshot'
		: companionWarningKeys[code] ?? 'mod_host_companion_warning_asset';
}
/** Exact arguments for a host-owned Apply; non-takeover calls carry no expected owner. */
export interface CompanionApplyInput { id: string; screenId: string; expectedRevision: number; recordId: string; takeover: boolean; expectedOwner: string | null; expectedAppliedRevision: number | null }
type CompanionInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
async function callCompanion(command: string, args: Record<string, unknown> | undefined, injectedInvoke?: CompanionInvoke): Promise<ModHostResult<null>> {
	try {
		let invoke = injectedInvoke;
		if (!invoke) {
			if (typeof window === 'undefined') return { status: 'unavailable' };
			const native = await import('@tauri-apps/api/core');
			if (!native.isTauri()) return { status: 'unavailable' };
			invoke = native.invoke;
		}
		return { status: 'ok', value: await invoke(command, args) as null };
	} catch (error) {
		return { status: 'error', code: mapModHostError(error) };
	}
}
export function companionApply(input: CompanionApplyInput, injectedInvoke?: CompanionInvoke) {
	return callCompanion('mod_host_companion_apply', { ...input }, injectedInvoke);
}
export function companionClear(injectedInvoke?: CompanionInvoke) {
	return callCompanion('mod_host_companion_clear', undefined, injectedInvoke);
}
