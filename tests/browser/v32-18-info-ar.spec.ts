import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_18_CAPTURES;
const themes = {
	day: { scheme: 'light', dark: false, l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', hairline: 'rgba(22, 22, 21, 0.16)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', dark: true, l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', hairline: 'rgba(236, 234, 228, 0.09)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const infoButton = (page: Page) => page.locator('.top-toolbar').getByRole('button', { name: 'App info', exact: true });
async function openInfo(page: Page) {
	await infoButton(page).click();
	const dialog = page.getByRole('dialog', { name: 'About Modora', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-18a Info modal matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const dialog = await openInfo(page);
		await expect(dialog).toHaveClass(/\bmodal\b/); await expect(dialog).toHaveClass(/\binfo-modal\b/);
		await expect(page.locator('.modal-scrim')).toHaveCount(1);
		await css(dialog, [['width', '444px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow]]);
		await css(dialog.locator('.modal-head'), [['border-bottom-width', '0px'], ['padding', '14px 14px 0px 18px']]);
		await expect(dialog.locator('.modal-kicker')).toHaveText('About Modora');
		await css(dialog.locator('.modal-kicker'), [['font-family', /JetBrains Mono/], ['color', t.signalText]]);
		await css(dialog.locator('.modal-kicker .sq'), [['background-color', t.signal]]);
		await expect(dialog.locator('.modal-title')).toHaveText('About Modora'); await css(dialog.locator('.modal-title'), [['position', 'absolute'], ['width', '1px']]); await css(dialog.locator('.modal-text'), [['position', 'absolute'], ['width', '1px']]);
		await css(dialog.locator('.modal-close'), [['width', '28px'], ['background-color', t.l2], ['border-top-color', t.edge]]);
		const logo = dialog.locator('.info-logo');
		await css(logo, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center'], ['margin', '2px 0px 14px']]);
		const dayLogo = logo.locator('.logo-day'), nightLogo = logo.locator('.logo-night');
		await expect(dayLogo).toHaveAttribute('src', '/brand-assets/logo.svg'); await expect(nightLogo).toHaveAttribute('src', '/brand-assets/logo-dark.svg');
		if (t.dark) { await expect(dayLogo).toBeHidden(); await expect(nightLogo).toBeVisible(); }
		else { await expect(dayLogo).toBeVisible(); await expect(nightLogo).toBeHidden(); }
		await css(t.dark ? nightLogo : dayLogo, [['display', 'block'], ['width', '304px']]);
		await expect(dialog.locator('.info-tagline')).toHaveText('Open-source AI companion');
		await css(dialog.locator('.info-tagline'), [['font-size', '13px'], ['color', t.ink2]]);
		await css(dialog.locator('.info-version-row'), [['display', 'flex'], ['justify-content', 'center'], ['gap', '10px'], ['margin-bottom', '8px']]);
		await expect(dialog.locator('.info-version')).toHaveText(/^v\d+\.\d+\.\d+/);
		await css(dialog.locator('.info-version'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['color', t.ink2], ['background-color', t.l3], ['border-top-color', t.inEdge], ['padding', '4px 8px']]);
		await expect(dialog.locator('.info-status')).toHaveAttribute('role', 'status');
		await css(dialog.locator('.info-status'), [['min-height', '16px'], ['margin-bottom', '18px'], ['color', t.ink3], ['font-family', /JetBrains Mono/], ['font-size', '10px']]);
		const nav = dialog.locator('nav.info-links');
		await expect(nav).toHaveAttribute('aria-label', 'Links');
		const link = nav.locator('a.info-link');
		await expect(link).toHaveCount(1); await expect(link).toHaveAttribute('href', 'https://github.com/Jajanoce/modora'); await expect(link).toHaveText('GitHub');
		await css(link, [['display', 'flex'], ['align-items', 'center'], ['gap', '10px'], ['padding', '12px 4px'], ['border-top-color', t.hairline], ['border-bottom-color', t.hairline], ['color', t.ink], ['font-size', '13px'], ['font-weight', '600']]);
		await css(link.locator('.row-icon'), [['color', t.ink2]]); await css(link.locator('.info-link-ext'), [['color', t.ink3]]);
		await link.hover();
		await css(link, [['background-color', t.l3], ['color', t.signalText]]); await css(link.locator('.row-icon'), [['color', t.signalText]]);
		await page.mouse.move(0, 0);
		const system = dialog.locator('.info-system');
		await css(system, [['width', '390px'], ['margin-top', '20px'], ['text-align', 'left']]);
		const label = system.locator('.field-label.info-system-label');
		await expect(label).toHaveText('System');
		await css(label, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink3], ['margin-bottom', '4px']]);
		await expect(system.locator('.sys-row')).toHaveCount(3);
		await expect(system.locator('.sys-row > span:first-child')).toHaveText(['Speech recognition', '3D graphics', 'Local storage']);
		await css(system.locator('.sys-row').first(), [['display', 'flex'], ['justify-content', 'space-between'], ['gap', '10px'], ['padding', '11px 0px'], ['border-bottom-color', t.hairline], ['font-size', '13px'], ['color', t.ink2]]);
		await expect(system.locator('.sys-row .status-inline')).toHaveCount(3); await expect(system.locator('.sys-row .led-square')).toHaveCount(3);
		await css(system.locator('.led-square').first(), [['width', '7px'], ['height', '7px'], ['display', 'block']]);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-18-info-${name}`);
		await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
	});
}
test('V32-18a PRESERVE Info close, focus trap/restore, link and update check', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	let dialog = await openInfo(page);
	const close = dialog.getByRole('button', { name: 'Close', exact: true });
	await expect(close).toBeFocused();
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('Tab');
		await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0); await expect(infoButton(page)).toBeFocused();
	dialog = await openInfo(page);
	await page.locator('.modal-scrim, .ui-dialog-backdrop').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0); await expect(infoButton(page)).toBeFocused();
	dialog = await openInfo(page);
	await close.click();
	await expect(dialog).toHaveCount(0); await expect(infoButton(page)).toBeFocused();
	dialog = await openInfo(page);
	const link = dialog.getByRole('link', { name: 'GitHub', exact: true });
	await expect(link).toHaveAttribute('href', 'https://github.com/Jajanoce/modora');
	await expect(link).toHaveAttribute('target', '_blank'); await expect(link).toHaveAttribute('rel', 'noopener');
	await expect(link.locator('.row-icon svg')).toHaveCount(1);
	await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
});
test('V32-18a PRESERVE Tauri update check button and latest-version status', async ({ page }) => {
	await page.addInitScript(() => {
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } }, transformCallback: () => 1,
				async invoke(command: string) {
					if (command === 'plugin:updater|check') return null;
					if (command.startsWith('plugin:event|')) return 1;
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await expect.poll(() => page.evaluate(async () => {
		const path = '/src/lib/stores/updater.svelte.ts';
		return (await import(/* @vite-ignore */ path)).updaterStore.status;
	})).toBe('uptodate');
	const dialog = await openInfo(page);
	const button = dialog.getByRole('button', { name: 'Check for updates', exact: true });
	await expect(button).toBeVisible(); await expect(dialog.getByText("You're on the latest version", { exact: true })).toBeVisible();
	await page.evaluate(async () => {
		const path = '/src/lib/stores/updater.svelte.ts';
		const { updaterStore } = await import(/* @vite-ignore */ path);
		const calls: string[] = [];
		(window as unknown as { v3218UpdateCalls: string[] }).v3218UpdateCalls = calls;
		Object.assign(updaterStore, { check: async () => { calls.push('check'); } });
	});
	await button.click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { v3218UpdateCalls: string[] }).v3218UpdateCalls)).toEqual(['check']);
	await page.keyboard.press('Escape');
});
