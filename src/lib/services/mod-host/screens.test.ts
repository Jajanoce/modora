import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	classifyScreenIssues,
	companionWarningMessageKey,
	screenFieldIssue,
	screenFormToValues,
	screenIdSetDraftIssue,
	screenIdSetIssues,
	screenInitialValues,
	screenProblemMessageKey,
	screenRecordLabel,
	screenValuesIssues,
	utf8ByteLength,
} from './screens.ts';
import type { CompanionWarning, ScreenDeclaration, ScreenField, ScreenRecord } from './types.ts';

const screen: Pick<ScreenDeclaration, 'titleField'> = { titleField: 'name' };
const record = (values: Record<string, unknown>, id = 'r1'): ScreenRecord => ({ id, values });

const booleanField: ScreenField = { type: 'boolean', id: 'ready', label: 'Ready', required: false, default: false };
const requiredBooleanField: ScreenField = { ...booleanField, required: true };
const integerField: ScreenField = { type: 'integer', id: 'level', label: 'Level', required: false, min: -2, max: 5, default: 1 };
const stringField: ScreenField = { type: 'string', id: 'name', label: 'Name', required: false, maxLength: 4, default: 'x' };
const requiredStringField: ScreenField = { ...stringField, required: true };
const textField: ScreenField = { type: 'text', id: 'notes', label: 'Notes', required: false, maxLength: 4, default: 'y' };
const requiredTextField: ScreenField = { ...textField, required: true };
const enumField: ScreenField = { type: 'enum', id: 'kind', label: 'Kind', required: false, values: ['a', 'b'], default: 'b' };
const requiredEnumField: ScreenField = { ...enumField, required: true };
const idSetField: ScreenField = {
	type: 'id-set',
	id: 'ids',
	label: 'Ids',
	required: false,
	maxItems: 3,
	maxItemLength: 8,
	default: [],
};
const requiredIdSetField: ScreenField = { ...idSetField, required: true };

const fields: ScreenField[] = [
	booleanField,
	integerField,
	requiredStringField,
	textField,
	enumField,
];
const editorScreen = { fields };

test('a non-empty string titleField value labels the row', () => {
	assert.equal(screenRecordLabel(screen, record({ name: 'Alpha' })), 'Alpha');
	assert.equal(screenRecordLabel(screen, record({ name: '0' })), '0');
});

test('an empty or non-string titleField value falls back to the record id', () => {
	for (const value of ['', 0, 42, true, false, null, { name: 'x' }, ['Alpha']]) {
		assert.equal(screenRecordLabel(screen, record({ name: value })), 'r1', JSON.stringify(value));
	}
});

test('a missing titleField key falls back to the record id', () => {
	assert.equal(screenRecordLabel(screen, record({ other: 'Alpha' })), 'r1');
	assert.equal(screenRecordLabel(screen, record({})), 'r1');
});

test('a view problem code maps to its message key and unknown codes fall back', () => {
	assert.equal(screenProblemMessageKey('E_RECORD_SCHEMA'), 'mod_host_error_record_schema');
	assert.equal(screenProblemMessageKey('E_RECORD_JSON'), 'mod_host_error_record_json');
	assert.equal(screenProblemMessageKey('E_RECORD_SELECTION'), 'mod_host_error_record_selection');
	assert.equal(screenProblemMessageKey('E_NOT_A_RECORD_CODE'), 'mod_host_error_unknown');
	assert.equal(screenProblemMessageKey('E_RECORD_SCHEMA: detail'), 'mod_host_error_unknown');
});

test('the screen panel strings exist in every locale', () => {
	const keys = [
		'mod_host_screen_label', 'mod_host_screen_loading', 'mod_host_screen_empty', 'mod_host_screen_selected',
		'mod_host_screen_reload', 'mod_host_screen_problem', 'mod_host_screen_inactive',
		'mod_host_screen_new', 'mod_host_screen_edit', 'mod_host_screen_save', 'mod_host_screen_cancel',
		'mod_host_screen_bytes', 'mod_host_screen_select', 'mod_host_screen_delete',
		'mod_host_screen_delete_prompt', 'mod_host_screen_delete_confirm',
	];
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8'));
		for (const key of keys) assert.match(messages[key] ?? '', /\S/, `${locale}:${key}`);
	}
});

test('stale snapshot warnings map to their own localized non-disclosing message', () => {
	const stale: CompanionWarning = 'E_SNAPSHOT_STALE';
	assert.equal(companionWarningMessageKey(stale), 'mod_host_companion_warning_snapshot_stale');
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8'));
		assert.match(messages.mod_host_companion_warning_snapshot_stale ?? '', /\S/, locale);
	}
});

test('utf8ByteLength counts UTF-8 bytes, not characters', () => {
	assert.equal(utf8ByteLength(''), 0);
	assert.equal(utf8ByteLength('abc'), 3);
	assert.equal(utf8ByteLength('é'), 2);
	assert.equal(utf8ByteLength('日'), 3);
	assert.equal(utf8ByteLength('😀'), 4);
	assert.equal(utf8ByteLength('é日a'), 6);
});

test('screenFieldIssue accepts booleans and treats absence as presence-only required', () => {
	assert.equal(screenFieldIssue(booleanField, true), null);
	assert.equal(screenFieldIssue(booleanField, false), null);
	assert.equal(screenFieldIssue(booleanField, undefined), null);
	assert.equal(screenFieldIssue(requiredBooleanField, false), null);
	assert.equal(screenFieldIssue(requiredBooleanField, undefined), 'required');
	for (const value of ['true', 0, 1, null, {}]) {
		assert.equal(screenFieldIssue(booleanField, value), 'value', JSON.stringify(value));
	}
});

test('screenFieldIssue accepts integers only as safe integers inside min..max inclusive', () => {
	for (const value of [-2, 0, 5]) assert.equal(screenFieldIssue(integerField, value), null, String(value));
	assert.equal(screenFieldIssue(integerField, undefined), null);
	for (const value of [-3, 6, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
		assert.equal(screenFieldIssue(integerField, value), 'value', String(value));
	}
	assert.equal(screenFieldIssue({ ...integerField, required: true }, undefined), 'required');
});

test('screenFieldIssue counts string maxLength in UTF-8 bytes and keeps the 2048 ceiling', () => {
	for (const value of ['', 'abcd', 'éé']) assert.equal(screenFieldIssue(stringField, value), null, JSON.stringify(value));
	for (const value of ['abcde', 'ééa', '日日', 1, null]) {
		assert.equal(screenFieldIssue(stringField, value), 'value', JSON.stringify(value));
	}
	assert.equal(screenFieldIssue(stringField, undefined), null);
	assert.equal(screenFieldIssue(requiredStringField, ''), null);
	assert.equal(screenFieldIssue(requiredStringField, undefined), 'required');
	const atCeiling: ScreenField = { ...stringField, maxLength: 2048 };
	assert.equal(screenFieldIssue(atCeiling, 'a'.repeat(2048)), null);
	assert.equal(screenFieldIssue(atCeiling, `${'a'.repeat(2047)}é`), 'value');
	assert.equal(screenFieldIssue({ ...stringField, maxLength: 2049 }, ''), 'value');
});

test('screenFieldIssue counts text maxLength in UTF-8 bytes and keeps the 8192 ceiling', () => {
	for (const value of ['', 'abcd', '日a']) assert.equal(screenFieldIssue(textField, value), null, JSON.stringify(value));
	for (const value of ['abcde', '日ab', 1, null]) {
		assert.equal(screenFieldIssue(textField, value), 'value', JSON.stringify(value));
	}
	assert.equal(screenFieldIssue(textField, undefined), null);
	assert.equal(screenFieldIssue(requiredTextField, ''), null);
	assert.equal(screenFieldIssue(requiredTextField, undefined), 'required');
	const atCeiling: ScreenField = { ...textField, maxLength: 8192 };
	assert.equal(screenFieldIssue(atCeiling, `${'a'.repeat(8190)}é`), null);
	assert.equal(screenFieldIssue(atCeiling, `${'a'.repeat(8191)}é`), 'value');
	assert.equal(screenFieldIssue({ ...textField, maxLength: 8193 }, ''), 'value');
});

test('screenIdSetDraftIssue reports only reasons about the typed draft in priority order', () => {
	const bounds = { maxItems: 2, maxItemLength: 4 };
	assert.equal(screenIdSetDraftIssue([], 'ok', bounds), null);
	assert.equal(screenIdSetDraftIssue(['.bad'], 'next', bounds), null);
	assert.equal(screenIdSetDraftIssue(['ok'], 'ok', bounds), 'duplicate');
	assert.equal(screenIdSetDraftIssue(['a', 'b'], 'a', bounds), 'duplicate');
	assert.equal(screenIdSetDraftIssue(['a', 'b'], 'next', bounds), 'too-many');
	assert.equal(screenIdSetDraftIssue([], '', bounds), 'empty');
	assert.equal(screenIdSetDraftIssue([], 'abcde', bounds), 'too-long');
	assert.equal(screenIdSetDraftIssue([], 'bad id', { maxItems: 2, maxItemLength: 8 }), 'invalid-characters');
	assert.equal(screenIdSetDraftIssue([], '.bad', bounds), 'invalid-shape');
	assert.equal(screenIdSetDraftIssue([], 'bad id', { maxItems: 2, maxItemLength: 3 }), 'too-long');
	assert.equal(screenIdSetDraftIssue([], 'ok', { maxItems: 0, maxItemLength: 4 }), 'bounds');
});

test('screenFieldIssue accepts only listed enum choices with unique values', () => {
	for (const value of ['a', 'b']) assert.equal(screenFieldIssue(enumField, value), null, value);
	for (const value of ['c', '', 1, null]) assert.equal(screenFieldIssue(enumField, value), 'value', JSON.stringify(value));
	assert.equal(screenFieldIssue(enumField, undefined), null);
	assert.equal(screenFieldIssue(requiredEnumField, undefined), 'required');
	assert.equal(screenFieldIssue({ ...enumField, values: ['a', 'a'] }, 'a'), 'value');
});

test('screenFormToValues converts values and omits cleared fields instead of null or defaults', () => {
	assert.deepEqual(
		screenFormToValues(fields, { ready: true, level: '-2', name: 'Alpha', notes: 'hi', kind: 'b' }),
		{ ready: true, level: -2, name: 'Alpha', notes: 'hi', kind: 'b' },
	);
	const cleared: Record<string, unknown> = screenFormToValues(fields, { ready: false, level: '', name: '', notes: '', kind: '' });
	for (const id of ['level', 'name', 'notes', 'kind']) {
		assert.equal(Object.hasOwn(cleared, id), false, id);
		assert.equal(cleared[id], undefined, id);
	}
	assert.deepEqual(cleared, { ready: false });
	assert.deepEqual(screenFormToValues(fields, { name: 'Alpha' }), { ready: false, name: 'Alpha' });
	assert.deepEqual(screenFormToValues(fields, { ready: true, name: 'Alpha', extra: 'ignored' }), { ready: true, name: 'Alpha' });
});

test('screenFormToValues keeps a non-empty bad integer so validation reports it', () => {
	for (const raw of ['abc', '  ', '1.5']) {
		const values = screenFormToValues([integerField], { level: raw });
		assert.equal(screenFieldIssue(integerField, values.level), 'value', JSON.stringify(raw));
	}
	assert.deepEqual(screenFormToValues([integerField], { level: '5' }), { level: 5 });
});

test('screenInitialValues seeds edit and create forms from declared fields only', () => {
	assert.deepEqual(
		screenInitialValues(editorScreen, { ready: true, level: 2, name: 'x', notes: 'y', kind: 'b', extra: 'drop' }),
		{ ready: true, level: '2', name: 'x', notes: 'y', kind: 'b' },
	);
	const absent = screenInitialValues(editorScreen, { name: 'Alpha', level: -2 });
	assert.deepEqual(absent, { ready: false, level: '-2', name: 'Alpha', notes: '', kind: '' });
	assert.equal(Object.hasOwn(absent, 'extra'), false);
	assert.deepEqual(
		screenInitialValues(editorScreen, { ready: 'yes', level: '5', name: 7, notes: null, kind: 3 }),
		{ ready: false, level: '', name: '', notes: '', kind: '' },
	);
	assert.deepEqual(screenFormToValues(fields, absent), { ready: false, level: -2, name: 'Alpha' });
});

test('screenValuesIssues reports every issue in field order including unknown keys', () => {
	const valid = { ready: true, level: 5, name: 'Alph', notes: 'hi', kind: 'b' };
	assert.deepEqual(screenValuesIssues(editorScreen, valid), []);
	assert.deepEqual(screenValuesIssues(editorScreen, { ready: true }), [{ fieldId: 'name', issue: 'required' }]);
	assert.deepEqual(
		screenValuesIssues(editorScreen, {
			ready: 'yes', level: 1.5, name: 7, notes: 'toolong', kind: 'z', extra: 1, another: 2,
		}),
		[
			{ fieldId: 'ready', issue: 'value' },
			{ fieldId: 'level', issue: 'value' },
			{ fieldId: 'name', issue: 'value' },
			{ fieldId: 'notes', issue: 'value' },
			{ fieldId: 'kind', issue: 'value' },
			{ fieldId: 'extra', issue: 'unknown' },
			{ fieldId: 'another', issue: 'unknown' },
		],
	);
	const clearedRequired = screenFormToValues(fields, { ready: true, name: '' });
	assert.deepEqual(screenValuesIssues(editorScreen, clearedRequired), [{ fieldId: 'name', issue: 'required' }]);
});

test('classifyScreenIssues separates field errors and reports an injected unknown issue', () => {
	assert.deepEqual(classifyScreenIssues([]), { fieldIssues: {}, hasUnknown: false });
	assert.deepEqual(classifyScreenIssues([{ fieldId: 'ghost', issue: 'unknown' }]), {
		fieldIssues: {},
		hasUnknown: true,
	});
	assert.deepEqual(
		classifyScreenIssues([
			{ fieldId: 'name', issue: 'required' },
			{ fieldId: 'ghost', issue: 'unknown' },
			{ fieldId: 'level', issue: 'value' },
		]),
		{ fieldIssues: { name: 'required', level: 'value' }, hasUnknown: true },
	);
});

test('screenInitialValues seeds id-set fields as [] or preserves stored arrays intact', () => {
	const idSetScreen = { fields: [idSetField] };
	assert.deepEqual(screenInitialValues(idSetScreen, {}), { ids: [] });
	assert.deepEqual(screenInitialValues(idSetScreen, { ids: [] }), { ids: [] });
	const stored = ['idle_1', 'vrma-01', 'pose.one'];
	const seeded = screenInitialValues(idSetScreen, { ids: stored });
	assert.deepEqual(seeded, { ids: ['idle_1', 'vrma-01', 'pose.one'] });
	assert.notEqual(seeded.ids, stored);
	assert.deepEqual(screenInitialValues(idSetScreen, { ids: ['.bad', 'a..b', 'dup', 'dup'] }), {
		ids: ['.bad', 'a..b', 'dup', 'dup'],
	});
	for (const value of ['a', 1, null, { 0: 'a' }, ['a', 1]]) {
		assert.deepEqual(screenInitialValues(idSetScreen, { ids: value }), { ids: value && Array.isArray(value) ? ['a'] : [] });
	}
});

test('editing a record with id-set fields round-trips every stored array without loss', () => {
	const idSetFields: ScreenField[] = [booleanField, integerField, stringField, textField, enumField, idSetField];
	const idSetEditorScreen = { fields: idSetFields };
	const saved = {
		ready: true,
		level: -2,
		name: 'Alph',
		notes: 'hi',
		kind: 'a',
		ids: ['idle_1', 'vrma-01', 'pose.one'],
	};
	const form = screenInitialValues(idSetEditorScreen, saved);
	assert.deepEqual(form, { ...saved, level: '-2' });
	assert.deepEqual(screenFormToValues(idSetFields, form), saved);
	assert.deepEqual(screenValuesIssues(idSetEditorScreen, screenFormToValues(idSetFields, form)), []);
	const empty = { ...saved, ids: [] };
	const emptyForm = screenInitialValues(idSetEditorScreen, empty);
	assert.deepEqual(emptyForm.ids, []);
	assert.deepEqual(screenFormToValues(idSetFields, emptyForm), empty);
	assert.deepEqual(screenValuesIssues(idSetEditorScreen, screenFormToValues(idSetFields, emptyForm)), []);
});

test('screenFormToValues always submits an id-set array, including an explicit empty list', () => {
	assert.deepEqual(screenFormToValues([idSetField], { ids: ['a', 'b'] }), { ids: ['a', 'b'] });
	const empty: string[] = [];
	const values = screenFormToValues([idSetField], { ids: empty });
	assert.deepEqual(values, { ids: [] });
	assert.notEqual(values.ids, empty);
	assert.deepEqual(screenFormToValues([idSetField], { ids: [] }), { ids: [] });
	assert.deepEqual(screenFormToValues([idSetField], {}), { ids: [] });
	assert.deepEqual(screenFormToValues([requiredIdSetField], {}), { ids: [] });
	assert.deepEqual(
		screenFormToValues([booleanField, requiredIdSetField], { ready: false }),
		{ ready: false, ids: [] },
	);
});

test('screenFieldIssue treats id-set [] as a valid present value and rejects bad shapes as value', () => {
	for (const field of [idSetField, requiredIdSetField]) {
		assert.equal(screenFieldIssue(field, []), null);
		assert.equal(screenFieldIssue(field, ['a', 'b']), null);
		assert.equal(screenFieldIssue(field, undefined), field.required ? 'required' : null);
	}
	for (const value of ['[]', null, {}, ['a', 'a'], [''], ['.a'], ['a/b'], ['123456789'], [1]]) {
		assert.equal(screenFieldIssue(idSetField, value), 'value', JSON.stringify(value));
	}
	assert.equal(screenFieldIssue({ ...idSetField, maxItems: 4 }, ['a', 'b', 'c', 'd']), null);
	assert.equal(screenFieldIssue({ ...idSetField, maxItems: 2 }, ['a', 'b', 'c']), 'value');
	for (const bounds of [{ maxItems: 0 }, { maxItems: 65 }, { maxItemLength: 0 }, { maxItemLength: 65 }]) {
		assert.equal(screenFieldIssue({ ...idSetField, ...bounds }, []), 'value', JSON.stringify(bounds));
	}
});

test('screenValuesIssues distinguishes an empty id-set list from a missing required field and invalid values', () => {
	const idSetScreen = { fields: [idSetField, requiredIdSetField] };
	const requiredOnly = { fields: [requiredIdSetField] };
	assert.deepEqual(screenValuesIssues(requiredOnly, { ids: [] }), []);
	assert.deepEqual(screenValuesIssues(requiredOnly, {}), [{ fieldId: 'ids', issue: 'required' }]);
	assert.deepEqual(screenValuesIssues(requiredOnly, { ids: ['a', 'a'] }), [{ fieldId: 'ids', issue: 'value' }]);
	assert.deepEqual(screenValuesIssues(requiredOnly, { ids: ['a', 'b', 'c', 'd'] }), [{ fieldId: 'ids', issue: 'value' }]);
	assert.deepEqual(screenValuesIssues(idSetScreen, {}), [{ fieldId: 'ids', issue: 'required' }]);
});

test('screenIdSetIssues reports exact Rust id-set reasons for items, duplicates and count', () => {
	assert.deepEqual(screenIdSetIssues([], idSetField), []);
	assert.deepEqual(screenIdSetIssues(['a', 'b', 'c'], idSetField), []);
	assert.deepEqual(screenIdSetIssues(['a', 'A', '123'], idSetField), []);
	assert.deepEqual(
		screenIdSetIssues(['idle_1', 'vrma-01', 'pose.one'], { ...idSetField, maxItems: 6, maxItemLength: 64 }),
		[],
	);
	assert.deepEqual(screenIdSetIssues(['a', 'b', 'c', 'd'], idSetField), [{ reason: 'too-many' }]);
	assert.deepEqual(screenIdSetIssues(['a', 'a'], idSetField), [{ reason: 'duplicate', index: 1, value: 'a' }]);
	assert.deepEqual(screenIdSetIssues(['a', 'b', 'a', 'b'], { ...idSetField, maxItems: 4 }), [
		{ reason: 'duplicate', index: 2, value: 'a' },
		{ reason: 'duplicate', index: 3, value: 'b' },
	]);
	assert.deepEqual(screenIdSetIssues([''], idSetField), [{ reason: 'empty', index: 0, value: '' }]);
	assert.deepEqual(screenIdSetIssues(['12345678'], { ...idSetField, maxItemLength: 8 }), []);
	assert.deepEqual(screenIdSetIssues(['123456789'], idSetField), [
		{ reason: 'too-long', index: 0, value: '123456789' },
	]);
	for (const value of ['a/b', 'a\\b', 'a b', 'a&b', '<script>', 'a\u0000b', 'é', '日', '../a']) {
		assert.deepEqual(
			screenIdSetIssues([value], idSetField),
			[{ reason: 'invalid-characters', index: 0, value }],
			JSON.stringify(value),
		);
	}
	assert.deepEqual(screenIdSetIssues(['é'], { ...idSetField, maxItemLength: 2 }), [
		{ reason: 'invalid-characters', index: 0, value: 'é' },
	]);
	assert.deepEqual(screenIdSetIssues(['é'], { ...idSetField, maxItemLength: 1 }), [
		{ reason: 'too-long', index: 0, value: 'é' },
	]);
	for (const value of ['.', '..', '.hidden', 'a.', 'id..x']) {
		assert.deepEqual(
			screenIdSetIssues([value], idSetField),
			[{ reason: 'invalid-shape', index: 0, value }],
			JSON.stringify(value),
		);
	}
	assert.deepEqual(screenIdSetIssues([1], idSetField), [{ reason: 'invalid-type', index: 0 }]);
	assert.deepEqual(screenIdSetIssues('nope', idSetField), [{ reason: 'not-array' }]);
	assert.deepEqual(screenIdSetIssues(null, idSetField), [{ reason: 'not-array' }]);
	for (const bounds of [{ maxItems: 0 }, { maxItems: 65 }, { maxItemLength: 0 }, { maxItemLength: 65 }]) {
		assert.deepEqual(screenIdSetIssues([], { ...idSetField, ...bounds }), [{ reason: 'bounds' }], JSON.stringify(bounds));
	}
	const wide = { ...idSetField, maxItems: 64, maxItemLength: 64 };
	const atCap = Array.from({ length: 64 }, (_, index) => `i${index}`);
	assert.deepEqual(screenIdSetIssues(atCap, wide), []);
	assert.deepEqual(screenIdSetIssues([...atCap, 'extra'], wide), [{ reason: 'too-many' }]);
	assert.deepEqual(screenIdSetIssues(['a'.repeat(64)], wide), []);
	assert.deepEqual(screenIdSetIssues(['a'.repeat(65)], wide), [
		{ reason: 'too-long', index: 0, value: 'a'.repeat(65) },
	]);
});
