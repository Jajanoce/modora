import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, waitForHydration } from './helpers';

type ScreenRecord = { id: string; values: Record<string, unknown> };

type FieldStub =
	| { type: 'boolean'; id: string; label: string; required: boolean; default: boolean }
	| { type: 'integer'; id: string; label: string; required: boolean; min: number; max: number; default: number }
	| { type: 'string' | 'text'; id: string; label: string; required: boolean; maxLength: number; default: string }
	| { type: 'enum'; id: string; label: string; required: boolean; values: string[]; default: string }
	| { type: 'id-set'; id: string; label: string; required: boolean; maxItems: number; maxItemLength: number; default: string[] };

type ScreenActionStub = 'create' | 'edit' | 'delete' | 'select';

type ProfileFixture = {
	capabilities: string[];
	companion: Record<string, string>;
	screen: { id: string; title: string; titleField: string; maxRecords: number; fields: FieldStub[]; actions: ScreenActionStub[] };
};

const profileFixture = JSON.parse(readFileSync(new URL('./fixtures/v4-profile-manager.json', import.meta.url), 'utf8')) as ProfileFixture;
const profileFields = (): FieldStub[] => profileFixture.screen.fields.map((field) => ({ ...field, required: field.required ?? false }));
const idSetGroup = (form: Locator, label: string) => form.getByRole('group', { name: label, exact: true });
async function addIdSet(form: Locator, label: string, value: string) {
	const group = idSetGroup(form, label);
	await group.getByRole('textbox', { name: label, exact: true }).fill(value);
	await group.getByRole('button', { name: 'Add', exact: true }).click();
}

type ScriptedWrite = { error?: string; hang?: boolean; id?: string };

type ScriptedResponse = {
	error?: string;
	hang?: boolean;
	problem?: string | null;
	records?: ScreenRecord[];
};

type CompanionViewStub = { revision: number; roles: Record<string, unknown> | null; warnings: string[]; owner: string | null; provenance: 'local' | 'curated' | null; status: { applied: boolean; pending: 'apply' | 'clear' | null } };
type CompanionOutcome = { error?: string; after?: Partial<CompanionViewStub> };
type ScreenStub = {
	requests: [string, Record<string, unknown> | undefined][];
	hangNext: boolean;
	pendingReleases: (() => void)[];
	modId: string;
	active: boolean;
	error?: string;
	problem: string | null;
	records: ScreenRecord[];
	selection: string | null;
	nextResponses: ScriptedResponse[];
	revision: number;
	draft: Record<string, unknown>;
	nextWrites: ScriptedWrite[];
	hangWrite: boolean;
	writeError?: string;
	releaseWrite?: () => void;
	companion: CompanionViewStub;
	nextApply: CompanionOutcome[];
	nextClear: CompanionOutcome[];
};

type StubOptions = {
	active?: boolean;
	title?: string;
	titleField?: string;
	records?: ScreenRecord[];
	selection?: string | null;
	loadError?: string;
	problem?: string | null;
	fields?: FieldStub[];
	actions?: ScreenActionStub[];
	draft?: Record<string, unknown>;
	capabilities?: string[];
	companion?: Partial<CompanionViewStub>;
	projection?: Record<string, string>;
	nextApply?: CompanionOutcome[];
	nextClear?: CompanionOutcome[];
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
				fields: options.fields ?? [{ type: 'string', id: titleField, label: 'Name', required: true, maxLength: 40, default: '' }],
				actions: options.actions ?? ['create', 'edit', 'delete', 'select'],
			},
			selection: options.selection ?? null,
		};
		const mod = (id: string, kind: string, active: boolean) => ({
			id, kind, active, version: '1.0.0', capabilities: kind === 'screens' ? options.capabilities ?? ['ui.screens'] : [],
			settings: {}, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
			...(kind === 'process' ? {
				process: { state: 'stopped', mic: 'stopped', generation: 1, sequence: 1, failures: 0, lastError: null },
			} : {}),
		});
		const companion = options.companion ?? {};
		const stub: ScreenStub = {
			requests: [],
			hangNext: false,
			pendingReleases: [],
			modId: 'local.screens',
			active: options.active ?? true,
			error: options.loadError,
			problem: options.problem ?? null,
			records,
			selection: options.selection ?? null,
			nextResponses: [],
			revision: 3,
			draft: options.draft ?? {},
			nextWrites: [],
			hangWrite: false,
			companion: {
				revision: companion.revision ?? 0, roles: companion.roles ?? null, warnings: companion.warnings ?? [],
				owner: companion.owner ?? null, provenance: companion.provenance ?? null,
				status: companion.status ?? { applied: companion.owner != null, pending: null },
			},
			nextApply: options.nextApply ?? [],
			nextClear: options.nextClear ?? [],
		};
		const settle = (outcomes: CompanionOutcome[], fallback: () => void) => {
			const plan = outcomes.shift() ?? {};
			if (plan.after) Object.assign(stub.companion, structuredClone(plan.after));
			if (plan.error) throw plan.error;
			if (!plan.after) fallback();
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
							revision: stub.revision,
							draft: stub.draft,
							records: scripted?.records ?? stub.records,
							selection: stub.selection,
							problem: scripted && 'problem' in scripted ? scripted.problem : stub.problem,
						});
						if (scripted?.hang ?? stub.hangNext) {
							stub.hangNext = false;
							return new Promise((resolve) => {
								stub.pendingReleases.push(() => resolve(pending));
							});
						}
						return pending;
					}
					if (command === 'mod_host_screen_create' || command === 'mod_host_screen_edit'
						|| command === 'mod_host_screen_delete' || command === 'mod_host_screen_select') {
						const scripted = stub.nextWrites.shift();
						const failure = scripted?.error ?? stub.writeError;
						const write = () => {
							if (failure) throw failure;
							if (command === 'mod_host_screen_select' || command === 'mod_host_screen_delete') {
								const recordId = String(args?.recordId);
								if (!stub.records.some((record) => record.id === recordId)) throw 'E_RECORD_MISSING';
								if (command === 'mod_host_screen_select') stub.selection = recordId;
								else {
									stub.records = stub.records.filter((record) => record.id !== recordId);
									if (stub.selection === recordId) stub.selection = null;
								}
								stub.revision++;
								return { id: recordId, revision: stub.revision };
							}
							const values = structuredClone((args?.values ?? {}) as Record<string, unknown>);
							if (command === 'mod_host_screen_create') {
								let n = stub.records.length + 1;
								while (scripted?.id === undefined && stub.records.some((record) => record.id === `r${n}`)) n++;
								const id = scripted?.id ?? `r${n}`;
								stub.records = [...stub.records, { id, values }];
								stub.revision++;
								return { id, revision: stub.revision };
							}
							const recordId = String(args?.recordId);
							const record = stub.records.find((item) => item.id === recordId);
							if (!record) throw 'E_RECORD_MISSING';
							record.values = values;
							stub.revision++;
							return { id: record.id, revision: stub.revision };
						};
						if (scripted?.hang ?? stub.hangWrite) {
							stub.hangWrite = false;
							return new Promise((resolve, reject) => {
								stub.releaseWrite = () => {
									stub.releaseWrite = undefined;
									try { resolve(write()); } catch (error) { reject(error); }
								};
							});
						}
						return write();
					}
					if (command === 'mod_host_companion_view') return structuredClone(stub.companion);
					if (command === 'mod_host_companion_apply') {
						settle(stub.nextApply, () => {
							const roles = options.projection
								? Object.fromEntries(Object.entries(options.projection).map(([role, field]) => {
									const record = stub.records.find((item) => item.id === String(args?.recordId));
									const raw = record?.values[field];
									const isIdSet = role === 'animations.idle' || role === 'animations.gesture' || role === 'poses';
									return [role, isIdSet
										? (Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [])
										: (typeof raw === 'string' && raw.trim() ? raw : null)];
								}))
								: { name: 'Aki' };
							Object.assign(stub.companion, {
								owner: String(args?.id), provenance: 'local' as const, roles,
								status: { applied: true, pending: null }, revision: stub.companion.revision + 1,
							});
						});
						return null;
					}
					if (command === 'mod_host_companion_clear') {
						settle(stub.nextClear, () => Object.assign(stub.companion, {
							owner: null, provenance: null, roles: null,
							status: { applied: false, pending: null }, revision: stub.companion.revision + 1,
						}));
						return null;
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

const screenWrites = (page: Page) => page.evaluate(() =>
	(window as unknown as { screenStub: ScreenStub }).screenStub.requests.filter(([name]) =>
		name === 'mod_host_screen_create' || name === 'mod_host_screen_edit'
		|| name === 'mod_host_screen_delete' || name === 'mod_host_screen_select'));

const companionCalls = (page: Page, names: string[]) => page.evaluate((names) =>
	(window as unknown as { screenStub: ScreenStub }).screenStub.requests.filter(([name]) => names.includes(name)), names);
const companionMutations = (page: Page) => companionCalls(page, ['mod_host_companion_apply', 'mod_host_companion_clear']);
const companionRegion = (card: Locator) => card.getByRole('region', { name: 'Companion projection', exact: true });

const row = (card: Locator, label: string) => card.getByRole('listitem').filter({ hasText: label });

const panelState = (card: Locator) => card.evaluate((region) => {
	const buttons = [...region.querySelectorAll('button')];
	const byText = (text: string) => buttons.find((button) => button.textContent?.trim() === text) as HTMLButtonElement | undefined;
	const firstRow = region.querySelector('li');
	const rowButton = (text: string) => firstRow
		? ([...firstRow.querySelectorAll('button')].find((button) => button.textContent?.trim() === text) as HTMLButtonElement | undefined)
		: undefined;
	return {
		formCount: region.querySelectorAll('form').length,
		formInputValues: [...region.querySelectorAll('form input, form textarea, form select')]
			.map((control) => (control as HTMLInputElement).value),
		newDisabled: byText('New')?.disabled ?? null,
		editDisabled: rowButton('Edit')?.disabled ?? null,
		deleteDisabled: rowButton('Delete')?.disabled ?? null,
		selectDisabled: rowButton('Select')?.disabled ?? null,
		reloadDisabled: byText('Reload screen')?.disabled ?? null,
		alerts: [...region.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent?.trim() ?? ''),
	};
});

const patchStub = (page: Page, patch: Partial<ScreenStub>) => page.evaluate((patch) => {
	Object.assign((window as unknown as { screenStub: ScreenStub }).screenStub, patch);
}, patch);

async function waitForPendingLoads(page: Page, count: number) {
	await page.waitForFunction((expected) => (window as unknown as { screenStub: ScreenStub }).screenStub.pendingReleases.length === expected, count);
}

async function releasePending(page: Page) {
	await page.waitForFunction(() => (window as unknown as { screenStub: ScreenStub }).screenStub.pendingReleases.length > 0);
	await page.evaluate(() => (window as unknown as { screenStub: ScreenStub }).screenStub.pendingReleases.shift()?.());
}

async function releaseWrite(page: Page) {
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await page.evaluate(() => (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite?.());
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
	await expect(rows.nth(0)).toContainText('Alpha');
	await expect(rows.nth(1)).toContainText('Beta');
	const selected = rows.filter({ hasText: 'Beta' });
	await expect(selected).toHaveAttribute('aria-current', 'true');
	const marker = selected.locator('span');
	await expect(marker).toHaveClass(/(?:^|\s)ui-badge(?:\s|$)/);
	await expect(marker).toHaveText('Selected');
	await expect(selected).toContainText('Beta Selected');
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
	await expect(rows.nth(0)).toContainText('r1');
	await expect(rows.nth(1)).toContainText('r2');
	await expect(rows.nth(2)).toContainText('r3');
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
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await patchStub(page, { records: [{ id: 'r9', values: { name: 'Gamma' } }], hangNext: true });
	const reload = card.getByRole('button', { name: 'Reload screen', exact: true });
	await reload.click();
	await expect(card.getByRole('status')).toHaveText('Loading screen…');
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toHaveCount(0);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['Gamma']);
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toBeVisible();
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});

test('a slow earlier response cannot overwrite a newer reload response', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await patchStub(page, {
		nextResponses: [
			{ hang: true, records: [{ id: 'r1', values: { name: 'Slow' } }] },
			{ records: [{ id: 'r2', values: { name: 'New' } }] },
		],
	});
	const reload = card.getByRole('button', { name: 'Reload screen', exact: true });
	await reload.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
	await expect(card.getByRole('listitem')).toContainText(['New']);
	expect(await screenRequests(page)).toHaveLength(3);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['New']);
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
	await expect(card.getByRole('listitem')).toContainText(['Recovered']);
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
	await expect(card.getByRole('listitem')).toContainText(['Back']);
	await expect(card.getByRole('alert')).toHaveCount(0);
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});

test('New seeds the editor from draft and create omits cleared fields before reloading', async ({ page }) => {
	const card = await openMods(page, {
		fields: [
			{ type: 'string', id: 'name', label: 'Name', required: true, maxLength: 40, default: '' },
			{ type: 'string', id: 'note', label: 'Note', required: false, maxLength: 40, default: '' },
		],
		draft: { name: 'Draft', note: 'seed' },
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await expect(form.getByLabel('Name')).toHaveValue('Draft');
	await expect(form.getByLabel('Note')).toHaveValue('seed');
	await form.getByLabel('Name').fill('Gamma');
	await form.getByLabel('Note').fill('');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'Gamma']);
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', { id: 'local.screens', screenId: 'list', expectedRevision: 3, values: { name: 'Gamma' } }],
	]);
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.screens' }],
	]);
});

test('Edit seeds the record values and sends the replaced value set', async ({ page }) => {
	const card = await openMods(page, {
		fields: [
			{ type: 'string', id: 'name', label: 'Name', required: true, maxLength: 40, default: '' },
			{ type: 'boolean', id: 'ready', label: 'Ready', required: false, default: false },
			{ type: 'integer', id: 'level', label: 'Level', required: false, min: 0, max: 5, default: 1 },
		],
		records: [
			{ id: 'r1', values: { name: 'Alpha', ready: true, level: 2 } },
			{ id: 'r2', values: { name: 'Beta', ready: false, level: 0 } },
		],
	});
	await openPanel(card);
	await card.getByRole('listitem').filter({ hasText: 'Alpha' }).getByRole('button', { name: 'Edit', exact: true }).click();
	const form = card.locator('form');
	await expect(form.getByLabel('Name')).toHaveValue('Alpha');
	await expect(form.getByLabel('Ready')).toBeChecked();
	await expect(form.getByLabel('Level')).toHaveValue('2');
	await form.getByLabel('Name').fill('Alpha 2');
	await form.getByLabel('Ready').uncheck();
	await form.getByLabel('Level').fill('4');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha 2', 'Beta']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_edit', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
			values: { name: 'Alpha 2', ready: false, level: 4 },
		}],
	]);
});

test('every field kind renders its control and submits the matching type', async ({ page }) => {
	const card = await openMods(page, {
		fields: [
			{ type: 'string', id: 'name', label: 'Name', required: false, maxLength: 8, default: 'A' },
			{ type: 'boolean', id: 'ready', label: 'Ready', required: false, default: false },
			{ type: 'integer', id: 'level', label: 'Level', required: false, min: 0, max: 5, default: 1 },
			{ type: 'enum', id: 'kind', label: 'Kind', required: false, values: ['a', 'b'], default: 'a' },
			{ type: 'text', id: 'notes', label: 'Notes', required: false, maxLength: 20, default: '' },
		],
		draft: { name: 'A', ready: false, level: 1, kind: 'a', notes: '' },
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await expect(form.getByLabel('Name')).toHaveAttribute('type', 'text');
	await expect(form.getByLabel('Ready')).toHaveAttribute('type', 'checkbox');
	const level = form.getByLabel('Level');
	await expect(level).toHaveAttribute('type', 'number');
	await expect(level).toHaveAttribute('min', '0');
	await expect(level).toHaveAttribute('max', '5');
	await expect(level).toHaveAttribute('step', '1');
	await expect(form.getByLabel('Kind')).toHaveValue('a');
	await expect(form.locator('textarea')).toHaveCount(1);
	await form.getByLabel('Name').fill('B');
	await form.getByLabel('Ready').check();
	await level.fill('4');
	await form.getByLabel('Kind').selectOption('b');
	await form.getByLabel('Notes').fill('hello');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'B']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3,
			values: { name: 'B', ready: true, level: 4, kind: 'b', notes: 'hello' },
		}],
	]);
});

test('an empty required field blocks the write and shows the mapped required message', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(form.getByRole('alert')).toHaveText('A required field is missing. Fill it in and try again.');
	expect(await screenWrites(page)).toEqual([]);
});

test('string maxLength counts UTF-8 bytes and blocks one byte over', async ({ page }) => {
	const card = await openMods(page, {
		fields: [{ type: 'string', id: 'name', label: 'Name', required: true, maxLength: 4, default: '' }],
		draft: { name: '' },
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	const input = form.getByLabel('Name');
	expect(await input.getAttribute('maxlength')).toBeNull();
	await input.fill('ééa');
	await expect(form.getByText('5 / 4 bytes', { exact: true })).toBeVisible();
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(form.getByRole('alert')).toHaveText("A value does not match its field's type or limits. Check the values, then try again.");
	expect(await screenWrites(page)).toEqual([]);
	await input.fill('éé');
	await expect(form.getByText('4 / 4 bytes', { exact: true })).toBeVisible();
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'éé']);
	expect(await screenWrites(page)).toHaveLength(1);
});

test('undeclared actions hide their buttons', async ({ page }) => {
	const card = await openMods(page, { actions: ['delete', 'select'] });
	await openPanel(card);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.getByRole('listitem')).toHaveCount(2);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

test('host write errors keep the editor open with input, and Reload closes it', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	const input = form.getByLabel('Name');
	await input.fill('Keep me');
	await patchStub(page, { nextWrites: [{ error: 'E_RECORD_LIMIT' }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(form.getByRole('alert')).toHaveText('The screen reached its record or size limit. Remove a record or shorten the text, then try again.');
	await expect(input).toHaveValue('Keep me');
	await patchStub(page, { nextWrites: [{ error: 'E_REVISION' }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(form.getByRole('alert')).toHaveText('The screen changed since it was loaded. Reload it and try again.');
	await expect(input).toHaveValue('Keep me');
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toHaveLength(2);
	expect(await screenRequests(page)).toHaveLength(2);
});

test('double clicking Save sends a single write and stays locked until the refresh applies', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Once');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }] });
	const save = form.getByRole('button', { name: 'Save', exact: true });
	await save.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
	await expect(save).toBeDisabled();
	expect(await screenWrites(page)).toHaveLength(1);
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	expect(await card.locator('form').count()).toBe(1);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['Once']);
	await expect(card.locator('form')).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	expect(await screenWrites(page)).toHaveLength(1);
});

test('Cancel closes the editor without calling the host', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Discard');
	await form.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	await card.getByRole('listitem').first().getByRole('button', { name: 'Edit', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(1);
	await card.locator('form').getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([]);
	expect(await screenRequests(page)).toHaveLength(1);
});

test('Select sends the write with the loaded revision and the reload marks the new record', async ({ page }) => {
	const card = await openMods(page, { selection: 'r1' });
	await openPanel(card);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(row(card, 'Beta')).toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Alpha')).not.toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Beta')).toContainText('Beta Selected');
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r2' }],
	]);
	expect(await screenRequests(page)).toHaveLength(2);
});

test('Delete requires a two-step confirmation before removing the record', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	const prompt = card.getByText('Delete Alpha?', { exact: true });
	await expect(prompt).toBeVisible();
	await expect(prompt).toHaveClass(/(?:^|\s)hint(?:\s|$)/);
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toBeVisible();
	expect(await screenWrites(page)).toEqual([]);
	await card.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(prompt).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([]);
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	await card.getByRole('button', { name: 'Confirm delete', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Beta']);
	await expect(card.getByRole('listitem')).toHaveCount(1);
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_delete', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1' }],
	]);
	expect(await screenRequests(page)).toHaveLength(2);
});

for (const [actions, hidden, shown] of [
	[['create', 'edit', 'select'], 'Delete', 'Select'],
	[['create', 'edit', 'delete'], 'Select', 'Delete'],
] as [ScreenActionStub[], string, string][]) {
	test(`an undeclared ${hidden.toLowerCase()} action hides only its button`, async ({ page }) => {
		const card = await openMods(page, { actions });
		await openPanel(card);
		const rows = card.getByRole('listitem');
		await expect(rows).toHaveCount(2);
		await expect(rows.first().getByRole('button', { name: hidden, exact: true })).toHaveCount(0);
		await expect(rows.first().getByRole('button', { name: shown, exact: true })).toBeVisible();
	});
}

test('row actions and Save are disabled while a write and refresh are pending and a double click sends one call', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Keep me');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }] });
	const select = row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true });
	await select.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
	await expect(select).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
	await expect(card.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	expect(await screenWrites(page)).toHaveLength(1);
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	await expect(row(card, 'Alpha')).not.toHaveAttribute('aria-current', 'true');
	await expect(select).toBeDisabled();
	await expect(card.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	await releasePending(page);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await expect(form.getByLabel('Name')).toHaveValue('Keep me');
	await expect(card.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1' }],
	]);
});

test('a delete host error shows the mapped message and leaves the list unchanged', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await patchStub(page, { nextWrites: [{ error: 'E_REVISION' }] });
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	await card.getByRole('button', { name: 'Confirm delete', exact: true }).click();
	await expect(card.getByRole('alert')).toHaveText('The screen changed since it was loaded. Reload it and try again.');
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	expect(await screenRequests(page)).toHaveLength(1);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_delete', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1' }],
	]);
});

test('a select host error shows the mapped message, keeps the editor input and leaves the list unchanged', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Keep me');
	await patchStub(page, { nextWrites: [{ error: 'E_RECORD_MISSING' }] });
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(card.getByRole('alert')).toHaveText('The record was not found. Reload the screen and try again.');
	await expect(form.getByLabel('Name')).toHaveValue('Keep me');
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await expect(card.locator('[aria-current="true"]')).toHaveCount(0);
	expect(await screenRequests(page)).toHaveLength(1);
	expect(await screenWrites(page)).toHaveLength(1);
});

test('a reload and a revision change each drop a pending delete confirmation', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	const deleteAlpha = row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true });
	await deleteAlpha.click();
	await expect(card.getByText('Delete Alpha?', { exact: true })).toBeVisible();
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(row(card, 'Alpha')).toContainText('Alpha');
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	await deleteAlpha.click();
	await expect(card.getByText('Delete Alpha?', { exact: true })).toBeVisible();
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(row(card, 'Beta')).toHaveAttribute('aria-current', 'true');
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r2' }],
	]);
});

test('opening the editor cancels a pending delete confirmation', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(card.getByText('Delete Alpha?', { exact: true })).toBeVisible();
	await row(card, 'Beta').getByRole('button', { name: 'Edit', exact: true }).click();
	await expect(card.locator('form')).toBeVisible();
	await expect(card.getByText('Delete Alpha?', { exact: true })).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([]);
});

test('deleting the edited record closes the editor and deleting another record keeps it', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Alpha draft');
	await row(card, 'Beta').getByRole('button', { name: 'Delete', exact: true }).click();
	await card.getByRole('button', { name: 'Confirm delete', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha']);
	await expect(form.getByLabel('Name')).toHaveValue('Alpha draft');
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	await card.getByRole('button', { name: 'Confirm delete', exact: true }).click();
	await expect(card.getByRole('listitem')).toHaveCount(0);
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_delete', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r2' }],
		['mod_host_screen_delete', { id: 'local.screens', screenId: 'list', expectedRevision: 4, recordId: 'r1' }],
	]);
});

test('changing the mod id drops the editor and pending delete confirmation', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	await card.locator('form').getByLabel('Name').fill('Old draft');
	await row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(card.getByText('Delete Alpha?', { exact: true })).toBeVisible();
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.modId = 'local.other-screens'; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const next = page.getByRole('region', { name: 'local.other-screens', exact: true });
	await expect(next.getByRole('heading', { name: 'local.other-screens', exact: true })).toBeVisible();
	await openPanel(next);
	await expect(next.getByRole('listitem')).toHaveCount(2);
	await expect(next.locator('form')).toHaveCount(0);
	await expect(page.getByText('Delete Alpha?', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Old draft', { exact: true })).toHaveCount(0);
	await expect(next.getByRole('button', { name: 'Confirm delete', exact: true })).toHaveCount(0);
});

test('a reload during a pending write still reloads after the write completes', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await patchStub(page, { hangWrite: true });
	await row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true }).click();
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toHaveCount(2);
	await expect(row(card, 'Alpha')).not.toHaveAttribute('aria-current', 'true');
	await releaseWrite(page);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	expect(await screenRequests(page)).toHaveLength(3);
	expect(await screenWrites(page)).toHaveLength(1);
});

test('a reload during a pending write closes the editor and suppresses its stale error', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Stale draft');
	await patchStub(page, { nextWrites: [{ error: 'E_RECORD_LIMIT', hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Reload screen', exact: true })).toBeVisible();
	await releaseWrite(page);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	await expect(card.getByRole('alert')).toHaveCount(0);
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(2);
});

test('a delayed post-write refresh keeps writes disabled until the refreshed view applies', async ({ page }) => {
	const card = await openMods(page, { selection: 'r1' });
	await openPanel(card);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await patchStub(page, { nextResponses: [{ hang: true }] });
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await waitForPendingLoads(page, 1);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Beta')).not.toHaveAttribute('aria-current', 'true');
	const selectAlpha = row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true });
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
	await expect(selectAlpha).toBeDisabled();
	await selectAlpha.evaluate((button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
	expect(await screenWrites(page)).toHaveLength(1);
	await releasePending(page);
	await expect(row(card, 'Beta')).toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Alpha')).not.toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true })).toBeEnabled();
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	await row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r2' }],
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 4, recordId: 'r1' }],
	]);
});

test('a manual reload that supersedes a quiet refresh unlocks when the newest load applies', async ({ page }) => {
	const card = await openMods(page, { selection: 'r1' });
	await openPanel(card);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await patchStub(page, {
		nextResponses: [
			{ hang: true },
			{ records: [{ id: 'r9', values: { name: 'Refreshed' } }] },
		],
	});
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await waitForPendingLoads(page, 1);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Refreshed']);
	await expect(card.getByRole('listitem')).toHaveCount(1);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['Refreshed']);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	expect(await screenRequests(page)).toHaveLength(3);
});

test('a stale quiet completion cannot take the view while a newer reload is pending', async ({ page }) => {
	const card = await openMods(page, { selection: 'r1' });
	await openPanel(card);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await patchStub(page, {
		nextResponses: [
			{ hang: true },
			{ hang: true, records: [{ id: 'r9', values: { name: 'Refreshed' } }] },
		],
	});
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await waitForPendingLoads(page, 1);
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await waitForPendingLoads(page, 2);
	await expect(card.getByRole('status')).toHaveText('Loading screen…');
	await releasePending(page);
	await expect(card.getByRole('status')).toHaveText('Loading screen…');
	await expect(card.getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['Refreshed']);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	expect(await screenRequests(page)).toHaveLength(3);
});

test('a failed post-write refresh clears the stale view until Reload succeeds', async ({ page }) => {
	const card = await openMods(page, { selection: 'r1' });
	await openPanel(card);
	await expect(card.getByRole('listitem')).toHaveCount(2);
	await patchStub(page, { nextResponses: [{ error: 'E_STORAGE' }] });
	await row(card, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(card.getByRole('alert')).toHaveText('The Mod Host could not access its storage.');
	await expect(card.getByRole('listitem')).toHaveCount(0);
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
	await patchStub(page, { records: [{ id: 'r4', values: { name: 'Back' } }] });
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Back']);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	await expect(card.getByRole('alert')).toHaveCount(0);
	expect(await screenRequests(page)).toHaveLength(3);
});

test('an old mod id pending write cannot refresh the new panel after unmount', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await expect(card.getByRole('listitem')).toHaveCount(2);
	await patchStub(page, { hangWrite: true });
	await row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.modId = 'local.other-screens'; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const next = page.getByRole('region', { name: 'local.other-screens', exact: true });
	await expect(next.getByRole('heading', { name: 'local.other-screens', exact: true })).toBeVisible();
	await releaseWrite(page);
	await openPanel(next);
	await expect(next.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await row(next, 'Beta').getByRole('button', { name: 'Select', exact: true }).click();
	await expect(row(next, 'Beta')).toHaveAttribute('aria-current', 'true');
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.other-screens' }],
		['mod_host_screen_load', { id: 'local.other-screens' }],
	]);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1' }],
		['mod_host_screen_select', { id: 'local.other-screens', screenId: 'list', expectedRevision: 4, recordId: 'r2' }],
	]);
});

test('closing the disclosure does not cancel a pending write refresh', async ({ page }) => {
	const card = await openMods(page);
	const summary = await openPanel(card);
	await patchStub(page, { hangWrite: true });
	await row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await summary.click();
	await expect(card.getByRole('heading', { name: 'Profiles', exact: true })).toBeHidden();
	await releaseWrite(page);
	await page.waitForFunction(() => (window as unknown as { screenStub: ScreenStub }).screenStub.requests
		.filter(([name]) => name === 'mod_host_screen_load').length === 2);
	await summary.click();
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	await expect(row(card, 'Beta')).not.toHaveAttribute('aria-current', 'true');
});

test('Cancel closes the editor while a write and its post-write refresh are delayed and keeps actions locked', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Saved');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	const pendingEditor = await card.evaluate((region) => {
		const forms = region.querySelectorAll('form');
		const cancel = forms[0]?.querySelector('button[type="button"]');
		return { formCount: forms.length, cancelDisabled: cancel instanceof HTMLButtonElement ? cancel.disabled : null };
	});
	expect(pendingEditor).toEqual({ formCount: 1, cancelDisabled: false });
	await card.locator('form').getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toHaveLength(1);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
	await expect(row(card, 'Alpha').getByRole('button', { name: 'Select', exact: true })).toBeDisabled();
	await releasePending(page);
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'Saved']);
	await expect(card.locator('form')).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'New', exact: true })).toBeEnabled();
	expect(await screenWrites(page)).toHaveLength(1);
});

test('a cancelled editor keeps Reload locked until the post-write refresh applies and stays closed', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Late');
	await patchStub(page, {
		hangWrite: true,
		nextResponses: [
			{ hang: true, records: [{ id: 'r1', values: { name: 'Late quiet' } }] },
			{ records: [{ id: 'r9', values: { name: 'Newest' } }] },
		],
	});
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	const cancel = form.getByRole('button', { name: 'Cancel', exact: true });
	await expect(cancel).toBeEnabled();
	await cancel.click();
	await expect(card.locator('form')).toHaveCount(0);
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(2);
	await releasePending(page);
	await expect.poll(async () => (await panelState(card)).newDisabled).toBe(false);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: [],
	});
	await expect(card.getByRole('listitem')).toContainText(['Late quiet']);
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Newest']);
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(3);
});

test('an unmounted panel pending save write cannot reload or reopen the new panel', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Old draft');
	await patchStub(page, { hangWrite: true });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.modId = 'local.other-screens'; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const next = page.getByRole('region', { name: 'local.other-screens', exact: true });
	await expect(next.getByRole('heading', { name: 'local.other-screens', exact: true })).toBeVisible();
	await releaseWrite(page);
	await openPanel(next);
	await expect(next.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'Old draft']);
	await expect(next.locator('form')).toHaveCount(0);
	await expect(next.getByRole('alert')).toHaveCount(0);
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.other-screens' }],
	]);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', { id: 'local.screens', screenId: 'list', expectedRevision: 3, values: { name: 'Old draft' } }],
	]);
});

test('Cancel during a pending save closes only the editor and keeps Reload locked through write and follow-up load', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Canceled save');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	const cancel = form.getByRole('button', { name: 'Cancel', exact: true });
	await expect(cancel).toBeEnabled();
	await cancel.click();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(1);
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(2);
	await releasePending(page);
	await expect.poll(async () => (await panelState(card)).newDisabled).toBe(false);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: [],
	});
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'Canceled save']);
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(2);
});

test('a canceled save host rejection surfaces in the panel alert without reopening the editor', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Rejected after cancel');
	await patchStub(page, { nextWrites: [{ error: 'E_RECORD_LIMIT', hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await form.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	expect((await panelState(card)).alerts).toEqual([]);
	await releaseWrite(page);
	await expect.poll(async () => (await panelState(card)).newDisabled).toBe(false);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: ['The screen reached its record or size limit. Remove a record or shorten the text, then try again.'],
	});
	expect(await screenWrites(page)).toHaveLength(1);
	expect(await screenRequests(page)).toHaveLength(1);
});

test('a canceled save from an old mod id cannot reload, show its error, or reopen the new panel', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name').fill('Old canceled');
	await patchStub(page, { nextWrites: [{ error: 'E_STORAGE', hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await form.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	await page.evaluate(() => { (window as unknown as { screenStub: ScreenStub }).screenStub.modId = 'local.other-screens'; });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const next = page.getByRole('region', { name: 'local.other-screens', exact: true });
	await expect(next.getByRole('heading', { name: 'local.other-screens', exact: true })).toBeVisible();
	await openPanel(next);
	await expect(next.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await releaseWrite(page);
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
	expect(await panelState(next)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: [],
	});
	expect(await screenRequests(page)).toEqual([
		['mod_host_screen_load', { id: 'local.screens' }],
		['mod_host_screen_load', { id: 'local.other-screens' }],
	]);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', { id: 'local.screens', screenId: 'list', expectedRevision: 3, values: { name: 'Old canceled' } }],
	]);
});

test('an earlier stale quiet refresh cannot release Reload while a later cancelled save is pending', async ({ page }) => {
	const card = await openMods(page);
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	let form = card.locator('form');
	await form.getByLabel('Name').fill('First');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }, {}] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect.poll(async () => (await panelState(card)).newDisabled).toBe(false);
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'First']);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: [],
	});
	await card.getByRole('button', { name: 'New', exact: true }).click();
	form = card.locator('form');
	await form.getByLabel('Name').fill('Second');
	await patchStub(page, { hangWrite: true, nextResponses: [{ hang: true }] });
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await page.waitForFunction(() => typeof (window as unknown as { screenStub: ScreenStub }).screenStub.releaseWrite === 'function');
	await form.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	await releasePending(page);
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	expect(await screenWrites(page)).toHaveLength(2);
	expect(await screenRequests(page)).toHaveLength(3);
	await releaseWrite(page);
	await waitForPendingLoads(page, 1);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: true, editDisabled: true, deleteDisabled: true, selectDisabled: true, reloadDisabled: true,
		alerts: [],
	});
	expect(await screenWrites(page)).toHaveLength(2);
	expect(await screenRequests(page)).toHaveLength(4);
	await releasePending(page);
	await expect.poll(async () => (await panelState(card)).newDisabled).toBe(false);
	expect(await panelState(card)).toEqual({
		formCount: 0, formInputValues: [],
		newDisabled: false, editDisabled: false, deleteDisabled: false, selectDisabled: false, reloadDisabled: false,
		alerts: [],
	});
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta', 'First', 'Second']);
	expect(await screenWrites(page)).toHaveLength(2);
	expect(await screenRequests(page)).toHaveLength(4);
});

test('a v4 screens mod applies the selected record with pending and applied status without record writes', async ({ page }) => {
	const card = await openMods(page, {
		capabilities: ['ui.screens', 'companion.profile'], selection: 'r1',
		nextApply: [{ after: { status: { applied: false, pending: 'apply' } } }, {}],
	});
	await patchStub(page, { requests: [] });
	await openPanel(card);
	const region = companionRegion(card);
	await expect(region.getByText('Not applied', { exact: true })).toBeVisible();
	await expect(region.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
	await expect(region.getByRole('button', { name: 'Clear projection', exact: true })).toBeDisabled();
	await row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true }).click();
	await card.locator('form').getByLabel('Name').fill('Draft only');
	await card.locator('form').getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha', 'Beta']);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
	expect(await companionMutations(page)).toEqual([]);
	expect(await screenWrites(page)).toEqual([]);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByText('Pending apply', { exact: true })).toBeVisible();
	await expect(region.getByText('Not applied', { exact: true })).toBeVisible();
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByText('Applied', { exact: true })).toBeVisible();
	await expect(region.getByText('Pending apply', { exact: true })).toHaveCount(0);
	await expect(region.getByText('Owner: local.screens', { exact: true })).toBeVisible();
	const expected = {
		id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
		takeover: false, expectedOwner: null, expectedAppliedRevision: null,
	};
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toEqual([
		['mod_host_companion_apply', expected], ['mod_host_companion_apply', expected],
	]);
	expect(await screenWrites(page)).toEqual([]);
});

test('companion Apply stays disabled without a selected record and Clear returns to base', async ({ page }) => {
	const card = await openMods(page, {
		capabilities: ['ui.screens', 'companion.profile'], selection: null,
		companion: { revision: 1, owner: 'local.screens', provenance: 'local', status: { applied: true, pending: null } },
	});
	await patchStub(page, { requests: [] });
	await openPanel(card);
	const region = companionRegion(card);
	await expect(region.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
	await region.getByRole('button', { name: 'Clear projection', exact: true }).click();
	await expect(region.getByText('Not applied', { exact: true })).toBeVisible();
	await expect(region.getByText('Owner: local.screens', { exact: true })).toHaveCount(0);
	await expect(region.getByRole('button', { name: 'Clear projection', exact: true })).toBeDisabled();
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toEqual([]);
	expect((await companionCalls(page, ['mod_host_companion_clear'])).map(([name]) => name)).toEqual(['mod_host_companion_clear']);
	expect(await screenWrites(page)).toEqual([]);
});

test('companion stale and host errors surface mapped alerts without changing records', async ({ page }) => {
	const card = await openMods(page, {
		capabilities: ['ui.screens', 'companion.profile'], selection: 'r1',
		companion: { revision: 1, owner: 'local.screens', provenance: 'local', status: { applied: true, pending: null } },
		nextApply: [{ error: 'E_REVISION' }], nextClear: [{ error: 'E_SAFE_MODE' }],
	});
	await patchStub(page, { requests: [] });
	await openPanel(card);
	const region = companionRegion(card);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByRole('alert')).toHaveText('The screen changed since it was loaded. Reload it and try again.');
	await region.getByRole('button', { name: 'Clear projection', exact: true }).click();
	await expect(region.getByRole('alert')).toHaveText('The Mod Host is in safe mode. Refresh the list to confirm the current state.');
	await expect(region.getByText('Applied', { exact: true })).toBeVisible();
	expect(await screenWrites(page)).toEqual([]);
	await expect(row(card, 'Alpha')).toHaveAttribute('aria-current', 'true');
});

test('companion takeover requires an authoritative conflict, second confirmation and drops stale prompts', async ({ page }) => {
	const card = await openMods(page, {
		capabilities: ['ui.screens', 'companion.profile'], selection: 'r1',
		nextApply: [{
			error: 'E_CONFLICT',
			after: { revision: 2, owner: 'local.other', provenance: 'local', status: { applied: true, pending: null } },
		}, {}],
	});
	await patchStub(page, { requests: [] });
	await openPanel(card);
	const region = companionRegion(card);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByRole('alert')).toHaveText('This action conflicts with the current mod state. Refresh the list and check for an active conflicting mod.');
	await expect(region.getByText('Owner: local.other', { exact: true })).toBeVisible();
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toHaveLength(1);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByText('local.other owns the active companion projection. Replace it?', { exact: true })).toBeVisible();
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toHaveLength(1);
	await region.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(region.getByRole('button', { name: 'Confirm takeover', exact: true })).toHaveCount(0);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await patchStub(page, { revision: 4 });
	await card.getByRole('button', { name: 'Reload screen', exact: true }).click();
	await expect(region.getByRole('button', { name: 'Confirm takeover', exact: true })).toHaveCount(0);
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toHaveLength(1);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await region.getByRole('button', { name: 'Confirm takeover', exact: true }).click();
	await expect(region.getByText('Owner: local.screens', { exact: true })).toBeVisible();
	const applyCalls = await companionCalls(page, ['mod_host_companion_apply']);
	expect(applyCalls.map(([, args]) => [args?.takeover, args?.expectedOwner, args?.expectedAppliedRevision])).toEqual([
		[false, null, null], [true, 'local.other', 2],
	]);
	expect(applyCalls[0]?.[1]).toMatchObject({ expectedRevision: 3, recordId: 'r1' });
	expect(applyCalls[1]?.[1]).toMatchObject({ expectedRevision: 4, recordId: 'r1' });
	expect(await screenWrites(page)).toEqual([]);
});

test('companion missing asset and snapshot warnings render in the status area', async ({ page }) => {
	const card = await openMods(page, {
		capabilities: ['ui.screens', 'companion.profile'],
		companion: { warnings: ['E_SNAPSHOT_JSON', 'E_SNAPSHOT_STALE', 'E_VOICE_UNAVAILABLE', 'E_ANIMATION_UNAVAILABLE', 'E_POSE_UNAVAILABLE', 'E_AVATAR_MISSING', 'E_VOICE_UNAVAILABLE', 'E_OTHER'] },
	});
	await openPanel(card);
	const region = companionRegion(card);
	for (const text of [
		'The saved companion profile could not be read. Base app behavior is active.',
		'The saved companion profile could not be restored. Base app behavior is active.',
		'The profile voice is unavailable. Replies will use text only.',
		'Some profile animations are unavailable and were skipped.',
		'Some profile poses are unavailable and were skipped.',
		'The profile avatar is missing. The base model stays visible.',
		'A profile asset is unavailable. The base behavior is kept.',
	]) await expect(region.getByText(text, { exact: true })).toBeVisible();
	await expect(region.getByText('The profile voice is unavailable. Replies will use text only.', { exact: true })).toHaveCount(1);
});

test('stale snapshot warning persists into the mod card after the app initial read until Apply', async ({ page }) => {
	const warning = 'The saved companion profile could not be restored. Base app behavior is active.';
	await stubScreensHost(page, {
		capabilities: ['ui.screens', 'companion.profile'], selection: 'r1',
		companion: { revision: 1, warnings: ['E_SNAPSHOT_STALE'], status: { applied: false, pending: null } },
		nextApply: [{ after: { revision: 2, roles: { name: 'Aki' }, warnings: [], owner: 'local.screens', provenance: 'local', status: { applied: true, pending: null } } }],
	});
	await openApp(page);
	const initialReads = (await companionCalls(page, ['mod_host_companion_view'])).length;
	expect(initialReads).toBeGreaterThan(0);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Developer', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	const card = page.getByRole('region', { name: 'local.screens', exact: true });
	await expect(page.getByRole('heading', { name: 'local.screens', exact: true })).toBeVisible();
	await openPanel(card);
	const region = companionRegion(card);
	await expect(region.getByText(warning, { exact: true })).toBeVisible();
	expect((await companionCalls(page, ['mod_host_companion_view'])).length).toBeGreaterThan(initialReads);
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByText(warning, { exact: true })).toHaveCount(0);
	await expect(region.getByText('Applied', { exact: true })).toBeVisible();
});

test('v3 screens mods render no companion controls or companion calls', async ({ page }) => {
	const card = await openMods(page, { capabilities: ['ui.screens'] });
	await patchStub(page, { requests: [] });
	await openPanel(card);
	await expect(companionRegion(card)).toHaveCount(0);
	await expect(card.getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0);
	const names = await page.evaluate(() => (window as unknown as { screenStub: ScreenStub }).screenStub.requests.map(([name]) => name));
	expect(names.filter((name) => name.startsWith('mod_host_companion_'))).toEqual([]);
});

test('v4 profile fixture creates a record with id-set values via Add and Enter without submitting', async ({ page }) => {
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		records: [],
		capabilities: profileFixture.capabilities,
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name', { exact: true }).fill('Profile One');
	const idle = idSetGroup(form, 'Idle');
	const idleInput = idle.getByRole('textbox', { name: 'Idle', exact: true });
	await expect(idle.getByText('0 / 4', { exact: true })).toBeVisible();
	await idleInput.fill('idle_2');
	await idle.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(idle.getByRole('button', { name: 'Remove idle_2', exact: true })).toBeVisible();
	await expect(idle.getByText('1 / 4', { exact: true })).toBeVisible();
	await expect(idleInput).toHaveValue('');
	await expect(idleInput).toBeFocused();
	await idleInput.fill('idle_3');
	await idleInput.press('Enter');
	await expect(idle.getByRole('button', { name: 'Remove idle_3', exact: true })).toBeVisible();
	await expect(idle.getByText('2 / 4', { exact: true })).toBeVisible();
	await expect(card.locator('form')).toHaveCount(1);
	expect(await screenWrites(page)).toEqual([]);
	await addIdSet(form, 'Gesture', 'vrma_02');
	await addIdSet(form, 'Photo poses', 'wave');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Profile One']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3,
			values: {
				'display-name': 'Profile One', 'idle-set': ['idle_2', 'idle_3'],
				'gesture-set': ['vrma_02'], 'photo-poses': ['wave'], enabled: false,
			},
		}],
	]);
});

test('id-set add validation rejects duplicate, maxItems, length and invalid IDs while keeping the typed draft', async ({ page }) => {
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		records: [],
		capabilities: profileFixture.capabilities,
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name', { exact: true }).fill('Draft Name');
	const idle = idSetGroup(form, 'Idle');
	const idleInput = idle.getByRole('textbox', { name: 'Idle', exact: true });
	await idleInput.fill('idle_1');
	await idle.getByRole('button', { name: 'Add', exact: true }).click();
	await idleInput.fill('idle_1');
	await idle.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(idle.getByRole('alert')).toHaveText('This ID is already in the list.');
	await expect(idleInput).toHaveValue('idle_1');
	await expect(idleInput).toBeFocused();
	await expect(idle.getByRole('button', { name: 'Remove idle_1', exact: true })).toHaveCount(1);
	await expect(idle.getByText('1 / 4', { exact: true })).toBeVisible();
	for (const id of ['idle_2', 'idle_3', 'idle_4']) {
		await idleInput.fill(id);
		await idleInput.press('Enter');
	}
	await expect(idle.getByText('4 / 4', { exact: true })).toBeVisible();
	await idleInput.fill('idle_5');
	await idle.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(idle.getByRole('alert')).toHaveText('At most 4 items are allowed.');
	await expect(idleInput).toHaveValue('idle_5');
	await expect(idleInput).toBeFocused();
	await expect(idle.getByText('4 / 4', { exact: true })).toBeVisible();
	await expect(idle.getByRole('button', { name: 'Remove idle_5', exact: true })).toHaveCount(0);
	await idle.getByRole('button', { name: 'Remove idle_4', exact: true }).click();
	await expect(idle.getByText('3 / 4', { exact: true })).toBeVisible();
	await expect(idleInput).toBeFocused();
	await expect(idleInput).toHaveValue('idle_5');
	await idle.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(idle.getByText('4 / 4', { exact: true })).toBeVisible();
	await expect(idle.getByRole('button', { name: 'Remove idle_5', exact: true })).toBeVisible();
	await expect(idleInput).toHaveValue('');

	const gesture = idSetGroup(form, 'Gesture');
	const gestureInput = gesture.getByRole('textbox', { name: 'Gesture', exact: true });
	await gestureInput.fill('é'.repeat(17));
	await gesture.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(gesture.getByRole('alert')).toHaveText('Each ID must be at most 32 bytes.');
	await expect(gestureInput).toHaveValue('é'.repeat(17));
	await expect(gestureInput).toBeFocused();
	await expect(gesture.getByText('0 / 8', { exact: true })).toBeVisible();
	await gestureInput.fill('g'.repeat(32));
	await gestureInput.press('Enter');
	await expect(gesture.getByRole('button', { name: `Remove ${'g'.repeat(32)}`, exact: true })).toBeVisible();
	await expect(gesture.getByText('1 / 8', { exact: true })).toBeVisible();
	await gestureInput.fill('g'.repeat(33));
	await gesture.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(gesture.getByRole('alert')).toHaveText('Each ID must be at most 32 bytes.');
	await expect(gestureInput).toHaveValue('g'.repeat(33));
	await expect(gesture.getByText('1 / 8', { exact: true })).toBeVisible();
	await gestureInput.fill('');

	const poses = idSetGroup(form, 'Photo poses');
	const posesInput = poses.getByRole('textbox', { name: 'Photo poses', exact: true });
	await poses.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(poses.getByRole('alert')).toHaveText('Enter an ID first.');
	for (const bad of ['bad id', '.hidden', 'a..b']) {
		await posesInput.fill(bad);
		await posesInput.press('Enter');
		await expect(poses.getByRole('alert')).toHaveText("Use only letters, digits, '.', '_' and '-'; no leading, trailing or repeated dots.");
		await expect(posesInput).toHaveValue(bad);
		await expect(posesInput).toBeFocused();
		await expect(poses.getByText('0 / 8', { exact: true })).toBeVisible();
	}
	await posesInput.fill('pose.one');
	await posesInput.press('Enter');
	await expect(poses.getByRole('button', { name: 'Remove pose.one', exact: true })).toBeVisible();
	await expect(poses.getByRole('alert')).toHaveCount(0);
	await expect(posesInput).toHaveValue('');
	await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Draft Name');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Draft Name']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3,
			values: {
				'display-name': 'Draft Name', 'idle-set': ['idle_1', 'idle_2', 'idle_3', 'idle_5'],
				'gesture-set': ['g'.repeat(32)], 'photo-poses': ['pose.one'], enabled: false,
			},
		}],
	]);
});

test('pressing Save adds valid id-set drafts to the saved record without Add', async ({ page }) => {
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		records: [],
		capabilities: profileFixture.capabilities,
	});
	await openPanel(card);
	await card.getByRole('button', { name: 'New', exact: true }).click();
	const form = card.locator('form');
	await form.getByLabel('Name', { exact: true }).fill('Saved Draft');
	await idSetGroup(form, 'Idle').getByRole('textbox', { name: 'Idle', exact: true }).fill('idle_9');
	await idSetGroup(form, 'Gesture').getByRole('textbox', { name: 'Gesture', exact: true }).fill('vrma_09');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Saved Draft']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_create', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3,
			values: {
				'display-name': 'Saved Draft', 'idle-set': ['idle_9'],
				'gesture-set': ['vrma_09'], 'photo-poses': [], enabled: false,
			},
		}],
	]);
});

test('pressing Save blocks invalid and duplicate id-set drafts while keeping the typed text', async ({ page }) => {
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		records: [{ id: 'r1', values: { 'display-name': 'Existing', 'idle-set': ['idle_1'] } }],
		capabilities: profileFixture.capabilities,
	});
	await openPanel(card);
	await row(card, 'Existing').getByRole('button', { name: 'Edit', exact: true }).click();
	const form = card.locator('form');
	const idle = idSetGroup(form, 'Idle');
	const idleInput = idle.getByRole('textbox', { name: 'Idle', exact: true });
	const gesture = idSetGroup(form, 'Gesture');
	const gestureInput = gesture.getByRole('textbox', { name: 'Gesture', exact: true });
	const poses = idSetGroup(form, 'Photo poses');
	const posesInput = poses.getByRole('textbox', { name: 'Photo poses', exact: true });
	await idleInput.fill('idle_1');
	await gestureInput.fill('bad id');
	await posesInput.fill('pose_ok');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	expect(await screenWrites(page)).toEqual([]);
	await expect(idle.getByRole('alert')).toHaveText('This ID is already in the list.');
	await expect(gesture.getByRole('alert')).toHaveText("Use only letters, digits, '.', '_' and '-'; no leading, trailing or repeated dots.");
	await expect(idleInput).toHaveValue('idle_1');
	await expect(gestureInput).toHaveValue('bad id');
	await expect(idleInput).toHaveAttribute('aria-invalid', 'true');
	await expect(gestureInput).toHaveAttribute('aria-invalid', 'true');
	await expect(idleInput).toBeFocused();
	await expect(poses.getByRole('button', { name: 'Remove pose_ok', exact: true })).toBeVisible();
	await expect(posesInput).toHaveValue('');
	await expect(poses.getByRole('alert')).toHaveCount(0);
	await idleInput.fill('');
	await gestureInput.fill('vrma_08');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	await expect(card.getByRole('listitem')).toContainText(['Existing']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_edit', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
			values: {
				'display-name': 'Existing', 'idle-set': ['idle_1'],
				'gesture-set': ['vrma_08'], 'photo-poses': ['pose_ok'], enabled: false,
			},
		}],
	]);
});

test('v4 profile fixture editing keeps id-set arrays intact and removing every item saves []', async ({ page }) => {
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		capabilities: profileFixture.capabilities,
		records: [{
			id: 'r1',
			values: {
				'display-name': 'Alpha', 'idle-set': ['idle_2', 'idle_3'], 'gesture-set': ['vrma_02'],
				'photo-poses': ['wave', 'rest'], enabled: true,
			},
		}],
	});
	await openPanel(card);
	await row(card, 'Alpha').getByRole('button', { name: 'Edit', exact: true }).click();
	let form = card.locator('form');
	await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Alpha');
	const idle = idSetGroup(form, 'Idle');
	await expect(idle.getByText('2 / 4', { exact: true })).toBeVisible();
	await expect(idle.getByRole('button', { name: 'Remove idle_2', exact: true })).toBeVisible();
	await expect(idle.getByRole('button', { name: 'Remove idle_3', exact: true })).toBeVisible();
	await expect(idSetGroup(form, 'Gesture').getByRole('button', { name: 'Remove vrma_02', exact: true })).toBeVisible();
	await expect(idSetGroup(form, 'Photo poses').getByRole('button', { name: 'Remove wave', exact: true })).toBeVisible();
	await expect(idSetGroup(form, 'Photo poses').getByRole('button', { name: 'Remove rest', exact: true })).toBeVisible();
	await form.getByLabel('Name', { exact: true }).fill('Alpha 2');
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.getByRole('listitem')).toContainText(['Alpha 2']);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_edit', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
			values: {
				'display-name': 'Alpha 2', 'idle-set': ['idle_2', 'idle_3'],
				'gesture-set': ['vrma_02'], 'photo-poses': ['wave', 'rest'], enabled: true,
			},
		}],
	]);
	await row(card, 'Alpha 2').getByRole('button', { name: 'Edit', exact: true }).click();
	form = card.locator('form');
	const idleEdit = idSetGroup(form, 'Idle');
	for (const item of ['idle_2', 'idle_3']) await idleEdit.getByRole('button', { name: `Remove ${item}`, exact: true }).click();
	await expect(idleEdit.getByText('0 / 4', { exact: true })).toBeVisible();
	await expect(idleEdit.getByRole('textbox', { name: 'Idle', exact: true })).toBeFocused();
	const gesture = idSetGroup(form, 'Gesture');
	await gesture.getByRole('button', { name: 'Remove vrma_02', exact: true }).click();
	const poses = idSetGroup(form, 'Photo poses');
	for (const item of ['wave', 'rest']) await poses.getByRole('button', { name: `Remove ${item}`, exact: true }).click();
	await expect(gesture.getByText('0 / 8', { exact: true })).toBeVisible();
	await expect(poses.getByText('0 / 8', { exact: true })).toBeVisible();
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(card.locator('form')).toHaveCount(0);
	expect(await screenWrites(page)).toEqual([
		['mod_host_screen_edit', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
			values: {
				'display-name': 'Alpha 2', 'idle-set': ['idle_2', 'idle_3'],
				'gesture-set': ['vrma_02'], 'photo-poses': ['wave', 'rest'], enabled: true,
			},
		}],
		['mod_host_screen_edit', {
			id: 'local.screens', screenId: 'list', expectedRevision: 4, recordId: 'r1',
			values: {
				'display-name': 'Alpha 2', 'idle-set': [], 'gesture-set': [], 'photo-poses': [], enabled: true,
			},
		}],
	]);
});

test('v4 profile fixture projects applied id-set record roles to the companion', async ({ page }) => {
	const record = {
		'display-name': 'Aki', 'character-brief': 'Calm', 'voice-id': 'alloy-voice', 'avatar-id': 'default-vita',
		'idle-set': ['idle_2', 'idle_3'], 'thinking-clip': 'vrma_02', 'gesture-set': ['vrma_02', 'vrma_05'],
		'photo-poses': ['wave', 'rest'], enabled: true,
	};
	const card = await openMods(page, {
		title: profileFixture.screen.title,
		titleField: profileFixture.screen.titleField,
		fields: profileFields(),
		actions: profileFixture.screen.actions,
		records: [{ id: 'r1', values: record }],
		selection: 'r1',
		capabilities: profileFixture.capabilities,
		projection: profileFixture.companion,
	});
	await openPanel(card);
	const region = companionRegion(card);
	await expect(region.getByText('Not applied', { exact: true })).toBeVisible();
	await region.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(region.getByText('Applied', { exact: true })).toBeVisible();
	await expect(region.getByText('Owner: local.screens', { exact: true })).toBeVisible();
	const expectedRoles = {
		name: 'Aki', personality: 'Calm', voice: 'alloy-voice', avatar: 'default-vita',
		'animations.idle': ['idle_2', 'idle_3'], 'animations.thinking': 'vrma_02',
		'animations.gesture': ['vrma_02', 'vrma_05'], poses: ['wave', 'rest'],
	};
	const companion = await page.evaluate(() => structuredClone((window as unknown as { screenStub: ScreenStub }).screenStub.companion));
	expect(companion.roles).toEqual(expectedRoles);
	expect(await companionCalls(page, ['mod_host_companion_apply'])).toEqual([
		['mod_host_companion_apply', {
			id: 'local.screens', screenId: 'list', expectedRevision: 3, recordId: 'r1',
			takeover: false, expectedOwner: null, expectedAppliedRevision: null,
		}],
	]);
	expect(await screenWrites(page)).toEqual([]);
});
