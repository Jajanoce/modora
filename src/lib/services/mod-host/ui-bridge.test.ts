import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	createModUiBridge,
	MOD_UI_PROTOCOL,
	MOD_UI_THEME_TOKENS,
	MOD_UI_VERSION,
	type ModUiBridgeDeps,
	type ModUiCatalogEntry,
	type ModUiTheme,
} from './ui-bridge.ts';
import type { CompanionView, ScreenView } from './types.ts';

const MOD_ID = 'fixture.ui';
const OTHER_MOD = 'other.ui';

const screenView: ScreenView = {
	screen: {
		id: 'list',
		title: 'List',
		titleField: 'name',
		maxRecords: 8,
		fields: [{ type: 'string', id: 'name', label: 'Name', required: false, maxLength: 80, default: '' }],
		actions: ['create', 'edit', 'delete', 'select'],
	},
	records: [{ id: 'r1', values: { name: 'One' } }],
	selection: null,
	revision: 4,
	draft: { name: '' },
	problem: null,
};

const companionView: CompanionView = {
	revision: 3,
	roles: { name: 'Aki' },
	warnings: [],
	owner: MOD_ID,
	provenance: 'local',
	status: { applied: true, pending: null },
};

interface Frame {
	postMessage(message: unknown, targetOrigin: string): void;
}

interface Sent {
	frame: Frame;
	message: unknown;
	targetOrigin: string;
}

interface Call {
	name: string;
	args: unknown[];
}

function envelope(method: string, params?: unknown, id = 'request-1') {
	const data: Record<string, unknown> = {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id,
		method,
	};
	if (params !== undefined) data.params = params;
	return data;
}

function createHarness() {
	const sent: Sent[] = [];
	const calls: Call[] = [];
	const listeners = new Set<(event: Event) => void>();
	const outcomes = new Map<string, unknown>([
		['records.load', { status: 'ok', value: screenView }],
		['records.create', { status: 'ok', value: { id: 'r2', revision: 5 } }],
		['records.edit', { status: 'ok', value: { id: 'r1', revision: 6 } }],
		['records.delete', { status: 'ok', value: { id: 'r1', revision: 7 } }],
		['records.select', { status: 'ok', value: { id: 'r1', revision: 8 } }],
		['companion.view', { status: 'ok', value: companionView }],
		['companion.apply', { status: 'ok', value: null }],
		['companion.clear', { status: 'ok', value: null }],
		['catalog.voices', []],
		['catalog.avatars', []],
		['catalog.animations', []],
		['catalog.poses', []],
	]);

	function makeFrame(): Frame {
		const frame: Frame = {
			postMessage(message: unknown, targetOrigin: string) {
				sent.push({ frame, message, targetOrigin });
			},
		};
		return frame;
	}
	let currentFrame: Frame | null = makeFrame();
	let theme: ModUiTheme = {
		mode: 'light',
		preference: 'system',
		tokens: { '--color-signal': '#FF5A1F', '--l0': '#F3F2EE' },
	};
	let themeListener: (() => void) | null = null;
	let themeUnsubscribed = 0;
	let themeReads = 0;
	let uiCloseCalls = 0;
	let uiReloadCalls = 0;
	let closeSentAtCall = -1;
	let reloadSentAtCall = -1;

	async function invoke(name: string, args: unknown[]): Promise<any> {
		calls.push({ name, args });
		const outcome = outcomes.get(name);
		if (outcome instanceof Error) throw outcome;
		return typeof outcome === 'function' ? (outcome as (...values: unknown[]) => unknown)(...args) : outcome;
	}

	const deps: ModUiBridgeDeps = {
		records: {
			load: (modId, screenId) => invoke('records.load', [modId, screenId]),
			create: (modId, screenId, expectedRevision, values) =>
				invoke('records.create', [modId, screenId, expectedRevision, values]),
			edit: (modId, screenId, expectedRevision, recordId, values) =>
				invoke('records.edit', [modId, screenId, expectedRevision, recordId, values]),
			delete: (modId, screenId, expectedRevision, recordId) =>
				invoke('records.delete', [modId, screenId, expectedRevision, recordId]),
			select: (modId, screenId, expectedRevision, recordId) =>
				invoke('records.select', [modId, screenId, expectedRevision, recordId]),
		},
		companion: {
			view: (modId) => invoke('companion.view', [modId]),
			apply: (modId, input) => invoke('companion.apply', [modId, input]),
			clear: (modId) => invoke('companion.clear', [modId]),
		},
		catalogs: {
			voices: () => invoke('catalog.voices', []),
			avatars: () => invoke('catalog.avatars', []),
			animations: () => invoke('catalog.animations', []),
			poses: () => invoke('catalog.poses', []),
		},
		theme: {
			read: () => {
				themeReads++;
				return theme;
			},
			subscribe: (onChange) => {
				themeListener = onChange;
				return () => {
					themeUnsubscribed++;
					if (themeListener === onChange) themeListener = null;
				};
			},
		},
		ui: {
			close: () => {
				uiCloseCalls++;
				closeSentAtCall = sent.length;
				calls.push({ name: 'ui.close', args: [] });
			},
			reload: () => {
				uiReloadCalls++;
				reloadSentAtCall = sent.length;
				calls.push({ name: 'ui.reload', args: [] });
			},
		},
	};

	const target = {
		addEventListener(type: string, listener: (event: Event) => void) {
			if (type === 'message') listeners.add(listener);
		},
		removeEventListener(type: string, listener: (event: Event) => void) {
			if (type === 'message') listeners.delete(listener);
		},
	} as unknown as EventTarget;

	const bridge = createModUiBridge({
		modId: MOD_ID,
		getFrameWindow: () => currentFrame,
		deps,
		target,
	});

	function dispatch(data: unknown, options: { origin?: string | null; source?: unknown } = {}) {
		const event = {
			data,
			origin: options.origin === undefined ? 'null' : options.origin,
			source: 'source' in options ? options.source : currentFrame,
		};
		for (const listener of [...listeners]) listener(event as unknown as Event);
	}

	async function settle() {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}

	return {
		bridge,
		calls,
		sent,
		dispatch,
		settle,
		makeFrame,
		setFrame: (frame: Frame | null) => {
			currentFrame = frame;
		},
		getFrame: () => currentFrame,
		setOutcome: (name: string, outcome: unknown) => outcomes.set(name, outcome),
		setTheme: (next: ModUiTheme) => {
			theme = next;
		},
		triggerTheme: () => themeListener?.(),
		themeListener: () => themeListener,
		listenerCount: () => listeners.size,
		themeUnsubscribed: () => themeUnsubscribed,
		themeReads: () => themeReads,
		uiCloseCalls: () => uiCloseCalls,
		uiReloadCalls: () => uiReloadCalls,
		closeSentAtCall: () => closeSentAtCall,
		reloadSentAtCall: () => reloadSentAtCall,
	};
}

test('wrong source, wrong origin and wrong frame events are silently ignored', async () => {
	const h = createHarness();
	const foreignFrame = h.makeFrame();

	h.dispatch(envelope('theme.get'), { source: foreignFrame });
	h.dispatch(envelope('theme.get'), { origin: 'modora-mod://localhost' });
	h.dispatch(envelope('theme.get'), { origin: 'http://localhost' });
	h.dispatch(envelope('theme.get'), { origin: '' });
	h.dispatch(envelope('theme.get'), { origin: null });
	h.dispatch(envelope('theme.get'), { source: null });
	await h.settle();

	assert.equal(h.sent.length, 0);
	assert.equal(h.themeReads(), 0);
	assert.equal(h.calls.length, 0);

	h.setFrame(foreignFrame);
	h.dispatch(envelope('theme.get'), { source: h.makeFrame() });
	await h.settle();
	assert.equal(h.sent.length, 0);
	assert.equal(h.themeReads(), 0);

	h.dispatch(envelope('theme.get'));
	await h.settle();
	assert.equal(h.sent.length, 1);
	assert.equal(h.sent[0]?.frame, foreignFrame);
	assert.equal(h.themeReads(), 1);
});

test('malformed envelopes with a recoverable id answer E_ENVELOPE and unrecoverable ones are ignored', async () => {
	const h = createHarness();
	for (const data of [
		null,
		undefined,
		'text',
		42,
		[],
		{},
		{ id: 42 },
		{ id: '' },
		{ id: `${'i'.repeat(65)}` },
		{ protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id: null, method: 'theme.get' },
	]) {
		h.dispatch(data);
	}
	await h.settle();
	assert.equal(h.sent.length, 0);

	const malformed = [
		{ protocol: 'other', version: MOD_UI_VERSION, id: 'bad-protocol', method: 'theme.get' },
		{ protocol: MOD_UI_PROTOCOL, version: 2, id: 'bad-version', method: 'theme.get' },
		{ protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id: 'extra-key', method: 'theme.get', extra: true },
		{ protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id: 'bad-method-type', method: 7 },
		{ protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id: 'missing-method' },
		{ protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id: 'empty-method', method: '' },
	];
	for (const data of malformed) {
		h.dispatch(data);
	}
	await h.settle();
	assert.equal(h.sent.length, malformed.length);
	for (const [index, data] of malformed.entries()) {
		assert.deepEqual(h.sent[index], {
			frame: h.getFrame(),
			targetOrigin: '*',
			message: {
				protocol: MOD_UI_PROTOCOL,
				version: MOD_UI_VERSION,
				id: data.id,
				ok: false,
				error: { code: 'E_ENVELOPE', message: 'Malformed request envelope' },
			},
		});
	}
	assert.equal(h.themeReads(), 0);
	assert.equal(h.calls.length, 0);
});

test('unknown methods answer E_METHOD without reaching any dependency', async () => {
	const h = createHarness();
	for (const method of ['invoke', 'mod_host_get_snapshot', 'theme.set', '__proto__']) {
		h.dispatch(envelope(method, undefined, 'unknown-1'));
	}
	await h.settle();
	assert.equal(h.sent.length, 4);
	for (const entry of h.sent) {
		assert.equal(entry.targetOrigin, '*');
		assert.deepEqual(entry.message, {
			protocol: MOD_UI_PROTOCOL,
			version: MOD_UI_VERSION,
			id: 'unknown-1',
			ok: false,
			error: { code: 'E_METHOD', message: 'Unknown bridge method' },
		});
	}
	assert.equal(h.themeReads(), 0);
	assert.equal(h.calls.length, 0);
});

test('params are validated strictly and cannot override the scoped modId', async () => {
	const h = createHarness();
	const invalid: unknown[] = [
		envelope('records.create', { screenId: 'list', expectedRevision: 4, values: { name: 'x' }, id: OTHER_MOD }, 'id-1'),
		envelope('records.load', { id: OTHER_MOD }, 'id-2'),
		envelope('companion.apply', { screenId: 'list', expectedRevision: 4, recordId: 'r1', id: OTHER_MOD }, 'id-3'),
		envelope('companion.view', { id: OTHER_MOD }, 'id-4'),
		envelope('ui.close', { anything: true }, 'id-5'),
		envelope('records.load', { screenId: 5 }, 'id-6'),
		envelope('records.create', { screenId: 'list', expectedRevision: -1, values: {} }, 'id-7'),
		envelope('records.create', { screenId: 'list', expectedRevision: 1.5, values: {} }, 'id-8'),
		envelope('records.create', { screenId: 'list', expectedRevision: 4, values: [] }, 'id-9'),
		envelope('records.edit', { screenId: 'list', expectedRevision: 4, recordId: '', values: {} }, 'id-10'),
		envelope('records.delete', { screenId: 'list', expectedRevision: 4 }, 'id-11'),
		envelope('companion.apply', { screenId: 'list', expectedRevision: 4, recordId: 'r1', takeover: 'yes' }, 'id-12'),
		envelope('theme.get', { extra: true }, 'id-13'),
		envelope('catalog.voices', [], 'id-14'),
	];
	for (const data of invalid) h.dispatch(data);
	await h.settle();
	assert.equal(h.sent.length, invalid.length);
	for (const [index, data] of invalid.entries()) {
		const id = (data as { id: string }).id;
		assert.deepEqual(h.sent[index]?.message, {
			protocol: MOD_UI_PROTOCOL,
			version: MOD_UI_VERSION,
			id,
			ok: false,
			error: { code: 'E_PARAMS', message: 'Invalid method parameters' },
		});
	}
	assert.equal(h.themeReads(), 0);
	assert.equal(h.calls.length, 0);
	assert.equal(h.uiCloseCalls(), 0);
});

test('records.* map to mod_host_screen_* for the bridge modId and pass expectedRevision', async () => {
	const h = createHarness();
	h.setFrame(h.makeFrame());

	h.dispatch(envelope('records.load', undefined, 'load-default'));
	await h.settle();
	assert.deepEqual(h.calls.at(-1), { name: 'records.load', args: [MOD_ID, undefined] });
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'load-default',
		ok: true,
		result: screenView,
	});

	h.dispatch(envelope('records.load', { screenId: 'list' }, 'load-screen'));
	await h.settle();
	assert.deepEqual(h.calls.at(-1), { name: 'records.load', args: [MOD_ID, 'list'] });
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'load-screen',
		ok: true,
		result: screenView,
	});

	const writes: Array<[method: string, params: Record<string, unknown>, call: Call, result: unknown]> = [
		[
			'records.create',
			{ screenId: 'list', expectedRevision: 4, values: { name: 'New' } },
			{ name: 'records.create', args: [MOD_ID, 'list', 4, { name: 'New' }] },
			{ id: 'r2', revision: 5 },
		],
		[
			'records.edit',
			{ screenId: 'list', expectedRevision: 5, recordId: 'r1', values: { name: 'Edit' } },
			{ name: 'records.edit', args: [MOD_ID, 'list', 5, 'r1', { name: 'Edit' }] },
			{ id: 'r1', revision: 6 },
		],
		[
			'records.delete',
			{ screenId: 'list', expectedRevision: 6, recordId: 'r1' },
			{ name: 'records.delete', args: [MOD_ID, 'list', 6, 'r1'] },
			{ id: 'r1', revision: 7 },
		],
		[
			'records.select',
			{ screenId: 'list', expectedRevision: 7, recordId: 'r1' },
			{ name: 'records.select', args: [MOD_ID, 'list', 7, 'r1'] },
			{ id: 'r1', revision: 8 },
		],
	];
	for (const [method, params, expectedCall, result] of writes) {
		h.dispatch(envelope(method, params, `${method}-id`));
		await h.settle();
		assert.deepEqual(h.calls.at(-1), expectedCall, method);
		assert.deepEqual(h.sent.at(-1)?.message, {
			protocol: MOD_UI_PROTOCOL,
			version: MOD_UI_VERSION,
			id: `${method}-id`,
			ok: true,
			result,
		});
		assert.equal(h.sent.at(-1)?.targetOrigin, '*');
	}
	assert.ok(h.calls.every((entry) => entry.name.startsWith('records.')));
});

test('companion.view, companion.apply and companion.clear are scoped to the bridge modId', async () => {
	const h = createHarness();

	h.dispatch(envelope('companion.view', {}, 'view-1'));
	await h.settle();
	assert.deepEqual(h.calls.at(-1), { name: 'companion.view', args: [MOD_ID] });
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'view-1',
		ok: true,
		result: companionView,
	});

	h.dispatch(
		envelope('companion.apply', { screenId: 'list', expectedRevision: 4, recordId: 'r1' }, 'apply-1'),
	);
	await h.settle();
	assert.deepEqual(h.calls.at(-1), {
		name: 'companion.apply',
		args: [
			MOD_ID,
			{
				screenId: 'list',
				expectedRevision: 4,
				recordId: 'r1',
				takeover: false,
				expectedOwner: null,
				expectedAppliedRevision: null,
			},
		],
	});
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'apply-1',
		ok: true,
		result: null,
	});

	h.dispatch(envelope('companion.clear', undefined, 'clear-1'));
	await h.settle();
	assert.deepEqual(h.calls.at(-1), { name: 'companion.clear', args: [MOD_ID] });
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'clear-1',
		ok: true,
		result: null,
	});
});

test('companion.apply rejects takeover from an iframe before calling the wrapper', async () => {
	const h = createHarness();
	h.dispatch(
		envelope(
			'companion.apply',
			{
				screenId: 'list',
				expectedRevision: 5,
				recordId: 'r1',
				takeover: true,
				expectedOwner: OTHER_MOD,
				expectedAppliedRevision: 9,
			},
			'apply-takeover',
		),
	);
	await h.settle();
	assert.equal(h.calls.length, 0);
	assert.deepEqual(h.sent, [
		{
			frame: h.getFrame(),
			targetOrigin: '*',
			message: {
				protocol: MOD_UI_PROTOCOL,
				version: MOD_UI_VERSION,
				id: 'apply-takeover',
				ok: false,
				error: {
					code: 'E_TAKEOVER',
					message: 'Companion takeover is only available from Mod Host settings',
				},
			},
		},
	]);
});

test('companion.view redacts foreign roles and companion.clear refuses another owner', async () => {
	const h = createHarness();
	const foreign = {
		revision: 11,
		roles: { name: 'Other mod data', personality: 'secret record value', voice: 'v1' },
		warnings: ['E_SNAPSHOT_STALE'],
		owner: OTHER_MOD,
		provenance: 'curated',
		status: { applied: true, pending: 'apply' },
		extra: 'should not leak',
	};
	h.setOutcome('companion.view', { status: 'ok', value: foreign });
	h.dispatch(envelope('companion.view', undefined, 'view-foreign'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'view-foreign',
		ok: true,
		result: {
			revision: 11,
			roles: null,
			warnings: ['E_SNAPSHOT_STALE'],
			owner: OTHER_MOD,
			provenance: 'curated',
			status: { applied: true, pending: 'apply' },
		},
	});
	assert.ok(!JSON.stringify(h.sent).includes('secret record value'));
	assert.ok(!JSON.stringify(h.sent).includes('should not leak'));

	h.dispatch(envelope('companion.clear', undefined, 'clear-foreign'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'clear-foreign',
		ok: false,
		error: { code: 'E_OWNER', message: 'Companion projection is owned by another mod' },
	});
	assert.equal(h.calls.filter((call) => call.name === 'companion.clear').length, 0);
	assert.equal(h.calls.filter((call) => call.name === 'companion.view').length, 2);

	h.setOutcome('companion.view', {
		status: 'ok',
		value: {
			revision: 1,
			roles: null,
			warnings: [],
			owner: null,
			provenance: null,
			status: { applied: false, pending: null },
		},
	});
	h.dispatch(envelope('companion.clear', undefined, 'clear-no-projection'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'clear-no-projection',
		ok: true,
		result: null,
	});
	assert.equal(h.calls.filter((call) => call.name === 'companion.clear').length, 1);

	h.setOutcome('companion.view', { status: 'error', code: 'E_STORAGE' });
	h.dispatch(envelope('companion.clear', undefined, 'clear-view-error'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'clear-view-error',
		ok: false,
		error: { code: 'E_STORAGE', message: 'Mod Host rejected the request' },
	});
	assert.equal(h.calls.filter((call) => call.name === 'companion.clear').length, 1);
});

test('a pending records.load does not reply after the iframe window is replaced', async () => {
	const h = createHarness();
	const oldFrame = h.getFrame();
	assert.ok(oldFrame);
	let resolveLoad: ((value: unknown) => void) | undefined;
	h.setOutcome(
		'records.load',
		new Promise((resolve) => {
			resolveLoad = resolve;
		}),
	);
	h.dispatch(envelope('records.load', undefined, 'pending-load'));
	const nextFrame = h.makeFrame();
	h.setFrame(nextFrame);
	h.dispatch(envelope('theme.get', undefined, 'theme-old-source'), { source: oldFrame });
	resolveLoad?.({ status: 'ok', value: screenView });
	await h.settle();
	assert.equal(h.sent.length, 0);
	assert.equal(h.themeReads(), 0);
	const serialized = JSON.stringify(h.sent);
	assert.ok(!serialized.includes('pending-load'));
	assert.ok(!serialized.includes('theme-old-source'));
	assert.ok(!serialized.includes('One'));
});

test('theme.get returns sanitized resolved tokens and theme.changed pushes with allowed tokens only', async () => {
	const h = createHarness();
	const initial: ModUiTheme = {
		mode: 'dark',
		preference: 'system',
		tokens: {
			'--color-signal': '#FF5A1F',
			'--l0': '#1A1A18',
			'--not-a-host-token': 'secret',
		},
	};
	h.setTheme(initial);
	h.dispatch(envelope('theme.get', undefined, 'theme-1'));
	await h.settle();
	assert.equal(h.themeReads(), 1);
	assert.equal(h.sent.length, 1);
	assert.deepEqual(h.sent[0]?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'theme-1',
		ok: true,
		result: {
			mode: 'dark',
			preference: 'system',
			tokens: { '--color-signal': '#FF5A1F', '--l0': '#1A1A18' },
		},
	});
	assert.ok(MOD_UI_THEME_TOKENS.includes('--color-signal'));
	assert.ok(MOD_UI_THEME_TOKENS.includes('--l0'));
	assert.equal((h.sent[0]?.message as { result: ModUiTheme }).result.tokens['--not-a-host-token'], undefined);

	assert.ok(h.themeListener());
	const nextFrame = h.makeFrame();
	h.sent.length = 0;
	h.setFrame(nextFrame);
	const next: ModUiTheme = {
		mode: 'light',
		preference: 'light',
		tokens: { '--color-signal': '#C03A07', '--l0': '#F3F2EE', '--hidden': 'nope' },
	};
	h.setTheme(next);
	h.triggerTheme();
	await h.settle();
	assert.deepEqual(h.sent, [
		{
			frame: nextFrame,
			targetOrigin: '*',
			message: {
				protocol: MOD_UI_PROTOCOL,
				version: MOD_UI_VERSION,
				event: 'theme.changed',
				data: {
					mode: 'light',
					preference: 'light',
					tokens: { '--color-signal': '#C03A07', '--l0': '#F3F2EE' },
				},
			},
		},
	]);

	h.sent.length = 0;
	h.setFrame(null);
	h.triggerTheme();
	await h.settle();
	assert.equal(h.sent.length, 0);
});

test('dispose removes listeners and theme subscription, and stops late async responses', async () => {
	const h = createHarness();
	assert.equal(h.listenerCount(), 1);
	let resolveLoad: ((value: unknown) => void) | undefined;
	h.setOutcome(
		'records.load',
		new Promise((resolve) => {
			resolveLoad = resolve;
		}),
	);
	h.dispatch(envelope('records.load', undefined, 'pending-1'));
	const capturedListener = h.themeListener();
	assert.ok(capturedListener);
	h.bridge.dispose();
	h.bridge.dispose();
	assert.equal(h.listenerCount(), 0);
	assert.equal(h.themeUnsubscribed(), 1);
	assert.equal(h.themeListener(), null);
	resolveLoad?.({ status: 'ok', value: screenView });
	await h.settle();
	assert.equal(h.sent.length, 0);
	h.dispatch(envelope('theme.get', undefined, 'after-dispose'));
	capturedListener();
	await h.settle();
	assert.equal(h.sent.length, 0);
	assert.equal(h.themeReads(), 0);
});

test('all four catalogs strip URLs, paths, blobs and extra fields from every entry', async () => {
	const h = createHarness();
	const sources: Record<string, unknown[]> = {
		'catalog.voices': [
			{ id: 'v1', label: 'Voice One', category: 'static', available: true, url: 'blob:voice', path: '/v1' },
			{ id: 'v2', label: 'Voice Two', blob: 'secret-blob', extra: true },
		],
		'catalog.avatars': [
			{ id: 'a1', label: 'Avatar One', available: true, url: 'blob:avatar', previewUrl: '/preview.png' },
			{ id: 'a2', label: 'Avatar Two', path: '/models/a.vrm' },
		],
		'catalog.animations': [
			{ id: 'an1', label: 'Idle', category: 'idle', available: true, url: '/animations/idle_1.vrma' },
			{ id: 'an2', label: 'Greet', category: 'gesture', available: true, blob: 'hidden', description: 'x' },
		],
		'catalog.poses': [
			{ id: 'p1', label: 'Wave', available: true, file: '/poses/wave.vrma', hold: 0.5, thumbnail: '/poses/wave.png' },
			{ id: 'p2', label: 'Rest', path: '/poses/rest.vrma' },
		],
	};
	const expected: Record<string, ModUiCatalogEntry[]> = {
		'catalog.voices': [
			{ id: 'v1', label: 'Voice One', category: 'static', available: true },
			{ id: 'v2', label: 'Voice Two' },
		],
		'catalog.avatars': [
			{ id: 'a1', label: 'Avatar One', available: true },
			{ id: 'a2', label: 'Avatar Two' },
		],
		'catalog.animations': [
			{ id: 'an1', label: 'Idle', category: 'idle', available: true },
			{ id: 'an2', label: 'Greet', category: 'gesture', available: true },
		],
		'catalog.poses': [
			{ id: 'p1', label: 'Wave', available: true },
			{ id: 'p2', label: 'Rest' },
		],
	};
	const allowedKeys = new Set(['id', 'label', 'category', 'available']);
	for (const [method, entries] of Object.entries(sources)) {
		h.setOutcome(method, entries);
		h.dispatch(envelope(method, undefined, `${method}-id`));
		await h.settle();
		assert.deepEqual(h.calls.at(-1), { name: method, args: [] }, method);
		const message = h.sent.at(-1)?.message as {
			ok: boolean;
			id: string;
			result: ModUiCatalogEntry[];
		};
		assert.equal(message.ok, true, method);
		assert.equal(message.id, `${method}-id`);
		assert.deepEqual(message.result, expected[method], method);
		for (const entry of message.result) {
			for (const key of Object.keys(entry)) assert.ok(allowedKeys.has(key), `${method}:${key}`);
			assert.equal('url' in entry, false, method);
			assert.equal('path' in entry, false, method);
			assert.equal('blob' in entry, false, method);
		}
		const serialized = JSON.stringify(message.result);
		for (const forbidden of ['blob:', '/models/', '/animations/', '/poses/', 'secret-blob', 'hidden']) {
			assert.ok(!serialized.includes(forbidden), `${method} leaked ${forbidden}`);
		}
	}
});

test('ui.close and ui.reload reply null before running their callbacks', async () => {
	const h = createHarness();

	h.dispatch(envelope('ui.close', undefined, 'close-1'));
	await h.settle();
	assert.equal(h.uiCloseCalls(), 1);
	assert.equal(h.closeSentAtCall(), 1);
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'close-1',
		ok: true,
		result: null,
	});
	assert.equal(h.sent.at(-1)?.targetOrigin, '*');

	h.dispatch(envelope('ui.reload', {}, 'reload-1'));
	await h.settle();
	assert.equal(h.uiReloadCalls(), 1);
	assert.equal(h.reloadSentAtCall(), 2);
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'reload-1',
		ok: true,
		result: null,
	});

	h.dispatch(envelope('ui.close', { force: true }, 'close-invalid'));
	await h.settle();
	assert.equal(h.uiCloseCalls(), 1);
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'close-invalid',
		ok: false,
		error: { code: 'E_PARAMS', message: 'Invalid method parameters' },
	});
});

test('mod-host errors and throws are mapped without leaking internal details', async () => {
	const h = createHarness();
	h.setOutcome('companion.apply', { status: 'error', code: 'E_REVISION' });
	h.dispatch(
		envelope('companion.apply', { screenId: 'list', expectedRevision: 4, recordId: 'r1' }, 'err-1'),
	);
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'err-1',
		ok: false,
		error: { code: 'E_REVISION', message: 'Mod Host rejected the request' },
	});

	h.setOutcome('companion.clear', { status: 'unavailable' });
	h.dispatch(envelope('companion.clear', undefined, 'err-2'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'err-2',
		ok: false,
		error: { code: 'E_UNAVAILABLE', message: 'Mod Host is unavailable' },
	});

	h.setOutcome('records.load', new Error('secret /home/private/path'));
	h.dispatch(envelope('records.load', undefined, 'err-3'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'err-3',
		ok: false,
		error: { code: 'E_INTERNAL', message: 'Bridge request failed' },
	});
	assert.ok(!JSON.stringify(h.sent.at(-1)?.message).includes('secret'));
	assert.ok(!JSON.stringify(h.sent.at(-1)?.message).includes('/home/private/path'));

	h.setOutcome('records.load', { status: 'unexpected', value: screenView });
	h.dispatch(envelope('records.load', undefined, 'err-4'));
	await h.settle();
	assert.deepEqual(h.sent.at(-1)?.message, {
		protocol: MOD_UI_PROTOCOL,
		version: MOD_UI_VERSION,
		id: 'err-4',
		ok: false,
		error: { code: 'E_INTERNAL', message: 'Bridge request failed' },
	});
});
