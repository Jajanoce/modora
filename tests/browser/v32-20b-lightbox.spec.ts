import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_20B_CAPTURES;
const themes = {
	day: {
		scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)',
		ink: 'rgb(22, 22, 21)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)',
		inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)',
		shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		seg: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px'
	},
	night: {
		scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)',
		ink: 'rgb(236, 234, 228)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)',
		inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)',
		shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		seg: 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px'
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
async function seed(page: Page, items: Array<{ id: string; note: string; kind?: 'shown' | 'photo' }>) {
	await page.evaluate(async ({ png, items }) => {
		const path = '/src/lib/services/storage/keepsakes.ts';
		const { keepImage } = await import(/* @vite-ignore */ path);
		const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
		for (const item of items) await keepImage(item.id, new Blob([bytes], { type: 'image/png' }), { note: item.note, kind: item.kind });
	}, { png: PNG, items });
}
async function openLightbox(page: Page) {
	await page.getByRole('button', { name: 'Photoboard', exact: true }).click();
	const board = page.getByRole('dialog', { name: 'Photoboard', exact: true });
	await expect(board).toBeVisible();
	await board.getByRole('button', { name: 'View photo', exact: true }).first().click();
	const photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	return { board, photo };
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-20b Lightbox matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await seed(page, [{ id: 'v32-20b-lightbox', note: 'A photo to remember.' }]);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const { photo } = await openLightbox(page);
		const layer = page.locator('.modal-layer.lightbox-layer');
		await expect(layer).toHaveCount(1);
		await expect(layer.locator('.modal-scrim')).toHaveCount(1);
		await css(layer, [['z-index', '1100']]);
		await css(page.locator('.modal-layer.board-layer'), [['z-index', '1090']]);
		expect(await photo.evaluate((dialog) => {
			const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
			return !!el && dialog.contains(el);
		})).toBe(true);
		await expect(photo).toHaveClass(/\bmodal\b/); await expect(photo).toHaveClass(/\bsm\b/);
		await expect(photo).toHaveClass(/\blightbox-modal\b/); await expect(photo).not.toHaveClass(/\bui-dialog\b/);
		await css(photo, [['width', '420px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow]]);
		const head = photo.locator('.modal-head');
		await css(head, [['padding', '16px 18px 14px'], ['border-bottom-color', t.hairline]]);
		const kicker = head.locator('.modal-kicker');
		await expect(kicker).toHaveText('Photo');
		await css(kicker, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['color', t.signalText]]);
		await css(kicker.locator('.sq'), [['width', '7px'], ['height', '7px'], ['background-color', t.signal]]);
		const title = head.locator('.modal-title');
		await expect(title).toHaveText(/^Keepsake · [A-Z][a-z]{2} \d{1,2}$/);
		await css(title, [['font-size', '19px'], ['font-weight', '700'], ['color', t.ink]]);
		await css(head.locator('.modal-close'), [['width', '28px'], ['height', '28px'], ['background-color', t.l2], ['border-top-color', t.edge]]);
		await css(photo.locator('.modal-body'), [['padding', '18px']]);
		const card = photo.locator('.lb-card');
		await expect(card).toHaveAccessibleName('Flip photo');
		await expect(card).not.toHaveClass(/\bflipped\b/);
		await css(card, [['aspect-ratio', '4 / 3'], ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center'], ['padding', '18px'], ['background-color', t.l1], ['border-top-color', t.inEdge], ['box-shadow', t.seg], ['color', t.ink]]);
		expect(await card.evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })).toEqual([382, 287]);
		const front = card.locator('.flip-front'), back = card.locator('.flip-back');
		await expect(front.locator('img')).toHaveCount(1);
		await css(front, [['backface-visibility', 'hidden']]); await css(back, [['backface-visibility', 'hidden']]);
		const date = front.locator('.lb-date');
		await expect(date).toHaveText(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4}$/);
		await css(date, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['letter-spacing', '0.8px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		await page.mouse.move(0, 0);
		await capture(page, `v32-20b-lightbox-${name}-front`);
		await card.hover();
		await css(card, [['transform', 'matrix(1, 0, 0, 1, 0, -2)']]);
		await page.mouse.move(0, 0);
		await card.click();
		await expect(card).toHaveClass(/\bflipped\b/);
		await css(card, [['background-color', t.l2], ['border-top-color', t.signal]]);
		await expect(back.locator('.lb-date')).toHaveText(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4}$/);
		const note = back.locator('.lb-note');
		await expect(note).toHaveText('“A photo to remember.”');
		await css(note, [['font-size', '13.5px'], ['line-height', '20.25px'], ['color', t.ink]]);
		await expect(back.locator('.lb-empty')).toHaveCount(0);
		const foot = photo.locator('.modal-foot');
		await css(foot, [['border-top-color', t.hairline]]);
		const hint = foot.locator('.field-hint');
		await expect(hint).toHaveText('Click the photo to flip it over');
		await css(hint, [['font-size', '12px'], ['color', t.ink3]]);
		await expect(foot.getByRole('button', { name: 'Forget this', exact: true })).toHaveClass(/\bbtn-secondary\b/);
		const done = foot.getByRole('button', { name: 'Done', exact: true });
		await expect(done).toHaveClass(/\bbtn-primary\b/);
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-20b-lightbox-${name}-back`);
		await done.click();
		await expect(photo).toHaveCount(0);
		await page.keyboard.press('Escape');
	});
}

test('V32-20b D6 omits PHOTO MODE and source metadata in the lightbox', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seed(page, [
		{ id: 'v32-20b-d6-shown', note: '' },
		{ id: 'v32-20b-d6-photo', note: 'Photo mode', kind: 'photo' },
		{ id: 'v32-20b-d6-legacy', note: 'Photo mode' }
	]);
	const { board, photo } = await openLightbox(page);
	await expect(board.locator('.board-card')).toHaveCount(1);
	await expect(photo.locator('.modal-kicker')).toHaveText('Photo');
	await expect(photo.locator('.modal-title')).toHaveText(/^Keepsake · [A-Z][a-z]{2} \d{1,2}$/);
	await expect(photo).not.toContainText(/photo mode/i);
	await expect(photo).not.toContainText(/\bshown\b/i);
	await expect(photo.locator('.bc-meta, .tagchip')).toHaveCount(0);
	await photo.getByRole('button', { name: 'Flip photo', exact: true }).click();
	const empty = photo.locator('.lb-empty');
	await expect(empty).toHaveText("She hasn't said much about this one… yet.");
	await css(empty, [['font-size', '12.5px'], ['color', 'rgb(127, 123, 114)'], ['font-style', 'italic']]);
	await expect(photo).not.toContainText(/photo mode/i);
});

test('V32-20b Done/scrim close and Forget this removes the real keepsake', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seed(page, [{ id: 'v32-20b-forget', note: 'A photo to remember.' }]);
	let { board, photo } = await openLightbox(page);
	await photo.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible();
	await board.getByRole('button', { name: 'View photo', exact: true }).click();
	photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await page.locator('.modal-layer.lightbox-layer .modal-scrim').click({ position: { x: 4, y: 4 } });
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible();
	await board.getByRole('button', { name: 'View photo', exact: true }).click();
	photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await photo.getByRole('button', { name: 'Forget this', exact: true }).click();
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible();
	await expect(board.locator('.board-card')).toHaveCount(0);
	await expect.poll(() => page.evaluate(async () => {
		const path = '/src/lib/services/storage/keepsakes.ts';
		return (await (await import(/* @vite-ignore */ path)).listKeepsakes()).length;
	})).toBe(0);
	await page.keyboard.press('Escape');
});

test('V32-20b PRESERVE click/Enter open, flip, X/Escape close, focus and names', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seed(page, [{ id: 'v32-20b-preserve', note: 'A photo to remember.' }]);
	const trigger = page.getByRole('button', { name: 'Photoboard', exact: true });
	await trigger.click();
	const board = page.getByRole('dialog', { name: 'Photoboard', exact: true });
	await expect(board).toBeVisible();
	const view = board.getByRole('button', { name: 'View photo', exact: true });
	await view.click();
	let photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	expect(await photo.evaluate((dialog) => {
		const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
		return !!el && dialog.contains(el);
	})).toBe(true);
	await photo.getByRole('button', { name: 'Flip photo', exact: true }).click();
	await expect(photo).toContainText('A photo to remember.');
	await expect(photo.getByText('Click the photo to flip it over', { exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible(); await expect(view).toBeFocused();
	await view.focus(); await page.keyboard.press('Enter');
	photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await photo.locator('button[aria-label="Close"]').click();
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible();
	await view.click();
	photo = page.getByRole('dialog', { name: 'Photo', exact: true });
	await expect(photo).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(photo).toHaveCount(0); await expect(board).toBeVisible(); await expect(view).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(board).toHaveCount(0); await expect(trigger).toBeFocused();
});
