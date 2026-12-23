import { mkdir } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { waitForHydration, selectOption, snap } from './helpers';

const STYLE_MARKERS = [
	'.graph-view',
	'.memory-graph-shell',
	'.memory-inspector',
	'.memory-fact-summary',
	'.parser-test',
	'.expanded-memory-graph'
];

async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9V_CAPTURES;
	if (!dir) return;
	await mkdir(dir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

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

async function seedMemoryData(page: Page) {
	const seeded = await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const base = {
			importance: 65,
			confidence: 1,
			referenceCount: 3,
			source: 'manual',
			createdAt: new Date(),
			embedding: undefined
		};
		const factIds = await db.facts.bulkAdd(
			[
				{ ...base, content: 'I prefer tea to coffee.', category: 'user' },
				{ ...base, content: 'We share a Friday tea ritual.', category: 'relationship' }
			],
			{ allKeys: true }
		);
		const sessionId = await db.sessions.add({
			startedAt: new Date(),
			endedAt: new Date(),
			messageCount: 1,
			summary: 'We talked about tea.',
			keyTopics: ['tea']
		});
		await db.conversationTurns.add({
			sessionId,
			role: 'user',
			content: 'A saved turn',
			createdAt: new Date()
		});
		return { factIds, sessionId };
	});
	if (
		!Array.isArray(seeded.factIds) ||
		seeded.factIds.length !== 2 ||
		typeof seeded.sessionId !== 'number'
	)
		throw new Error('Failed to seed memory data');
	return seeded as { factIds: number[]; sessionId: number };
}

async function styleOrderProbe(page: Page, selectors: Record<string, string[]>) {
	return page.evaluate(
		({ selectors, markers }) => {
			const styles = Array.from(document.querySelectorAll('style'));
			const own = styles.filter((sheet) =>
				markers.some((marker) => sheet.textContent?.includes(marker))
			);
			if (!own.length) throw new Error('Memory page style tags not found');
			const others = styles.filter((sheet) => !own.includes(sheet));
			const read = () => {
				const result: Record<string, string[] | null> = {};
				for (const [selector, props] of Object.entries(selectors)) {
					const el = document.querySelector(selector);
					if (!el) {
						result[selector] = null;
						continue;
					}
					const css = getComputedStyle(el);
					result[selector] = props.map((prop) => css.getPropertyValue(prop));
				}
				return result;
			};
			for (const sheet of [...others, ...own]) document.head.appendChild(sheet);
			const afterOthers = read();
			for (const sheet of [...own, ...others]) document.head.appendChild(sheet);
			const beforeOthers = read();
			return { afterOthers, beforeOthers };
		},
		{ selectors, markers: STYLE_MARKERS }
	);
}

async function facts(page: import('@playwright/test').Page) {
	return page.evaluate(async () => {
		const path = '/src/lib/services/storage/memory.ts';
		return (await import(/* @vite-ignore */ path)).getFacts();
	});
}

test('manual memory persists, is retrieved, and requires confirmation to delete', async ({
	page
}) => {
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	await expect(page.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible();
	await page
		.getByRole('textbox', { name: 'Memory', exact: true })
		.fill('I prefer tea to coffee. <script>bad()</script>');
	await page.getByRole('button', { name: 'Add memory', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Memory saved.');
	expect((await facts(page))[0].content).toContain('<script>bad()</script>');
	await page.reload();
	await expect(page.locator('.fact-content')).toHaveText(
		'I prefer tea to coffee. <script>bad()</script>'
	);
	await page.getByRole('searchbox').fill('coffee');
	await snap(page, 'memory-facts.png');
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	expect(await facts(page)).toHaveLength(1);
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	expect(await facts(page)).toHaveLength(1);
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('button', { name: 'Delete memory', exact: true }).click();
	await expect(page.getByText('No memories match these filters.')).toBeVisible();
	expect(await facts(page)).toHaveLength(0);
});

test('tabs show saved data and parser samples never persist state', async ({ page }) => {
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	await expect(page.getByRole('tab', { name: 'Facts', exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const id = await db.sessions.add({
			startedAt: new Date(),
			messageCount: 1,
			summary: 'We talked about tea.',
			keyTopics: ['tea']
		});
		await db.conversationTurns.add({
			sessionId: id,
			role: 'user',
			content: 'A saved turn',
			createdAt: new Date()
		});
	});
	await page.getByRole('tab', { name: 'Sessions', exact: true }).click();
	await page.getByRole('tab', { name: 'Current', exact: true }).click();
	await expect(page.getByText('A saved turn', { exact: true })).toBeVisible();
	await page.getByRole('tab', { name: 'Saved', exact: true }).click();
	await expect(page.getByText('We talked about tea.', { exact: true })).toBeVisible();
	await page.getByRole('tab', { name: 'Settings', exact: true }).click();
	await page.getByText('Advanced', { exact: true }).click();
	await page.getByRole('tab', { name: 'State', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Character state', exact: true })).toBeVisible();
	const before = await facts(page);
	await page.getByRole('tab', { name: 'Parser test', exact: true }).click();
	await page.getByRole('button', { name: 'Parse sample', exact: true }).click();
	await expect(page.getByLabel('Parser result')).toContainText('newMemory');
	expect(await facts(page)).toEqual(before);
});

test('latest persisted session remains inspectable after reload and fact pagination stays bounded', async ({
	page
}) => {
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	await expect(page.getByRole('tab', { name: 'Facts', exact: true })).toBeVisible();
	await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const id = await db.sessions.add({
			startedAt: new Date(),
			endedAt: new Date(),
			messageCount: 1,
			summary: '',
			keyTopics: []
		});
		await db.conversationTurns.add({
			sessionId: id,
			role: 'user',
			content: 'Most recent saved conversation',
			createdAt: new Date()
		});
		await db.facts.bulkAdd(
			Array.from({ length: 26 }, (_, i) => ({
				content: `Memory ${i}`,
				category: 'user',
				importance: 50,
				confidence: 1,
				source: 'manual',
				createdAt: new Date(i),
				referenceCount: 0
			}))
		);
	});
	await page.reload();
	const factCount = page.getByRole('tab', { name: 'Facts', exact: true }).locator('.count');
	await expect(factCount).toHaveText('26');
	await expect(page.locator('.fact-content')).toHaveCount(25);
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(page.locator('.fact-content')).toHaveCount(1);
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('button', { name: 'Delete memory', exact: true }).click();
	await expect(page.locator('.fact-content')).toHaveCount(25);
	await expect(factCount).toHaveText('25');
	await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
	await page.getByRole('tab', { name: 'Sessions', exact: true }).click();
	await page.getByRole('tab', { name: 'Current', exact: true }).click();
	await expect(page.getByText('Most recent saved conversation', { exact: true })).toBeVisible();
});

test('V32-13b1 Facts count reflects real persisted facts across graph filters, UI mutations and reload', async ({
	page
}) => {
	await page.goto('/app/settings/memory?view=graph');
	await waitForHydration(page);
	await seedMemoryData(page);
	await page.reload();
	await waitForHydration(page);
	const factsTab = page.getByRole('tab', { name: 'Facts', exact: true });
	const count = factsTab.locator('.count');
	await expect(count).toHaveText('2');
	await expect(page.getByText('No connected memories yet', { exact: true })).toBeVisible();
	await expect(page.getByText('0 NODES', { exact: true })).toBeVisible();
	const relationship = page.getByRole('button', { name: 'Relationship', exact: true });
	await relationship.click();
	await expect(relationship).toHaveAttribute('aria-pressed', 'false');
	await expect(count).toHaveText('2');
	await relationship.click();
	await factsTab.click();
	await expect(page).toHaveURL(/\/app\/settings\/memory\?view=facts$/);
	await page.getByRole('searchbox').fill('coffee');
	await expect(page.locator('.records li')).toHaveCount(1);
	await expect(count).toHaveText('2');
	await selectOption(page, page.getByRole('button', { name: 'Category', exact: true }), 'relationship');
	await expect(page.getByText('No memories match these filters.')).toBeVisible();
	await expect(count).toHaveText('2');
	await selectOption(page, page.getByRole('button', { name: 'Category', exact: true }), 'all');
	await page.getByRole('searchbox').fill('');
	await expect(page.locator('.records li')).toHaveCount(2);
	await page
		.locator('.records li')
		.filter({ hasText: 'I prefer tea to coffee.' })
		.getByRole('button', { name: 'Delete', exact: true })
		.click();
	await page.getByRole('button', { name: 'Delete memory', exact: true }).click();
	await expect(count).toHaveText('1');
	await expect(page.locator('.records li')).toHaveCount(1);
	expect(await facts(page)).toHaveLength(1);
	await page.reload();
	await expect(count).toHaveText('1');
	await page.getByRole('textbox', { name: 'Memory', exact: true }).fill('A new saved memory.');
	await page.getByRole('button', { name: 'Add memory', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Memory saved.');
	await expect(count).toHaveText('2');
	expect(await facts(page)).toHaveLength(2);
	await page.reload();
	await expect(count).toHaveText('2');
	await expect(page.locator('.records')).toContainText('A new saved memory.');
});

for (const theme of ['light', 'dark'] as const) {
	test(`T9v Memory facts, sessions and settings compose V3 sections and lists (${theme})`, async ({
		page
	}) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/memory?view=facts');
		await waitForHydration(page);
		await seedMemoryData(page);
		await page.reload();
		await waitForHydration(page);

		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		const edge = dark ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)';
		const inEdge = dark ? 'rgba(236, 234, 228, 0.16)' : 'rgb(22, 22, 21)';
		const hairline = dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)';
		const ink = dark ? 'rgb(236, 234, 228)' : 'rgb(22, 22, 21)';
		const ink2 = dark ? 'rgb(168, 165, 155)' : 'rgb(85, 82, 75)';
		const ink3 = dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)';
		const l1 = dark ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)';
		const l3 = dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)';
		const plate = dark ? 'rgb(58, 57, 51)' : 'rgb(184, 179, 164)';
		const seam = dark ? 'rgb(10, 10, 9)' : 'rgb(22, 22, 21)';
		const signalText = dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)';
		const ok = dark ? 'rgb(52, 211, 153)' : 'rgb(10, 143, 91)';
		const okText = dark ? 'rgb(52, 211, 153)' : 'rgb(6, 104, 74)';
		const okBg = dark ? 'rgba(52, 211, 153, 0.12)' : 'rgb(227, 243, 235)';
		const cardShadow = `${plate} 5px 5px 0px 0px, ${seam} 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset`;

		const outerTabs = page.getByRole('tablist', { name: 'Memory views' });
		await expect(outerTabs).toHaveCSS('border-top-width', '0px');
		await expect(outerTabs).toHaveCSS('border-bottom-width', '1px');
		await expect(outerTabs).toHaveCSS('border-bottom-color', hairline);
		await expect(outerTabs).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(outerTabs).toHaveCSS('padding', '0px');
		await expect(outerTabs).toHaveCSS('gap', '4px');
		await expect(outerTabs).toHaveCSS('border-radius', '0px');
		const factsTab = page.getByRole('tab', { name: 'Facts', exact: true });
		await expect(factsTab).toHaveAttribute('aria-selected', 'true');
		await expect(factsTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(factsTab).toHaveCSS('color', ink);
		await expect(factsTab).toHaveCSS('font-weight', '700');
		await expect(factsTab).toHaveCSS('border-bottom-width', '2px');
		await expect(factsTab).toHaveCSS('border-bottom-color', 'rgb(255, 90, 31)');
		await expect(factsTab).toHaveCSS('box-shadow', 'none');
		await expect(factsTab.locator('.count')).toHaveText('2');
		await factsTab.focus();
		await expect(factsTab).toHaveCSS(
			'outline',
			`${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`
		);
		await expect(factsTab).toHaveCSS('outline-offset', '3px');

		const inspector = page.locator('.memory-inspector');
		const sections = inspector.locator('.settings-section');
		await expect(sections).toHaveCount(2);
		const factsSection = sections.nth(0);
		const addSection = sections.nth(1);
		await expect(factsSection.getByRole('heading', { name: 'Remembered facts', exact: true })).toBeVisible();
		await expect(addSection.getByRole('heading', { name: 'Add a memory', exact: true })).toBeVisible();
		for (const section of [factsSection, addSection]) {
			const header = section.locator(':scope > header');
			const card = section.locator(':scope > .settings-group');
			const heading = header.locator('h3');
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(heading).toHaveCSS('font-size', '12px');
			await expect(heading).toHaveCSS('letter-spacing', '1.68px');
			await expect(heading).toHaveCSS('color', ink);
			const pseudo = await heading.evaluate((el) => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color, style.fontSize, style.letterSpacing];
			});
			expect(pseudo).toEqual(['counter(settings-card, decimal-leading-zero) / ""', signalText, '11px', '0.88px']);
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			const [headerBox, cardBox] = await Promise.all([header.boundingBox(), card.boundingBox()]);
			expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(cardBox!.y + 1);
			await expect(card).toHaveCSS('background-color', paper);
			await expect(card).toHaveCSS('border-top-width', '2px');
			await expect(card).toHaveCSS('border-top-color', edge);
			await expect(card).toHaveCSS('border-radius', '0px');
			await expect(card).toHaveCSS('box-shadow', cardShadow);
			await expect(card).toHaveCSS('padding', '18px');
		}

		const filters = factsSection.locator('.filters');
		await expect(filters).toHaveCSS('display', 'flex');
		const filterLabels = filters.locator(':scope > label');
		await expect(filterLabels).toHaveCount(2);
		for (const label of await filterLabels.all()) {
			await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(label).toHaveCSS('font-size', '10px');
			await expect(label).toHaveCSS('letter-spacing', '1.4px');
			await expect(label).toHaveCSS('text-transform', 'uppercase');
			await expect(label).toHaveCSS('color', ink3);
		}
		const [filterA, filterB] = await filterLabels.evaluateAll((els) =>
			els.map((el) => el.getBoundingClientRect().toJSON())
		);
		expect(filterA.top).toBe(filterB.top);
		expect(filterB.left - filterA.right).toBeCloseTo(14, 0);

		const rows = factsSection.locator('.records li');
		await expect(rows).toHaveCount(2);
		for (const row of await rows.all()) {
			await expect(row).toHaveCSS('padding-top', '11px');
			await expect(row).toHaveCSS('padding-bottom', '11px');
			await expect(row).toHaveCSS('background-color', l3);
			await expect(row).toHaveCSS('border-top-width', '1px');
			await expect(row).toHaveCSS('border-top-color', inEdge);
			await expect(row).toHaveCSS('row-gap', '9px');
		}
		const factRows = await rows.evaluateAll((els) =>
			els.map((el) => el.getBoundingClientRect().toJSON())
		);
		expect(factRows[1].top).toBeGreaterThanOrEqual(factRows[0].bottom - 1);
		const chips = factsSection.locator('.tagchip');
		await expect(chips).toHaveCount(2);
		const userChip = factsSection.locator('.tagchip.sig');
		const relationshipChip = factsSection.locator('.tagchip.ok');
		await expect(userChip).toHaveText('About you');
		await expect(relationshipChip).toHaveText('Relationship');
		for (const chip of await chips.all()) {
			await expect(chip).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(chip).toHaveCSS('font-size', '9.5px');
			await expect(chip).toHaveCSS('text-transform', 'uppercase');
			await expect(chip).toHaveCSS('border-radius', '0px');
		}
		await expect(userChip).toHaveCSS('background-color', l3);
		await expect(userChip).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
		await expect(userChip).toHaveCSS('color', signalText);
		await expect(relationshipChip).toHaveCSS('border-top-color', ok);
		await expect(relationshipChip).toHaveCSS('color', okText);
		await expect(relationshipChip).toHaveCSS('background-color', okBg);
		const time = rows.first().locator('time');
		await expect(time).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(time).toHaveCSS('font-size', '10px');
		await expect(time).toHaveCSS('color', ink3);
		const deleteButton = rows.first().getByRole('button', { name: 'Delete', exact: true });
		await expect(deleteButton).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(deleteButton).toHaveCSS('font-size', '10px');
		await expect(deleteButton).toHaveCSS('text-transform', 'uppercase');

		const addForm = addSection.locator('form');
		await expect(addForm).toHaveCSS('display', 'flex');
		for (const label of await addSection.locator('form label').all()) {
			await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(label).toHaveCSS('font-size', '10px');
			await expect(label).toHaveCSS('letter-spacing', '1.4px');
			await expect(label).toHaveCSS('text-transform', 'uppercase');
			await expect(label).toHaveCSS('color', ink3);
		}
		const addFilters = addForm.locator('.filters');
		const [addFilterA, addFilterB] = await addFilters.locator(':scope > label').evaluateAll((els) =>
			els.map((el) => el.getBoundingClientRect().toJSON())
		);
		expect(addFilterA.top).toBe(addFilterB.top);
		expect(addFilterB.left - addFilterA.right).toBeCloseTo(14, 0);
		const importanceValue = addFilters.locator(':scope > label').nth(1).locator(':scope > span');
		await expect(importanceValue).toHaveText('50');
		await expect(importanceValue).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(importanceValue).toHaveCSS('background-color', l3);
		await expect(importanceValue).toHaveCSS('border-top-width', '1px');
		await expect(importanceValue).toHaveCSS('border-radius', '0px');
		await expect(page.locator('.memory-page').getByRole('switch')).toHaveCount(0);
		await expect(page.getByText('Remember conversations', { exact: true })).toHaveCount(0);
		await expect(page.getByText('Extract facts automatically', { exact: true })).toHaveCount(0);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-facts-${theme}`);

		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => {
			const tops = await filterLabels.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
			return tops[1] > tops[0];
		}).toBe(true);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-facts-narrow-${theme}`);

		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.getByRole('tab', { name: 'Sessions', exact: true }).focus();
		await page.keyboard.press('Enter');
		const sessionTabs = page.getByRole('tablist', { name: 'Session views' });
		await expect(sessionTabs).toHaveCSS('border-top-width', '2px');
		await expect(sessionTabs).toHaveCSS('border-top-color', dark ? 'rgb(207, 203, 194)' : 'rgb(22, 22, 21)');
		await expect(sessionTabs).toHaveCSS('background-color', l3);
		const currentTab = page.getByRole('tab', { name: 'Current', exact: true });
		await expect(currentTab).toHaveAttribute('aria-selected', 'true');
		await expect(currentTab).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(currentTab).toHaveCSS('box-shadow', `${seam} 2px 2px 0px 0px`);
		await currentTab.focus();
		await expect(currentTab).toHaveCSS(
			'outline',
			`${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`
		);
		await expect(currentTab).toHaveCSS('outline-offset', '3px');
		const sessionSections = page.locator('.memory-inspector .settings-section');
		await expect(sessionSections).toHaveCount(1);
		const currentSection = sessionSections.first();
		await expect(currentSection.getByRole('heading', { name: 'Current session', exact: true })).toBeVisible();
		const turns = currentSection.locator('.records li');
		await expect(turns).toHaveCount(1);
		await expect(turns.first()).toContainText('A saved turn');
		const turnMeta = turns.first().locator('.metadata');
		await expect(turnMeta).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(turnMeta).toHaveCSS('font-size', '11.5px');
		await expect(turnMeta).toHaveCSS('color', ink3);
		await expect(turns.first()).toHaveCSS('border-bottom-width', '0px');
		await capture(page, `memory-sessions-${theme}`);
		await page.getByRole('tab', { name: 'Saved', exact: true }).click();
		await expect(currentSection.getByRole('heading', { name: 'Saved sessions', exact: true })).toBeVisible();
		const savedRows = currentSection.locator('.records li');
		await expect(savedRows).toHaveCount(1);
		await expect(savedRows.first()).toContainText('We talked about tea.');
		await expect(savedRows.first().locator('h4')).toHaveCSS('font-size', '13px');
		await expect(savedRows.first().locator('h4')).toHaveCSS('font-weight', '500');
		await expect(savedRows.first().locator('h4')).toHaveCSS('color', ink);
		const topicChips = savedRows.first().locator('.tagchip');
		await expect(topicChips).toHaveText('tea');
		await expect(topicChips).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(topicChips).toHaveCSS('font-size', '9.5px');
		await expect(topicChips).toHaveCSS('text-transform', 'uppercase');
		await expect(topicChips).toHaveCSS('border-radius', '0px');
		await expect(topicChips).toHaveCSS('background-color', l3);
		await expect(topicChips).toHaveCSS('border-top-color', inEdge);
		await expect(savedRows.first().locator('.metadata')).toContainText('1 messages');
		await capture(page, `memory-sessions-saved-${theme}`);
		await page.setViewportSize({ width: 390, height: 844 });
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-sessions-narrow-${theme}`);

		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.getByRole('tab', { name: 'Settings', exact: true }).click();
		const storageHeading = page.getByRole('heading', { name: 'Memory storage', exact: true });
		await expect(storageHeading).toBeVisible();
		const storageSection = page.locator('.settings-section').filter({ has: storageHeading });
		const storageCard = storageSection.locator(':scope > .settings-group');
		const storageHeader = storageSection.locator(':scope > header');
		const [storageHeaderBox, storageCardBox] = await Promise.all([
			storageHeader.boundingBox(),
			storageCard.boundingBox()
		]);
		expect(storageHeaderBox!.y + storageHeaderBox!.height).toBeLessThanOrEqual(storageCardBox!.y + 1);
		await expect(storageCard).toHaveCSS('background-color', paper);
		await expect(storageCard).toHaveCSS('border-top-width', '2px');
		await expect(storageCard).toHaveCSS('border-top-color', edge);
		await expect(storageCard).toHaveCSS('border-radius', '0px');
		await expect(storageCard).toHaveCSS('box-shadow', cardShadow);
		const storageCopy = storageSection.locator('.storage-copy');
		await expect(storageCopy).toHaveCSS('font-size', '13px');
		await expect(storageCopy).toHaveCSS('color', ink2);
		const dataLink = storageSection.getByRole('link', { name: 'Data settings', exact: false });
		await expect(dataLink).toBeVisible();
		await expect(dataLink).toHaveAttribute('href', '/app/settings/data');
		const advanced = page.locator('details.advanced');
		await expect(advanced).toHaveCSS('padding', '0px');
		await expect(advanced).toHaveCSS('border-top-width', '0px');
		await expect(advanced).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(advanced).toHaveCSS('box-shadow', 'none');
		const summary = advanced.locator('summary');
		await expect(summary).toHaveCSS('background-color', l1);
		await expect(summary).toHaveCSS('border-top-width', '1px');
		await expect(summary).toHaveCSS('border-top-color', hairline);
		await expect(summary).toHaveCSS('border-left-width', '3px');
		await expect(summary).toHaveCSS('border-left-color', 'rgb(255, 90, 31)');
		await expect(summary).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(summary).toHaveCSS('font-size', '11px');
		await expect(summary).toHaveCSS('font-weight', '700');
		await expect(summary).toHaveCSS('text-transform', 'uppercase');
		await expect(summary).toHaveCSS('color', ink);
		await expect(advanced.locator(':scope > p')).toHaveCSS('font-size', '12.5px');
		await expect(advanced.locator(':scope > p')).toHaveCSS('color', ink2);
		await summary.click();
		await expect(advanced).toHaveAttribute('open', '');
		const stateSection = page.locator('.settings-section').filter({
			has: page.getByRole('heading', { name: 'Character state', exact: true })
		});
		await expect(stateSection.getByRole('heading', { name: 'Character state', exact: true })).toBeVisible();
		const dt = stateSection.locator('dt').first();
		await expect(dt).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(dt).toHaveCSS('font-size', '10px');
		await expect(dt).toHaveCSS('text-transform', 'uppercase');
		await expect(dt).toHaveCSS('color', ink3);
		await expect(stateSection.locator('dd').first()).toHaveCSS('color', ink);
		await capture(page, `memory-settings-${theme}`);
		await page.getByRole('tab', { name: 'Parser test', exact: true }).click();
		const parserSection = page.locator('.settings-section').filter({
			has: page.getByRole('heading', { name: 'Response parser', exact: true })
		});
		await expect(parserSection.getByRole('heading', { name: 'Response parser', exact: true })).toBeVisible();
		const parser = parserSection.locator('.parser-test');
		await expect(parser).toBeVisible();
		await expect(parser.locator('label')).toHaveCount(2);
		for (const label of await parser.locator('label').all()) {
			await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(label).toHaveCSS('font-size', '10px');
			await expect(label).toHaveCSS('letter-spacing', '1.5px');
			await expect(label).toHaveCSS('text-transform', 'uppercase');
			await expect(label).toHaveCSS('color', ink3);
		}
		await expect(parser.locator('.hint')).toHaveCSS('font-size', '12.5px');
		await expect(parser.locator('.hint')).toHaveCSS('color', ink3);
		await parser.getByRole('button', { name: 'Parse sample', exact: true }).click();
		const pre = parser.locator('pre');
		await expect(pre).toBeVisible();
		await expect(pre).toHaveCSS('background-color', l1);
		await expect(pre).toHaveCSS('border-left-width', '3px');
		await expect(pre).toHaveCSS('border-left-color', 'rgb(255, 90, 31)');
		await expect(pre).toHaveCSS('border-radius', '0px');
		await expect(pre).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(pre).toHaveCSS('font-size', '11.5px');
		await expect(pre).toHaveCSS('color', ink);
		await page.setViewportSize({ width: 390, height: 844 });
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `memory-settings-narrow-${theme}`);
	});
}

test('T9v Memory V3 overrides are independent of Vite style-tag order', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/memory?view=graph');
	await waitForHydration(page);
	await seedMemoryData(page);
	await page.reload();
	await waitForHydration(page);

	const graphProps: Record<string, string[]> = {
		'.memory-graph': ['background-color', 'border-top-width', 'border-top-color', 'border-radius', 'box-shadow', 'padding'],
		'.memory-graph-shell .section-label': ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color'],
		'.memory-graph-shell .section-index': ['color', 'font-size', 'font-weight', 'letter-spacing'],
		'.memory-graph-shell .category-toggles .btn': ['height', 'padding', 'background-color', 'border-top-width', 'border-top-color', 'color', 'font-family', 'font-size', 'font-weight', 'box-shadow', 'border-radius'],
		'.memory-graph-shell .category-toggles': ['gap'],
		'.memory-graph-shell .section-meta': ['font-weight'],
		'.memory-graph-shell .memory-picker': ['font-weight', 'letter-spacing'],
		'.memory-graph-shell .controls > .btn': ['background-color', 'border-top-width', 'border-top-color', 'color', 'border-radius', 'box-shadow'],
		'.memory-page [role="tablist"]': ['border-top-width', 'border-top-color', 'background-color', 'padding', 'gap', 'border-radius'],
		'.memory-page [role="tab"][data-state="active"]': ['background-color', 'color', 'font-weight', 'box-shadow', 'border-radius']
	};
	for (const theme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
		await expect(page.locator('.memory-graph')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)');
		const probe = await styleOrderProbe(page, graphProps);
		expect(probe.beforeOthers).toEqual(probe.afterOthers);
		expect(probe.afterOthers['.memory-graph']![0]).toBe(theme === 'dark' ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)');
		expect(probe.afterOthers['.memory-graph-shell .category-toggles .btn']![1]).toBe('0px 12px');
		expect(probe.afterOthers['.memory-graph-shell .controls > .btn']![0]).toBe(theme === 'dark' ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)');
		expect(probe.afterOthers['.memory-graph-shell .category-toggles']![0]).toBe('8px');
		expect(probe.afterOthers['.memory-graph-shell .section-meta']![0]).toBe('700');
		expect(probe.afterOthers['.memory-graph-shell .memory-picker']).toEqual(['700', '1.4px']);
	}

	await page.getByRole('tab', { name: 'Facts', exact: true }).click();
	const factsProps: Record<string, string[]> = {
		'.memory-inspector .settings-section .settings-group': ['background-color', 'border-top-width', 'border-top-color', 'box-shadow', 'padding', 'border-radius'],
		'.memory-inspector .settings-section h3': ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color'],
		'.memory-inspector .filters > label': ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color'],
		'.memory-inspector .records li': ['padding-top', 'padding-bottom', 'border-bottom-width', 'border-bottom-color'],
		'.memory-fact-summary .tagchip': ['font-family', 'font-size', 'text-transform', 'background-color', 'border-top-color', 'border-radius']
	};
	for (const theme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
		await expect(page.locator('.memory-inspector .settings-section .settings-group').first()).toHaveCSS('background-color', theme === 'dark' ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)');
		const probe = await styleOrderProbe(page, factsProps);
		expect(probe.beforeOthers).toEqual(probe.afterOthers);
		expect(probe.afterOthers['.memory-inspector .filters > label']![1]).toBe('10px');
	}

	await page.getByRole('tab', { name: 'Settings', exact: true }).click();
	await page.locator('details.advanced summary').click();
	await page.getByRole('tab', { name: 'Parser test', exact: true }).click();
	const settingsProps: Record<string, string[]> = {
		'details.advanced': ['padding', 'border-top-width', 'background-color', 'box-shadow'],
		'details.advanced > summary': ['background-color', 'border-left-width', 'border-left-color', 'font-family', 'font-size', 'font-weight', 'text-transform', 'color'],
		'.memory-page .storage-copy': ['font-size', 'color', 'line-height'],
		'.parser-test label': ['font-family', 'font-size', 'letter-spacing', 'text-transform', 'color'],
		'.parser-test .hint': ['font-size', 'color']
	};
	for (const theme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
		await expect(page.locator('details.advanced > summary')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)');
		const probe = await styleOrderProbe(page, settingsProps);
		expect(probe.beforeOthers).toEqual(probe.afterOthers);
		expect(probe.afterOthers['details.advanced > summary']![2]).toBe('rgb(255, 90, 31)');
	}
});
