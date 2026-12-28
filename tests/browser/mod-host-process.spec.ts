import { expect, test, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

import type { ProcessState, ProcessStatusEntry, ProcessView } from '../../src/lib/services/mod-host/types';

async function uninstallMod(page: Page, worker: Locator) {
	await worker.getByRole('button', { name: 'Uninstall', exact: true }).click();
	await page.getByRole('dialog', { name: 'Uninstall mod?' }).getByRole('button', { name: 'Uninstall', exact: true }).click();
}

type ProcessStub = {
	requests: [string, Record<string, unknown> | undefined][];
	failNext?: string;
	hangNext?: boolean;
	deferNext: boolean;
	removed: boolean;
	held: boolean;
	holdNextStatus: boolean;
	set: (id: string, patch: Partial<ProcessView>) => void;
	emit: (id: string, process: ProcessView) => void;
	releaseStatus: () => void;
	deferredCount: () => number;
	settle: (index: number, outcome: { error?: string; view?: ProcessView }) => void;
	reinstall: (patch?: Partial<ProcessView>) => void;
};

type StubOptions = {
	active?: boolean;
	state?: ProcessState;
	failures?: number;
	lastError?: string | null;
	driftAfterList?: boolean;
	failListen?: boolean;
	statusFailures?: number;
};

async function stubProcessHost(page: Page, options: StubOptions = {}) {
	await page.addInitScript((options) => {
		const callbacks = new Map<number, (event: unknown) => void>();
		let nextCallback = 0;
		let handler: number | undefined;
		const views: Record<string, ProcessView> = {
			'local.worker': { state: options.state ?? 'stopped', mic: 'stopped', generation: 1, sequence: 3, failures: options.failures ?? 0, lastError: options.lastError ?? null },
		};
		const deferred: { resolve: (value: unknown) => void; reject: (reason: unknown) => void }[] = [];
		let statusFailures = options.statusFailures ?? 0;
		let releaseHeld: (() => void) | undefined;
		const stub: ProcessStub = {
			requests: [],
			deferNext: false,
			removed: false,
			held: false,
			holdNextStatus: false,
			set(id, patch) { views[id] = { ...views[id], ...patch, sequence: views[id].sequence + 1 }; },
			emit(id, process) {
				if (handler !== undefined) callbacks.get(handler)?.({ event: 'mod-host-process', id: 1, payload: { id, process } });
			},
			reinstall(patch = {}) {
				stub.removed = false;
				views['local.worker'] = { state: 'stopped', mic: 'stopped', generation: 1, sequence: 1, failures: 0, lastError: null, ...patch };
			},
			releaseStatus() { const release = releaseHeld; releaseHeld = undefined; release?.(); },
			deferredCount() { return deferred.length; },
			settle(index, outcome) {
				const request = deferred[index];
				if (!request) throw new Error(`No deferred request ${index}.`);
				if (outcome.error !== undefined) request.reject(outcome.error);
				else request.resolve(outcome.view);
			},
		};
		const mod = (id: string, kind: string, active: boolean) => ({
			id, kind, active, version: '1.0.0', capabilities: [], settings: {}, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
			...(kind === 'process' ? { process: structuredClone(views[id]) } : {}),
		});
		Object.assign(window, {
			processStub: stub, isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback: (fn: (event: unknown) => void) => { callbacks.set(++nextCallback, fn); return nextCallback; },
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command === 'plugin:event|listen') {
						if (options.failListen) throw 'E_INTERNAL';
						if (args?.event === 'mod-host-process') handler = Number(args.handler);
						return 1;
					}
					if (!command.startsWith('mod_host_')) return undefined;
					stub.requests.push([command, args]);
					if (stub.failNext) { const code = stub.failNext; stub.failNext = undefined; throw code; }
					if (command === 'mod_host_list') {
						const mods = [mod('local.worker', 'process', options.active ?? true), mod('local.plain', 'contribution', true)];
						const snapshot = { revision: 4, mods: stub.removed ? mods.slice(1) : mods };
						// The host moves on after the snapshot was read and before the listener exists.
						if (options.driftAfterList) setTimeout(() => stub.set('local.worker', { state: 'running', mic: 'idle', failures: 0, lastError: null }));
						return snapshot;
					}
					if (command === 'mod_host_uninstall') {
						stub.removed = true;
						return { revision: 5, mods: [mod('local.plain', 'contribution', true)] };
					}
					if (command === 'mod_host_process_status') {
						const payload = { processes: Object.entries(views).map(([id, view]): ProcessStatusEntry => ({ id, ...structuredClone(view) })) };
						if (statusFailures > 0) { statusFailures--; throw 'E_INTERNAL'; }
						if (stub.holdNextStatus) {
							stub.holdNextStatus = false;
							stub.held = true;
							return new Promise((resolve) => {
								releaseHeld = () => { stub.held = false; resolve(payload); };
							});
						}
						return payload;
					}
					if (stub.hangNext) { stub.hangNext = false; return new Promise(() => {}); }
					if (stub.deferNext && command.startsWith('mod_host_process_')) {
						stub.deferNext = false;
						return new Promise((resolve, reject) => deferred.push({ resolve, reject }));
					}
					const id = String(args?.id);
					const view = views[id];
					if (command === 'mod_host_process_start') {
						if (!(options.active ?? true)) throw 'E_NOT_ACTIVE';
						if (view.state === 'disabled') throw 'E_DISABLED';
						if (view.state !== 'running') stub.set(id, { state: 'running', mic: 'idle', generation: view.generation + 1, failures: 0, lastError: null });
					} else if (command === 'mod_host_process_stop') {
						stub.set(id, { state: 'stopped', mic: 'stopped' });
					} else if (command === 'mod_host_process_pause' || command === 'mod_host_process_resume') {
						if (view.state !== 'running') throw 'E_NOT_RUNNING';
						stub.set(id, { mic: command === 'mod_host_process_pause' ? 'paused' : 'idle' });
					}
					return structuredClone(views[id]);
				},
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
		});
	}, options);
}

const requests = (page: Page) => page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.requests);
const emit = (page: Page, process: ProcessView) => page.evaluate((process) => (window as unknown as { processStub: ProcessStub }).processStub.emit('local.worker', process), process);
const view = (sequence: number, patch: Partial<ProcessView>): ProcessView =>
	({ state: 'running', mic: 'idle', generation: 2, sequence, failures: 0, lastError: null, ...patch });

async function openMods(page: Page, options?: Parameters<typeof stubProcessHost>[1]) {
	await stubProcessHost(page, options);
	await openApp(page);
	await page.goto('/app/settings/developer');
	await waitForHydration(page);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'local.worker', exact: true })).toBeVisible();
	return page.getByRole('region', { name: 'local.worker', exact: true });
}

test('only a process mod gets controls, and a stopped process offers start alone', async ({ page }) => {
	const worker = await openMods(page);
	await expect(page.getByRole('region', { name: 'local.plain', exact: true }).getByText('Process', { exact: true })).toHaveCount(0);
	const runtime = worker.getByRole('region', { name: 'Process', exact: true });
	const processRow = runtime.locator('.z-runtime').filter({ hasText: 'R01' });
	const micRow = runtime.locator('.z-runtime').filter({ hasText: 'R02' });
	await expect(runtime.locator('.z-runtime')).toHaveCount(2);
	await expect(processRow.getByText('Stopped', { exact: true })).toBeVisible();
	await expect(processRow.getByText('Stopped', { exact: true })).toContainClass('z-runtime__status');
	await expect(processRow.getByRole('button', { name: 'Start process', exact: true })).toBeEnabled();
	await expect(micRow.getByText('Microphone: Off', { exact: true })).toBeVisible();
	await expect(micRow.getByText('Microphone: Off', { exact: true })).toContainClass('z-runtime__status');
	await expect(micRow.getByRole('button', { name: 'Pause microphone', exact: true })).toBeDisabled();
	await expect(runtime.locator('.z-rule--dashed')).toBeVisible();
	await expect(worker.getByText('Stopped', { exact: true })).toBeVisible();
	await expect(worker.getByRole('button', { name: 'Start process', exact: true })).toBeEnabled();
	await expect(worker.getByRole('button', { name: 'Stop process', exact: true })).toBeDisabled();
	await expect(worker.getByRole('button', { name: 'Pause microphone', exact: true })).toBeDisabled();
	await expect(worker.getByRole('button', { name: 'Resume microphone', exact: true })).toBeDisabled();
});

test('start, pause, resume and stop send revision-free commands and show the host view', async ({ page }) => {
	const worker = await openMods(page);
	await worker.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await expect(worker.getByText('Microphone: Idle', { exact: true })).toBeVisible();
	await worker.getByRole('button', { name: 'Pause microphone', exact: true }).click();
	await expect(worker.getByText('Paused', { exact: true })).toBeVisible();
	await expect(worker.getByRole('button', { name: 'Resume microphone', exact: true })).toBeEnabled();
	await worker.getByRole('button', { name: 'Resume microphone', exact: true }).click();
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await worker.getByRole('button', { name: 'Stop process', exact: true }).click();
	await expect(worker.getByText('Stopped', { exact: true })).toBeVisible();
	const commands = (await requests(page)).filter(([name]) => name.startsWith('mod_host_process_') && name !== 'mod_host_process_status');
	const id = 'local.worker';
	expect(commands).toEqual([
		['mod_host_process_start', { id }], ['mod_host_process_pause', { id }],
		['mod_host_process_resume', { id }], ['mod_host_process_stop', { id }],
	]);
});

test('a crash event shows the failure streak and the localized last error', async ({ page }) => {
	const worker = await openMods(page);
	await emit(page, view(10, { state: 'crashed', mic: 'stopped', failures: 2, lastError: 'E_TIMEOUT' }));
	await expect(worker.getByText('Crashed', { exact: true })).toBeVisible();
	await expect(worker.getByText('Consecutive failures: 2', { exact: true })).toBeVisible();
	await expect(worker.getByText('Last error: The process did not start in time. Start it again.', { exact: true })).toBeVisible();
	await expect(worker.getByText('E_TIMEOUT', { exact: false })).toHaveCount(0);
});

test('an unknown last error renders the generic message without echoing its content', async ({ page }) => {
	const worker = await openMods(page, { state: 'crashed', failures: 1, lastError: 'E_NOT_A_CODE:free text' });
	await expect(worker.getByText('Last error: The process reported an error this app does not recognize. Start it again.', { exact: true })).toBeVisible();
	await expect(worker.getByText('E_NOT_A_CODE', { exact: false })).toHaveCount(0);
	await expect(worker.getByText('free text', { exact: false })).toHaveCount(0);
});

test('an empty last error shows the generic message instead of hiding the failure', async ({ page }) => {
	const worker = await openMods(page, { state: 'crashed', failures: 1, lastError: '' });
	await expect(worker.getByText('Last error: The process reported an error this app does not recognize. Start it again.', { exact: true })).toBeVisible();
});

test('an actionable worker setup code explains how to recover', async ({ page }) => {
	const worker = await openMods(page, { state: 'disabled', failures: 0, lastError: 'E_WORKER_HANDSHAKE' });
	await expect(worker.getByText('Last error: The process could not complete its startup handshake. Check the mod installation and settings, then start it again.', { exact: true })).toBeVisible();
	await expect(worker.getByText('E_WORKER_HANDSHAKE', { exact: false })).toHaveCount(0);
});

test('a null last error shows no error line', async ({ page }) => {
	const worker = await openMods(page, { lastError: null });
	await expect(worker.getByText('Last error:', { exact: false })).toHaveCount(0);
});

test('a stale event never overwrites a newer view', async ({ page }) => {
	const worker = await openMods(page);
	await emit(page, view(10, {}));
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await emit(page, view(9, { state: 'crashed', mic: 'stopped', failures: 1, lastError: 'E_TIMEOUT' }));
	await emit(page, view(10, { state: 'stopping', mic: 'stopped' }));
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await expect(worker.getByText('Crashed', { exact: true })).toHaveCount(0);
	await emit(page, view(11, { state: 'stopping', mic: 'stopped' }));
	await expect(worker.getByText('Stopping', { exact: true })).toBeVisible();
});

test('a disabled process explains itself and a refused start shows the mapped error', async ({ page }) => {
	const worker = await openMods(page, { state: 'disabled', failures: 5, lastError: 'E_TIMEOUT' });
	await expect(worker.getByText('Disabled', { exact: true }).first()).toBeVisible();
	await expect(worker.getByText('The Mod Host disabled this process.', { exact: false })).toBeVisible();
	await worker.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect(worker.getByRole('alert')).toContainText('The process was disabled by the Mod Host');
});

test('an inactive process mod cannot start and says why', async ({ page }) => {
	const worker = await openMods(page, { active: false });
	await expect(worker.getByRole('button', { name: 'Start process', exact: true })).toBeDisabled();
	await expect(worker.getByText('Activate this mod to start its process.', { exact: true })).toBeVisible();
	expect((await requests(page)).map(([name]) => name)).not.toContain('mod_host_process_start');
});

test('a refused pause is re-read from the host instead of trusting the click', async ({ page }) => {
	const worker = await openMods(page);
	await worker.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.failNext = 'E_NOT_RUNNING'; });
	await worker.getByRole('button', { name: 'Pause microphone', exact: true }).click();
	await expect(worker.getByRole('alert')).toContainText('The process is not running');
	await expect.poll(async () => (await requests(page)).at(-1)?.[0]).toBe('mod_host_process_status');
});

test('the purge confirmation says that purge also deletes stored models', async ({ page }) => {
	await openMods(page);
	await expect(page.getByText('including any models stored there', { exact: false })).toBeVisible();
	await expect(page.getByText('Uninstall keeps', { exact: false })).toContainText('models');
});

test('a change between the snapshot and the subscription is recovered by a status read', async ({ page }) => {
	const worker = await openMods(page, { state: 'crashed', failures: 1, lastError: 'E_TIMEOUT', driftAfterList: true });
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await expect(worker.getByText('Crashed', { exact: true })).toHaveCount(0);
	expect((await requests(page)).map(([name]) => name)).toContain('mod_host_process_status');
});

test('window focus re-reads the process status through the same ordered merge', async ({ page }) => {
	const worker = await openMods(page);
	await expect(worker.getByText('Stopped', { exact: true })).toBeVisible();
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.set('local.worker', { state: 'running', mic: 'idle' }));
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
});

test('a reinstalled mod starts without the previous error or pending flag', async ({ page }) => {
	const worker = await openMods(page);
	const arm = (key: 'failNext' | 'hangNext', value: string | boolean) =>
		page.evaluate(([key, value]) => { Object.assign((window as unknown as { processStub: ProcessStub }).processStub, { [key as string]: value }); }, [key, value]);
	await worker.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await arm('failNext', 'E_NOT_RUNNING');
	await worker.getByRole('button', { name: 'Pause microphone', exact: true }).click();
	await expect(worker.getByRole('alert')).toContainText('The process is not running');
	await arm('hangNext', true);
	await worker.getByRole('button', { name: 'Pause microphone', exact: true }).click();
	await expect(worker.getByRole('button', { name: 'Stop process', exact: true })).toBeDisabled();
	await uninstallMod(page, worker);
	await expect(page.getByRole('region', { name: 'local.worker', exact: true })).toHaveCount(0);
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.removed = false; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const again = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(again.getByRole('button', { name: 'Stop process', exact: true })).toBeEnabled();
	await expect(again.getByRole('alert')).toHaveCount(0);
});

const stubState = (page: Page) => page.evaluate(() => {
	const stub = (window as unknown as { processStub: ProcessStub }).processStub;
	return {
		held: stub.held,
		deferred: stub.deferredCount(),
		statuses: stub.requests.filter(([name]) => name === 'mod_host_process_status').length,
	};
});

test('a stale status response and event for an uninstalled mod cannot overwrite the reinstall', async ({ page }) => {
	const worker = await openMods(page);
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.set('local.worker', { state: 'running', mic: 'idle' }));
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.holdNextStatus = true; });
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect.poll(async () => (await stubState(page)).held).toBe(true);
	await uninstallMod(page, worker);
	await expect(page.getByRole('region', { name: 'local.worker', exact: true })).toHaveCount(0);
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.releaseStatus());
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
	await emit(page, view(12, {}));
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.reinstall({ state: 'stopped' }));
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const again = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(again.getByText('Stopped', { exact: true })).toBeVisible();
	await expect(again.getByRole('button', { name: 'Start process', exact: true })).toBeEnabled();
	await expect(again.getByText('Running', { exact: true })).toHaveCount(0);
});

test('a late action from a previous installation cannot touch the reinstall', async ({ page }) => {
	const worker = await openMods(page);
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.deferNext = true; });
	await worker.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect.poll(async () => (await stubState(page)).deferred).toBe(1);
	await uninstallMod(page, worker);
	await expect(page.getByRole('region', { name: 'local.worker', exact: true })).toHaveCount(0);
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.reinstall({ state: 'stopped' }));
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const again = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(again.getByRole('button', { name: 'Start process', exact: true })).toBeEnabled();
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.deferNext = true; });
	await again.getByRole('button', { name: 'Start process', exact: true }).click();
	await expect.poll(async () => (await stubState(page)).deferred).toBe(2);
	const settle = (index: number, outcome: { error?: string; view?: ProcessView }) =>
		page.evaluate(({ index, outcome }) => {
			(window as unknown as { processStub: ProcessStub }).processStub.settle(index, outcome);
		}, { index, outcome });
	await settle(0, { error: 'E_NOT_RUNNING' });
	await expect(again.getByRole('alert')).toHaveCount(0);
	await expect(again.getByRole('button', { name: 'Start process', exact: true })).toBeDisabled();
	await settle(1, { view: { state: 'running', mic: 'idle', generation: 2, sequence: 2, failures: 0, lastError: null } });
	await expect(again.getByText('Running', { exact: true })).toBeVisible();
	await expect(again.getByRole('button', { name: 'Stop process', exact: true })).toBeEnabled();
});

test('a failed event subscription still reconciles the process status', async ({ page }) => {
	const worker = await openMods(page, { failListen: true, driftAfterList: true, state: 'crashed', failures: 1, lastError: 'E_TIMEOUT' });
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	expect((await stubState(page)).statuses).toBeGreaterThan(0);
});

test('a failed catch-up status read is retried', async ({ page }) => {
	const worker = await openMods(page, { driftAfterList: true, statusFailures: 1, state: 'crashed', failures: 1, lastError: 'E_TIMEOUT' });
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	expect((await stubState(page)).statuses).toBe(2);
});

test('a repeatedly failing catch-up status read stops after three attempts', async ({ page }) => {
	const worker = await openMods(page, { driftAfterList: true, statusFailures: 99, state: 'crashed', failures: 1, lastError: 'E_TIMEOUT' });
	await page.waitForTimeout(3000);
	expect((await stubState(page)).statuses).toBe(3);
	await worker.getByRole('button', { name: 'Stop process', exact: true }).click();
	await expect(worker.getByText('Stopped', { exact: true })).toBeVisible();
});

test('a status read started before uninstall cannot overwrite the reinstall', async ({ page }) => {
	const worker = await openMods(page);
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.set('local.worker', { state: 'running', mic: 'idle' }));
	await page.evaluate(() => { (window as unknown as { processStub: ProcessStub }).processStub.holdNextStatus = true; });
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect.poll(async () => (await stubState(page)).held).toBe(true);
	await uninstallMod(page, worker);
	await expect(page.getByRole('region', { name: 'local.worker', exact: true })).toHaveCount(0);
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.reinstall({ state: 'stopped' }));
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const again = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(again.getByText('Stopped', { exact: true })).toBeVisible();
	await page.evaluate(() => (window as unknown as { processStub: ProcessStub }).processStub.releaseStatus());
	await expect.poll(async () => (await stubState(page)).held).toBe(false);
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
	await expect(again.getByText('Stopped', { exact: true })).toBeVisible();
	await expect(again.getByText('Running', { exact: true })).toHaveCount(0);
	await expect(again.getByRole('button', { name: 'Start process', exact: true })).toBeEnabled();
});
