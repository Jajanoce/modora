import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_22_CAPTURES;
const themes = {
	day: {
		scheme: 'light', dark: false, l2: 'rgb(255, 255, 255)', l4: 'rgb(228, 225, 216)', ink3: 'rgb(127, 123, 114)',
		edge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)',
		shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	},
	night: {
		scheme: 'dark', dark: true, l2: 'rgb(42, 42, 39)', l4: 'rgb(69, 68, 63)', ink3: 'rgb(124, 121, 111)',
		edge: 'rgb(60, 59, 54)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)',
		shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	}
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
async function openOnboarding(page: Page) {
	await page.setViewportSize({ width: 1280, height: 900 });
	await openApp(page, {}, false);
	const dialog = page.getByRole('dialog', { name: 'Set up your companion', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}
async function expectStep(dialog: Locator, index: number, label: string) {
	await expect(dialog.locator('.ob-kicker')).toHaveText(`Setup wizard · ${label}`);
	const dots = dialog.getByRole('status', { name: `Setup step ${index} of 7`, exact: true });
	await expect(dots).toBeVisible();
	await expect(dots.locator('i')).toHaveCount(7);
	await expect(dots.locator('i.done')).toHaveCount(index - 1);
	await expect(dots.locator('i.on')).toHaveCount(1);
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-22a Onboarding shell matches V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const layer = page.locator('.modal-layer.onboarding-layer');
		await expect(layer).toHaveCount(1);
		await css(layer, [['z-index', '1200']]);
		await expect(layer.locator('.modal-scrim')).toHaveCount(1);
		await expect(dialog).toHaveClass(/\bmodal\b/);
		await expect(dialog).toHaveClass(/\bob\b/);
		await expect(dialog).toHaveClass(/\bonboarding-modal\b/);
		await expect(dialog).not.toHaveClass(/\bui-dialog\b/);
		await css(dialog, [
			['width', '780px'], ['max-height', '810px'], ['background-color', t.l2],
			['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow]
		]);
		const head = dialog.locator(':scope > .ob-head');
		await css(head, [
			['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'],
			['gap', '12px'], ['padding', '14px 18px 0px']
		]);
		const kicker = head.locator('.ob-kicker');
		await expect(kicker).toHaveText('Setup wizard · Welcome');
		await css(kicker, [
			['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'],
			['letter-spacing', '1.6px'], ['text-transform', 'uppercase'], ['color', t.signalText]
		]);
		await css(kicker.locator('.sq'), [['width', '8px'], ['height', '8px'], ['background-color', t.signal]]);
		const dots = head.locator('.ob-dots');
		await expect(dots).toHaveAttribute('role', 'status');
		await expect(dots).toHaveAttribute('aria-label', 'Setup step 1 of 7');
		await expect(dots.locator('i')).toHaveCount(7);
		await css(dots.locator('i').nth(1), [['width', '7px'], ['height', '7px'], ['background-color', t.l4]]);
		const active = dots.locator('i.on');
		await expect(active).toHaveCount(1);
		await css(active, [['width', '18px'], ['height', '7px'], ['background-color', t.signal]]);
		const close = head.getByRole('button', { name: 'Close setup', exact: true });
		await expect(close).toHaveAttribute('title', 'Close setup');
		await css(close, [
			['width', '34px'], ['height', '34px'], ['background-color', 'rgba(0, 0, 0, 0)'],
			['border-top-color', 'rgba(0, 0, 0, 0)'], ['color', t.ink3]
		]);
		const body = dialog.locator(':scope > .ob-body');
		await css(body, [
			['display', 'flex'], ['flex-direction', 'column'], ['gap', '14px'],
			['padding', '16px 18px 18px'], ['overflow-y', 'auto']
		]);
		await expect(dialog).toHaveAccessibleName('Set up your companion');
		await expect(dialog).toHaveAccessibleDescription('A few short steps. Chat and voice can be set up later.');
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-22-onboarding-${name}`);
	});
}

test('V32-22a D2 closes only with X; scrim and Escape do not close', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const dialog = await openOnboarding(page);
	const scrim = page.locator('.modal-scrim');
	await expect(scrim).toHaveCount(1);
	await scrim.click({ position: { x: 4, y: 4 } });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toBeVisible();
	const close = dialog.locator(':scope > .ob-head').getByRole('button', { name: 'Close setup', exact: true });
	await close.focus();
	await close.click();
	await expect(dialog).toHaveCount(0);
	await expect.poll(() => page.evaluate(() =>
		!document.activeElement || !document.activeElement.closest('[role="dialog"]')
	)).toBe(true);
});

test('V32-22a shell navigates Back/Next/Skip/Finish with dots, names and focus', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const dialog = await openOnboarding(page);
	await expect(dialog).toHaveAccessibleName('Set up your companion');
	await expect(dialog).toHaveAccessibleDescription('A few short steps. Chat and voice can be set up later.');
	await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	for (let i = 0; i < 3; i++) {
		await page.keyboard.press('Tab');
		await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await expectStep(dialog, 1, 'Welcome');
	await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Choose your avatar', exact: true })).toBeFocused();
	await expectStep(dialog, 2, 'Avatar');
	await expect(dialog.locator('.ob-dots i.done')).toHaveCount(1);
	await expect(dialog.locator('.ob-dots i.done')).toHaveCSS('background-color', 'rgb(127, 123, 114)');
	await dialog.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Get started', exact: true })).toBeVisible();
	await expectStep(dialog, 1, 'Welcome');
	await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
	await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Name your companion', exact: true })).toBeFocused();
	await expectStep(dialog, 3, 'Character');
	await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Choose your mode', exact: true })).toBeFocused();
	await expectStep(dialog, 4, 'Mode');
	await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Connect a chat model', exact: true })).toBeFocused();
	await expectStep(dialog, 5, 'Chat');
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Want to hear them?', exact: true })).toBeFocused();
	await expectStep(dialog, 6, 'Voice');
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Meet Modora', exact: true })).toBeFocused();
	await expectStep(dialog, 7, 'Complete');
	const finish = dialog.getByRole('button', { name: 'Open companion', exact: true });
	await expect(finish).toBeVisible();
	await finish.click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
});
