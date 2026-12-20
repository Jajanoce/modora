import test from 'node:test';
import assert from 'node:assert/strict';

class MockAudioContext {
	static constructions = 0;
	static resumes = 0;
	static rejectResume = false;
	state: AudioContextState = 'suspended';

	constructor() {
		MockAudioContext.constructions += 1;
	}

	resume() {
		MockAudioContext.resumes += 1;
		if (MockAudioContext.rejectResume) {
			return Promise.reject(new Error('resume blocked'));
		}
		this.state = 'running';
		return Promise.resolve();
	}
}

// @ts-expect-error Node has no Web Audio API; install before loading the module.
globalThis.AudioContext = MockAudioContext;

type PrewarmModule = {
	prewarmAudioContext?: () => void;
	scheduleAudioContextPrewarm?: () => () => void;
	getSharedAudioContext?: () => AudioContext;
	unlockAudioContext?: () => void;
	shouldPrewarmAudioContext?: (pathname: string) => boolean;
};

async function load() {
	return (await import('./index.ts')) as unknown as PrewarmModule;
}

async function wait(ms = 15) {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

test('scheduled prewarm defers creation, honors cancel, and is idempotent', async () => {
	const audio = await load();
	assert.equal(typeof audio.scheduleAudioContextPrewarm, 'function');
	const schedule = audio.scheduleAudioContextPrewarm!;

	const cancel = schedule();
	assert.equal(MockAudioContext.constructions, 0, 'must not construct synchronously');
	cancel();
	await wait();
	assert.equal(MockAudioContext.constructions, 0, 'cancelled schedule must not run');

	schedule();
	assert.equal(MockAudioContext.constructions, 0, 'scheduled prewarm runs from its task');
	await wait();
	assert.equal(MockAudioContext.constructions, 1);
	assert.equal(MockAudioContext.resumes, 1);

	schedule();
	await wait();
	assert.equal(MockAudioContext.constructions, 1, 'shared context is reused');
	assert.equal(MockAudioContext.resumes, 1, 'running context is not resumed again');
});

test('prewarm resumes a shared context left suspended', async () => {
	const audio = await load();
	assert.equal(typeof audio.prewarmAudioContext, 'function');
	const getContext = audio.getSharedAudioContext;
	assert.ok(getContext);
	const ctx = getContext() as unknown as MockAudioContext;
	ctx.state = 'suspended';
	audio.prewarmAudioContext!();
	assert.equal(MockAudioContext.constructions, 1);
	assert.equal(MockAudioContext.resumes, 2);
	assert.equal(ctx.state, 'running');
});

test('a rejected prewarm resume is swallowed and gesture unlock still retries', async () => {
	const audio = await load();
	const getContext = audio.getSharedAudioContext;
	assert.ok(getContext);
	const ctx = getContext() as unknown as MockAudioContext;
	ctx.state = 'suspended';
	MockAudioContext.rejectResume = true;
	assert.doesNotThrow(() => audio.prewarmAudioContext!());
	await wait();
	assert.equal(MockAudioContext.resumes, 3);
	assert.equal(ctx.state, 'suspended');

	MockAudioContext.rejectResume = false;
	audio.unlockAudioContext!();
	assert.equal(MockAudioContext.resumes, 4);
	assert.equal(ctx.state, 'running');
});

test('only the companion route prewarms the shared AudioContext', async () => {
	const audio = await load();
	assert.equal(typeof audio.shouldPrewarmAudioContext, 'function');
	const should = audio.shouldPrewarmAudioContext!;
	assert.equal(should('/app'), true);
	assert.equal(should('/app/'), true);
	assert.equal(should('/app/settings/tts'), false, 'Settings must not prewarm on the TTS toggle');
	assert.equal(should('/app/settings/persona'), false);
	assert.equal(should('/overlay'), false, 'the hidden overlay WebView must not prewarm');
	assert.equal(should('/'), false);
	assert.equal(should(''), false);
});

test('prewarm and schedule are safe without AudioContext (SSR)', async () => {
	const audio = await load();
	const saved = globalThis.AudioContext;
	// @ts-expect-error simulating SSR
	delete globalThis.AudioContext;
	try {
		assert.equal(typeof audio.prewarmAudioContext, 'function');
		assert.equal(typeof audio.scheduleAudioContextPrewarm, 'function');
		audio.prewarmAudioContext!();
		const cancel = audio.scheduleAudioContextPrewarm!();
		cancel();
	} finally {
		globalThis.AudioContext = saved;
	}
});
