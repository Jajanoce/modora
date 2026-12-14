import { expect, test, type Page, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type ScreenRecord = { id: string; values: Record<string, unknown> };

type ScriptedResponse = {
	error?: string;
	hang?: boolean;
	problem?: string | null;
	records?: ScreenRecord[];
};

type ScreenStub = {
	requests: [string, Record<string, unknown> | undefined][];
	hangNext: boolean;
	release?: () => void;
	modId: string;
	active: boolean;
	error?: string;
	problem: string | null;
	records: ScreenRecord[];
	nextResponses: ScriptedResponse[];
};

type StubOptions = {
	active?: boolean;
	title?: string;
	titleField?: string;
	records?: ScreenRecord[];
	selection?: string | null;
	loadError?: string;
	problem?: string | null;
};

async function stubScreensHost(page: Page, options: StubOptions = {}) {
	await page.addInitScript((options) => {
		const titleField = options.titleField ?? 'name';
		const records = options.records ?? [
			{ id: 'r1', values: { [titleField]: 'Alpha' } },
			{ id: 'r2', values: { [titleField]: 'Beta' } },
		];
		const view = {
			screen: {
				id: 'list', title: options.title ?? 'Profiles', titleField, maxRecords: 10,
				fields: [{ type: 'string', id: titleField, label: 'Name', required: true, maxLength: 40, default: '' }],
				actions: ['create', 'edit', 'delete', 'select'],
			},
			selection: options.selection ?? null,
			revision: 3,
			draft: {},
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
			problem: options.problem ?? null,
			records,
			nextResponses: [],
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
						const scripted = stub.nextResponses.shift();
						const failure = scripted?.error ?? stub.error;
						if (failure) throw failure;
						const pending = structuredClone({
							...view,
							records: scripted?.records ?? stub.records,
							problem: scripted && 'problem' in scripted ? scripted.problem : stub.problem,
						});
						if (scripted?.hang ?? stub.hangNext) {
							stub.hangNext = false;
							return new Promise((resolve) => {
								stub.release = () => { stub.release = undefined; resolve(pending); };
							});
						}
						return pending;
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

const patchStub = (page: Page, patch: Partial<ScreenStub>) => page.evaluate((patch) => {
	Object.assign((window as unknown as { screenStub: ScreenStub }).screenStub, patch);
}, patch);

async function releasePending(page: Page) {
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.release === 'function');
	await page.evaluate(() => (window as unknown as { screenStub: ScreenStub }).screenStub.release?.());
}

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
	const marker = selected.locator('span');
	await expect(marker).toHaveClass('ui-badge');
	await expect(marker).toHaveText('Selected');
	await expect(selected).toHaveText('Beta Selected');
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
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toBeVisible();
});

test('the panel shows a busy loading state while the load is pending', async ({ page }) => {
	const card = await openMods(page);
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.hangNext = true; });
	await openPanel(card);
	const loading = card.getByRole('status');
	await expect(loading).toHaveText('Loading screen…');
	await expect(loading).toHaveAttribute('aria-busy', 'true');
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toHaveCount(0);
	await releasePending(page);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.getByRole('status')).toHaveCount(0);
});

test('contribution and process cards render no screen panel', async ({ page }) => {
	const card = await openMods(page);
	await expect(card.getByText('Screen', { exact: true })).toHaveCount(1);
	await expect(page.getByText('Activate this mod to open its screen.', { exact: true })).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'local.plain', exact: true }).getByText('Screen', { exact: true })).toHaveCount(0);
	const worker = page.getByRole('region', { name: 'local.worker', exact: true });
	await expect(worker.getByText('Screen', { exact: true })).toHaveCount(0);
	await expect(worker.getByRole('button', { name: 'Start process', exact: true })).toBeVisible();
});

test('an inactive screens mod shows the activation hint instead of the screen panel', async ({ page }) => {
	const card = await openMods(page, { active: false });
	await expect(card.getByText('Inactive', { exact: true })).toBeVisible();
	await expect(card.getByText('Activate this mod to open its screen.', { exact: true })).toBeVisible();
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

test('the reload button re-requests the screen and shows the new records', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await expect(card.getByRole('listitem')).toHaveText(['Alpha', 'Beta']);
	await patchStub(page, { records: [{ id: 'r9', values: { name: 'Gamma' } }], hangNext: true });
	const reload = card.getByRole('button', { name: 'Reload screen', exact: true });
	await reload.click();
	await expect(card.getByRole('status')).toHaveText('Loading screen…');
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toHaveCount(0);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toHaveText(['Gamma']);
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toBeVisible();
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});

test('a slow earlier response cannot overwrite a newer reload response', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await expect(card.getByRole('listitem')).toHaveText(['Alpha', 'Beta']);
	await patchStub(page, {
		nextResponses: [
			{ hang: true, records: [{ id: 'r1', values: { name: 'Slow' } }] },
			{ records: [{ id: 'r2', values: { name: 'New' } }] },
		],
	});
	const reload = card.getByRole('button', { name: 'Reload screen', exact: true });
	await reload.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
	await expect(card.getByRole('listitem')).toHaveText(['New']);
	expect(await screenRequests(page)).toHaveLength(3);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toHaveText(['New']);
	expect(await screenRequests(page)).toHaveLength(3);
});

test('a problem view shows the problem text and mapped code message without records', async ({ page }) => {
	const card = await openMods(page, { selection: 'r2', problem: 'E_RECORD_SCHEMA' });
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.getByText('The stored screen data could not be used.', { exact: true })).toBeVisible();
	await expect(card.getByText('The stored screen data was written by a different version and cannot be read.', { exact: true })).toBeVisible();
	await expect(card.getByRole('listitem')).toHaveCount(0);
	await expect(card.getByText('Selected', { exact: true })).toHaveCount(0);
	await expect(card.locator('[aria-current="true"]')).toHaveCount(0);
	await patchStub(page, { problem: null, records: [{ id: 'r3', values: { name: 'Recovered' } }] });
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toHaveText(['Recovered']);
	await expect(card.getByText('The stored screen data could not be used.', { exact: true })).toHaveCount(0);
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});

test('an unknown problem code falls back to the unknown message', async ({ page }) => {
	const card = await openMods(page, { problem: 'E_NOT_A_RECORD_CODE' });
	await openPanel(card);
	await expect(card.getByText('The stored screen data could not be used.', { exact: true })).toBeVisible();
	await expect(card.getByText('The Mod Host could not complete the action.', { exact: true })).toBeVisible();
	await expect(card.getByRole('listitem')).toHaveCount(0);
});

for (const [code, message] of [
	['E_SAFE_MODE', 'The Mod Host is in safe mode. Refresh the list to confirm the current state.'],
	['E_NOT_FOUND', 'The mod was not found.'],
	['E_DIGEST', 'The package bytes changed. Inspect the file again before approving it.'],
]) {
	test(`a ${code} load error shows its mapped message and no records`, async ({ page }) => {
		const card = await openMods(page, { loadError: code });
		await openPanel(card);
		await expect(card.getByRole('alert')).toHaveText(message);
		await expect(card.getByRole('listitem')).toHaveCount(0);
		await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toHaveCount(0);
		await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toBeVisible();
	});
}

test('a failed reload shows the error only and a later reload recovers', async ({ page }) => {
	const card = await openMods(page, { selection: 'r2' });
	await openPanel(card);
	await expect(card.getByRole('listitem')).toHaveCount(2);
	await patchStub(page, { error: 'E_STORAGE' });
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('alert')).toHaveText('The Mod Host could not access its storage.');
	await expect(card.getByRole('listitem')).toHaveCount(0);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toHaveCount(0);
	await expect(card.getByText('Selected', { exact: true })).toHaveCount(0);
	await patchStub(page, { error: '', records: [{ id: 'r4', values: { name: 'Back' } }] });
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toHaveText(['Back']);
	await expect(card.getByRole('alert')).toHaveCount(0);
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});
