import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	classifyScreenIssues,
	companionWarningMessageKey,
	screenFieldIssue,
	screenFormToValues,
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
