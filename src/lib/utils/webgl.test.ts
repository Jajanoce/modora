import test from 'node:test';
import assert from 'node:assert/strict';
import { isWebGLAvailable, probeWebGLContext } from './webgl.ts';

function stubDocument(
	getContext: (kind: string, attributes?: WebGLContextAttributes) => unknown
) {
	(globalThis as Record<string, unknown>).document = {
		createElement: () => ({ getContext })
	};
}

test('isWebGLAvailable: webgl2 context counts as available (happy path)', () => {
	stubDocument(() => ({}));
	assert.equal(isWebGLAvailable(), true);
});

test('isWebGLAvailable: falls back to webgl1 when webgl2 is unavailable', () => {
	stubDocument((kind) => {
		if (kind === 'webgl2') return null;
		return {};
	});
	assert.equal(isWebGLAvailable(), true);
});

test('isWebGLAvailable: no context at all (blocked/lost) reports unavailable', () => {
	stubDocument(() => null);
	assert.equal(isWebGLAvailable(), false);
});

test('isWebGLAvailable: getContext throwing or missing document reports unavailable (edge)', () => {
	stubDocument(() => {
		throw new Error('blocked');
	});
	assert.equal(isWebGLAvailable(), false);

	delete (globalThis as Record<string, unknown>).document;
	assert.equal(isWebGLAvailable(), false);
});

test('isWebGLAvailable: releases the probe context and probes once per document', () => {
	let getContextCalls = 0;
	let loseCalls = 0;
	const gl = {
		getExtension: (name: string) =>
			name === 'WEBGL_lose_context' ? { loseContext: () => (loseCalls += 1) } : null
	};
	stubDocument(() => {
		getContextCalls += 1;
		return gl;
	});

	assert.equal(isWebGLAvailable(), true);
	assert.equal(isWebGLAvailable(), true);
	assert.equal(getContextCalls, 1);
	assert.equal(loseCalls, 1);
});

test('isWebGLAvailable: releases a webgl1 fallback probe and tolerates a failing lose extension', () => {
	const requested: string[] = [];
	let loseCalls = 0;
	stubDocument((kind) => {
		requested.push(kind);
		if (kind === 'webgl2') return null;
		return {
			getExtension: (name: string) => {
				if (name !== 'WEBGL_lose_context') return null;
				return { loseContext: () => (loseCalls += 1) };
			}
		};
	});
	assert.equal(isWebGLAvailable(), true);
	assert.deepEqual(requested, ['webgl2', 'webgl']);
	assert.equal(loseCalls, 1);

	stubDocument(() => ({
		getExtension: () => {
			throw new Error('extension blocked');
		}
	}));
	assert.equal(isWebGLAvailable(), true);
});

test('isWebGLAvailable: re-probes after a failed probe until one succeeds, then caches success', () => {
	let getContextCalls = 0;
	let available = false;
	stubDocument(() => {
		getContextCalls += 1;
		return available ? {} : null;
	});
	assert.equal(isWebGLAvailable(), false);
	assert.equal(getContextCalls, 2);
	available = true;
	assert.equal(isWebGLAvailable(), true);
	assert.equal(getContextCalls, 3);
	assert.equal(isWebGLAvailable(), true);
	assert.equal(getContextCalls, 3);
});

test('probeWebGLContext passes attributes, keeps the context alive until released once', () => {
	const calls: Array<[string, WebGLContextAttributes | undefined]> = [];
	let loseCalls = 0;
	const gl = {
		getExtension: (name: string) =>
			name === 'WEBGL_lose_context' ? { loseContext: () => (loseCalls += 1) } : null
	};
	stubDocument((kind, attributes) => {
		calls.push([kind, attributes]);
		return gl;
	});
	const attributes: WebGLContextAttributes = { preserveDrawingBuffer: false, premultipliedAlpha: true };
	const probe = probeWebGLContext(attributes);

	assert.equal(probe.available, true);
	assert.equal(probe.context, gl);
	assert.deepEqual(calls, [['webgl2', attributes]]);
	assert.equal(loseCalls, 0);
	probe.release();
	probe.release();
	assert.equal(loseCalls, 1);
});

test('probeWebGLContext falls back to webgl1 with the same attributes and reports unavailable', () => {
	const calls: Array<[string, WebGLContextAttributes | undefined]> = [];
	const attributes: WebGLContextAttributes = { preserveDrawingBuffer: true };
	stubDocument((kind, attrs) => {
		calls.push([kind, attrs]);
		if (kind === 'webgl2') return null;
		return { getExtension: () => null };
	});
	const probe = probeWebGLContext(attributes);
	assert.equal(probe.available, true);
	assert.deepEqual(calls, [
		['webgl2', attributes],
		['webgl', attributes]
	]);
	probe.release();

	stubDocument(() => null);
	const unavailable = probeWebGLContext(attributes);
	assert.equal(unavailable.available, false);
	assert.equal(unavailable.context, null);
	assert.doesNotThrow(() => unavailable.release());
});
