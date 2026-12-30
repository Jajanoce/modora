import test from 'node:test';
import assert from 'node:assert/strict';

import {
	STORAGE_UNAVAILABLE_ERROR_MESSAGE,
	StorageUnavailableError,
	isStorageUnavailableError,
	openStorageWithTimeout,
	timeoutStorageOperation
} from './storage-health.ts';

test('a rejected open becomes a typed storage unavailable error', async () => {
	const cause = new Error('VersionError');
	await assert.rejects(
		openStorageWithTimeout(() => Promise.reject(cause), 1000),
		(error: unknown) => {
			assert.ok(error instanceof StorageUnavailableError);
			assert.equal(error.name, 'StorageUnavailableError');
			assert.equal(isStorageUnavailableError(error), true);
			assert.equal(error.message, STORAGE_UNAVAILABLE_ERROR_MESSAGE);
			assert.equal(error.cause, cause);
			return true;
		}
	);
});

test('a hanging open times out with a bounded typed storage unavailable error', async () => {
	const startedAt = Date.now();
	await assert.rejects(
		openStorageWithTimeout(() => new Promise<void>(() => {}), 25),
		(error: unknown) => {
			assert.ok(error instanceof StorageUnavailableError);
			assert.equal(error.message, STORAGE_UNAVAILABLE_ERROR_MESSAGE);
			return true;
		}
	);
	assert.ok(Date.now() - startedAt < 1000, 'the guard timeout is bounded');
});

test('a hanging storage operation times out with the same typed error', async () => {
	await assert.rejects(
		timeoutStorageOperation(new Promise<void>(() => {}), 20),
		(error: unknown) => error instanceof StorageUnavailableError
	);
});

test('a failed storage operation keeps its original error as cause', async () => {
	const cause = new Error('read failed');
	await assert.rejects(timeoutStorageOperation(Promise.reject(cause), 1000), (error: unknown) => {
		assert.ok(error instanceof StorageUnavailableError);
		assert.equal(error.cause, cause);
		return true;
	});
});
