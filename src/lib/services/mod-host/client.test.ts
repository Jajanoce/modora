import assert from 'node:assert/strict';
import test from 'node:test';
import { createModHostClient } from './client.ts';
import { mapModHostError } from './errors.ts';
import type { ModHostSnapshot } from './types.ts';

test('v1 invokes the exact 25 commands and only their camelCase arguments', async () => {
	const actual: unknown[] = [];
	const response = { revision: 7, bubble: { owner: null, mode: 'observe' }, mods: [] };
	const client = createModHostClient(async (command, args) => {
		actual.push([command, args]);
		return response;
	});
	const id = 'local.example';
	const path = '/tmp/package with spaces.json';
	const expectedRevision = 7;
	const expectedDigest = 'a'.repeat(64);
	const settings = { enabled: true };
	const recordId = 'r1';
	const values = { name: 'draft' };
	const cases = [
		[() => client.getSnapshot(), 'mod_host_get_snapshot', undefined],
		[() => client.list(), 'mod_host_list', undefined],
		[() => client.projection(), 'mod_host_projection', undefined],
		[() => client.companionView(), 'mod_host_companion_view', undefined],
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
		[() => client.screenLoad(id), 'mod_host_screen_load', { id }],
		[() => client.screenCreate(id, 'list', 7, values), 'mod_host_screen_create', { id, screenId: 'list', expectedRevision, values }],
		[() => client.screenEdit(id, 'list', 7, recordId, values), 'mod_host_screen_edit', { id, screenId: 'list', expectedRevision, recordId, values }],
		[() => client.screenDelete(id, 'list', 7, recordId), 'mod_host_screen_delete', { id, screenId: 'list', expectedRevision, recordId }],
		[() => client.screenSelect(id, 'list', 7, recordId), 'mod_host_screen_select', { id, screenId: 'list', expectedRevision, recordId }],
	] as const;
	assert.equal(Object.keys(client).length, cases.length);
	for (const [call, command, args] of cases) {
		assert.deepEqual(await call(), { status: 'ok', value: response }, command);
		assert.deepEqual(actual.splice(0), [[command, args]], command);
	}
});

test('screen load passes an explicit screenId only when given', async () => {
	const actual: unknown[] = [];
	const view = { screen: { id: 'list' }, records: [], selection: null, revision: 0, draft: {}, problem: null };
	const client = createModHostClient(async (command, args) => {
		actual.push([command, args]);
		return view;
	});
	assert.deepEqual(await client.screenLoad('local.example', 'list'), { status: 'ok', value: view });
	assert.deepEqual(actual, [['mod_host_screen_load', { id: 'local.example', screenId: 'list' }]]);
});

test('screens mod views keep their kind through the client', async () => {
	const value: ModHostSnapshot = {
		revision: 1,
		bubble: { owner: null, mode: 'observe' },
		mods: [{
			id: 'fixture.screens', version: '1.0.0', kind: 'screens', active: true,
			capabilities: ['ui.screens'], settings: {}, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1, approval: 'local' },
		}],
	};
	const client = createModHostClient(async () => value);
	assert.deepEqual(await client.list(), { status: 'ok', value });
	assert.equal(value.mods[0]?.kind, 'screens');
});

test('screens mod views carry an optional uiEntry string through the client', async () => {
	const value: ModHostSnapshot = {
		revision: 2,
		bubble: { owner: null, mode: 'observe' },
		mods: [
			{
				id: 'fixture.screens', version: '1.0.0', kind: 'screens', active: true, uiEntry: 'ui/index.html',
				capabilities: ['ui.screens'], settings: {}, disabled: null,
				provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1, approval: 'local' },
			},
			{
				id: 'fixture.v4', version: '1.0.0', kind: 'screens', active: true,
				capabilities: ['ui.screens'], settings: {}, disabled: null,
				provenance: { source: 'local-import', digest: 'b'.repeat(64), importedAt: 1, approval: 'local' },
			},
		],
	};
	const client = createModHostClient(async () => value);
	assert.deepEqual(await client.list(), { status: 'ok', value });
	assert.equal(value.mods[0]?.uiEntry, 'ui/index.html');
	assert.equal('uiEntry' in value.mods[1]!, false);
});

test('projection reads the overlay-safe bubble policy without arguments', async () => {
	const actual: unknown[] = [];
	const value = { revision: 3, bubble: { owner: 'local.bubble-control', mode: 'hide-when-present' } };
	const client = createModHostClient(async (command, args) => {
		actual.push([command, args]);
		return value;
	});
	assert.deepEqual(await client.projection(), { status: 'ok', value });
	assert.deepEqual(actual, [['mod_host_projection', undefined]]);
});

test('companion view reads the redacted effective view without arguments', async () => {
	const actual: unknown[] = [];
	const value = {
		revision: 4,
		roles: { name: 'Aki', personality: null, 'animations.idle': ['idle-1'] },
		warnings: [],
		owner: 'local.profile',
		provenance: 'local',
		status: { applied: true, pending: null },
	};
	const client = createModHostClient(async (command, args) => {
		actual.push([command, args]);
		return value;
	});
	assert.deepEqual(await client.companionView(), { status: 'ok', value });
	assert.deepEqual(actual, [['mod_host_companion_view', undefined]]);
	assert.deepEqual(await createModHostClient().companionView(), { status: 'unavailable' });
	const failed = createModHostClient(async () => { throw 'E_UNAUTHORIZED'; });
	assert.deepEqual(await failed.companionView(), { status: 'error', code: 'E_UNAUTHORIZED' });
});

test('projection maps an unavailable host and bare error codes like every command', async () => {
	assert.deepEqual(await createModHostClient().projection(), { status: 'unavailable' });
	const failed = createModHostClient(async () => { throw 'E_UNAUTHORIZED'; });
	assert.deepEqual(await failed.projection(), { status: 'error', code: 'E_UNAUTHORIZED' });
	const failing = createModHostClient(async () => { throw new Error('E_STORAGE'); });
	assert.deepEqual(await failing.projection(), { status: 'error', code: 'UNKNOWN' });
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
