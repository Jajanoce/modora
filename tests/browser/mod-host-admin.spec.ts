import { expect, test, type Page } from '@playwright/test';
import { openApp, snap, waitForHydration } from './helpers';

const v32CaptureDir = process.env.MODORA_V32_3_CAPTURES;

type AdminStub = {
	calls: string[];
	requests: [string, Record<string, unknown> | undefined][];
	error?: string;
	failCommand?: string;
};
async function stubAdmin(page: Page, label = 'main', empty = false) {
	await page.addInitScript(({ label, empty }) => {
		const stub: AdminStub = { calls: [], requests: [] };
		const schema = {
			enabled: { type: 'boolean', default: true },
			limit: { type: 'integer', min: 1, max: 3, default: 2 },
			label: { type: 'string', maxLength: 4, default: 'auto' },
			mode: { type: 'enum', values: ['basic', 'advanced'], default: 'basic' },
		};
		const candidateId = 'local.imported-mod';
		const digest = 'b'.repeat(64);
		const item = (id: string, active: boolean) => ({ id, active, version: '1.0.0', capabilities: [], settings: { enabled: true, limit: 2, label: 'auto', mode: 'basic' }, settingsSchema: schema, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' } });
		let snapshot = { revision: 4, mods: empty ? [] : [item('local.example-mod', false), item('local.other-mod', true)] };
		Object.assign(window, {
			adminStub: stub, isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label } },
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command.startsWith('mod_host_')) {
						stub.calls.push(command);
						stub.requests.push([command, args]);
					}
					if (stub.error && stub.failCommand === command) throw stub.error;
					if (command === 'mod_host_list') return structuredClone(snapshot);
					if (command === 'mod_host_inspect_import') {
						const update = String(args?.path).endsWith('update.json');
						return { id: candidateId, version: update ? '1.1.0' : '1.0.0', digest, capabilities: update ? ['example.capability'] : [],
							exclusive: update, requiresConsent: update, settingsSchema: schema };
					}
					if (['mod_host_approve_import', 'mod_host_install', 'mod_host_update', 'mod_host_set_settings', 'mod_host_uninstall', 'mod_host_purge'].includes(command)) {
						if (args?.expectedRevision !== snapshot.revision) throw 'E_CONFLICT';
						if (['mod_host_approve_import', 'mod_host_install', 'mod_host_update'].includes(command) && args.expectedDigest !== digest) throw 'E_DIGEST';
						if (command === 'mod_host_install') snapshot.mods.push(item(candidateId, false));
						if (command === 'mod_host_update') {
							if (args.capabilityConsent !== true) throw 'E_CAPABILITY';
							snapshot.mods = snapshot.mods.map((mod) => mod.id === candidateId ? { ...mod, version: '1.1.0' } : mod);
						}
						if (command === 'mod_host_set_settings') snapshot.mods = snapshot.mods.map((mod) => mod.id === args.id ? { ...mod, settings: { ...mod.settings, ...args.settings as object } } : mod);
						if (command === 'mod_host_uninstall') snapshot.mods = snapshot.mods.filter((mod) => mod.id !== args.id);
						if (command === 'mod_host_purge' && (args.confirmed !== true || snapshot.mods.some((mod) => mod.id === args.id))) throw 'E_CONFLICT';
						if (command !== 'mod_host_purge') snapshot.revision++;
						return structuredClone(snapshot);
					}
					if (command === 'mod_host_rollback') throw 'E_ROLLBACK_UNAVAILABLE';
					if (command === 'mod_host_activate' || command === 'mod_host_deactivate') {
						if (stub.error) throw stub.error;
						if (args?.expectedRevision !== snapshot.revision) throw 'E_CONFLICT';
						snapshot = { ...snapshot, revision: snapshot.revision + 1, mods: snapshot.mods.map((mod) =>
							mod.id === args.id ? { ...mod, active: command === 'mod_host_activate' } : mod) };
						return snapshot;
					}
					return undefined;
				},
			},
		});
	}, { label, empty });
}

async function goToSettings(page: Page, route: string) {
	const response = await page.goto(`/app/settings/${route}`);
	expect(response?.status(), `settings route ${route}`).toBe(200);
	await waitForHydration(page);
}

const adminCalls = (page: Page) => page.evaluate(() => (window as unknown as { adminStub: AdminStub }).adminStub.calls);
const setError = (page: Page, code: string) => page.evaluate((code) => {
	(window as unknown as { adminStub: AdminStub }).adminStub.error = code;
}, code);

test('Mods navigation and direct administration stay off until the developer opts in', async ({ page }) => {
	await stubAdmin(page);
	await openApp(page);
	await goToSettings(page, 'mods');
	await expect(page.getByRole('link', { name: 'Display', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);
	await expect(page.getByText('Enable Mods administration in Developer settings.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Import package', exact: true })).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Import local package', exact: true })).toHaveCount(0);
	expect(await adminCalls(page)).toEqual([]);
	await goToSettings(page, 'developer');
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await expect(page.getByRole('link', { name: 'Mods', exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('checkbox', { name: 'Enable Mods administration' })).toBeChecked();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'local.example-mod', exact: true })).toBeVisible();
	expect(await adminCalls(page)).toEqual(['mod_host_list']);
});

test('main window lists provenance and changes activation only after a successful host response', async ({ page }) => {
	await stubAdmin(page);
	await openApp(page);
	await goToSettings(page, 'developer');
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
	const activation = mod.getByRole('switch', { name: 'Mod activation', exact: true });
	await page.getByRole('button', { name: 'Refresh', exact: true }).focus();
	await page.keyboard.press('Tab');
	await expect(activation).toBeFocused();
	await expect(activation).toHaveCSS('outline-style', 'solid');
	await expect(activation).toHaveCSS('outline-width', '3px');
	await expect(activation).toHaveCSS('outline-offset', '3px');
	await expect(activation).not.toBeChecked();
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
	await expect(mod.getByText('local-import', { exact: true })).toBeVisible();
	await expect(mod.getByText('a'.repeat(64), { exact: true })).not.toBeVisible();
	await mod.getByText('Integrity of the exact bytes you approved', { exact: true }).click();
	await expect(mod.getByText('a'.repeat(64), { exact: true })).toBeVisible();
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(page.getByText('Active', { exact: true })).toHaveCount(2);
	await expect(activation).toBeChecked();
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
	await setError(page, 'E_CONFLICT');
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('conflicts with the current mod state');
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
	await setError(page, 'E_UNAUTHORIZED');
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('not authorized');
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
});

test('an opted-in non-main window does not invoke the administration API', async ({ page }) => {
	await stubAdmin(page, 'overlay');
	await openApp(page);
	await goToSettings(page, 'developer');
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await goToSettings(page, 'mods');
	await expect(page.getByText('Mods administration is available only in the main desktop window.')).toBeVisible();
	expect(await adminCalls(page)).toEqual([]);
});

async function openMods(page: Page) {
	await stubAdmin(page);
	await openApp(page);
	await goToSettings(page, 'developer');
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'local.example-mod', exact: true })).toBeVisible();
}

// Decorative numbers are aria-hidden and computed content only returns counter(...).
// Chromium's layout snapshot exposes the resolved glyph text without pixels or DOM changes.
async function renderedModOrdinals(page: Page) {
	const session = await page.context().newCDPSession(page);
	try {
		const { documents: [{ nodes, layout }], strings } = await session.send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
		const classIs = (index: number, name: string) => {
			const attrs = nodes.attributes?.[index] ?? [];
			return attrs.some((attr, i) => i % 2 === 0 && strings[attr] === 'class' && strings[attrs[i + 1]].split(/\s+/).includes(name));
		};
		const beforeNumbers = new Set((nodes.pseudoType?.index ?? []).filter((node, i) =>
			strings[nodes.pseudoType!.value[i]] === 'before' && classIs(nodes.parentIndex![node], 'z-num')));
		return layout.text.flatMap((text, i) => beforeNumbers.has(layout.nodeIndex[i]) && text >= 0 ? [strings[text]] : []);
	} finally {
		await session.detach();
	}
}

for (const { name, empty, regions, kinds, ordinals } of [
	{ name: 'no installed mods', empty: true, regions: [], kinds: ['packages'], ordinals: ['01'] },
	{ name: 'two installed mods', empty: false, regions: ['local.example-mod', 'local.other-mod'],
		kinds: ['card', 'integrity', 'card', 'integrity', 'packages'], ordinals: ['01', '02', '03', '04', '05'] },
]) {
	test(`T8b Mods card numbering with ${name}`, async ({ page }) => {
		await stubAdmin(page, 'main', empty);
		await goToSettings(page, 'developer');
		await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
		await page.getByRole('link', { name: 'Mods', exact: true }).click();
		const cards = page.locator('.mods-page .z-card');
		await expect(cards).toHaveClass(kinds.map(kind => new RegExp(`\\bmod-${kind}\\b`)));
		await expect(page.getByText('No installed mods.', { exact: true })).toHaveCount(empty ? 1 : 0);
		const modRegions = page.getByRole('region', { name: /^local\./ });
		await expect(modRegions).toHaveCount(regions.length);
		for (const [i, region] of regions.entries()) await expect(modRegions.nth(i)).toHaveAccessibleName(region);
		for (const number of await cards.locator('.z-card__heading .z-num').all()) await expect(number).toBeVisible();
		await expect.poll(() => renderedModOrdinals(page)).toEqual(ordinals);
		expect(await adminCalls(page)).toEqual(['mod_host_list']);
		await snap(page, `mods-card-numbering-${regions.length}.png`, { animations: 'disabled' });
	});
}

const captureDir = process.env.MODORA_SETTINGS_CAPTURES;
if (captureDir) {
	test('capture Mods administration in both themes and widths', async ({ page }) => {
		await openMods(page);
		for (const [theme, mode] of [['Light', 'day'], ['Dark', 'night']]) {
			await page.setViewportSize({ width: 1440, height: 1500 });
			await page.getByRole('link', { name: 'Display', exact: true }).click();
			await page.getByRole('group', { name: 'Color mode' }).getByRole('button', { name: theme, exact: true }).click();
			await page.getByRole('link', { name: 'Mods', exact: true }).click();
			const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
			await expect(mod.getByRole('switch', { name: 'Mod activation', exact: true })).toBeVisible();
			await mod.getByText('Settings', { exact: true }).click();
			await page.getByRole('button', { name: 'Import package', exact: true }).click();
			await page.evaluate(() => document.fonts.ready.then(() => undefined));
			await page.locator('main .page').evaluate((panel) => { panel.scrollTop = 0; });
			await page.screenshot({ animations: 'disabled', path: `${captureDir}/settings-mods-${mode}-desktop.png` });
			await page.setViewportSize({ width: 740, height: 1700 });
			await expect(mod.getByRole('switch', { name: 'Mod activation', exact: true })).toBeVisible();
			await page.locator('main .page').evaluate((panel) => { panel.scrollTop = 0; });
			await page.screenshot({ animations: 'disabled', path: `${captureDir}/settings-mods-${mode}-narrow.png` });
		}
	});
}

const requests = (page: Page) => page.evaluate(() => (window as unknown as { adminStub: AdminStub }).adminStub.requests);

async function inspectPath(page: Page, path: string) {
	await page.getByRole('button', { name: 'Import package', exact: true }).click();
	await page.getByRole('textbox', { name: 'Package path' }).fill(path);
	await page.getByRole('button', { name: 'Inspect package', exact: true }).click();
}

test('typed paths require exact-byte approval and widened-capability consent', async ({ page }) => {
	await openMods(page);
	const path = '/tmp/fixture.json';
	await inspectPath(page, path);
	const importer = page.getByRole('region', { name: 'Import local package', exact: true });
	await expect(importer.getByText('local.imported-mod', { exact: true })).toBeVisible();
	await expect(importer.getByText('b'.repeat(64))).not.toBeVisible();
	await importer.getByText('Integrity of the exact bytes you approved', { exact: true }).click();
	await expect(importer.getByText('b'.repeat(64))).toBeVisible();
	expect((await requests(page)).slice(-1)).toEqual([['mod_host_inspect_import', { path }]]);
	await page.getByRole('button', { name: 'Approve and install', exact: true }).click();
	const mod = page.getByRole('region', { name: 'local.imported-mod', exact: true });
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
	const expectedDigest = 'b'.repeat(64);
	expect((await requests(page)).slice(-2)).toEqual([
		['mod_host_approve_import', { path, expectedDigest, expectedRevision: 4 }],
		['mod_host_install', { path, expectedDigest, expectedRevision: 5 }],
	]);
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(mod.getByText('Active', { exact: true })).toBeVisible();
	const updatePath = '/tmp/update.json';
	await inspectPath(page, updatePath);
	const update = page.getByRole('button', { name: 'Approve and update', exact: true });
	await expect(update).toBeDisabled();
	await page.getByRole('checkbox', { name: 'Consent to changed capabilities' }).check();
	await update.click();
	await expect(mod.getByText(/1\.1\.0/)).toBeVisible();
	expect((await requests(page)).slice(-1)).toEqual([
		['mod_host_update', { path: updatePath, expectedDigest, expectedRevision: 8, capabilityConsent: true }],
	]);
});

test('import errors are shown without adding a package to the list', async ({ page }) => {
	await openMods(page);
	const deny = (command: string, error: string) => page.evaluate(([command, error]) => {
		Object.assign((window as unknown as { adminStub: AdminStub }).adminStub, { failCommand: command, error });
	}, [command, error]);
	await deny('mod_host_inspect_import', 'E_SCHEMA');
	await inspectPath(page, '/tmp/bad.json');
	await expect(page.getByRole('alert')).toContainText('invalid');
	await deny('mod_host_install', 'E_DIGEST');
	await page.getByRole('button', { name: 'Inspect package', exact: true }).click();
	await page.getByRole('button', { name: 'Approve and install', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('The package bytes changed');
	await expect(page.getByRole('region', { name: 'local.imported-mod', exact: true })).toHaveCount(0);
	await deny('mod_host_install', 'E_TRUST');
	await page.getByRole('button', { name: 'Inspect package', exact: true }).click();
	await page.getByRole('button', { name: 'Approve and install', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Approve this exact package');
	await expect(page.getByRole('region', { name: 'local.imported-mod', exact: true })).toHaveCount(0);
});

test('uninstalling a mod requires explicit confirmation with the captured revision and restores focus', async ({ page }) => {
	await openMods(page);
	const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
	const trigger = mod.getByRole('button', { name: 'Uninstall', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Uninstall mod?' });
	const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
	await trigger.click();
	await expect(dialog).toBeVisible(); await expect(dialog).toContainText('local.example-mod'); await expect(cancel).toBeFocused();
	if (v32CaptureDir) {
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await page.screenshot({ path: `${v32CaptureDir}/v32-3-mod-uninstall-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${v32CaptureDir}/v32-3-mod-uninstall-night.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	}
	await cancel.click();
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(mod).toHaveCount(1);
	expect(await adminCalls(page)).not.toContain('mod_host_uninstall');
	await trigger.click(); await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0); await expect(mod).toHaveCount(1);
	await trigger.click(); await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0); await expect(mod).toHaveCount(1);
	await trigger.click();
	await dialog.getByRole('button', { name: 'Uninstall', exact: true }).evaluate((el) => {
		(el as HTMLButtonElement).click(); (el as HTMLButtonElement).click();
	});
	await expect(mod).toHaveCount(0);
	expect((await requests(page)).filter(([name]) => name === 'mod_host_uninstall')).toEqual([
		['mod_host_uninstall', { id: 'local.example-mod', expectedRevision: 4 }],
	]);
	await expect.poll(() => page.evaluate(() => !!document.activeElement && document.activeElement !== document.body)).toBe(true);
});

test('declared settings enforce bounds and only a second purge confirmation deletes data', async ({ page }) => {
	await openMods(page);
	const mod = page.getByRole('region', { name: 'local.example-mod', exact: true });
	await mod.getByText('Settings', { exact: true }).click();
	await expect(mod.getByRole('checkbox', { name: 'enabled' })).toBeChecked();
	await expect(mod.getByRole('textbox', { name: 'label', exact: true })).toHaveValue('auto');
	await expect(mod.getByRole('combobox', { name: 'mode' })).toHaveValue('basic');
	const limit = mod.getByRole('spinbutton', { name: 'limit' });
	await limit.fill('4');
	await mod.getByRole('button', { name: 'Save settings', exact: true }).click();
	expect(await adminCalls(page)).not.toContain('mod_host_set_settings');
	await limit.fill('3');
	await mod.getByRole('button', { name: 'Save settings', exact: true }).click();
	await expect.poll(() => adminCalls(page)).toContain('mod_host_set_settings');
	expect((await requests(page)).at(-1)).toEqual(['mod_host_set_settings', { id: 'local.example-mod', settings: { limit: 3 }, expectedRevision: 4 }]);
	await mod.getByRole('button', { name: 'Rollback', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('No compatible previous version');
	await mod.getByRole('button', { name: 'Uninstall', exact: true }).click();
	await page.getByRole('dialog', { name: 'Uninstall mod?' }).getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(mod).toHaveCount(0);
	expect(await adminCalls(page)).not.toContain('mod_host_purge');
	await page.getByRole('textbox', { name: 'Uninstalled mod ID' }).fill('local.example-mod');
	await page.getByRole('button', { name: 'Review data purge', exact: true }).click();
	expect(await adminCalls(page)).not.toContain('mod_host_purge');
	await page.getByRole('button', { name: 'Permanently purge data', exact: true }).click();
	await expect.poll(() => adminCalls(page)).toContain('mod_host_purge');
	expect((await requests(page)).filter(([name]) => name === 'mod_host_purge')).toEqual([
		['mod_host_purge', { id: 'local.example-mod', expectedRevision: 6, confirmed: true }],
	]);
});
