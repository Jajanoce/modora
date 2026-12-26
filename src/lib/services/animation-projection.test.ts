import test from 'node:test';
import assert from 'node:assert/strict';
import { toPromptActions } from '../stores/animation-library-parser.ts';
import { resolveCompanionAction } from '../engine/action-gate.ts';
import {
	planCompanionAnimationTurn, resolveCompanionAnimations, resolveGestureAllowlist,
	type AnimationCatalogEntry, type CatalogReadiness, type CompanionAssetCategory, type CompanionAssetWarningCode, type PoseCatalogEntry
} from './animation-projection.ts';
import type { CompanionRoles } from './mod-host/types.ts';

const anim = (id: string, extra: Partial<AnimationCatalogEntry> = {}): AnimationCatalogEntry => ({
	id, name: id, description: `Do ${id}`, url: `/animations/${id}.vrma`, llmEnabled: true, kind: 'emote', ...extra
});
const ready = <T,>(entries: readonly T[]): CatalogReadiness<T> => ({ status: 'ready', entries });
const library: AnimationCatalogEntry[] = [
	anim('vrma_02', { description: 'Greet' }), anim('idle_1', { kind: 'idle', llmEnabled: false }),
	anim('vrma_05', { llmEnabled: false }), anim('anim-1', { kind: 'custom' }), anim('anim-2', { kind: 'custom', llmEnabled: false })
];
const poseCatalog: PoseCatalogEntry[] = [{ id: 'wave', name: 'Wave' }, { id: 'rest', name: 'Rest' }];
const categories = ['idle', 'thinking', 'gesture', 'poses'] as const;
const warn = (category: CompanionAssetCategory, id: string, reason: 'unknown' | 'revoked' | 'not-ready', code: CompanionAssetWarningCode = 'E_ANIMATION_UNAVAILABLE') => ({ code, category, id, reason });
const plan = (
	roles: CompanionRoles | null | undefined,
	animations: CatalogReadiness<AnimationCatalogEntry> = ready(library),
	poses: CatalogReadiness<PoseCatalogEntry> = ready(poseCatalog)
) => resolveCompanionAnimations({ roles, animations, poses });

test('absent roles stay base while explicit unset or blank roles resolve to no profile ids', () => {
	const base = { status: 'base', ids: [], warnings: [] }, empty = { status: 'resolved', ids: [], warnings: [] };
	for (const roles of [null, undefined, { name: 'Aki' }] as const) {
		for (const category of categories) assert.deepEqual(plan(roles)[category], base, `${category} ${JSON.stringify(roles)}`);
	}
	for (const roles of [
		{ 'animations.idle': null, 'animations.thinking': null, 'animations.gesture': null, poses: null },
		{ 'animations.idle': [], 'animations.thinking': '  ', 'animations.gesture': [''], poses: ['', '   '] }
	] as CompanionRoles[]) {
		const result = plan(roles);
		for (const category of categories) assert.deepEqual(result[category], empty, category);
		assert.deepEqual(result.warnings, []);
	}
});

test('each category resolves only its own catalog ids and drops unavailable refs with warnings', () => {
	const roles: CompanionRoles = {
		'animations.idle': ['idle_1', 'anim-1', 'vrma_02', 'deleted-idle', 'idle_1'],
		'animations.thinking': 'anim-1',
		'animations.gesture': ['vrma_02', 'vrma_05', 'anim-1', 'anim-2', 'ghost'],
		poses: ['wave', 'vrma_02', 'rest']
	};
	const frozen = JSON.stringify({ roles, library, poseCatalog });
	const result = plan(roles);
	assert.deepEqual(result.idle, { status: 'resolved', ids: ['idle_1', 'anim-1'], warnings: [warn('idle', 'vrma_02', 'revoked'), warn('idle', 'deleted-idle', 'unknown')] });
	assert.deepEqual(result.thinking, { status: 'resolved', ids: ['anim-1'], warnings: [] });
	assert.deepEqual(result.gesture, { status: 'resolved', ids: ['vrma_02', 'anim-1'], warnings: [warn('gesture', 'vrma_05', 'revoked'), warn('gesture', 'anim-2', 'revoked'), warn('gesture', 'ghost', 'unknown')] });
	assert.deepEqual(result.poses, { status: 'resolved', ids: ['wave', 'rest'], warnings: [warn('poses', 'vrma_02', 'unknown', 'E_POSE_UNAVAILABLE')] });
	assert.deepEqual(result.warnings, [...result.idle.warnings, ...result.thinking.warnings, ...result.gesture.warnings, ...result.poses.warnings]);
	assert.equal(JSON.stringify({ roles, library, poseCatalog }), frozen, 'inputs are not mutated');
});

test('pose and animation catalogs never substitute for each other', () => {
	const result = resolveCompanionAnimations({
		roles: { 'animations.gesture': ['pose-only', 'vrma_02'], poses: ['shared', 'vrma_02'] },
		animations: ready([anim('shared'), anim('vrma_02')]),
		poses: ready([{ id: 'shared', name: 'Shared' }])
	});
	assert.deepEqual(result.gesture.ids, ['vrma_02']);
	assert.deepEqual(result.gesture.warnings.map((warning) => warning.id), ['pose-only']);
	assert.deepEqual(result.poses.ids, ['shared']);
	assert.deepEqual(result.poses.warnings.map((warning) => warning.code), ['E_POSE_UNAVAILABLE']);
});

test('a not-ready catalog drops non-blank refs with warnings while absent roles stay base', () => {
	const result = plan({ 'animations.idle': ['idle_1'], 'animations.gesture': ['vrma_02'], poses: ['wave'] }, { status: 'not-ready' }, { status: 'not-ready' });
	assert.deepEqual(result.idle, { status: 'resolved', ids: [], warnings: [warn('idle', 'idle_1', 'not-ready')] });
	assert.deepEqual(result.gesture.warnings, [warn('gesture', 'vrma_02', 'not-ready')]);
	assert.deepEqual(result.poses.warnings, [warn('poses', 'wave', 'not-ready', 'E_POSE_UNAVAILABLE')]);
	const absent = plan(null, { status: 'not-ready' }, { status: 'not-ready' });
	assert.equal(absent.gesture.status, 'base'); assert.deepEqual(absent.warnings, []);
});

test('turn planner awaits catalog readiness before resolving and fails readiness to drop+warn', async () => {
	let resolveAnimations!: (entries: readonly AnimationCatalogEntry[]) => void;
	let resolvePoses!: (entries: readonly PoseCatalogEntry[]) => void;
	let settled = false;
	const pending = planCompanionAnimationTurn({ 'animations.gesture': ['vrma_02'], poses: ['wave'] }, {
		animations: new Promise((resolve) => (resolveAnimations = resolve)),
		poses: new Promise((resolve) => (resolvePoses = resolve))
	}).then((result) => { settled = true; return result; });
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(settled, false, 'planner must wait for readiness');
	resolveAnimations([anim('vrma_02')]);
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(settled, false, 'planner waits for both catalogs');
	resolvePoses([{ id: 'wave', name: 'Wave' }]);
	const result = await pending;
	assert.deepEqual(result.gesture.ids, ['vrma_02']); assert.deepEqual(result.poses.ids, ['wave']);
	const failed = await planCompanionAnimationTurn({ 'animations.idle': ['idle_1'], poses: ['wave'] }, {
		animations: Promise.reject(new Error('unavailable')), poses: Promise.reject(new Error('unavailable'))
	});
	assert.deepEqual(failed.idle.warnings, [warn('idle', 'idle_1', 'not-ready')]);
	assert.deepEqual(failed.poses, { status: 'resolved', ids: [], warnings: [warn('poses', 'wave', 'not-ready', 'E_POSE_UNAVAILABLE')] });
});

test('projected gesture allowlist matches prompt actions and player-accepted ids; base is unchanged', () => {
	const catalog = ready(library);
	const baseEnabled = library.filter((entry) => entry.llmEnabled && entry.kind !== 'idle');
	const projected: CompanionRoles = { 'animations.gesture': ['vrma_02', 'vrma_05', 'ghost'] };
	const allowlist = resolveGestureAllowlist(projected, catalog);
	assert.equal(allowlist.status, 'resolved');
	if (allowlist.status !== 'resolved') return;
	const prompt = toPromptActions(allowlist.entries);
	assert.deepEqual(prompt.map((action) => action.id), ['vrma_02']);
	assert.deepEqual(allowlist.warnings.map((warning) => warning.id), ['vrma_05', 'ghost']);
	const options = (roles: CompanionRoles | null) => ({ roles, animations: catalog, baseEnabled, lastFired: new Map<string, number>(), lastAnyFired: -Infinity });
	for (const id of baseEnabled.map((entry) => entry.id)) {
		const expected = prompt.some((action) => action.id === id) ? { url: `/animations/${id}.vrma` } : null;
		assert.deepEqual(resolveCompanionAction(id, 100_000, options(projected)), expected, `player matches prompt for ${id}`);
		assert.deepEqual(resolveCompanionAction(id, 100_000, options(null)), { url: `/animations/${id}.vrma` }, `base accepts ${id}`);
		assert.deepEqual(resolveCompanionAction(id, 100_000, options({ name: 'Aki' })), { url: `/animations/${id}.vrma` }, `absent gesture role accepts ${id}`);
		assert.equal(resolveCompanionAction(id, 100_000, options({ 'animations.gesture': [] })), null, `blank projected gesture rejects ${id}`);
	}
	for (const id of ['vrma_05', 'ghost', 'not-anywhere']) assert.equal(resolveCompanionAction(id, 100_000, options(projected)), null, `${id} rejected in projected turn`);
	const cooldown = { ...options(projected), lastFired: new Map([['vrma_02', 95_000]]), lastAnyFired: 95_000 };
	assert.equal(resolveCompanionAction('vrma_02', 100_000, cooldown), null, 'cooldowns still apply');
	assert.deepEqual(resolveCompanionAction('vrma_02', 120_000, cooldown), { url: '/animations/vrma_02.vrma' });
});
