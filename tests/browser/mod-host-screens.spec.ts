import { expect, test, type Page, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type ScreenStub = {
	requests: [string, Record<string, unknown> | undefined][];
	hangNext: boolean;
	release?: () => void;
	modId: string;
	active: boolean;
	error?: string;
};

type StubOptions = {
	active?: boolean;
	title?: string;
	titleField?: string;
	records?: { id: string; values: Record<string, unknown> }[];
	selection?: string | null;
	loadError?: string;
};

async function stubScreensHost(page: Page, options: StubOptions = {}) {
	await page.addInitScript((options) => {
		const titleField = options.titleField ?? 'name';
		const view = {
			screen: {
				id: 'list', title: options.title ?? 'Profiles', titleField, maxRecords: 10,
				fields: [{ type: 'string', id: titleField, label: 'Name', required: true, maxLength: 40, default: '' }],
				actions: ['create', 'edit', 'delete', 'select'],
			},
			records: options.records ?? [
				{ id: 'r1', values: { [titleField]: 'Alpha' } },
				{ id: 'r2', values: { [titleField]: 'Beta' } },
			],
			selection: options.selection ?? null,
			revision: 3,
			draft: {},
			problem: null,
		};
		const mod = (id: string, kind: string, active: boolean) => ({
			id, kind, active, version: '1.0.0', capabilities: kind === 'screens' ? ['ui.screens'] : [],
			settings: {}, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
			...(kind === 'process' ? {
				process: { state: 'stopped', mic: 'stopped', generation: 1, sequence: 1, failures: 0, lastError: null },
			} : {}),
		});
		const stub: ScreenStub = {
			requests: [],
			hangNext: false,
			modId: 'local.screens',
			active: options.active ?? true,
			error: options.loadError,
		};
		Object.assign(window, {
			screenStub: stub, isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command.startsWith('mod_host_')) stub.requests.push([command, args]);
					if (command === 'mod_host_list') {
						return {
							revision: 4,
							mods: [
								mod(stub.modId, 'screens', stub.active),
								mod('local.plain', 'contribution', true),
								mod('local.worker', 'process', true),
							],
						};
					}
					if (command === 'mod_host_screen_load') {
						if (stub.error) throw stub.error;
						if (stub.hangNext) {
							stub.hangNext = false;
							return new Promise((resolve) => {
								const pending = structuredClone(view);
								stub.release = () => resolve(pending);
							});
						}
						return structuredClone(view);
					}
					if (command === 'mod_host_process_status') return { processes: [] };
					return undefined;
				},
			},
		});
	}, options);
}

const screenRequests = (page: Page) => page.evaluate(() =>
	(window as unknown as { screenStub: ScreenStub }).screenStub.requests.filter(([name]) => name === 'mod_host_screen_load'));

async function openMods(page: Page, options?: StubOptions) {
	await stubScreensHost(page, options);
	await openApp(page);
	await page.goto('/app/settings/developer');
	await waitForHydration(page);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'local.screens', exact: true })).toBeVisible();
	return page.getByRole('region', { name: 'local.screens', exact: true });
}

async function openPanel(card: Locator) {
	const summary = card.getByText('Screen', { exact: true });
	await expect(summary).toBeVisible();
	await summary.click();
	return summary;
}

test('a screens mod lazily loads its declared screen and marks the selected record', async ({ page }) => {
	const card = await openMods(page, { selection: 'r2' });
	expect(await screenRequests(page)).toEqual([]);
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	const rows = card.getByRole('listitem');
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toHaveText('Alpha');
	await expect(rows.nth(1)).toContainText('Beta');
	const selected = rows.filter({ hasText: 'Beta' });
	await expect(selected).toHaveAttribute('aria-current', 'true');
	await expect(selected).toContainText('Selected');
	await expect(rows.filter({ hasText: 'Alpha' })).not.toHaveAttribute('aria-current', 'true');
	expect(await screenRequests(page)).toEqual([['mod_host_screen_load', { id: 'local.screens' }]]);
});

test('a record without a non-empty string title falls back to its id', async ({ page }) => {
	const card = await openMods(page, {
		records: [
			{ id: 'r1', values: { name: '' } },
			{ id: 'r2', values: { name: 7 } },
			{ id: 'r3', values: {} },
		],
	});
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	const rows = card.getByRole('listitem');
	await expect(rows).toHaveCount(3);
	await expect(rows.nth(0)).toHaveText('r1');
	await expect(rows.nth(1)).toHaveText('r2');
	await expect(rows.nth(2)).toHaveText('r3');
});

test('an empty screen shows its empty state instead of a list', async ({ page }) => {
	const card = await openMods(page, { records: [] });
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.getByText('No records yet.', { exact: true })).toBeVisible();
	await expect(card.getByRole('listitem')).toHaveCount(0);
});

test('the panel shows a busy loading state while the load is pending', async ({ page }) => {
	const card = await openMods(page);
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.hangNext = true; });
	await openPanel(card);
	const loading = card.getByRole('status');
	await expect(loading).toHaveText('Loading screen…');
	await expect(loading).toHaveAttribute('aria-busy', 'true');
	await page.evaluate(() => (window as unknown as { screenStub: ScreenStub }).screenStub.release?.());
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.getByRole('status')).toHaveCount(0);
});

test('contribution and process cards render no screen panel', async ({ page }) => {
	const card = await openMods(page);
	await expect(card.getByText('Screen', { exact: true })).toHaveCount(1);
	await expect(page.getByRole('region', { name: 'local.plain', exact: true }).getByText('Screen', { exact: true })).toHaveCount(0);
	const worker = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(worker.getByText('Screen', { exact: true })).toHaveCount(0);
	await expect(worker.getByRole('button', { name: 'Start process', exact: true })).toBeVisible();
});

test('an inactive screens mod renders no screen panel', async ({ page }) => {
	const card = await openMods(page, { active: false });
	await expect(card.getByText('Inactive', { exact: true })).toBeVisible();
	await expect(card.getByText('Screen', { exact: true })).toHaveCount(0);
	expect(await screenRequests(page)).toEqual([]);
});

test('a failed load shows the existing mapped error fallback without a list', async ({ page }) => {
	const card = await openMods(page, { loadError: 'E_DATA_INCOMPATIBLE' });
	await openPanel(card);
	await expect(card.getByRole('alert')).toHaveText('The stored screen data is incompatible with this screen. It was left unchanged.');
	await expect(card.getByRole('listitem')).toHaveCount(0);
});

test('a second open reuses the loaded view without calling the host again', async ({ page }) => {
	const card = await openMods(page);
	const summary = await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	expect(await screenRequests(page)).toEqual([['mod_host_screen_load', { id: 'local.screens' }]]);
	await summary.click();
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeHidden();
	await summary.click();
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	expect(await screenRequests(page)).toHaveLength(1);
});

test('a new mod id gets its own panel and loads its own screen', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.modId = 'local.other-screens'; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const next = page.getByRole('region', { name: 'local.other-screens', exact: true });
	await expect(next.getByRole('heading', { name: 'local.other-screens', exact: true })).toBeVisible();
	await openPanel(next);
	await expect(next.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.other-screens' }],
	]);
});
