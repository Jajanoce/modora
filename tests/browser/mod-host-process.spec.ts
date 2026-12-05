import { expect, test, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type ProcessView = { state: string; mic: string; generation: number; sequence: number; failures: number; lastError: string | null };
type ProcessStub = {
	requests: [string, Record<string, unknown> | undefined][];
	failNext?: string;
	set: (id: string, patch: Partial<ProcessView>) => void;
	emit: (id: string, process: ProcessView) => void;
};

async function stubProcessHost(page: Page, options: { active?: boolean; state?: string; failures?: number; lastError?: string | null } = {}) {
	await page.addInitScript((options) => {
		const callbacks = new Map<number, (event: unknown) => void>();
		let nextCallback = 0;
		let handler: number | undefined;
		const views: Record<string, ProcessView> = {
			'local.worker': { state: options.state ?? 'stopped', mic: 'stopped', generation: 1, sequence: 3, failures: options.failures ?? 0, lastError: options.lastError ?? null },
		};
		const stub: ProcessStub = {
			requests: [],
			set(id, patch) { views[id] = { ...views[id], ...patch, sequence: views[id].sequence + 1 }; },
			emit(id, process) {
				if (handler !== undefined) callbacks.get(handler)?.({ event: 'mod-host-process', id: 1, payload: { id, process } });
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
						if (args?.event === 'mod-host-process') handler = Number(args.handler);
						return 1;
					}
					if (!command.startsWith('mod_host_')) return undefined;
					stub.requests.push([command, args]);
					if (stub.failNext) { const code = stub.failNext; stub.failNext = undefined; throw code; }
					if (command === 'mod_host_list') {
						return { revision: 4, mods: [mod('local.worker', 'process', options.active ?? true), mod('local.plain', 'contribution', true)] };
					}
					if (command === 'mod_host_process_status') return { processes: Object.entries(views).map(([id, view]) => ({ id, ...structuredClone(view) })) };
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

test('a crash event shows the failure streak and the closed last error', async ({ page }) => {
	const worker = await openMods(page);
	await emit(page, view(10, { state: 'crashed', mic: 'stopped', failures: 2, lastError: 'E_PONG' }));
	await expect(worker.getByText('Crashed', { exact: true })).toBeVisible();
	await expect(worker.getByText('Consecutive failures: 2', { exact: true })).toBeVisible();
	await expect(worker.getByText('Last error: E_PONG', { exact: true })).toBeVisible();
});

test('a stale event never overwrites a newer view', async ({ page }) => {
	const worker = await openMods(page);
	await emit(page, view(10, {}));
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await emit(page, view(9, { state: 'crashed', mic: 'stopped', failures: 1, lastError: 'E_PONG' }));
	await emit(page, view(10, { state: 'stopping', mic: 'stopped' }));
	await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await expect(worker.getByText('Crashed', { exact: true })).toHaveCount(0);
	await emit(page, view(11, { state: 'stopping', mic: 'stopped' }));
	await expect(worker.getByText('Stopping', { exact: true })).toBeVisible();
});

test('a disabled process explains itself and a refused start shows the mapped error', async ({ page }) => {
	const worker = await openMods(page, { state: 'disabled', failures: 5, lastError: 'E_PONG' });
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
