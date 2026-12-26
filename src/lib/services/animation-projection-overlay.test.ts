import test from 'node:test';
import assert from 'node:assert/strict';
import {
	planCompanionAnimationTurn, resolveCompanionAnimations, resolveCompanionIdle, resolveCompanionPoses,
	resolveCompanionThinking, type AnimationCatalogEntry, type CatalogReadiness, type PoseCatalogEntry
} from './animation-projection.ts';
import type { CompanionRoles } from './mod-host/types.ts';
const anim = (id: string, kind: AnimationCatalogEntry['kind'] = 'emote'): AnimationCatalogEntry => ({
	id, name: id, description: `Do ${id}`, url: `/animations/${id}.vrma`, llmEnabled: kind === 'emote', kind
});
const ready = <T,>(entries: readonly T[]): CatalogReadiness<T> => ({ status: 'ready', entries });
const library = [anim('idle_1', 'idle'), anim('anim-1', 'custom'), anim('vrma_02'), anim('vrma_03')];
const poses: PoseCatalogEntry[] = [{ id: 'wave', name: 'Wave' }, { id: 'rest', name: 'Rest' }];
const guarded = <T,>(work: Promise<T>, ms = 300): Promise<T> => Promise.race([
	work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('unbounded readiness')), ms))
]);
test('idle, thinking and pose overlays resolve separate catalogs with absence, blank and missing semantics', () => {
	const roles: CompanionRoles = {
		'animations.idle': ['idle_1', 'anim-1', 'vrma_02', 'ghost'],
		'animations.thinking': 'vrma_03', poses: ['wave', 'vrma_02']
	};
	const idle = resolveCompanionIdle(roles, ready(library));
	assert.deepEqual([idle.ids, idle.entries.map((e) => e.id), idle.warnings.map((w) => [w.id, w.reason])], [
		['idle_1', 'anim-1'], ['idle_1', 'anim-1'], [['vrma_02', 'revoked'], ['ghost', 'unknown']]
	]);
	assert.deepEqual(resolveCompanionThinking(roles, ready(library)).ids, ['vrma_03']);
	const pose = resolveCompanionPoses(roles, ready(poses));
	assert.deepEqual([pose.entries.map((e) => e.id), pose.warnings.map((w) => [w.id, w.code, w.reason])], [
		['wave'], [['vrma_02', 'E_POSE_UNAVAILABLE', 'unknown']]
	]);
	const base = { status: 'base', ids: [], warnings: [], entries: [] };
	assert.deepEqual(resolveCompanionIdle(null, ready(library)), base);
	assert.deepEqual(resolveCompanionThinking({ name: 'Aki' }, ready(library)), base);
	assert.deepEqual(resolveCompanionPoses({}, ready(poses)), base);
	const empty = { status: 'resolved', ids: [], warnings: [], entries: [] };
	for (const blank of [null, [], [' ', '']] as (string[] | null)[]) {
		assert.deepEqual(resolveCompanionIdle({ 'animations.idle': blank }, ready(library)), empty);
		assert.deepEqual(resolveCompanionPoses({ poses: blank }, ready(poses)), empty);
	}
	for (const blank of [null, '', '  '] as (string | null)[]) assert.deepEqual(resolveCompanionThinking({ 'animations.thinking': blank }, ready(library)), empty);
});
test('readiness is bounded and distinguishes empty loaded catalogs from not-ready', async () => {
	const roles: CompanionRoles = {
		'animations.idle': ['idle_1'], 'animations.thinking': 'vrma_02',
		'animations.gesture': ['vrma_02'], poses: ['wave']
	};
	const empty = resolveCompanionAnimations({ roles, animations: ready([]), poses: ready([]) });
	for (const category of ['idle', 'thinking', 'gesture', 'poses'] as const) {
		assert.deepEqual([empty[category].status, empty[category].ids, empty[category].warnings[0].reason], ['resolved', [], 'unknown']);
	}
	const failed = await planCompanionAnimationTurn(roles, { animations: Promise.reject(new Error('unavailable')), poses: Promise.resolve([]) });
	for (const category of ['idle', 'thinking', 'gesture'] as const) assert.equal(failed[category].warnings[0].reason, 'not-ready');
	assert.equal(failed.poses.warnings[0].reason, 'unknown');
	const started = Date.now();
	const hanging = await guarded(planCompanionAnimationTurn(roles, {
		animations: new Promise<readonly AnimationCatalogEntry[]>(() => {}), poses: Promise.resolve([]), timeoutMs: 20
	}));
	assert.ok(Date.now() - started < 250);
	assert.equal(hanging.idle.warnings[0].reason, 'not-ready');
	assert.equal(hanging.gesture.warnings[0].reason, 'not-ready');
	const planned = await planCompanionAnimationTurn({ 'animations.gesture': ['vrma_02'], 'animations.thinking': 'vrma_03' }, {
		animations: Promise.resolve(library), poses: Promise.resolve(poses)
	});
	assert.deepEqual([planned.gestureEntries.map((e) => e.id), planned.thinkingEntries.map((e) => e.id)], [['vrma_02'], ['vrma_03']]);
});
