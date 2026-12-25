import test from 'node:test';
import assert from 'node:assert/strict';
import { createThumbnailPreGenerator } from './vrm-thumbnail.ts';

type Model = { id: string; url: string; previewUrl?: string };

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('preGenerateThumbnails dedupes concurrent mounts to one run per missing model', async () => {
	const calls: string[] = [];
	const run = createThumbnailPreGenerator(async (url) => {
		calls.push(url);
		await flush();
		return `thumb:${url}`;
	});
	const models: Model[] = [
		{ id: 'a', url: '/a.vrm' },
		{ id: 'b', url: '/b.vrm' },
		{ id: 'c', url: '/c.vrm', previewUrl: 'data:existing' }
	];
	const seenFirst: string[] = [];
	const seenSecond: string[] = [];

	const first = run(models, (id, dataUrl) => seenFirst.push(`${id}=${dataUrl}`));
	const second = run(models, (id, dataUrl) => seenSecond.push(`${id}=${dataUrl}`));
	await Promise.all([first, second]);

	assert.deepEqual(calls, ['/a.vrm', '/b.vrm']);
	const expected = ['a=thumb:/a.vrm', 'b=thumb:/b.vrm'];
	assert.deepEqual(seenFirst, expected);
	assert.deepEqual(seenSecond, expected);
});

test('preGenerateThumbnails skips all work when the mount is already cancelled', async () => {
	const calls: string[] = [];
	const run = createThumbnailPreGenerator(async (url) => {
		calls.push(url);
		return `thumb:${url}`;
	});
	const seen: string[] = [];

	await run([{ id: 'a', url: '/a.vrm' }], (id, dataUrl) => seen.push(`${id}=${dataUrl}`), {
		isCancelled: () => true
	});

	assert.deepEqual(calls, []);
	assert.deepEqual(seen, []);
});

test('preGenerateThumbnails notifies every model id sharing a URL with one load', async () => {
	const calls: string[] = [];
	const run = createThumbnailPreGenerator(async (url) => {
		calls.push(url);
		return `thumb:${url}`;
	});
	const seen: string[] = [];

	await run(
		[
			{ id: 'a', url: '/shared.vrm' },
			{ id: 'b', url: '/shared.vrm' },
			{ id: 'c', url: '/other.vrm' }
		],
		(id, dataUrl) => seen.push(`${id}=${dataUrl}`)
	);

	assert.deepEqual(calls, ['/shared.vrm', '/other.vrm']);
	assert.deepEqual(seen, ['a=thumb:/shared.vrm', 'b=thumb:/shared.vrm', 'c=thumb:/other.vrm']);
});

test('preGenerateThumbnails stops after unmount and a new mount continues without duplicating the in-flight model', async () => {
	const calls: string[] = [];
	const pending: ReturnType<typeof deferred<string | null>>[] = [];
	const run = createThumbnailPreGenerator((url) => {
		calls.push(url);
		const next = deferred<string | null>();
		pending.push(next);
		return next.promise;
	});
	const models: Model[] = [
		{ id: 'a', url: '/a.vrm' },
		{ id: 'b', url: '/b.vrm' }
	];
	let firstCancelled = false;
	const seenFirst: string[] = [];
	const seenSecond: string[] = [];

	const first = run(models, (id, dataUrl) => seenFirst.push(`${id}=${dataUrl}`), {
		isCancelled: () => firstCancelled
	});
	assert.deepEqual(calls, ['/a.vrm']);
	firstCancelled = true;
	const second = run(models, (id, dataUrl) => seenSecond.push(`${id}=${dataUrl}`));

	pending[0].resolve('thumb:/a.vrm');
	await flush();
	assert.deepEqual(calls, ['/a.vrm', '/b.vrm']);
	pending[1].resolve('thumb:/b.vrm');
	await Promise.all([first, second]);

	assert.deepEqual(calls, ['/a.vrm', '/b.vrm']);
	assert.deepEqual(seenFirst, []);
	assert.deepEqual(seenSecond, ['a=thumb:/a.vrm', 'b=thumb:/b.vrm']);
});
