import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_20_CAPTURES;
const themes = {
	day: {
		scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)',
		edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)',
		hairline: 'rgba(22, 22, 21, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)',
		shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)',
		edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)',
		hairline: 'rgba(236, 234, 228, 0.09)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)',
		shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	}
} as const;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=';
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const openBoard = async (page: Page) => {
	await page.getByRole('button', { name: 'Photoboard', exact: true }).click();
	const board = page.getByRole('dialog', { name: 'Photoboard', exact: true });
	await expect(board).toBeVisible();
	return board;
};
async function seed(page: Page, items: Array<{ id: string; note: string; kind?: 'shown' | 'photo' }>) {
	await page.evaluate(async ({ png, items }) => {
		const path = '/src/lib/services/storage/keepsakes.ts';
		const { keepImage } = await import(/* @vite-ignore */ path);
		const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
		for (const item of items) await keepImage(item.id, new Blob([bytes], { type: 'image/png' }), { note: item.note, kind: item.kind });
	}, { png: PNG, items });
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-20a Photoboard matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await seed(page, [{ id: 'v32-20-board', note: 'A photo to remember.' }]);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const board = await openBoard(page);
		await expect(board).toHaveClass(/\bmodal\b/); await expect(board).toHaveClass(/\blg\b/);
		await expect(board).toHaveClass(/\bboard-modal\b/); await expect(board).not.toHaveClass(/\bui-dialog\b/);
		await expect(page.locator('.modal-layer .modal-scrim')).toHaveCount(1);
		await css(board, [['width', '720px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow]]);
		const head = board.locator('.modal-head'); await css(head, [['padding', '16px 18px 14px'], ['border-bottom-color', t.hairline]]);
		const kicker = head.locator('.modal-kicker'); await expect(kicker).toHaveText('Keepsakes');
		await css(kicker, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['color', t.signalText]]);
		await css(kicker.locator('.sq'), [['width', '7px'], ['height', '7px'], ['background-color', t.signal]]);
		await expect(head.locator('.modal-title')).toHaveText("Things you've shown her1");
		const count = head.locator('.tagchip'); await expect(count).toHaveText('1');
		await css(count, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['padding', '3px 7px'], ['color', t.ink2], ['background-color', t.l3], ['border-top-color', t.inEdge], ['text-transform', 'uppercase']]);
		await expect(head.locator('.modal-sub')).toHaveText("Photos you've shared with your companion.");
		await css(head.locator('.modal-sub'), [['font-size', '12.5px'], ['color', t.ink2]]);
		await css(head.locator('.modal-close'), [['width', '28px'], ['height', '28px'], ['background-color', t.l2], ['border-top-color', t.edge]]);
		await css(board.locator('.modal-body'), [['padding', '18px']]);
		const grid = board.locator('.board-grid');
		await css(grid, [['display', 'grid'], ['gap', '14px'], ['padding-right', '5px'], ['padding-bottom', '5px']]);
		expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(3);
		await expect(board.locator('.board-group-label')).toHaveText('This week');
		await css(board.locator('.board-group-label'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		const card = board.locator('.board-card'); await expect(card).toHaveCount(1);
		await css(card, [['display', 'flex'], ['gap', '7px'], ['padding', '7px'], ['background-color', t.l3], ['border-top-color', t.edge], ['box-shadow', t.btnShadow]]);
		const thumb = card.locator('.bc-thumb');
		await css(thumb, [['aspect-ratio', '4 / 3'], ['background-color', t.l1], ['border-top-color', t.hairline], ['overflow', 'hidden']]);
		await expect(thumb.locator('img')).toHaveCount(1);
		const meta = card.locator('.bc-meta');
		await expect(meta).toHaveText(/^[A-Z][a-z]{2} \d{1,2}$/); await expect(meta.locator('span')).toHaveCount(1);
		await css(meta, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['letter-spacing', '0.76px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		await expect(card.locator('.bc-note')).toHaveText('A photo to remember.');
		await css(card.locator('.bc-note'), [['font-size', '12px'], ['line-height', '16.8px'], ['color', t.ink2], ['min-height', '33.6px']]);
		const forget = card.getByRole('button', { name: 'Forget this', exact: true });
		await css(forget, [['width', '22px'], ['height', '22px'], ['background-color', t.l2], ['border-top-color', t.inEdge], ['color', t.ink2]]);
		await card.hover(); await css(card, [['background-color', t.l4]]); await page.mouse.move(0, 0);
		const foot = board.locator('.modal-foot');
		await expect(foot.locator('.field-hint')).toHaveText("Click a photo to open it. Flip it over to read her note.");
		await css(foot.locator('.field-hint'), [['font-size', '12px'], ['color', t.ink3]]);
		await expect(foot.getByRole('button', { name: 'Close', exact: true })).toHaveClass(/\bbtn-secondary\b/);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-20-board-${name}`);
		await page.keyboard.press('Escape'); await expect(board).toHaveCount(0);
	});
}

test('V32-20a D6 omits PHOTO MODE and source metadata while hiding photo-mode captures', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seed(page, [
		{ id: 'v32-20-d6-shown', note: 'A photo to remember.' },
		{ id: 'v32-20-d6-photo', note: 'Photo mode', kind: 'photo' },
		{ id: 'v32-20-d6-legacy', note: 'Photo mode' }
	]);
	const board = await openBoard(page);
	await expect(board.locator('.board-card')).toHaveCount(1);
	const meta = board.locator('.bc-meta');
	await expect(meta).toHaveCount(1); await expect(meta).toHaveText(/^[A-Z][a-z]{2} \d{1,2}$/);
	await expect(meta.locator('span')).toHaveCount(1);
	await expect(board).not.toContainText(/photo mode/i);
	await expect(meta).not.toContainText(/shown/i);
	await expect(meta).not.toContainText(/photo mode/i);
	await expect(board.locator('.tagchip')).toHaveText('1');
	await page.keyboard.press('Escape'); await expect(board).toHaveCount(0);
});

test('V32-20a PRESERVE board grouping, lightbox click/Enter/flip, forget, close paths and focus', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seed(page, [
		{ id: 'v32-20-keep-1', note: 'A photo to remember.' },
		{ id: 'v32-20-keep-2', note: 'A photo to remember.' }
	]);
	const trigger = page.getByRole('button', { name: 'Photoboard', exact: true });
	let board = await openBoard(page);
	await expect(board).toContainText('This week');
	await expect(board.getByRole('button', { name: 'View photo', exact: true })).toHaveCount(2);
	await board.locator('.board-card, .photo-card').first().hover();
	await board.getByRole('button', { name: 'Forget this', exact: true }).first().click();
	await expect(board.getByRole('button', { name: 'View photo', exact: true })).toHaveCount(1);
	await expect.poll(() => page.evaluate(async () => {
		const path = '/src/lib/services/storage/keepsakes.ts';
		return (await (await import(/* @vite-ignore */ path)).listKeepsakes()).length;
	})).toBe(1);
	const view = board.getByRole('button', { name: 'View photo', exact: true });
	await view.click();
	let photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await photo.getByRole('button', { name: 'Flip photo', exact: true }).click();
	await expect(photo).toContainText('A photo to remember.');
	await page.keyboard.press('Escape');
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible(); await expect(view).toBeFocused();
	await view.focus(); await page.keyboard.press('Enter');
	photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await photo.locator('button[aria-label="Close"]').click();
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(board).toHaveCount(0); await expect(trigger).toBeFocused();
	board = await openBoard(page);
	await board.locator('button[aria-label="Close"]').click();
	await expect(board).toHaveCount(0); await expect(trigger).toBeFocused();
	board = await openBoard(page);
	await page.locator('.modal-scrim, .ui-dialog-backdrop').click({ position: { x: 4, y: 4 } });
	await expect(board).toHaveCount(0); await expect(trigger).toBeFocused();
});
