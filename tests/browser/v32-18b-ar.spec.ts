import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_18B_CAPTURES;
const themes = {
	day: { scheme: 'light', dark: false, l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', actShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px' },
	night: { scheme: 'dark', dark: true, l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px', actShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px' }
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const controlsButton = (page: Page) => page.getByRole('button', { name: 'Controls', exact: true });
async function openAr(page: Page) {
	await controlsButton(page).click();
	await page.getByRole('button', { name: 'Enter AR', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'AR mode requirements', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-18b AR modal matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const dialog = await openAr(page);
		await expect(dialog).toHaveClass(/\bmodal\b/); await expect(dialog).toHaveClass(/\bsm\b/);
		await expect(dialog).toHaveClass(/\bar-dialog\b/); await expect(dialog).not.toHaveClass(/\bui-dialog\b/);
		await expect(page.locator('.modal-scrim')).toHaveCount(1);
		await expect(page.locator('.modal-layer .modal-scrim')).toHaveCount(1);
		await expect.poll(() => dialog.evaluate((el) => el.closest('.modal-layer') !== null)).toBe(true);
		await css(dialog, [['width', '420px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow], ['text-align', 'center']]);
		await css(dialog.locator('.modal-head'), [['border-bottom-width', '0px'], ['padding', '16px 18px 0px']]);
		const hiddenTitle = dialog.locator('.modal-head .modal-title');
		await expect(hiddenTitle).toHaveText('AR mode requirements');
		await css(hiddenTitle, [['position', 'absolute'], ['width', '1px']]);
		const hiddenDescription = dialog.locator('.modal-body > .modal-text');
		await expect(hiddenDescription).toHaveText('Devices and browsers that support augmented reality.');
		await css(hiddenDescription, [['position', 'absolute'], ['width', '1px']]);
		await css(dialog.locator('.modal-close'), [['width', '28px'], ['background-color', t.l2], ['border-top-color', t.edge]]);
		await css(dialog.locator('.modal-body'), [['align-items', 'center'], ['padding', '4px 18px 18px']]);
		const icon = dialog.locator('.ar-ico');
		await css(icon, [['display', 'flex'], ['width', '68px'], ['height', '68px'], ['align-items', 'center'], ['justify-content', 'center'], ['background-color', t.l3], ['border-top-color', t.edge], ['box-shadow', t.btnShadow], ['color', t.signalText]]);
		await expect(icon.locator('svg')).toHaveCount(1);
		await css(icon.locator('svg'), [['width', '22px'], ['height', '22px']]);
		const title = dialog.locator('.modal-body .ar-title');
		await expect(title).toHaveText('See her in your space');
		await css(title, [['font-size', '22px'], ['font-weight', '700'], ['color', t.ink], ['text-align', 'center']]);
		const lead = dialog.locator('.modal-body .ob-lead');
		await expect(lead).toHaveText('AR mode puts your companion right on your floor: walk around her, move her wherever you like, and resize her with a pinch. It just needs a browser that speaks WebXR.');
		await css(lead, [['font-size', '13px'], ['color', t.ink2], ['margin', '0px']]);
		const devices = dialog.locator('.ar-devices');
		await css(devices, [['display', 'flex'], ['flex-direction', 'column'], ['gap', '8px'], ['width', '382px']]);
		const rows = devices.locator('.ar-device');
		await expect(rows).toHaveCount(2);
		await expect(rows.locator('span:first-child')).toHaveText(['Android phone or tablet', 'Meta Quest']);
		await expect(rows.locator('.tagchip')).toHaveText(['Chrome', 'Headset browser']);
		await css(rows.first(), [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['padding', '10px 12px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['font-size', '13px'], ['color', t.ink]]);
		await css(rows.first().locator('.tagchip'), [['display', 'block'], ['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['padding', '3px 7px'], ['border-top-color', t.inEdge], ['color', t.ink2], ['background-color', t.l3], ['text-transform', 'uppercase'], ['white-space', 'nowrap']]);
		const note = dialog.locator('.modal-body .field-hint');
		await expect(note).toHaveText("iPhones don't support WebXR yet: open this page on one of the devices above and the AR button lights up automatically.");
		await css(note, [['font-size', '12px'], ['color', t.ink3], ['line-height', '17.4px'], ['text-align', 'center'], ['margin', '0px']]);
		const cta = dialog.getByRole('button', { name: 'Got it', exact: true });
		await css(cta, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center'], ['width', '382px'], ['height', '36px'], ['padding', '0px 14px'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['border-top-width', '1px'], ['color', t.onSignal], ['font-size', '12.5px'], ['font-weight', '700'], ['box-shadow', t.actShadow]]);
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-18b-ar-${name}`);
		await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
	});
}
test('V32-18b PRESERVE AR close paths, focus trap/restore and real content', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	let dialog = await openAr(page);
	await expect(dialog.getByRole('heading', { name: 'See her in your space', exact: true })).toBeVisible();
	await expect(dialog).toContainText('AR mode puts your companion right on your floor: walk around her, move her wherever you like, and resize her with a pinch. It just needs a browser that speaks WebXR.');
	await expect(dialog.locator('.ar-device span:first-child')).toHaveText(['Android phone or tablet', 'Meta Quest']);
	await expect(dialog.locator('.ar-device .tagchip, .ar-device .ar-device-via')).toHaveText(['Chrome', 'Headset browser']);
	await expect(dialog).toContainText("iPhones don't support WebXR yet: open this page on one of the devices above and the AR button lights up automatically.");
	const close = dialog.getByRole('button', { name: 'Close', exact: true });
	await expect(close).toBeFocused();
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('Tab');
		await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0); await expect(controlsButton(page)).toBeFocused();
	dialog = await openAr(page);
	await page.locator('.modal-scrim, .ui-dialog-backdrop').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0); await expect(controlsButton(page)).toBeFocused();
	dialog = await openAr(page);
	await dialog.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(dialog).toHaveCount(0); await expect(controlsButton(page)).toBeFocused();
	dialog = await openAr(page);
	await dialog.getByRole('button', { name: 'Got it', exact: true }).click();
	await expect(dialog).toHaveCount(0); await expect(controlsButton(page)).toBeFocused();
});
