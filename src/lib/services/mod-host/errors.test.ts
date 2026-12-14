import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mapModHostError, modHostErrorMessageKey } from './errors.ts';

const codes = [
	'E_SCHEMA', 'E_UNSUPPORTED_API', 'E_CAPABILITY', 'E_DIGEST', 'E_TRUST', 'E_CONFLICT', 'E_UNAUTHORIZED',
	'E_NOT_FOUND', 'E_BUSY', 'E_STORAGE', 'E_ROLLBACK_UNAVAILABLE', 'E_SAFE_MODE',
	'E_NOT_PROCESS', 'E_NOT_ACTIVE', 'E_NOT_RUNNING', 'E_UNSUPPORTED', 'E_DISABLED',
	'E_NOT_SCREEN', 'E_ACTION_UNDECLARED', 'E_REVISION', 'E_DATA_INCOMPATIBLE',
	'E_RECORD_FIELD', 'E_RECORD_VALUE', 'E_RECORD_REQUIRED', 'E_RECORD_MISSING', 'E_RECORD_LIMIT',
	'E_RECORD_ID', 'E_RECORD_JSON', 'E_RECORD_SCHEMA', 'E_RECORD_REVISION', 'E_RECORD_SELECTION',
	'E_RECORD_PATH', 'UNKNOWN',
] as const;

test('every closed admin error code has a distinct message in both locales', () => {
	const keys = codes.map((code) => modHostErrorMessageKey(mapModHostError(code)));
	assert.equal(new Set(keys).size, codes.length);
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8'));
		for (const key of keys) assert.equal(typeof messages[key], 'string', `${locale}:${key}`);
	}
});

test('codes outside the closed set collapse to UNKNOWN', () => {
	assert.equal(mapModHostError('E_NOT_PROCESS: detail'), 'UNKNOWN');
	assert.equal(mapModHostError('E_PAUSED'), 'UNKNOWN');
});
