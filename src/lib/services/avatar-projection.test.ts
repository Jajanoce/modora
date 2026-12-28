import test from 'node:test';
import assert from 'node:assert/strict';
import {
	isOpaqueAvatarId, resolveCompanionAvatar, resolveCompanionAvatarWhenReady,
	type AvatarCatalog, type AvatarCatalogEntry
} from './avatar-projection.ts';
import type { CompanionRoles } from './mod-host/types.ts';

const gallery: AvatarCatalogEntry[] = [
	{ id: 'default-sample-b', url: '/models/AvatarSample_B.vrm' },
	{ id: 'default-vita', url: '/models/Vita.vrm' },
	{ id: 'custom-1_2', url: 'blob:http://127.0.0.1/model' }
];
const ready = (entries: readonly AvatarCatalogEntry[] = gallery): AvatarCatalog => ({
	status: 'ready', lookup: (id) => entries.find((entry) => entry.id === id) ?? null
});
const warning = (id: string, reason: 'foreign' | 'unknown' | 'not-ready') => ({ code: 'E_AVATAR_MISSING' as const, id, reason });
const base = { status: 'base' as const, id: null, url: null, warnings: [] };
const blank = { status: 'resolved' as const, id: null, url: null, warnings: [] };
const miss = (id: string, reason: 'foreign' | 'unknown' | 'not-ready') => ({
	status: 'resolved' as const, id: null, url: null, warnings: [warning(id, reason)]
});

test('absent and blank avatar roles leave the base model with no override or warning', () => {
	for (const roles of [null, undefined, {}, { name: 'Aki' }] as const) {
		assert.deepEqual(resolveCompanionAvatar(roles, ready()), base);
	}
	for (const value of [null, '', '   '] as const) {
		assert.deepEqual(resolveCompanionAvatar({ avatar: value }, ready()), blank);
	}
	for (const roles of [null, {}, { avatar: '' }] as const) {
		assert.deepEqual(resolveCompanionAvatar(roles, { status: 'not-ready' }), roles && 'avatar' in roles ? blank : base);
	}
});

test('resolves by exact stable id only and rejects paths, URLs and non-gallery ids', () => {
	const roles: CompanionRoles = { avatar: 'default-vita' };
	const frozen = JSON.stringify({ roles, gallery });
	const lookups: string[] = [];
	const catalog: AvatarCatalog = {
		status: 'ready',
		lookup: (id) => { lookups.push(id); return gallery.find((entry) => entry.id === id) ?? null; }
	};
	assert.deepEqual(resolveCompanionAvatar(roles, catalog), { status: 'resolved', id: 'default-vita', url: '/models/Vita.vrm', warnings: [] });
	assert.deepEqual(lookups, ['default-vita']);
	assert.equal(JSON.stringify({ roles, gallery }), frozen, 'inputs are not mutated');

	for (const foreign of ['/models/Vita.vrm', 'https://evil.test/Vita.vrm', '../Vita.vrm', 'blob:http://127.0.0.1/model', 'a b', 'id..x', '.hidden', '<script>']) {
		assert.deepEqual(resolveCompanionAvatar({ avatar: foreign }, ready()), miss(foreign, 'foreign'), foreign);
	}
	const noLookup: AvatarCatalog = { status: 'ready', lookup: () => { throw new Error('paths and URLs are never looked up'); } };
	assert.deepEqual(resolveCompanionAvatar({ avatar: '/models/Vita.vrm' }, noLookup), miss('/models/Vita.vrm', 'foreign'));
	assert.deepEqual(resolveCompanionAvatar({ avatar: 'ghost-model' }, ready()), miss('ghost-model', 'unknown'));
	assert.equal(isOpaqueAvatarId('default-vita'), true);
	assert.equal(isOpaqueAvatarId('/models/Vita.vrm'), false);
});

test('a not-ready catalog warns and keeps the base model instead of substituting', () => {
	assert.deepEqual(resolveCompanionAvatar({ avatar: 'default-vita' }, { status: 'not-ready' }), miss('default-vita', 'not-ready'));
});

test('startup resolution waits for gallery readiness, then resolves or warns+base on failure', async () => {
	let release!: () => void;
	const readyPromise = new Promise<void>((resolve) => { release = resolve; });
	let settled = false;
	const pending = resolveCompanionAvatarWhenReady({ avatar: 'default-vita' }, readyPromise, () => ({
		failed: false, lookup: (id) => gallery.find((entry) => entry.id === id) ?? null
	})).then((result) => { settled = true; return result; });
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(settled, false, 'must not declare a missing avatar before whenReady resolves');
	release();
	assert.deepEqual(await pending, { status: 'resolved', id: 'default-vita', url: '/models/Vita.vrm', warnings: [] });

	const failed = await resolveCompanionAvatarWhenReady({ avatar: 'ghost' }, Promise.reject(new Error('unreadable')), () => ({
		failed: false, lookup: () => null
	}));
	assert.deepEqual(failed, miss('ghost', 'not-ready'));
	const unavailable = await resolveCompanionAvatarWhenReady({ avatar: 'ghost' }, Promise.resolve(), () => ({ failed: true, lookup: () => null }));
	assert.deepEqual(unavailable, miss('ghost', 'not-ready'));
	const removed = await resolveCompanionAvatarWhenReady({ avatar: 'ghost' }, Promise.resolve(), () => ({ failed: false, lookup: () => null }));
	assert.deepEqual(removed, miss('ghost', 'unknown'));
});
