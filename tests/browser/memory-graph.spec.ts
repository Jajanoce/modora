import { writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration, selectOption, snap } from './helpers';

async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9V_CAPTURES;
	if (!dir) return;
	await mkdir(dir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

const css = async (locator: Locator, entries: Record<string, string | RegExp>) => {
	for (const [property, value] of Object.entries(entries)) await expect(locator).toHaveCSS(property, value);
};

const outsideContent = (page: Page) => page.evaluate(() => {
	const content = document.querySelector('.content')!.getBoundingClientRect();
	return Array.from(document.querySelectorAll('.content *'))
		.filter((el): el is HTMLElement => el instanceof HTMLElement)
		.filter((el) => {
			const box = el.getBoundingClientRect();
			if (box.width <= 0 || box.height <= 0) return false;
			if (el.classList.contains('sr-only') || el.closest('svg')) return false;
			return box.left < content.left - 1 || box.right > content.right + 1;
		})
		.map((el) => `${el.tagName}.${el.className}: ${el.textContent?.trim().slice(0, 80)}`);
});

async function seedGraphFacts(page: Page) {
	const ids = await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const modelPath = '/src/lib/engine/embedding-version.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const { EMBEDDING_MODEL_ID } = await import(/* @vite-ignore */ modelPath);
		const base = {
			importance: 65,
			confidence: 1,
			referenceCount: 3,
			source: 'manual',
			createdAt: new Date(),
			embedding: [1, ...Array(383).fill(0)],
			embeddingModel: EMBEDDING_MODEL_ID
		};
		return await db.facts.bulkAdd(
			[
				{ ...base, content: 'Tea after dinner', category: 'user' },
				{
					...base,
					content: 'Our Friday tea ritual <b>stays plain text</b>',
					category: 'relationship'
				}
			],
			{ allKeys: true }
		);
	});
	if (!Array.isArray(ids) || ids.length !== 2) throw new Error('Failed to seed graph facts');
	return ids as number[];
}

test('brain shortcut opens the graph and empty memories lead to Facts', async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep my draft');
	await page.getByRole('button', { name: 'Open memory graph' }).click();
	await expect(page).toHaveURL(/\/app\/settings\/memory\?view=graph$/);
	await expect(page.getByRole('tab', { name: 'Graph', exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await expect(page.getByRole('heading', { name: 'No connected memories yet' })).toBeVisible();
	await page.getByRole('button', { name: 'View facts', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Memory', exact: true })).toBeVisible();
	await page.getByRole('textbox', { name: 'Memory', exact: true }).fill('An unfinished memory');
	await page.goBack();
	await expect(page.getByRole('tab', { name: 'Graph', exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await expect(page.locator('.memory-inspector')).toHaveCount(0);
	await page.getByRole('tab', { name: 'Facts', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Memory', exact: true })).toHaveValue(
		'An unfinished memory'
	);
	await expect(page.locator('.memory-graph')).toHaveCount(0);
	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
		'Keep my draft'
	);
});

for (const motion of ['reduce', 'no-preference'] as const) {
	test(`graph selection, category filters, expansion and fact navigation with ${motion} motion`, async ({
		page
	}) => {
		await page.emulateMedia({ reducedMotion: motion });
		await page.goto('/app/settings/memory');
		await waitForHydration(page);
		const ids = await page.evaluate(async () => {
			const path = '/src/lib/db/index.ts';
			const modelPath = '/src/lib/engine/embedding-version.ts';
			const { db } = await import(/* @vite-ignore */ path);
			const { EMBEDDING_MODEL_ID } = await import(/* @vite-ignore */ modelPath);
			const base = {
				importance: 65,
				confidence: 1,
				referenceCount: 3,
				source: 'manual',
				createdAt: new Date(),
				embedding: [1, ...Array(383).fill(0)],
				embeddingModel: EMBEDDING_MODEL_ID
			};
			return await db.facts.bulkAdd(
				[
					{ ...base, content: 'Tea after dinner', category: 'user' },
					{
						...base,
						content: 'Our Friday tea ritual <b>stays plain text</b>',
						category: 'relationship'
					},
					{
						...base,
						content: 'Still preparing connections',
						category: 'user',
						embedding: undefined
					}
				],
				{ allKeys: true }
			);
		});
		await page.reload();
		if (motion === 'no-preference')
			await page.evaluate(() => document.documentElement.classList.add('dark'));
		await expect(page.getByText('2 memories · 1 connection', { exact: true })).toBeVisible();
		const canvas = page.locator('.graph-container canvas');
		await expect(canvas).toBeVisible();
		expect(
			(await page.getByRole('button', { name: 'Inspect a memory', exact: true }).boundingBox())!
				.height
		).toBeGreaterThanOrEqual(32);
		await canvas.scrollIntoViewIfNeeded();
		// Click a real rendered node, not the graph library's callback.
		let point: { x: number; y: number } | null = null;
		await expect
			.poll(
				async () => {
					const previous = point;
					point = await canvas.evaluate((element: HTMLCanvasElement) => {
						const context = element.getContext('2d')!;
						const pixels = context.getImageData(0, 0, element.width, element.height).data;
						let x = 0,
							y = 0,
							count = 0;
						for (let i = 0; i < pixels.length; i += 4) {
							if (
								((pixels[i] > 240 &&
									pixels[i + 1] > 55 &&
									pixels[i + 1] < 90 &&
									pixels[i + 2] > 110 &&
									pixels[i + 2] < 145) ||
									(pixels[i] < 80 && pixels[i + 1] > 120 && pixels[i + 2] > 70 && pixels[i + 2] < 170)) &&
								pixels[i + 3] > 200
							) {
								x += (i / 4) % element.width;
								y += Math.floor(i / 4 / element.width);
								count++;
							}
						}
						return count
							? {
									x: ((x / count) * element.clientWidth) / element.width,
									y: ((y / count) * element.clientHeight) / element.height
								}
							: null;
					});
					return (
						!!point &&
						!!previous &&
						Math.abs(point.x - previous.x) < 0.5 &&
						Math.abs(point.y - previous.y) < 0.5
					);
				},
				{ timeout: 15_000 }
			)
			.toBe(true);
		await snap(page, 'memory-graph-overview.png', { animations: 'disabled' });
		await canvas.click({ position: point! });
		const detail = page.getByRole('complementary', { name: 'Memory details' });
		await expect(detail).toContainText('Our Friday tea ritual <b>stays plain text</b>');
		await expect(detail.locator('b')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Inspect a memory', exact: true })).toHaveAttribute('data-value',
			String(ids[1])
		);
		await page.getByRole('button', { name: 'Relationship', exact: true }).click();
		await expect(detail).toHaveCount(0);
		await expect(page.getByText('1 memory · 0 connections', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Relationship', exact: true }).click();
		await selectOption(page, page.getByRole('button', { name: 'Inspect a memory', exact: true }), String(ids[0]));
		await expect(detail).toContainText('Tea after dinner');
		await detail.scrollIntoViewIfNeeded();
		await snap(page, 'memory-graph-details.png', { animations: 'disabled' });
		const expand = page.getByRole('button', { name: 'Expand graph', exact: true });
		await expand.click();
		const dialog = page.getByRole('dialog', { name: 'Memory graph', exact: true });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole('complementary', { name: 'Memory details' })).toContainText(
			'Tea after dinner'
		);
		await expect
			.poll(async () => (await dialog.locator('canvas').boundingBox())!.width)
			.toBeGreaterThan(100);
		await snap(page, 'memory-graph-expanded.png', { animations: 'disabled' });
		await dialog.getByRole('complementary', { name: 'Memory details' }).scrollIntoViewIfNeeded();
		await snap(page, 'memory-graph-expanded-details.png', { animations: 'disabled' });
		await page.keyboard.press('Escape');
		await expect(dialog).not.toBeVisible();
		await expect(expand).toBeFocused();
		await expect(page.locator('.graph-container canvas')).toHaveCount(1);
		await page.getByRole('button', { name: 'Open in Facts', exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`view=facts&fact=${ids[0]}$`));
		await expect(page.locator('.records .fact-content')).toHaveText('Tea after dinner');
		await page.reload();
		await expect(page.locator('.records .fact-content')).toHaveText('Tea after dinner');
		await page.getByRole('button', { name: 'Show all facts' }).click();
		await expect(page.locator('.records .fact-content')).toHaveCount(3);
		await page.getByRole('tab', { name: 'Graph', exact: true }).click();
		await expect(page.getByText('2 memories · 1 connection', { exact: true })).toBeVisible();
		expect(
			await page.evaluate(async () => {
				const path = '/src/lib/db/index.ts';
				return (await import(/* @vite-ignore */ path)).db.facts.count();
			})
		).toBe(3);
	});
}

for (const theme of ['light', 'dark'] as const) {
	test(`T9v Memory graph composes the V3 toolbar, wide-left sections and inspector (${theme})`, async ({
		page
	}) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/memory?view=graph');
		await waitForHydration(page);
		const ids = await seedGraphFacts(page);
		await page.reload();
		await waitForHydration(page);

		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		const edge = dark ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)';
		const ink = dark ? 'rgb(236, 234, 228)' : 'rgb(22, 22, 21)';
		const l3 = dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)';
		const l1 = dark ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)';
		const plate = dark ? 'rgb(58, 57, 51)' : 'rgb(184, 179, 164)';
		const seam = dark ? 'rgb(10, 10, 9)' : 'rgb(22, 22, 21)';
		const ink3 = dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)';
		const signalText = dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)';
		const cardShadow = dark ? `${plate} 5px 5px 0px 0px` : `${plate} 5px 5px 0px 0px, ${seam} 6px 6px 0px 0px`;

		await expect(page.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p')).toHaveText(
			'What Tsuki remembers about you and about the two of you.'
		);
		await expect(page.locator('.memory-page')).toHaveCSS('max-width', '1200px');

		const tablist = page.getByRole('tablist', { name: 'Memory views' });
		await expect(tablist).toHaveCSS('border-top-width', '0px');
		await expect(tablist).toHaveCSS('border-bottom-width', '1px');
		await expect(tablist).toHaveCSS(
			'border-bottom-color',
			dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)'
		);
		await expect(tablist).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(tablist).toHaveCSS('padding', '0px');
		await expect(tablist).toHaveCSS('gap', '4px');
		await expect(tablist).toHaveCSS('border-radius', '0px');
		const graphTab = page.getByRole('tab', { name: 'Graph', exact: true });
		await expect(graphTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(graphTab).toHaveCSS('color', ink);
		await expect(graphTab).toHaveCSS('font-weight', '700');
		await expect(graphTab).toHaveCSS('border-bottom-width', '2px');
		await expect(graphTab).toHaveCSS('border-bottom-color', 'rgb(255, 90, 31)');
		await expect(graphTab).toHaveCSS('box-shadow', 'none');
		await graphTab.focus();
		await expect(graphTab).toHaveCSS(
			'outline',
			`${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`
		);
		await expect(graphTab).toHaveCSS('outline-offset', '3px');

		await expect(page.locator('.graph-view')).toHaveCSS('display', 'grid');
		const expand = page.getByRole('button', { name: 'Expand graph', exact: true });
		const reset = page.getByRole('button', { name: 'Reset view', exact: true });
		const pills = page.getByRole('group', { name: 'Graph categories' }).getByRole('button');
		await expect(pills).toHaveCount(3);
		const firstPill = pills.first();
		await expect(firstPill).toHaveCSS('height', '30px');
		await expect(firstPill).toHaveCSS('background-color', l3);
		await expect(firstPill).toHaveCSS('border-top-width', '1px');
		await expect(firstPill).toHaveCSS('border-top-color', edge);
		await expect(firstPill).toHaveCSS('box-shadow', dark ? `${plate} 3px 3px 0px 0px` : `${plate} 3px 3px 0px 0px, ${seam} 4px 4px 0px 0px`);
		await expect(firstPill).toHaveCSS('color', ink);
		await expect(firstPill.locator('.category-dot')).toHaveCSS('opacity', '1');

		const [expandBox, pillBox, resetBox] = await Promise.all([
			expand.boundingBox(),
			firstPill.boundingBox(),
			reset.boundingBox()
		]);
		expect(
			Math.abs(expandBox!.y + expandBox!.height / 2 - (pillBox!.y + pillBox!.height / 2))
		).toBeLessThanOrEqual(6);
		expect(
			Math.abs(resetBox!.y + resetBox!.height / 2 - (pillBox!.y + pillBox!.height / 2))
		).toBeLessThanOrEqual(6);
		expect(expandBox!.x).toBeLessThan(pillBox!.x);
		expect(resetBox!.x).toBeGreaterThan(pillBox!.x);

		const sections = page.locator('.graph-section, .inspector-section');
		await expect(sections).toHaveCount(2);
		const graphSection = page.locator('.graph-section');
		const inspectorSection = page.locator('.inspector-section');
		for (const entry of [
			{ section: graphSection, title: 'Memory graph', index: '01', card: '.memory-graph' },
			{ section: inspectorSection, title: 'Inspect a memory', index: '02', card: '.inspector-card' }
		]) {
			const header = entry.section.locator(':scope > .section-header-outside');
			await expect(header).toBeVisible();
			await expect(header.locator('.section-index')).toHaveText(entry.index);
			const heading = header.getByRole('heading', { name: entry.title, exact: true });
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(heading).toHaveCSS('font-size', '12px');
			await expect(heading).toHaveCSS('font-weight', '700');
			await expect(heading).toHaveCSS('letter-spacing', '1.68px');
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('color', ink);
			await expect(header.locator('.section-index')).toHaveCSS('color', signalText);
			const card = entry.section.locator(`:scope > ${entry.card}`);
			await expect(card).toHaveCount(1);
			const [headerBox, cardBox] = await Promise.all([header.boundingBox(), card.boundingBox()]);
			expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(cardBox!.y + 1);
			await expect(card).toHaveCSS('background-color', paper);
			await expect(card).toHaveCSS('border-top-width', '1px');
			await expect(card).toHaveCSS('border-top-color', edge);
			await expect(card).toHaveCSS('border-radius', '0px');
			await expect(card).toHaveCSS('box-shadow', cardShadow);
		}
		await expect(
			graphSection.locator(':scope > .section-header-outside .section-meta')
		).toHaveText('2 NODES');
		const graphCard = graphSection.locator(':scope > .memory-graph');
		await expect(graphCard).toHaveCSS('padding', '0px');
		await expect(graphCard.locator('.graph-container')).toHaveCSS('height', '340px');
		await expect(graphCard.locator('.graph-container')).toHaveCSS('background-color', l1);
		await expect(graphCard.locator('.graph-foot')).toContainText('2 memories · 1 connection');
		await expect(graphCard.locator('.graph-foot')).toHaveCSS('border-top-width', '1px');
		await expect(graphCard.locator('.graph-foot')).toHaveCSS(
			'border-top-color',
			dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)'
		);
		const inspectorCard = inspectorSection.locator(':scope > .inspector-card');
		await expect(inspectorCard.locator('.memory-picker')).toBeVisible();
		await expect(inspectorCard.locator('.empty')).toHaveCSS('border-top-style', 'dashed');
		await expect(inspectorCard.locator('.empty')).toHaveCSS(
			'border-top-color',
			dark ? 'rgba(236, 234, 228, 0.16)' : 'rgb(22, 22, 21)'
		);
		const [graphBox, inspectorBox] = await sections.evaluateAll((els) =>
			els.map((el) => el.getBoundingClientRect().toJSON())
		);
		expect(graphBox.top).toBe(inspectorBox.top);
		expect(inspectorBox.left - graphBox.right).toBeCloseTo(28, 0);
		expect(graphBox.width).toBeGreaterThan(inspectorBox.width);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-graph-${theme}`);

		await selectOption(
			page,
			page.getByRole('button', { name: 'Inspect a memory', exact: true }),
			String(ids[0])
		);
		const detail = page.getByRole('complementary', { name: 'Memory details' });
		await expect(detail).toBeVisible();
		await expect(detail).toContainText('Tea after dinner');
		await expect(inspectorCard.locator('.selected-detail')).toBeVisible();
		await expect(inspectorCard.locator('.empty')).toHaveCount(0);
		await expect(detail).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(detail).toHaveCSS('border-top-width', '0px');
		const chip = inspectorCard.locator('.memory-fact-summary .tagchip');
		await expect(chip).toHaveText('About you');
		await expect(chip).toHaveCSS('border-radius', '0px');
		await expect(chip).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(chip).toHaveCSS('font-size', '9.5px');
		await expect(chip).toHaveCSS('text-transform', 'uppercase');
		await expect(chip).toHaveCSS('background-color', l3);
		await expect(chip).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
		await expect(chip).toHaveCSS('color', signalText);
		await capture(page, `memory-graph-selected-${theme}`);

		await page.getByRole('button', { name: 'Expand graph', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Memory graph', exact: true });
		await expect(dialog).toBeVisible();
		await expect(page.locator('.expanded-memory-graph')).toHaveCSS(
			'background-color',
			dark ? 'rgb(26, 26, 24)' : 'rgb(243, 242, 238)'
		);
		await expect(dialog.locator('.inspector-card')).toBeVisible();
		await expect(dialog.locator('.graph-container')).toBeVisible();
		await capture(page, `memory-graph-modal-${theme}`);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();

		await page.setViewportSize({ width: 1040, height: 900 });
		await expect
			.poll(async () =>
				new Set(
					await sections.evaluateAll((els) =>
						els.map((el) => Math.round(el.getBoundingClientRect().left))
					)
				).size
			)
			.toBe(2);
		await page.setViewportSize({ width: 1000, height: 900 });
		await expect
			.poll(async () =>
				new Set(
					await sections.evaluateAll((els) =>
						els.map((el) => Math.round(el.getBoundingClientRect().left))
					)
				).size
			)
			.toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect
			.poll(async () =>
				new Set(
					await sections.evaluateAll((els) =>
						els.map((el) => Math.round(el.getBoundingClientRect().left))
					)
				).size
			)
			.toBe(1);
		const [graphNarrow, inspectorNarrow] = await sections.evaluateAll((els) =>
			els.map((el) => el.getBoundingClientRect().toJSON())
		);
		expect(inspectorNarrow.top).toBeGreaterThan(graphNarrow.top);
		await expect(page.locator('.graph-card .tagchip')).toHaveCount(0);
		const selectedChip = page.locator('.inspector-card .tagchip');
		await expect(selectedChip).toHaveText('About you');
		await expect(selectedChip).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(selectedChip).toHaveCSS('color', signalText);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-graph-narrow-${theme}`);
		await capture(page, `memory-graph-narrow-selected-${theme}`);
	});
}

for (const theme of ['light', 'dark'] as const) {
	test(`V32-13b1 Memory header, underline tabs with real Facts count and inline graph match V3.2 (${theme})`, async ({
		page
	}) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/memory?view=graph');
		await waitForHydration(page);
		const ids = await seedGraphFacts(page);
		await page.reload();
		await waitForHydration(page);

		const ink = dark ? 'rgb(236, 234, 228)' : 'rgb(22, 22, 21)';
		const ink2 = dark ? 'rgb(168, 165, 155)' : 'rgb(85, 82, 75)', ink3 = dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)';
		const l1 = dark ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)', l3 = dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)';
		const hairline = dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)';
		const ok = dark ? 'rgb(52, 211, 153)' : 'rgb(10, 143, 91)', okBg = dark ? 'rgba(52, 211, 153, 0.12)' : 'rgb(227, 243, 235)';
		const okText = dark ? 'rgb(52, 211, 153)' : 'rgb(6, 104, 74)';

		const header = page.locator('.page-header');
		const heading = header.getByRole('heading', { name: 'Memory', exact: true });
		await css(heading, { 'font-size': '30px', 'margin-bottom': '0px' });
		const subtitle = header.locator('p');
		await expect(subtitle).toHaveText('What Tsuki remembers about you and about the two of you.');
		await css(subtitle, { 'margin-top': '8px', 'margin-bottom': '26px', 'font-size': '13.5px', color: ink2 });

		const tablist = page.getByRole('tablist', { name: 'Memory views' });
		await css(tablist, {
			display: 'flex', gap: '4px', 'border-top-width': '0px', 'border-bottom-width': '1px', 'border-bottom-color': hairline,
			'margin-top': '4px', 'margin-bottom': '26px', 'background-color': 'rgba(0, 0, 0, 0)', padding: '0px'
		});
		const graphTab = page.getByRole('tab', { name: 'Graph', exact: true });
		const factsTab = page.getByRole('tab', { name: 'Facts', exact: true });
		await css(graphTab, {
			'background-color': 'rgba(0, 0, 0, 0)', color: ink, 'font-size': '13px', 'font-weight': '700', padding: '10px 16px',
			'border-bottom-width': '2px', 'border-bottom-color': 'rgb(255, 90, 31)', 'border-radius': '0px', 'box-shadow': 'none'
		});
		await css(factsTab, { 'background-color': 'rgba(0, 0, 0, 0)', color: ink3, 'font-weight': '500' });
		const count = factsTab.locator('.count');
		await expect(count).toHaveText('2');
		await css(count, { 'font-family': /JetBrains Mono/, 'font-size': '9.5px', 'font-weight': '600', color: ink3 });
		await factsTab.hover();
		await css(factsTab, { 'background-color': l1, color: ink });
		await page.mouse.move(0, 0);
		await capture(page, `v32-13b1-memory-${theme}`);
		await expect(page.getByText('Export memories')).toHaveCount(0);

		await graphTab.focus();
		await page.keyboard.press('ArrowRight');
		await expect(factsTab).toHaveAttribute('aria-selected', 'true');
		await expect(page).toHaveURL(/view=facts/);
		await expect(page.getByRole('tabpanel')).toContainText('Remembered facts');
		await factsTab.focus();
		await page.keyboard.press('ArrowLeft');
		await expect(graphTab).toHaveAttribute('aria-selected', 'true');
		await expect(page).toHaveURL(/view=graph/);
		await expect(page.getByText('2 memories · 1 connection', { exact: true })).toBeVisible();

		const expand = page.getByRole('button', { name: 'Expand graph', exact: true });
		const reset = page.getByRole('button', { name: 'Reset view', exact: true });
		await css(expand, { 'background-color': l3, color: ink });
		await css(reset, { 'background-color': l3, color: ink });
		const pills = page.getByRole('group', { name: 'Graph categories' }).getByRole('button');
		await expect(page.locator('.graph-view .category-toggles')).toHaveCSS('gap', '8px');
		await expect(pills.nth(0).locator('.category-dot')).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(pills.nth(1).locator('.category-dot')).toHaveCSS('background-color', ok);
		await expect(pills.nth(2).locator('.category-dot')).toHaveCSS('background-color', ink2);
		await expect(page.locator('.graph-section > .section-header-outside .section-meta')).toHaveCSS('font-weight', '700');
		await css(page.locator('.graph-stats'), { 'font-family': /Rubik/, 'font-size': '12px' });
		const inspectorCard = page.locator('.inspector-card');
		await expect(inspectorCard).toHaveCSS('gap', '16px');
		const picker = inspectorCard.locator('.memory-picker');
		await css(picker, { 'font-weight': '700', 'letter-spacing': '1.4px' });
		await expect(inspectorCard.locator('.empty b')).toHaveCSS('color', ink);

		await selectOption(
			page,
			page.getByRole('button', { name: 'Inspect a memory', exact: true }),
			String(ids[1])
		);
		const detail = page.getByRole('complementary', { name: 'Memory details' });
		await expect(detail).toContainText('Our Friday tea ritual <b>stays plain text</b>');
		const content = detail.locator('.memory-fact-summary .fact-content');
		await expect(content).toHaveCSS('font-size', '13.5px');
		expect(
			await content.evaluate(
				(el) => parseFloat(getComputedStyle(el).lineHeight) / parseFloat(getComputedStyle(el).fontSize)
			)
		).toBeCloseTo(1.55, 2);
		const meta = detail.locator('.metadata');
		await css(meta, { 'font-size': '10px', 'letter-spacing': '0.4px' });
		const chip = detail.locator('.memory-fact-summary .tagchip');
		await expect(chip).toHaveText('Relationship');
		await css(chip, { 'background-color': okBg, 'border-top-color': ok, color: okText });
		const dl = detail.locator('dl');
		await css(dl, { 'row-gap': '9px', 'column-gap': '18px', 'font-size': '13px' });
		await css(dl.locator('dt').first(), { 'font-weight': '700', 'letter-spacing': '1.4px' });
		await capture(page, `v32-13b1-memory-selected-${theme}`);
	});
}

test('V32-13b1 PRESERVE graph filter/reset, inspector close, Facts navigation, D4 and expanded graph', async ({
	page
}) => {
	const preserveDir = process.env.MODORA_V32_13B1_PRESERVE;
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/memory?view=graph');
	await waitForHydration(page);
	const ids = await seedGraphFacts(page);
	await page.reload();
	await waitForHydration(page);

	const relationship = page.getByRole('button', { name: 'Relationship', exact: true });
	await relationship.click();
	await expect(page.getByText('1 memory · 0 connections', { exact: true })).toBeVisible();
	await relationship.click();
	await expect(page.getByText('2 memories · 1 connection', { exact: true })).toBeVisible();

	const picker = page.getByRole('button', { name: 'Inspect a memory', exact: true });
	const detail = page.getByRole('complementary', { name: 'Memory details' });
	await selectOption(page, picker, String(ids[0]));
	await expect(detail).toBeVisible();
	await page.getByRole('button', { name: 'Close memory details', exact: true }).focus();
	await page.keyboard.press('Enter');
	await expect(detail).toHaveCount(0);
	await expect(picker).toHaveAttribute('data-value', '');
	await selectOption(page, picker, String(ids[1]));
	await expect(detail).toBeVisible();
	await page.getByRole('button', { name: 'Reset view', exact: true }).click();
	await expect(detail).toHaveCount(0);
	await expect(picker).toHaveAttribute('data-value', '');
	await selectOption(page, picker, String(ids[0]));
	await page.getByRole('button', { name: 'Open in Facts', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`view=facts&fact=${ids[0]}$`));
	await expect(page.locator('.records .fact-content')).toHaveText('Tea after dinner');
	await page.reload();
	await expect(page.locator('.records .fact-content')).toHaveText('Tea after dinner');
	const persisted = await page.locator('.records .fact-content').innerText();
	await page.getByRole('button', { name: 'Show all facts' }).click();
	await expect(page.locator('.records .fact-content')).toHaveCount(2);
	const factsShown = await page.locator('.records .fact-content').count();
	await expect(page.getByText('Export memories')).toHaveCount(0);
	await page.getByRole('tab', { name: 'Settings', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Memory storage', exact: true })).toBeVisible();
	await expect(page.getByText('Export memories')).toHaveCount(0);
	await page.getByRole('tab', { name: 'Graph', exact: true }).click();
	await expect(page.getByText('2 memories · 1 connection', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Expand graph', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Memory graph', exact: true });
	await expect(dialog).toBeVisible();
	await expect
		.poll(async () => (await dialog.locator('canvas').boundingBox())!.width)
		.toBeGreaterThan(100);
	const expanded = await dialog.evaluate((root) => {
		const pick = (selector: string, props: string[]) => {
			const el = root.querySelector(selector);
			if (!el) throw new Error(selector);
			const style = getComputedStyle(el);
			return Object.fromEntries(props.map((prop) => [prop, style.getPropertyValue(prop)]));
		};
		return {
			background: getComputedStyle(root).getPropertyValue('background-color'),
			title: pick('.expanded-memory-title', ['color', 'font-size', 'font-weight']),
			close: pick('header .btn-icon', ['width', 'height', 'background-color', 'border-top-width', 'border-top-color', 'box-shadow']),
			controlsGap: pick('.memory-graph-shell.expanded .category-toggles', ['gap']),
			pill: pick('.memory-graph-shell.expanded .category-toggles .btn', ['height', 'background-color', 'color', 'box-shadow']),
			dot: pick('.memory-graph-shell.expanded .category-dot', ['background-color', 'opacity']),
			meta: pick('.memory-graph-shell.expanded .section-meta', ['font-weight', 'font-size']),
			stats: pick('.memory-graph-shell.expanded .graph-stats', ['font-family', 'font-size']),
			picker: pick('.memory-graph-shell.expanded .memory-picker', ['font-weight', 'letter-spacing']),
			inspector: pick('.memory-graph-shell.expanded .inspector-card', ['gap', 'padding', 'border-top-width']),
			reset: pick('.memory-graph-shell.expanded .controls > .btn', ['background-color', 'color'])
		};
	});
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	const snapshot = { expanded, persisted, factsShown, closeCleared: true, resetCleared: true, filtersRestored: true, exportAbsent: true };
	if (preserveDir) {
		await mkdir(preserveDir, { recursive: true });
		writeFileSync(`${preserveDir}/memory-preserve.json`, `${JSON.stringify(snapshot, null, 2)}\n`);
	}
});
