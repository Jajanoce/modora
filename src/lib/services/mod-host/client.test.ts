import assert from 'node:assert/strict';
import test from 'node:test';
import { createModHostClient } from './client.ts';
import { mapModHostError } from './errors.ts';

test('v1 invokes the exact 18 admin commands and only their camelCase arguments', async () => {
	const actual: unknown[] = [];
	const response = { revision: 7, bubble: { legacy: true }, mods: [] };
	const client = createModHostClient(async (command, args) => {
		actual.push([command, args]);
		return response;
	});
	const id = 'local.example';
	const path = '/tmp/package with spaces.json';
	const expectedRevision = 7;
	const expectedDigest = 'a'.repeat(64);
	const settings = { enabled: true };
	const cases = [
		[() => client.getSnapshot(), 'mod_host_get_snapshot', undefined],
		[() => client.list(), 'mod_host_list', undefined],
		[() => client.inspectImport(path), 'mod_host_inspect_import', { path }],
		[() => client.approveImport(path, 7, expectedDigest), 'mod_host_approve_import', { path, expectedRevision, expectedDigest }],
		[() => client.install(path, 7, expectedDigest), 'mod_host_install', { path, expectedRevision, expectedDigest }],
		[() => client.update(path, 7, expectedDigest, false), 'mod_host_update', { path, expectedRevision, expectedDigest, capabilityConsent: false }],
		[() => client.activate(id, 7), 'mod_host_activate', { id, expectedRevision }],
		[() => client.deactivate(id, 7), 'mod_host_deactivate', { id, expectedRevision }],
		[() => client.rollback(id, 7), 'mod_host_rollback', { id, expectedRevision }],
		[() => client.uninstall(id, 7), 'mod_host_uninstall', { id, expectedRevision }],
		[() => client.setSettings(id, settings, 7), 'mod_host_set_settings', { id, settings, expectedRevision }],
		[() => client.purge(id, 7, true), 'mod_host_purge', { id, expectedRevision, confirmed: true }],
		[() => client.revoke(id, 7), 'mod_host_revoke', { id, expectedRevision }],
		[() => client.processStart(id), 'mod_host_process_start', { id }],
		[() => client.processStop(id), 'mod_host_process_stop', { id }],
		[() => client.processPause(id), 'mod_host_process_pause', { id }],
		[() => client.processResume(id), 'mod_host_process_resume', { id }],
		[() => client.processStatus(), 'mod_host_process_status', undefined],
	] as const;
	assert.equal(Object.keys(client).length, cases.length);
	for (const [call, command, args] of cases) {
		assert.deepEqual(await call(), { status: 'ok', value: response }, command);
		assert.deepEqual(actual.splice(0), [[command, args]], command);
	}
});

test('v1 maps bare error codes without propagating internal details', async () => {
	for (const code of [
		'E_SCHEMA', 'E_UNSUPPORTED_API', 'E_CAPABILITY', 'E_DIGEST', 'E_TRUST', 'E_CONFLICT',
		'E_UNAUTHORIZED', 'E_NOT_FOUND', 'E_BUSY', 'E_STORAGE', 'E_ROLLBACK_UNAVAILABLE', 'E_SAFE_MODE',
		'E_NOT_PROCESS', 'E_NOT_ACTIVE', 'E_NOT_RUNNING', 'E_UNSUPPORTED', 'E_DISABLED',
	]) {
		assert.equal(mapModHostError(code), code);
	}
	assert.equal(mapModHostError(new Error('E_STORAGE')), 'UNKNOWN');
	assert.equal(mapModHostError('E_STORAGE: private path'), 'UNKNOWN');
	const failed = createModHostClient(async () => { throw 'E_STORAGE'; });
	assert.deepEqual(await failed.getSnapshot(), { status: 'error', code: 'E_STORAGE' });
});

test('outside Tauri the client reports unavailable rather than a native error', async () => {
	assert.deepEqual(await createModHostClient().getSnapshot(), { status: 'unavailable' });
});
