import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { screenRecordLabel } from './screens.ts';
import type { ScreenDeclaration, ScreenRecord } from './types.ts';

const screen: Pick<ScreenDeclaration, 'titleField'> = { titleField: 'name' };
const record = (values: Record<string, unknown>, id = 'r1'): ScreenRecord => ({ id, values });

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

test('the screen panel strings exist in every locale', () => {
	const keys = ['mod_host_screen_label', 'mod_host_screen_loading', 'mod_host_screen_empty', 'mod_host_screen_selected'];
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8'));
		for (const key of keys) assert.match(messages[key] ?? '', /\S/, `${locale}:${key}`);
	}
});
