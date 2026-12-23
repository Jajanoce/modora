import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_14_CAPTURES;
const themes = {
	day: { scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', danger: 'rgb(217, 56, 41)', errorSurface: 'rgb(252, 235, 236)', errorText: 'rgb(193, 0, 7)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', segShadow: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px', btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px' },
	night: { scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', inEdge: 'rgba(236, 234, 228, 0.16)', danger: 'rgb(217, 56, 41)', errorSurface: 'rgb(48, 18, 20)', errorText: 'rgb(255, 119, 122)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', segShadow: 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px', btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px' }
} as const;
const css = async (l: Locator, e: Array<[string, string | RegExp]>) => { for (const [p, v] of e) await expect(l).toHaveCSS(p, v); };
function capture(page: Page, name: string) { if (!captureDir) return; mkdirSync(captureDir, { recursive: true }); return page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` }); }
const facts = (page: Page): Promise<string[]> => page.evaluate(async () => { const path = '/src/lib/db/index.ts'; const { db } = await import(/* @vite-ignore */ path); return (await db.facts.toArray()).map((f: { content: string }) => f.content).sort(); });
const seedFact = (page: Page, content: string) => page.evaluate(async (content) => { const path = '/src/lib/db/index.ts'; const { db } = await import(/* @vite-ignore */ path); await db.facts.add({ content, category: 'user', importance: 50, confidence: 1, source: 'manual', createdAt: new Date(), referenceCount: 0 }); }, content);

for (const [name, t] of Object.entries(themes)) {
	test(`V32-14 Data Management matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1100 }); await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/data'); await waitForHydration(page);
		const save = await page.evaluate(async () => { const path = '/src/lib/db/export.ts'; const { exportSave } = await import(/* @vite-ignore */ path); return JSON.stringify(await exportSave()); });
		await css(page.getByRole('heading', { name: 'Data Management', exact: true }), [['font-size', '30px'], ['color', t.ink]]);
		const subtitle = page.locator('.data-management .page-header p'); await expect(subtitle).toContainText('Export your data as a save file'); await css(subtitle, [['color', t.ink2], ['font-size', '13.5px']]);
		await css(page.locator('.data-management .cols'), [['display', 'grid'], ['column-gap', '28px'], ['grid-template-columns', /^\d+(\.\d+)?px \d+(\.\d+)?px$/]]);
		const sections = page.locator('.data-management .settings-section'); await expect(sections).toHaveCount(3);
		const headings = sections.locator(':scope > header h3'); await expect(headings).toHaveText(['Export Save', 'Import Save', 'Clear All Data']);
		await css(headings.first(), [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['font-weight', '700'], ['text-transform', 'uppercase'], ['color', t.ink]]);
		expect(await headings.evaluateAll((els) => els.map((el) => { const s = getComputedStyle(el, '::before'); return [s.content, s.color, s.fontSize, s.fontWeight]; }))).toEqual(['01', '02', '03'].map((n) => [`"${n}"`, t.signalText, '11px', '700']));
		const cards = sections.locator(':scope > .settings-group'); await expect(cards).toHaveCount(3);
		for (const card of await cards.all()) await css(card, [['background-color', t.l2], ['border-top-width', '2px'], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding', '18px'], ['border-radius', '0px']]);
		const copy = page.locator('.data-management .card-text'); await expect(copy).toHaveCount(3); await css(copy.first(), [['color', t.ink2], ['font-size', '13px']]);
		const info = page.locator('.data-management .dialog-info'); await expect(info).toContainText('Save files stay on your machine.'); await expect(info).toContainText('not provider keys or settings'); await expect(info).not.toContainText('.modora'); await expect(info).not.toContainText('include your provider keys'); await css(info, [['background-color', t.l3], ['color', t.ink2], ['padding', '11px 12px']]);
		const drop = page.locator('.data-management .drop'); await expect(drop).toContainText('No file selected'); await expect(drop.getByRole('button', { name: /Choose file/ })).toBeVisible(); await css(drop, [['border-top-style', 'dashed'], ['border-top-color', t.inEdge], ['padding', '16px 18px'], ['font-family', /JetBrains Mono/], ['color', t.ink3]]);
		await page.getByLabel('Import save file').setInputFiles({ name: 'parity.json', mimeType: 'application/json', buffer: Buffer.from(save) }); await expect(page.getByText('Save File Preview', { exact: true })).toBeVisible();
		const preview = page.locator('.data-management .import-preview'); await css(preview, [['background-color', t.l3], ['border-top-color', t.inEdge], ['box-shadow', t.segShadow], ['padding', '12px'], ['gap', '12px']]);
		const details = preview.locator('.preview-details'); await css(details, [['display', 'grid'], ['gap', '9px 18px'], ['font-size', '13px']]); await expect(details.locator('.preview-row')).toHaveCount(3);
		await css(details.locator('.label').first(), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['text-transform', 'uppercase'], ['color', t.ink3]]); await css(details.locator('.value').first(), [['color', t.ink]]);
		const modeLabel = preview.locator('.field-label'); await expect(modeLabel).toHaveText('Import mode'); await css(modeLabel, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['text-transform', 'uppercase'], ['color', t.ink3]]); const modes = preview.locator('.mode-option'); await expect(modes).toHaveCount(2);
		for (const mode of await modes.all()) await css(mode, [['background-color', t.l2], ['border-top-color', t.inEdge], ['padding', '9px 10px'], ['display', 'flex'], ['gap', '9px'], ['color', t.ink2], ['font-size', '12.5px']]);
		await css(modes.first().locator('.mc-box'), [['width', '16px'], ['height', '16px'], ['background-color', t.signal], ['border-top-color', t.actEdge]]); await css(modes.first().locator('.mode-label'), [['color', t.ink]]); await css(modes.first().locator('.mode-description'), [['color', t.ink3]]);
		const importButton = preview.getByRole('button', { name: 'Import', exact: true }); await css(importButton, [['height', '30px'], ['background-color', t.signal], ['color', t.onSignal], ['font-size', '11.5px'], ['font-weight', '700']]); await css(preview.getByRole('button', { name: 'Cancel', exact: true }), [['height', '30px'], ['background-color', t.l3], ['color', t.ink]]);
		const clearCopy = page.locator('.data-management .clear-copy'); await expect(clearCopy).toContainText('This cannot be undone.'); await css(clearCopy, [['max-width', '760px']]); await css(clearCopy.locator('b'), [['color', t.ink]]);
		await page.getByRole('button', { name: 'Clear All Data', exact: true }).click();
		const warn = page.locator('.data-management .confirm-message'); await expect(warn).toBeVisible(); await css(warn, [['background-color', t.errorSurface], ['border-top-color', t.danger], ['color', t.errorText], ['padding', '11px 12px'], ['display', 'flex'], ['gap', '10px'], ['align-items', 'flex-start']]);
		await css(warn.getByRole('button', { name: 'Cancel', exact: true }), [['height', '30px']]); await css(warn.getByRole('button', { name: 'Yes, Delete Everything', exact: true }), [['height', '30px']]);
		await capture(page, `v32-14-data-clear-${name}`); await warn.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(warn).toHaveCount(0); await capture(page, `v32-14-data-${name}`);
		const reload = page.waitForEvent('load'); await importButton.click();
		const banner = page.locator('.data-management .success-message'); await expect(banner).toBeVisible(); await css(banner, [['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.btnShadow], ['padding', '9px 12px 9px 14px'], ['font-size', '12.5px'], ['color', t.ink2]]);
		await reload;
	});
}

test('V32-14 PRESERVE Data export, import modes, validation and clear confirmation', async ({ page }) => {
	await page.goto('/app/settings/data'); await waitForHydration(page);
	await seedFact(page, 'Alpha fact'); await page.evaluate(() => localStorage.setItem('modora-v32-14-marker', 'keep'));
	const state = async () => ({ facts: await facts(page), marker: await page.evaluate(() => localStorage.getItem('modora-v32-14-marker')) });
	await expect.poll(() => facts(page)).toEqual(['Alpha fact']);
	const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download Save File' }).click(); const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/^modora-save-.*\.json$/);
	const raw = await readFile((await download.path())!, 'utf8'); const parsed = JSON.parse(raw);
	expect(parsed.version).toBe('2.0'); expect(parsed.data.facts.map((f: { content: string }) => f.content)).toEqual(['Alpha fact']);
	expect(await page.evaluate(async (json) => { const path = '/src/lib/db/export.ts'; const { validateSaveFile } = await import(/* @vite-ignore */ path); return validateSaveFile(json) !== null; }, parsed)).toBe(true);
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	const file = page.getByLabel('Import save file');
	await file.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') }); await expect(page.getByText('Invalid save file format')).toBeVisible(); await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	await file.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('not json') }); await expect(page.getByText('Failed to parse JSON file')).toBeVisible();
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	await page.evaluate(async () => { const path = '/src/lib/db/index.ts'; const { db } = await import(/* @vite-ignore */ path); await db.facts.clear(); await db.facts.add({ content: 'Beta fact', category: 'user', importance: 50, confidence: 1, source: 'manual', createdAt: new Date(), referenceCount: 0 }); });
	await file.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(raw) }); await expect(page.getByText('Save File Preview', { exact: true })).toBeVisible();
	await page.getByRole('radio', { name: /Merge/ }).check(); await expect(page.getByRole('radio', { name: /Merge/ })).toBeChecked();
	let reload = page.waitForEvent('load'); await page.getByRole('button', { name: 'Import', exact: true }).click(); await reload; await waitForHydration(page);
	expect(await state()).toEqual({ facts: ['Alpha fact', 'Beta fact'], marker: 'keep' });
	await page.getByLabel('Import save file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(raw) }); await expect(page.getByText('Save File Preview', { exact: true })).toBeVisible(); await expect(page.getByRole('radio', { name: /Replace/ })).toBeChecked();
	reload = page.waitForEvent('load'); await page.getByRole('button', { name: 'Import', exact: true }).click(); await reload; await waitForHydration(page);
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	await page.getByRole('button', { name: 'Clear All Data', exact: true }).click(); const confirm = page.getByRole('button', { name: 'Yes, Delete Everything', exact: true }); await expect(confirm).toBeVisible();
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	await page.locator('.confirm-actions').getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(confirm).toHaveCount(0);
	expect(await state()).toEqual({ facts: ['Alpha fact'], marker: 'keep' });
	await page.getByRole('button', { name: 'Clear All Data', exact: true }).click(); await expect(confirm).toBeVisible();
	reload = page.waitForEvent('load'); await confirm.click(); await reload; await waitForHydration(page);
	expect(await state()).toEqual({ facts: [], marker: null });
});
