import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_15_CAPTURES;
const themes = {
	day: { scheme: 'light', l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', hairline: 'rgba(22, 22, 21, 0.16)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', hairline: 'rgba(236, 234, 228, 0.09)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;
const css = async (l: Locator, entries: Array<[string, string | RegExp]>) => { for (const [p, v] of entries) await expect(l).toHaveCSS(p, v); };
const capture = async (page: Page, name: string) => { if (!captureDir) return; mkdirSync(captureDir, { recursive: true }); await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` }); };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { modsStub: { calls: string[] } }).modsStub.calls);
const requests = (page: Page) => page.evaluate(() => (window as unknown as { modsStub: { requests: [string, Record<string, unknown> | undefined][] } }).modsStub.requests);

async function stub(page: Page) {
	await page.addInitScript(() => {
		const stub = { calls: [] as string[], requests: [] as [string, Record<string, unknown> | undefined][], revision: 4, selection: null as string | null,
			screenRecords: [{ id: 'r1', values: { title: 'Alpha' } }, { id: 'r2', values: { title: 'Beta' } }], mods: [] as Record<string, any>[] };
		const schema = { enabled: { type: 'boolean', default: true }, limit: { type: 'integer', min: 1, max: 3, default: 2 } };
		const processView = { state: 'stopped', mic: 'stopped', generation: 1, sequence: 1, failures: 0, lastError: null };
		const mod = (id: string, kind: string, active: boolean, extra: Record<string, unknown> = {}) => ({ id, kind, active, version: '1.0.0', capabilities: [], settings: { enabled: true, limit: 2 }, disabled: null,
			...(kind === 'contribution' ? { settingsSchema: schema } : {}), provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' }, ...extra });
		stub.mods = [mod('local.example-mod', 'contribution', false), mod('local.worker', 'process', true, { process: processView }), mod('local.screens', 'screens', true)];
		const candidate = { id: 'local.imported-mod', version: '1.0.0', digest: 'b'.repeat(64), capabilities: [], exclusive: false, requiresConsent: false, settingsSchema: schema };
		Object.assign(window, { modsStub: stub, isTauri: true, __TAURI_INTERNALS__: { metadata: { currentWindow: { label: 'main' } }, transformCallback: () => 1,
			async invoke(command: string, args?: Record<string, unknown>) {
				if (command.startsWith('mod_host_')) { stub.calls.push(command); stub.requests.push([command, args]); }
				if (command === 'plugin:event|listen') return 1;
				if (command === 'mod_host_list') return { revision: stub.revision, mods: structuredClone(stub.mods) };
				if (command === 'mod_host_inspect_import') return candidate;
				if (command === 'mod_host_approve_import') return { revision: stub.revision, mods: structuredClone(stub.mods) };
				if (['mod_host_install', 'mod_host_activate', 'mod_host_deactivate', 'mod_host_set_settings', 'mod_host_uninstall', 'mod_host_purge'].includes(command)) {
					if (command === 'mod_host_install') stub.mods = [...stub.mods, mod(candidate.id, 'contribution', false)];
					if (command === 'mod_host_activate' || command === 'mod_host_deactivate') stub.mods = stub.mods.map((m) => m.id === args?.id ? { ...m, active: command === 'mod_host_activate' } : m);
					if (command === 'mod_host_set_settings') stub.mods = stub.mods.map((m) => m.id === args?.id ? { ...m, settings: { ...m.settings, ...(args?.settings as object) } } : m);
					if (command === 'mod_host_uninstall') stub.mods = stub.mods.filter((m) => m.id !== args?.id);
					stub.revision++;
					return { revision: stub.revision, mods: structuredClone(stub.mods) };
				}
				if (command === 'mod_host_process_status') return { processes: [{ id: 'local.worker', ...processView }] };
				if (command === 'mod_host_screen_load') return { screen: { id: 'list', title: 'Profiles', titleField: 'title', maxRecords: 10,
					fields: [{ type: 'string', id: 'title', label: 'Title', required: true, maxLength: 40, default: '' }], actions: ['select', 'delete'] },
					records: structuredClone(stub.screenRecords), selection: stub.selection, revision: stub.revision, draft: {}, problem: null };
				if (command === 'mod_host_screen_select') { stub.selection = String(args?.recordId); stub.revision++; return { id: stub.selection, revision: stub.revision }; }
				const view = stub.mods.find((m) => m.id === args?.id)?.process ?? processView;
				const next = (patch: Record<string, unknown>) => { Object.assign(view, patch, { sequence: view.sequence + 1 }); return structuredClone(view); };
				const patches: Record<string, Record<string, unknown>> = { mod_host_process_start: { state: 'running', mic: 'idle' }, mod_host_process_stop: { state: 'stopped', mic: 'stopped' }, mod_host_process_pause: { mic: 'paused' }, mod_host_process_resume: { mic: 'idle' } };
				if (command in patches) return next(patches[command]!);
				if (command === 'mod_host_rollback') throw 'E_ROLLBACK_UNAVAILABLE';
				return undefined;
			},
		} });
	});
}

async function openMods(page: Page) {
	await page.goto('/app/settings/developer'); await waitForHydration(page);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'local.example-mod', exact: true })).toBeVisible();
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-15 Mods matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1400 }); await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await stub(page); await page.goto('/app/settings/mods'); await waitForHydration(page);
		const root = page.locator('.mods-page');
		await css(page.getByRole('heading', { name: 'Mods', exact: true }), [['font-size', '30px'], ['font-family', /Rubik/], ['color', t.ink]]);
		const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
		await expect(refresh).toBeVisible(); await expect(refresh).toBeDisabled(); await expect(refresh.locator('svg')).toHaveCount(1);
		await css(refresh, [['font-size', '13px'], ['background-color', t.l2], ['color', t.ink], ['border-top-style', 'solid']]);
		const strip = root.locator(':scope > .info-strip');
		await expect(strip).toBeVisible(); await expect(strip.locator('.tag')).toHaveText('Developer setting');
		await expect(strip).toContainText('Enable Mods administration in Developer settings to manage packages here.');
		await css(strip, [['background-color', t.l1], ['border-left-width', '3px'], ['border-left-color', t.signal], ['border-top-color', t.hairline], ['padding', '11px 16px'], ['color', t.ink2], ['font-size', '12.5px']]);
		await css(strip.locator('.tag'), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.signalText], ['text-transform', 'uppercase']]);
		const openDeveloper = strip.getByRole('link', { name: 'Open Developer', exact: true });
		await expect(openDeveloper).toBeVisible(); await capture(page, `v32-15-mods-disabled-${name}`);
		await openDeveloper.click(); await expect(page).toHaveURL(/\/app\/settings\/developer$/); await waitForHydration(page);
		await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
		await page.getByRole('link', { name: 'Mods', exact: true }).click();
		await expect(page.getByRole('heading', { name: 'local.example-mod', exact: true })).toBeVisible(); await expect(refresh).toBeEnabled();
		const installed = page.getByRole('heading', { name: 'INSTALLED MODS', exact: true });
		await expect(installed).toBeVisible();
		const section = page.locator('.section-header-outside').filter({ has: installed });
		await expect(section.locator('.section-index')).toHaveText('01'); await expect(section.locator('.section-meta')).toHaveText('3 PACKAGES');
		await css(installed, [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['font-weight', '700'], ['text-transform', 'uppercase'], ['color', t.ink]]);
		await css(section.locator('.section-index'), [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['color', t.signalText]]);
		await css(section.locator('.section-meta'), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		await expect(page.locator('.mods-page .mod-card')).toHaveCount(3);
		const card = page.locator('.mod-card').first();
		await css(card, [['background-color', t.l2], ['border-top-color', t.edge], ['border-top-width', '1px'], ['box-shadow', t.shadow], ['margin-right', '5px'], ['margin-bottom', '5px']]);
		await expect(card.locator(':scope > .mod-head')).toBeVisible();
		const head = card.locator(':scope > .mod-head');
		await css(head, [['display', 'flex'], ['padding', '16px 18px 14px'], ['gap', '12px 20px']]);
		await expect(head.locator('.mod-name .section-index')).toHaveText('01'); await expect(head.locator('.mod-name h3')).toHaveText('local.example-mod');
		await expect(head.locator('.mod-name .tagchip')).toHaveText(['v1.0.0', 'contribution']);
		await css(head.locator('.tagchip').first(), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['border-top-color', t.inEdge], ['background-color', t.l3]]);
		await expect(card.locator(':scope > .mod-body')).toBeVisible(); await expect(card.locator('.z-card')).toHaveCount(0);
		const worker = page.locator('.mod-card').filter({ has: page.getByRole('heading', { name: 'local.worker', exact: true }) });
		await css(worker.locator(':scope > .mod-body'), [['border-top-width', '1px'], ['border-top-color', t.hairline], ['padding-right', '18px'], ['padding-left', '18px']]);
		const sections = worker.locator('.mod-section');
		await expect(sections).toHaveCount(2);
		await css(sections.first(), [['padding-top', '15px'], ['padding-bottom', '15px'], ['border-bottom-width', '1px'], ['border-bottom-color', t.hairline], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '10px']]);
		await expect(sections.last()).toHaveCSS('border-bottom-width', '0px');
		await expect(worker.locator('.mod-section-title').first()).toHaveText('Runtime');
		await css(worker.locator('.mod-section-title').first(), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['text-transform', 'uppercase'], ['color', t.ink2]]);
		const packages = page.getByRole('heading', { name: 'PACKAGES', exact: true });
		await expect(packages).toBeVisible();
		const pkgHead = page.locator('.section-header-outside').filter({ has: packages });
		await expect(pkgHead.locator('.section-index')).toHaveText('02'); await expect(pkgHead.locator('.section-meta')).toHaveText('IMPORT · PURGE');
		const pkgCard = page.locator('.pkg-card');
		await css(pkgCard, [['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding-top', '2px'], ['padding-bottom', '4px']]);
		await expect(pkgCard.locator('.pkg-block')).toHaveCount(2);
		await page.evaluate(() => document.fonts.ready.then(() => undefined)); await capture(page, `v32-15-mods-${name}`);
	});
}

test('V32-15 PRESERVE list, refresh, activation, settings, import, process and screens', async ({ page }) => {
	await stub(page); await openMods(page);
	expect((await calls(page)).filter((name) => name === 'mod_host_list')).toHaveLength(1);
	const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	await expect.poll(async () => (await calls(page)).filter((name) => name === 'mod_host_list').length).toBe(2);
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click(); await expect(mod.getByText('Active', { exact: true })).toBeVisible();
	await expect.poll(async () => (await requests(page)).at(-1)?.[0]).toBe('mod_host_activate');
	await mod.getByText('Settings', { exact: true }).click(); await mod.getByRole('spinbutton', { name: 'limit' }).fill('3');
	await mod.getByRole('button', { name: 'Save settings', exact: true }).click();
	await expect.poll(async () => (await requests(page)).at(-1)).toEqual(['mod_host_set_settings', { id: 'local.example-mod', settings: { limit: 3 }, expectedRevision: 5 }]);
	await page.getByRole('button', { name: 'Import package', exact: true }).click();
	await page.getByRole('textbox', { name: 'Package path' }).fill('/tmp/pkg.json'); await page.getByRole('button', { name: 'Inspect package', exact: true }).click();
	await expect(page.getByRole('region', { name: 'Import local package', exact: true })).toContainText('local.imported-mod');
	await page.getByRole('button', { name: 'Approve and install', exact: true }).click();
	await expect(page.getByRole('region', { name: 'local.imported-mod', exact: true })).toBeVisible();
	const worker = page.getByRole('region', { name: 'local.worker', exact: true });
	await worker.getByRole('button', { name: 'Start process', exact: true }).click(); await expect(worker.getByText('Running', { exact: true })).toBeVisible();
	await worker.getByRole('button', { name: 'Pause microphone', exact: true }).click(); await expect(worker.getByText('Paused', { exact: true })).toBeVisible();
	await worker.getByRole('button', { name: 'Resume microphone', exact: true }).click(); await worker.getByRole('button', { name: 'Stop process', exact: true }).click();
	await expect(worker.getByText('Stopped', { exact: true })).toBeVisible();
	const screens = page.getByRole('region', { name: 'local.screens', exact: true });
	await screens.getByText('Screen', { exact: true }).click(); await expect(screens.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
	await expect(screens.getByRole('listitem')).toHaveCount(2);
	await screens.getByRole('listitem').filter({ hasText: 'Beta' }).getByRole('button', { name: 'Select', exact: true }).click();
	await expect(screens.getByRole('listitem').filter({ hasText: 'Beta' })).toHaveAttribute('aria-current', 'true');
	expect((await requests(page)).filter(([name]) => name === 'mod_host_screen_select')).toEqual([['mod_host_screen_select', { id: 'local.screens', screenId: 'list', expectedRevision: 7, recordId: 'r2' }]]);
});

test('V32-15 D3 uninstall and purge still require explicit confirmation', async ({ page }) => {
	await stub(page); await openMods(page);
	const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
	const trigger = mod.getByRole('button', { name: 'Uninstall', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Uninstall mod?' });
	await trigger.click(); await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(dialog).toHaveCount(0); await expect(mod).toBeVisible(); expect(await calls(page)).not.toContain('mod_host_uninstall');
	await trigger.click(); await dialog.getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(mod).toHaveCount(0);
	expect((await requests(page)).filter(([name]) => name === 'mod_host_uninstall')).toEqual([['mod_host_uninstall', { id: 'local.example-mod', expectedRevision: 4 }]]);
	await page.getByRole('textbox', { name: 'Uninstalled mod ID' }).fill('local.example-mod');
	await page.getByRole('button', { name: 'Review data purge', exact: true }).click();
	const purge = page.getByRole('button', { name: 'Permanently purge data', exact: true });
	await expect(purge).toBeVisible(); await page.getByRole('button', { name: 'Cancel purge', exact: true }).click();
	await expect(purge).toHaveCount(0); expect(await calls(page)).not.toContain('mod_host_purge');
	await page.getByRole('button', { name: 'Review data purge', exact: true }).click(); await purge.click();
	await expect.poll(async () => (await calls(page)).includes('mod_host_purge')).toBe(true);
	expect((await requests(page)).filter(([name]) => name === 'mod_host_purge')).toEqual([['mod_host_purge', { id: 'local.example-mod', expectedRevision: 5, confirmed: true }]]);
});
