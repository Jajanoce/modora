import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration, selectOption } from './helpers';

const captureDir = process.env.MODORA_V32_13B2_CAPTURES;
const preserveDir = process.env.MODORA_V32_13B2_PRESERVE;

const themes = {
	day: { scheme: 'light', paper: 'rgb(255, 255, 255)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink3: 'rgb(127, 123, 114)', l3: 'rgb(243, 242, 238)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signalText: 'rgb(192, 58, 7)', ok: 'rgb(10, 143, 91)', okBg: 'rgb(227, 243, 235)', okText: 'rgb(6, 104, 74)', onSignal: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', paper: 'rgb(42, 42, 39)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink3: 'rgb(124, 121, 111)', l3: 'rgb(53, 53, 48)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signalText: 'rgb(255, 122, 71)', ok: 'rgb(52, 211, 153)', okBg: 'rgba(52, 211, 153, 0.12)', okText: 'rgb(52, 211, 153)', onSignal: 'rgb(17, 17, 16)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;

const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};

function screenshot(page: Page, name: string) {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	return page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
}

async function seedFacts(page: Page, count = 2) {
	const contents = await page.evaluate(async (count) => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		return await db.facts.bulkAdd(
			Array.from({ length: count }, (_, i) => ({
				content: `Memory ${String(i).padStart(2, '0')}`,
				category: i % 2 ? 'relationship' : 'user',
				importance: 65,
				confidence: 0.8,
				referenceCount: 0,
				source: 'manual',
				createdAt: new Date(2026, 0, 1 + i)
			})),
			{ allKeys: true }
		);
	}, count);
	if (!Array.isArray(contents) || contents.length !== count) throw new Error('Failed to seed facts');
	return contents as number[];
}

const storedFacts = (page: Page) => page.evaluate(async () => {
	const path = '/src/lib/services/storage/memory.ts';
	return (await import(/* @vite-ignore */ path)).getFacts();
});

for (const [name, t] of Object.entries(themes)) {
	test(`V32-13b2 Facts cards, filters, pager and form match V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1300 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/memory?view=facts');
		await waitForHydration(page);
		await seedFacts(page);
		await page.reload();
		await waitForHydration(page);
		const view = page.locator('.facts-view');
		const sections = view.locator('.settings-section');
		await expect(sections).toHaveCount(2);
		const factsSection = sections.nth(0);
		const addSection = sections.nth(1);
		await expect(factsSection.getByRole('heading', { name: 'Remembered facts', exact: true })).toBeVisible();
		await expect(addSection.getByRole('heading', { name: 'Add a memory', exact: true })).toBeVisible();
		const meta = factsSection.locator(':scope > header .section-meta');
		await expect(meta).toHaveText('2 SAVED');
		await css(meta, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		for (const [section, hint] of [[factsSection, 'Stored on this device.'], [addSection, 'Save something you want your companion to know.']] as const) {
			const card = section.locator(':scope > .settings-group');
			const [headerBox, cardBox] = await Promise.all([section.locator(':scope > header').boundingBox(), card.boundingBox()]);
			expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(cardBox!.y + 1);
			await css(card, [['background-color', t.paper], ['border-top-width', '2px'], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow], ['padding', '18px'], ['display', 'flex'], ['row-gap', '16px']]);
			const note = card.locator(':scope > .field-hint').first();
			await expect(note).toContainText(hint);
			await css(note, [['font-size', '12px'], ['color', t.ink3], ['margin-top', '0px']]);
		}
		const filters = factsSection.locator('.facts-filters');
		await css(filters, [['display', 'flex'], ['gap', '14px'], ['align-items', 'flex-end']]);
		const filterLabels = filters.locator(':scope > label');
		await expect(filterLabels).toHaveCount(2);
		const [fa, fb] = await filterLabels.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(fa.top).toBe(fb.top);
		expect(fb.left - fa.right).toBeCloseTo(14, 0);
		await css(filters.getByRole('searchbox'), [['height', '36px'], ['background-color', t.l3], ['font-family', /^Rubik/], ['font-size', '13px']]);
		await css(filters.getByRole('button', { name: 'Category', exact: true }), [['height', '36px'], ['background-color', t.l3], ['font-size', '13px']]);
		const items = factsSection.locator('.records .fact-item');
		await expect(items).toHaveCount(2);
		for (const item of await items.all()) await css(item, [['background-color', t.l3], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['padding', '11px 12px'], ['row-gap', '9px']]);
		const newest = items.first();
		await css(newest.locator('.fact-content'), [['font-size', '13px'], ['color', t.ink]]);
		expect(await newest.locator('.fact-content').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) / parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(1.5, 2);
		await css(newest.locator('.metadata'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['color', t.ink3], ['letter-spacing', '0.4px']]);
		const relChip = newest.locator('.tagchip.ok');
		await expect(relChip).toHaveText('Relationship');
		await expect(items.nth(1).locator('.tagchip.sig')).toHaveText('About you');
		const del = newest.locator('.react-ghost');
		await expect(del).toHaveText('Delete');
		await expect(del.locator('svg')).toHaveCount(1);
		await css(del, [['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-width', '0px'], ['font-family', /JetBrains Mono/], ['font-size', '10px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		const pager = factsSection.locator('.settings-group .mem-pager');
		await expect(pager.locator('span')).toHaveText('2 facts · Page 1 of 1');
		await css(pager, [['border-top-width', '1px'], ['border-top-color', t.hairline], ['padding-top', '10px'], ['color', t.ink3], ['display', 'flex']]);
		for (const label of ['Previous', 'Next']) {
			const button = pager.getByRole('button', { name: label, exact: true });
			await expect(button).toBeDisabled();
			await css(button, [['height', '30px'], ['background-color', t.l3], ['font-size', '11.5px']]);
		}
		const form = addSection.locator('form');
		await css(form, [['display', 'flex'], ['row-gap', '16px']]);
		await css(form.getByRole('textbox', { name: 'Memory', exact: true }), [['min-height', '110px'], ['background-color', t.l3], ['font-family', /^Rubik/], ['font-size', '13px']]);
		await expect(form.locator('label')).toHaveCount(3);
		await expect(form.locator('.filters')).toHaveCSS('display', 'grid');
		expect(await form.locator('.filters').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
		expect((await form.getByRole('slider', { name: 'Importance', exact: true }).boundingBox())!.width).toBeCloseTo((await form.getByRole('button', { name: 'Memory category', exact: true }).boundingBox())!.width, 0);
		await css(form.locator('.slider-val'), [['font-family', /JetBrains Mono/], ['font-weight', '700'], ['font-size', '11.5px'], ['background-color', t.l3], ['border-top-width', '1px'], ['border-radius', '0px']]);
		await css(form.getByRole('slider', { name: 'Importance', exact: true }), [['height', '20px'], ['background-color', 'rgba(0, 0, 0, 0)']]);
		const add = form.getByRole('button', { name: 'Add memory', exact: true });
		await expect(add).toBeDisabled();
		await expect(add.locator('svg')).toHaveCount(1);
		await css(add, [['height', '36px'], ['background-color', 'rgb(255, 90, 31)'], ['color', t.onSignal]]);
		await expect(view.getByText('Export memories')).toHaveCount(0);
		await screenshot(page, `v32-13b2-facts-${name}`);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await filterLabels.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))).size).toBe(2);
		await screenshot(page, `v32-13b2-facts-narrow-${name}`);
	});
}

test('V32-13b2 PRESERVE Facts CRUD, filters, pagination, selection and D4', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	const ids = await seedFacts(page, 26);
	await page.reload();
	await waitForHydration(page);
	const rows = page.locator('.records li');
	const pagerText = async () => (await page.locator('.pagination span').first().innerText()).replace(/\s+/g, ' ').trim();
	await expect(rows).toHaveCount(25);
	const page1Order = await page.locator('.records .fact-content').allInnerTexts();
	const pagerPage1 = await pagerText();
	await page.getByRole('searchbox').fill('Memory 01');
	await expect(rows).toHaveCount(1);
	const searchRows = await page.locator('.records .fact-content').allInnerTexts();
	await page.getByRole('searchbox').fill('');
	await selectOption(page, page.getByRole('button', { name: 'Category', exact: true }), 'relationship');
	await expect(rows).toHaveCount(13);
	const categoryFirst = await page.locator('.records .fact-content').first().innerText();
	await selectOption(page, page.getByRole('button', { name: 'Category', exact: true }), 'all');
	await expect(rows).toHaveCount(25);
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(rows).toHaveCount(1);
	const page2Rows = await page.locator('.records .fact-content').allInnerTexts();
	const pagerPage2 = await pagerText();
	await page.goto(`/app/settings/memory?view=facts&fact=${ids[10]}`);
	await waitForHydration(page);
	await expect(rows).toHaveCount(1);
	const selectedRows = await page.locator('.records .fact-content').allInnerTexts();
	await page.getByRole('button', { name: 'Show all facts', exact: true }).click();
	await expect(rows).toHaveCount(25);
	const showAllRows = await page.locator('.records .fact-content').count();
	const target = page.locator('.records li').filter({ hasText: 'Memory 25' });
	await target.getByRole('button', { name: 'Delete', exact: true }).click();
	const confirmGroup = page.getByRole('group', { name: 'Confirm memory deletion' });
	await expect(confirmGroup).toBeVisible();
	const confirmText = (await confirmGroup.innerText()).replace(/\s+/g, ' ').trim();
	await confirmGroup.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(confirmGroup).toHaveCount(0);
	const afterCancel = { rows: await rows.count(), db: (await storedFacts(page)).length };
	await target.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('button', { name: 'Delete memory', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Memory deleted.');
	await expect(rows).toHaveCount(25);
	const afterDelete = { db: (await storedFacts(page)).length, removed: await page.getByText('Memory 25', { exact: true }).count(), pager: await pagerText() };
	await page.getByRole('textbox', { name: 'Memory', exact: true }).fill('Preserved memory');
	await selectOption(page, page.getByRole('button', { name: 'Memory category', exact: true }), 'relationship');
	await page.getByRole('button', { name: 'Add memory', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Memory saved.');
	const added = (await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const rows = (await db.facts.toArray()) as Array<{ content: string; category: string; importance: number; confidence: number; source?: string }>;
		const fact = rows.find((item) => item.content === 'Preserved memory');
		return fact ? { content: fact.content, category: fact.category, importance: fact.importance, confidence: fact.confidence, source: fact.source } : null;
	}))!;
	const addedCleared = await page.getByRole('textbox', { name: 'Memory', exact: true }).inputValue();
	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('.records')).toContainText('Preserved memory');
	const reloaded = { rows: await rows.count(), pager: await pagerText(), db: (await storedFacts(page)).length };
	const exportAbsent = (await page.getByText('Export memories').count()) === 0;
	const snapshot = { page1Order, pagerPage1, searchRows, categoryFirst, page2Rows, pagerPage2, selectedRows, showAllRows, confirmText, afterCancel, afterDelete, added, addedCleared, reloaded, exportAbsent };
	if (preserveDir) {
		mkdirSync(preserveDir, { recursive: true });
		writeFileSync(`${preserveDir}/facts-preserve.json`, `${JSON.stringify(snapshot, null, 2)}\n`);
	}
});
