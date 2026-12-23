import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';
const captureDir = process.env.MODORA_V32_13C_CAPTURES;
const themes = {
	day: { scheme: 'light', paper: 'rgb(255, 255, 255)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', l1: 'rgb(237, 235, 229)', l3: 'rgb(243, 242, 238)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', focus: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', paper: 'rgb(42, 42, 39)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', l1: 'rgb(31, 31, 29)', l3: 'rgb(53, 53, 48)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', signal: 'rgb(255, 90, 31)', focus: 'rgb(255, 110, 56)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;
const css = async (l: Locator, e: Array<[string, string | RegExp]>) => { for (const [p, v] of e) await expect(l).toHaveCSS(p, v); };
function capture(page: Page, name: string) {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	return page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
}
async function seed(page: Page) {
	const count = await page.evaluate(async () => {
		const p = '/src/lib/db/index.ts', { db } = await import(/* @vite-ignore */ p);
		const older = await db.sessions.add({ startedAt: new Date(2026, 0, 1), endedAt: new Date(2026, 0, 1), messageCount: 1, summary: 'Older saved conversation.', keyTopics: ['old'], emotionalArc: '' });
		await db.conversationTurns.add({ sessionId: older, role: 'user', content: 'Old turn', createdAt: new Date(2026, 0, 1) });
		const newer = await db.sessions.add({ startedAt: new Date(2026, 0, 2), endedAt: new Date(2026, 0, 2), messageCount: 2, summary: 'Newest saved conversation.', keyTopics: ['tea'], emotionalArc: 'Curious and calm.' });
		await db.conversationTurns.bulkAdd([{ sessionId: newer, role: 'user', content: 'Hello turn', createdAt: new Date(2026, 0, 2) }, { sessionId: newer, role: 'assistant', content: 'Reply turn', createdAt: new Date(2026, 0, 2, 0, 1) }]);
		await db.facts.add({ content: 'I prefer tea to coffee.', category: 'user', importance: 65, confidence: 1, source: 'manual', createdAt: new Date(2026, 0, 2), referenceCount: 0 });
		return db.sessions.count();
	});
	if (count !== 2) throw new Error('Failed to seed sessions');
}
const stateStore = (page: Page) => page.evaluate(async () => {
	const p = '/src/lib/stores/character.svelte.ts', { characterStore } = await import(/* @vite-ignore */ p);
	const s = characterStore.state;
	return { name: s.name, mode: s.appMode === 'companion' ? 'Companion' : 'Dating sim', mood: `${s.mood.primary} · ${s.mood.intensity}%`, energy: String(s.energy) };
});
const storedFacts = (page: Page): Promise<Array<{ content: string }>> => page.evaluate(async () => { const p = '/src/lib/services/storage/memory.ts'; return (await import(/* @vite-ignore */ p)).getFacts(); });
for (const [name, t] of Object.entries(themes)) {
	test(`V32-13c Sessions, Settings and Advanced match V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1100 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/memory?view=sessions'); await waitForHydration(page);
		await seed(page); await page.reload(); await waitForHydration(page);
		await css(page.getByRole('tablist', { name: 'Session views' }), [['background-color', 'rgba(0, 0, 0, 0)'], ['padding', '0px'], ['gap', '4px'], ['border-bottom-width', '1px'], ['border-bottom-color', t.hairline], ['border-radius', '0px']]);
		const currentTab = page.getByRole('tab', { name: 'Current', exact: true });
		await expect(currentTab).toHaveAttribute('aria-selected', 'true');
		await css(currentTab, [['background-color', 'rgba(0, 0, 0, 0)'], ['color', t.ink], ['font-weight', '700'], ['border-bottom-width', '2px'], ['border-bottom-color', t.signal], ['box-shadow', 'none']]);
		await currentTab.focus(); await css(currentTab, [['outline', `${t.focus} solid 3px`], ['outline-offset', '3px']]);
		const sessions = page.locator('.sessions-view'), section = sessions.locator('.settings-section');
		await expect(section).toHaveCount(1); await expect(section.getByRole('heading', { name: 'Current session', exact: true })).toBeVisible();
		const meta = section.locator(':scope > header .section-meta');
		await expect(meta).toHaveText('2 TURNS'); await css(meta, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const hint = section.locator(':scope > .settings-group > .field-hint'), card = section.locator(':scope > .settings-group');
		await expect(hint).toContainText('Saved turns from this run'); await css(hint, [['font-size', '12px'], ['color', t.ink3]]);
		await css(card, [['background-color', t.paper], ['border-top-width', '2px'], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding', '18px']]);
		const turns = card.locator('.turn-list .turn-item');
		await expect(turns).toHaveCount(2); await expect(card.locator('.turn-list')).toContainText('Hello turn'); await expect(card.locator('.turn-list')).toContainText('Reply turn');
		await css(turns.first(), [['background-color', t.l3], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['padding', '10px 12px']]);
		await css(turns.first().locator('.tn-content'), [['font-size', '13px'], ['color', t.ink]]);
		await page.getByRole('tab', { name: 'Saved', exact: true }).click();
		await expect(section.getByRole('heading', { name: 'Saved sessions', exact: true })).toBeVisible(); await expect(meta).toHaveText('2 RECORDED');
		const items = card.locator('.session-list .session-item');
		await expect(items).toHaveCount(2); await expect(items.first()).toContainText('Newest saved conversation.');
		await css(items.first(), [['background-color', t.l3], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['padding', '12px 13px']]);
		const chip = items.first().locator('.sm-topics .tagchip');
		await expect(chip).toHaveText('tea'); await expect(items.first().locator('.sm-arc')).toHaveText('Curious and calm.');
		await css(chip, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['text-transform', 'uppercase'], ['background-color', t.l3], ['border-top-color', t.inEdge]]);
		const pager = card.locator('.mem-pager');
		await expect(pager.locator('span')).toHaveText('2 sessions · Page 1 of 1');
		await css(pager, [['border-top-width', '1px'], ['border-top-color', t.hairline], ['padding-top', '10px'], ['color', t.ink3]]);
		await expect(pager.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled(); await expect(pager.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
		await capture(page, `v32-13c-sessions-${name}`);
		await page.getByRole('tab', { name: 'Settings', exact: true }).click();
		const settings = page.locator('.settings-view'), storage = settings.locator('.settings-section');
		await expect(storage.getByRole('heading', { name: 'Memory storage', exact: true })).toBeVisible();
		await expect(storage.locator(':scope > .settings-group > .field-hint')).toContainText('Memories are saved on this device');
		await expect(storage.locator('.storage-copy b')).toHaveText('Facts'); await css(storage.locator('.storage-copy b'), [['color', t.ink]]);
		await expect(storage.getByRole('link', { name: 'Data settings', exact: false })).toHaveAttribute('href', '/app/settings/data');
		await expect(page.getByText('Export memories')).toHaveCount(0);
		await css(settings.locator('.advanced-card'), [['background-color', t.paper], ['border-top-width', '2px'], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow], ['padding', '18px']]);
		const advanced = settings.locator('details.advanced');
		await css(advanced, [['padding', '0px'], ['border-top-width', '0px'], ['background-color', 'rgba(0, 0, 0, 0)'], ['box-shadow', 'none']]);
		const summary = advanced.locator('summary');
		await css(summary, [['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-width', '0px'], ['font-family', /JetBrains Mono/], ['font-size', '11px'], ['font-weight', '700'], ['text-transform', 'uppercase'], ['color', t.ink]]);
		const marker = () => summary.evaluate((el) => { const s = getComputedStyle(el, '::before'); return [s.content, s.width, s.height, s.color, s.backgroundColor, s.borderTopWidth, s.borderTopColor]; });
		expect(await marker()).toEqual(['"+"', '18px', '18px', t.ink2, t.l3, '1px', t.inEdge]);
		await summary.click(); await expect(advanced).toHaveAttribute('open', ''); expect((await marker())[0]).toBe('"−"');
		await css(advanced.locator(':scope > .field-hint'), [['font-size', '12px'], ['color', t.ink3], ['margin-top', '8px']]);
		await css(page.getByRole('tablist', { name: 'Advanced memory tools' }), [['background-color', 'rgba(0, 0, 0, 0)'], ['padding', '0px'], ['gap', '4px'], ['border-bottom-width', '1px'], ['border-bottom-color', t.hairline]]);
		await css(page.getByRole('tab', { name: 'State', exact: true }), [['background-color', 'rgba(0, 0, 0, 0)'], ['color', t.ink], ['font-weight', '700'], ['border-bottom-color', t.signal], ['box-shadow', 'none']]);
		const statePanel = settings.locator('.adv-panel').filter({ has: page.getByRole('heading', { name: 'Character state', exact: true }) });
		await expect(statePanel.locator('.section-index')).toHaveText('01');
		await css(statePanel.locator('.section-index'), [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['font-weight', '700'], ['color', t.signalText]]);
		const readOnly = statePanel.locator('.section-meta');
		await expect(readOnly).toHaveText('READ ONLY');
		await css(readOnly, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const kv = statePanel.locator('.kv');
		await css(kv, [['display', 'grid'], ['font-size', '13px']]);
		const stored = await stateStore(page);
		await expect(kv.locator('dd').first()).toHaveText(stored.name); await expect(kv.locator('dd').nth(1)).toHaveText(stored.mode); await expect(kv.locator('dd').nth(2)).toHaveText(stored.mood); await expect(kv.locator('dd').nth(4)).toHaveText(stored.energy);
		await capture(page, `v32-13c-settings-state-${name}`);
		await page.getByRole('tab', { name: 'Parser test', exact: true }).click();
		const parserPanel = settings.locator('.adv-panel').filter({ has: page.getByRole('heading', { name: 'Response parser', exact: true }) });
		await expect(parserPanel.getByRole('heading', { name: 'Response parser', exact: true })).toBeVisible();
		const parser = parserPanel.locator('.parser-test');
		const areas = parser.locator('textarea');
		await expect(areas).toHaveCount(2);
		await css(areas.first(), [['font-family', /^Rubik/], ['font-size', '13px'], ['background-color', t.l3], ['min-height', '110px']]); await css(areas.nth(1), [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['background-color', t.l3], ['min-height', '160px']]);
		const samples = parser.locator('.samples .btn');
		await expect(samples).toHaveCount(3); await css(samples.first(), [['height', '30px'], ['background-color', t.l3], ['color', t.ink], ['font-size', '11.5px'], ['font-weight', '600']]);
		const parse = parser.getByRole('button', { name: 'Parse sample', exact: true });
		await css(parse, [['height', '36px'], ['background-color', t.signal], ['color', t.onSignal], ['font-size', '12.5px']]);
		const before = await storedFacts(page);
		await parse.click();
		const pre = parser.locator('pre');
		await expect(pre).toBeVisible(); await expect(pre).toContainText('newMemory'); await css(pre, [['max-height', '240px'], ['padding', '11px 12px']]);
		expect(await storedFacts(page)).toEqual(before); await expect(page.getByText('Export memories')).toHaveCount(0);
		await capture(page, `v32-13c-settings-parser-${name}`);
	});
}
test('V32-13c PRESERVE Sessions, Settings and Advanced behavior', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 }); await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/memory?view=sessions'); await waitForHydration(page);
	await seed(page); await page.reload(); await waitForHydration(page);
	await expect(page.getByRole('heading', { name: 'Current session', exact: true })).toBeVisible();
	const rows = page.locator('.sessions-view li');
	await expect(rows).toHaveCount(2); await expect(rows).toContainText(['Hello turn', 'Reply turn']);
	await page.getByRole('tab', { name: 'Saved', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Saved sessions', exact: true })).toBeVisible(); await expect(rows).toHaveCount(2); await expect(rows).toContainText(['Newest saved conversation.', 'Older saved conversation.']);
	await page.getByRole('tab', { name: 'Settings', exact: true }).click();
	await expect(page.getByRole('link', { name: /Data settings/ })).toHaveAttribute('href', '/app/settings/data'); await expect(page.getByText('Export memories')).toHaveCount(0);
	await page.getByText('Advanced', { exact: true }).click(); await expect(page.getByRole('heading', { name: 'Character state', exact: true })).toBeVisible();
	const stored = await stateStore(page), dd = page.locator('.settings-view dl dd');
	await expect(dd.first()).toHaveText(stored.name); await expect(dd.nth(1)).toHaveText(stored.mode); await expect(dd.nth(2)).toHaveText(stored.mood);
	await page.getByRole('tab', { name: 'Parser test', exact: true }).click();
	await page.getByRole('button', { name: 'Parse sample', exact: true }).click();
	const pre = page.getByLabel('Parser result');
	await expect(pre).toContainText('newMemory'); await expect(pre).toContainText('The user enjoys hiking.');
	expect((await storedFacts(page)).map((fact) => fact.content)).toEqual(['I prefer tea to coffee.']);
});
