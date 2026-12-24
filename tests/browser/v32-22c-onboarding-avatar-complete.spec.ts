import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = 'test-results/v32-22c/captures';
const themes = {
	day: { scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', scrim: 'rgba(22, 22, 21, 0.34)', shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', shCard: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', scrim: 'rgba(255, 244, 230, 0.34)', shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px', shCard: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	await page.mouse.move(0, 0); await page.evaluate(() => document.fonts.ready.then(() => undefined));
	mkdirSync(captureDir, { recursive: true }); await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
async function openOnboarding(page: Page) {
	await page.setViewportSize({ width: 1280, height: 900 }); await openApp(page, {}, false);
	const dialog = page.getByRole('dialog', { name: 'Set up your companion', exact: true }); await expect(dialog).toBeVisible(); return dialog;
}
async function openAvatar(page: Page) {
	const dialog = await openOnboarding(page);
	await dialog.getByRole('button', { name: 'Get started', exact: true }).click(); await expect(dialog.getByRole('heading', { name: 'Choose your avatar', exact: true })).toBeFocused(); return dialog;
}
for (const [name, t] of Object.entries(themes)) {
	test(`V32-22c Avatar, uploader and Complete match V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openAvatar(page); await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const step = dialog.locator('.avatar-step'); await css(step, [['padding', '0px'], ['gap', '14px'], ['align-items', 'stretch']]);
		await css(step.locator('.ob-title'), [['font-size', '21px'], ['font-weight', '700'], ['line-height', '25.2px'], ['letter-spacing', '-0.21px'], ['color', t.ink]]);
		const lead = step.locator('.ob-lead'); await expect(lead).toHaveText('Select a VRM model or upload your own.'); await css(lead, [['margin', '0px'], ['font-size', '13px'], ['line-height', '20.15px'], ['color', t.ink2]]);
		const grid = step.locator('.sel-cards'); await css(grid, [['display', 'grid'], ['gap', '12px'], ['padding-right', '3px'], ['padding-bottom', '3px']]);
		const cards = grid.locator('.sel-card'); await expect(cards).toHaveCount(4);
		const boxes = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(boxes[0].top).toBeCloseTo(boxes[1].top); expect(boxes[2].top).toBeGreaterThan(boxes[0].bottom); expect(boxes[2].left).toBeCloseTo(boxes[0].left); expect(boxes[1].left).toBeGreaterThan(boxes[0].right); expect(boxes[3].top).toBeCloseTo(boxes[2].top); expect(boxes[3].left).toBeGreaterThan(boxes[2].right);
		const tsuki = step.getByRole('button', { name: /^Tsuki/ }), yuki = step.getByRole('button', { name: /^Yuki/ });
		await expect(tsuki).toHaveAttribute('aria-pressed', 'true'); await expect(yuki).toHaveAttribute('aria-pressed', 'false');
		await expect(tsuki).toHaveClass(/\bsel-card\b/); await expect(tsuki).toHaveClass(/\bactive\b/);
		await expect(tsuki.locator('.nm')).toContainText('Tsuki'); await expect(tsuki.locator('.nm small')).toHaveText('VRM · Default');
		await css(tsuki, [['display', 'flex'], ['flex-direction', 'column'], ['gap', '8px'], ['padding', '8px'], ['background-color', t.l3], ['border-top-color', t.actEdge], ['box-shadow', t.shadow], ['color', t.ink]]); await expect(tsuki.locator('.thumb img')).toHaveAttribute('alt', 'Tsuki');
		await css(tsuki.locator('.thumb'), [['height', '92px'], ['display', 'flex'], ['align-items', 'flex-end'], ['justify-content', 'center'], ['overflow', 'hidden'], ['background-color', t.l1]]); await css(yuki, [['border-top-color', t.edge], ['background-color', t.l3], ['box-shadow', t.shadow]]);
		const add = step.getByRole('button', { name: 'Upload VRM', exact: true });
		await expect(add).toHaveClass(/\bsel-card\b/); await expect(add).toHaveClass(/\badd\b/); await css(add, [['grid-column-start', 'auto'], ['grid-column-end', 'auto']]);
		await css(add.locator('.thumb'), [['height', '92px'], ['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-style', 'dashed'], ['border-top-color', t.inEdge], ['align-items', 'center']]);
		const addBox = (await add.boundingBox())!; expect(addBox.width).toBeCloseTo(boxes[2].width, 0); expect(addBox.height).toBeCloseTo(boxes[2].height, 0);
		await css(step.locator('.ob-actions'), [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
		const next = dialog.getByRole('button', { name: 'Next', exact: true }), back = dialog.getByRole('button', { name: 'Back', exact: true });
		await css(next, [['height', '36px'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['color', t.onSignal], ['box-shadow', t.shadow]]); await css(back, [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.edge], ['color', t.ink], ['box-shadow', t.shadow]]);
		await capture(page, `v32-22c-avatar-${name}`);
		await add.click(); const layer = dialog.locator('.ob-uploader-layer'); await expect(layer).toBeVisible();
		await css(layer, [['position', 'absolute'], ['z-index', '2'], ['background-color', t.scrim], ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center'], ['padding', '18px']]);
		const geometry = await page.evaluate(() => { const d = document.querySelector('.onboarding-modal')!.getBoundingClientRect(), l = document.querySelector('.ob-uploader-layer')!.getBoundingClientRect(); return [l.left - d.left, l.top - d.top, d.right - l.right, d.bottom - l.bottom]; });
		expect(geometry.every((gap) => Math.abs(gap - 1) < 0.5)).toBe(true);
		const uploader = layer.locator('.ob-uploader'); await css(uploader, [['width', '420px'], ['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.shCard], ['padding', '14px'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '12px']]);
		const head = uploader.locator('.ou-head'); await expect(head).toContainText('Upload VRM model'); await css(head, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['font-size', '14px'], ['font-weight', '700']]);
		await expect(uploader.locator('.upload-drop')).toBeVisible(); await expect(uploader.locator('.ud-hint')).toHaveText('Drag & drop or click to browse');
		const close = uploader.getByRole('button', { name: 'Close uploader', exact: true }); await expect(close).toBeVisible();
		await capture(page, `v32-22c-avatar-uploader-${name}`); await close.click(); await expect(layer).toHaveCount(0); await expect(dialog).toBeVisible();
		for (const label of ['Next', 'Next', 'Next', 'Set up later', 'Set up later']) await dialog.getByRole('button', { name: label, exact: true }).click();
		await expect(dialog.getByRole('heading', { name: 'Meet Modora', exact: true })).toBeFocused();
		const complete = dialog.locator('.complete-step'); await css(complete, [['padding', '0px'], ['gap', '14px'], ['align-items', 'stretch']]);
		const hero = complete.locator('.ob-hero');
		await css(hero, [['display', 'flex'], ['align-items', 'flex-end'], ['gap', '18px'], ['min-height', '120px'], ['padding', '14px 18px 0px'], ['overflow', 'hidden'], ['background-color', t.l1], ['background-size', '32px 32px, 32px 32px'], ['background-image', /linear-gradient/], ['border-top-color', t.hairline]]);
		await expect(hero.locator('img.ob-hero-avatar')).toHaveAttribute('alt', 'Tsuki'); await css(hero.locator('.ob-hero-avatar'), [['width', '104px'], ['height', '104px'], ['overflow', 'hidden'], ['background-color', t.l3]]);
		await css(hero.locator('.ob-hero-copy'), [['padding-bottom', '16px'], ['min-width', '0px']]);
		await css(complete.getByRole('heading', { name: 'Meet Modora', exact: true }), [['margin-bottom', '6px'], ['font-size', '24px'], ['font-weight', '700'], ['line-height', '27.6px'], ['color', t.ink]]);
		const subtitle = complete.locator('.ob-subtitle'); await expect(subtitle).toHaveText('Your companion is set up. Connect a chat model in Settings when you are ready to talk.'); await css(subtitle, [['margin', '0px'], ['max-width', '360px'], ['font-size', '12.5px'], ['line-height', '18.75px'], ['color', t.ink2]]);
		const finish = dialog.getByRole('button', { name: 'Open companion', exact: true }); expect((await finish.boundingBox())!.width).toBeCloseTo((await hero.boundingBox())!.width, 0);
		await css(finish, [['height', '42px'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['color', t.onSignal], ['box-shadow', t.shadow], ['font-size', '12.5px'], ['font-weight', '700']]);
		await css(dialog.getByRole('button', { name: 'Back', exact: true }), [['height', '34px'], ['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-color', 'rgba(0, 0, 0, 0)'], ['color', t.ink2], ['font-size', '12.5px'], ['font-weight', '600']]);
		await capture(page, `v32-22c-complete-${name}`);
	});
}
test('V32-22c selection, uploader close/backdrop/upload, D2 and Complete finish preserve behavior', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const dialog = await openAvatar(page);
	const step = dialog.locator('.avatar-step');
	const tsuki = step.getByRole('button', { name: /^Tsuki/ }), yuki = step.getByRole('button', { name: /^Yuki/ });
	await expect(tsuki).toHaveAttribute('aria-pressed', 'true'); await expect(yuki).toHaveAttribute('aria-pressed', 'false'); await yuki.click();
	await expect(yuki).toHaveAttribute('aria-pressed', 'true'); await expect(yuki).toHaveClass(/\bactive\b/);
	await expect(tsuki).toHaveAttribute('aria-pressed', 'false'); await expect(tsuki).not.toHaveClass(/\bactive\b/);
	const storePath = '/src/lib/stores/vrm-gallery.svelte.ts';
	await expect.poll(() => page.evaluate(async (path) => (await import(/* @vite-ignore */ path)).vrmGalleryStore.activeModelId, storePath)).toBe('default-vita');
	const add = step.getByRole('button', { name: 'Upload VRM', exact: true });
	await add.click(); const layer = dialog.locator('.ob-uploader-layer'); await expect(layer).toBeVisible();
	await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } }); await expect(dialog).toBeVisible(); await expect(layer).toBeVisible();
	await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
	await layer.click({ position: { x: 5, y: 5 } }); await expect(layer).toHaveCount(0); await expect(dialog).toBeVisible();
	await add.click(); await dialog.getByRole('button', { name: 'Close uploader', exact: true }).click(); await expect(dialog.locator('.ob-uploader-layer')).toHaveCount(0); await expect(dialog).toBeVisible();
	await add.click();
	await dialog.locator('.ob-uploader-layer input[type=file]').setInputFiles({ name: 'ManagedAvatar.vrm', mimeType: 'model/vrm', buffer: Buffer.from('vrm-test') });
	await expect(dialog.locator('.ob-uploader-layer')).toHaveCount(0); await expect(step.getByRole('button', { name: /^ManagedAvatar/ })).toBeVisible();
	await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	for (const label of ['Next', 'Next', 'Set up later', 'Set up later']) await dialog.getByRole('button', { name: label, exact: true }).click();
	const heading = dialog.getByRole('heading', { name: 'Meet Modora', exact: true }); await expect(heading).toBeFocused();
	const complete = dialog.locator('.complete-step');
	await expect(complete).toContainText('Your companion is set up. Connect a chat model in Settings when you are ready to talk.'); await expect(complete.locator('img.ob-hero-avatar')).toHaveAttribute('alt', 'Yuki');
	const finish = dialog.getByRole('button', { name: 'Open companion', exact: true });
	await dialog.getByRole('button', { name: 'Back', exact: true }).click(); await expect(dialog.getByRole('heading', { name: 'Want to hear them?', exact: true })).toBeFocused();
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click(); await expect(heading).toBeFocused();
	await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
	await finish.click(); await expect(dialog).toHaveCount(0);
});
