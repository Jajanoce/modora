import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	createProfileStandbyController,
	sanitizeStandbyState,
	type ProfileStandbyChange,
	type ProfileStandbyStorage,
} from './profile-standby.ts';

const KEY = 'test-profile-standby';

function createStorage(initial?: Record<string, string>): ProfileStandbyStorage & {
	raw(): string | null;
} {
	const values = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		getItem(key) {
			return values.get(key) ?? null;
		},
		setItem(key, value) {
			values.set(key, value);
		},
		raw() {
			return values.get(KEY) ?? null;
		},
	};
}

test('standby state persists across controller reloads and never persists a fingerprint in the public state', () => {
	const storage = createStorage();
	let now = 100;
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: false,
		manualOverride: false,
		revision: 0,
		updatedAt: 0,
	});
	assert.equal(controller.fingerprint(), null);

	controller.markApplied('fingerprint-1');
	assert.deepEqual(controller.snapshot(), {
		active: true,
		standby: false,
		manualOverride: false,
		revision: 1,
		updatedAt: 100,
	});
	assert.deepEqual(JSON.parse(storage.raw() ?? 'null'), {
		active: true,
		standby: false,
		manualOverride: false,
		revision: 1,
		updatedAt: 100,
		fingerprint: 'fingerprint-1',
		appliedFingerprint: 'fingerprint-1',
	});
	now = 200;
	controller.recordManualEdit('character');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 200,
	});
	assert.equal(controller.fingerprint(), null);

	const reloaded = createProfileStandbyController({ storage, storageKey: KEY, now: () => 300 });
	assert.deepEqual(reloaded.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 200,
	});
	assert.equal(reloaded.fingerprint(), null);
});

test('manual edits bump the revision even without an active profile but only enter standby while active', () => {
	const storage = createStorage();
	let now = 10;
	const changes: ProfileStandbyChange[] = [];
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	controller.subscribe((change) => changes.push(change));

	controller.recordManualEdit('character');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: false,
		manualOverride: false,
		revision: 1,
		updatedAt: 10,
	});
	assert.deepEqual(changes, [{ source: 'manual', activeChanged: false, standbyChanged: false }]);

	now = 20;
	controller.markApplied('fp-a');
	changes.length = 0;
	now = 30;
	controller.recordManualEdit('tts');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 3,
		updatedAt: 30,
	});
	assert.deepEqual(changes, [{ source: 'manual', activeChanged: true, standbyChanged: true }]);

	// A second manual edit after standby stays in standby and still bumps revision.
	changes.length = 0;
	now = 40;
	controller.recordManualEdit('animations');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 4,
		updatedAt: 40,
	});
	assert.deepEqual(changes, [{ source: 'manual', activeChanged: false, standbyChanged: false }]);

	// Applying again clears standby and reactivates.
	controller.markApplied('fp-b');
	assert.deepEqual(controller.snapshot(), {
		active: true,
		standby: false,
		manualOverride: false,
		revision: 5,
		updatedAt: 40,
	});
});

test('the apply guard suppresses store-level manual edits during the mod write', async () => {
	const storage = createStorage();
	let now = 50;
	const changes: ProfileStandbyChange[] = [];
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	controller.subscribe((change) => changes.push(change));

	let observedApplying = false;
	const result = await controller.apply(
		async () => {
			observedApplying = controller.applying();
			controller.recordManualEdit('store-write');
			await Promise.resolve();
			controller.recordManualEdit('store-write-2');
			return 'written';
		},
		() => 'new-fingerprint',
	);

	assert.equal(result, 'written');
	assert.equal(observedApplying, true);
	assert.equal(controller.applying(), false);
	assert.deepEqual(controller.snapshot(), {
		active: true,
		standby: false,
		manualOverride: false,
		revision: 1,
		updatedAt: 50,
	});
	assert.equal(controller.fingerprint(), 'new-fingerprint');
	assert.deepEqual(changes, [{ source: 'apply', activeChanged: true, standbyChanged: false }]);
});

test('fingerprint sync detects an externally changed profile while active and marks standby', () => {
	const storage = createStorage();
	let now = 1;
	const changes: ProfileStandbyChange[] = [];
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	controller.subscribe((change) => changes.push(change));
	controller.markApplied('fp-1');
	changes.length = 0;

	assert.equal(controller.syncFingerprint('fp-1'), false);
	assert.deepEqual(changes, []);
	now = 2;
	assert.equal(controller.syncFingerprint('fp-2'), true);
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 2,
	});
	assert.equal(controller.fingerprint(), 'fp-2');
	assert.deepEqual(changes, [{ source: 'sync', activeChanged: true, standbyChanged: true }]);

	// Equal fingerprints do nothing after standby.
	assert.equal(controller.syncFingerprint('fp-2'), false);
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 2,
	});
});

test('fingerprint sync tracks an inactive baseline silently and survives reload', () => {
	const storage = createStorage();
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => 5 });
	const changes: ProfileStandbyChange[] = [];
	controller.subscribe((change) => changes.push(change));
	assert.equal(controller.syncFingerprint('baseline-1'), false);
	assert.deepEqual(changes, []);
	assert.equal(controller.fingerprint(), 'baseline-1');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: false,
		manualOverride: false,
		revision: 0,
		updatedAt: 0,
	});
	assert.equal(controller.syncFingerprint('baseline-2'), false);
	assert.equal(controller.fingerprint(), 'baseline-2');
	const reloaded = createProfileStandbyController({ storage, storageKey: KEY });
	assert.equal(reloaded.fingerprint(), 'baseline-2');
});

test('corrupt or contradictory persisted state is sanitized safely', () => {
	const malformed = [
		'{not json',
		'null',
		'[]',
		JSON.stringify({ active: 'yes', standby: 1, revision: -4, updatedAt: 'x', fingerprint: 7 }),
		JSON.stringify({ active: true, standby: true, manualOverride: false, revision: 3, updatedAt: 9, fingerprint: 'a'.repeat(300) }),
	];
	for (const raw of malformed) {
		const controller = createProfileStandbyController({
			storage: createStorage({ [KEY]: raw }),
			storageKey: KEY,
		});
		const snapshot = controller.snapshot();
		assert.equal(typeof snapshot.active, 'boolean', raw);
		assert.equal(snapshot.standby || !snapshot.active, true, raw);
		assert.ok(Number.isSafeInteger(snapshot.revision) && snapshot.revision >= 0, raw);
		assert.ok(Number.isFinite(snapshot.updatedAt) && snapshot.updatedAt >= 0, raw);
	}
	const contradictory = createProfileStandbyController({
		storage: createStorage({
			[KEY]: JSON.stringify({ active: true, standby: true, manualOverride: true, revision: 3, updatedAt: 9, fingerprint: 'fp' }),
		}),
		storageKey: KEY,
	});
	assert.deepEqual(contradictory.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 3,
		updatedAt: 9,
	});
});

test('sanitizeStandbyState copies only the allowed fields and rejects malformed values', () => {
	assert.deepEqual(
		sanitizeStandbyState({
			active: true,
			standby: false,
			manualOverride: false,
			revision: 1,
			updatedAt: 2,
			fingerprint: 'hidden',
			extra: 'hidden',
		}),
		{ active: true, standby: false, manualOverride: false, revision: 1, updatedAt: 2 },
	);
	assert.equal(sanitizeStandbyState({ active: true }), null);
	assert.equal(sanitizeStandbyState(null), null);
	assert.equal(
		sanitizeStandbyState({ active: true, standby: false, manualOverride: false, revision: -1, updatedAt: 0 }),
		null,
	);
});

test('listener errors and storage failures do not break the state machine', () => {
	const throwingStorage: ProfileStandbyStorage = {
		getItem() {
			throw new Error('blocked');
		},
		setItem() {
			throw new Error('blocked');
		},
	};
	const controller = createProfileStandbyController({
		storage: throwingStorage,
		storageKey: KEY,
		now: () => 7,
	});
	let afterThrow = 0;
	const unsubscribeFirst = controller.subscribe(() => {
		throw new Error('listener failed');
	});
	const unsubscribeSecond = controller.subscribe(() => {
		afterThrow++;
	});
	controller.markApplied('fp');
	assert.equal(afterThrow, 1);
	unsubscribeFirst();
	unsubscribeSecond();
	unsubscribeSecond();
	controller.recordManualEdit('x');
	assert.equal(afterThrow, 1);
	assert.equal(controller.snapshot().standby, true);
});

test('works without storage and keeps state in memory', () => {
	const controller = createProfileStandbyController({ now: () => 3 });
	controller.markApplied('fp');
	controller.recordManualEdit('avatar');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 3,
	});
});

test('setManualStandby(true) persists manual standby across a recreated controller and keeps the last applied fingerprint', () => {
	const storage = createStorage();
	let now = 100;
	const changes: ProfileStandbyChange[] = [];
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	controller.subscribe((change) => changes.push(change));
	controller.markApplied('fingerprint-1');
	changes.length = 0;
	now = 150;
	controller.setManualStandby(true, 'fingerprint-1');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 150,
	});
	assert.equal(controller.fingerprint(), 'fingerprint-1');
	assert.deepEqual(changes, [{ source: 'manual', activeChanged: true, standbyChanged: true }]);
	assert.equal(JSON.parse(storage.raw() ?? 'null').standby, true);

	const reloaded = createProfileStandbyController({ storage, storageKey: KEY, now: () => 300 });
	assert.deepEqual(reloaded.snapshot(), {
		active: false,
		standby: true,
		manualOverride: true,
		revision: 2,
		updatedAt: 150,
	});
	assert.equal(reloaded.fingerprint(), 'fingerprint-1');
	now = 400;
	reloaded.setManualStandby(false, 'fingerprint-1');
	assert.equal(reloaded.snapshot().active, true);
	assert.equal(reloaded.snapshot().standby, false);
	assert.equal(reloaded.snapshot().manualOverride, false);
});

test('setManualStandby(false) clears standby flags and reactivates only when the current fingerprint still matches the last apply', () => {
	const storage = createStorage();
	let now = 1;
	const changes: ProfileStandbyChange[] = [];
	const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => now });
	controller.subscribe((change) => changes.push(change));

	controller.setManualStandby(false, 'never-applied');
	assert.equal(controller.snapshot().revision, 0);
	assert.deepEqual(changes, []);

	now = 2;
	controller.setManualStandby(true, 'never-applied');
	assert.equal(controller.snapshot().active, false);
	assert.equal(controller.snapshot().standby, true);
	assert.equal(controller.snapshot().manualOverride, true);
	const standbyRevision = controller.snapshot().revision;
	changes.length = 0;
	controller.setManualStandby(true, 'never-applied');
	assert.equal(controller.snapshot().revision, standbyRevision);
	assert.deepEqual(changes, []);

	now = 3;
	controller.setManualStandby(false, 'never-applied');
	assert.deepEqual(controller.snapshot(), {
		active: false,
		standby: false,
		manualOverride: false,
		revision: standbyRevision + 1,
		updatedAt: 3,
	});

	controller.markApplied('fp-applied');
	now = 4;
	assert.equal(controller.syncFingerprint('fp-diverged'), true);
	now = 5;
	controller.setManualStandby(false, 'fp-diverged');
	assert.equal(controller.snapshot().active, false);
	assert.equal(controller.snapshot().standby, false);
	assert.equal(controller.snapshot().manualOverride, false);

	controller.markApplied('fp-applied');
	now = 6;
	controller.recordManualEdit('character');
	assert.equal(controller.fingerprint(), null);
	now = 7;
	controller.setManualStandby(false, 'fp-changed');
	assert.equal(controller.snapshot().active, false);
	assert.equal(controller.snapshot().standby, false);
	assert.equal(controller.snapshot().manualOverride, false);

	controller.markApplied('fp-applied');
	now = 8;
	controller.setManualStandby(true, 'fp-applied');
	now = 9;
	controller.setManualStandby(false, 'fp-applied');
	assert.equal(controller.snapshot().active, true);
	assert.equal(controller.snapshot().standby, false);
	assert.equal(controller.snapshot().manualOverride, false);
	assert.equal(controller.fingerprint(), 'fp-applied');
});

test('clearing standby after a manual edit matches with and without reload', () => {
	function cleared(reload: boolean, current: string, enableAgain: boolean) {
		const storage = createStorage();
		const controller = createProfileStandbyController({ storage, storageKey: KEY, now: () => 1 });
		controller.markApplied('fp-applied');
		controller.recordManualEdit('character');
		if (enableAgain) controller.setManualStandby(true, 'fp-edited');
		const subject = reload
			? createProfileStandbyController({ storage, storageKey: KEY, now: () => 2 })
			: controller;
		subject.setManualStandby(false, current);
		const snapshot = subject.snapshot();
		return { active: snapshot.active, standby: snapshot.standby, manualOverride: snapshot.manualOverride };
	}
	const restored = { active: true, standby: false, manualOverride: false };
	const diverged = { active: false, standby: false, manualOverride: false };
	assert.deepEqual(cleared(false, 'fp-applied', true), restored);
	assert.deepEqual(cleared(true, 'fp-applied', true), restored);
	assert.deepEqual(cleared(false, 'fp-still-different', true), diverged);
	assert.deepEqual(cleared(true, 'fp-still-different', true), diverged);
	assert.deepEqual(cleared(false, 'fp-applied', false), restored);
	assert.deepEqual(cleared(true, 'fp-applied', false), restored);
});
