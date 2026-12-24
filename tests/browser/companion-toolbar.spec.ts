import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

type Box = { x: number; y: number; width: number; height: number };
const toolbar = (page: Page) => page.locator('.top-toolbar');
const leftButtons = (page: Page) => toolbar(page).locator('.top-left-buttons .toolbar-icon');
const rightButtons = (page: Page) =>
	toolbar(page).locator('.toolbar-right .button-row > .toolbar-icon, .toolbar-right .reminder-wrapper > .toolbar-icon');
const trigger = (page: Page) => toolbar(page).locator('.cluster-trigger');
const menuItems = (page: Page) => toolbar(page).locator('.cluster .toolbar-icon');
const labels = (locator: ReturnType<typeof leftButtons>) =>
	locator.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const expectRightAligned = async (page: Page, items: ReturnType<typeof menuItems>, count: number) => {
	const controlBox = (await trigger(page).boundingBox())!;
	const boxes = (await Promise.all((await items.all()).map((item) => item.boundingBox()))) as Box[];
	expect(boxes).toHaveLength(count);
	for (const [index, box] of boxes.entries()) {
		expect([box.x, box.y, box.width, box.height]).toEqual([
			controlBox.x, controlBox.y + controlBox.height + 8 + index * 36, 28, 28
		]);
	}
};

async function open(page: Page, display: Record<string, unknown> = {}) {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', ...display });
}

test('S19 V3 toolbar keeps original actions, corner geometry and theme recipes', async ({ page }) => {
	await open(page);
	expect(await labels(leftButtons(page))).toEqual(['Open photo mode', 'Open memory graph', 'Photoboard']);
	expect(await labels(rightButtons(page))).toEqual(['Clear chat history', 'Open reminders', 'App info', 'Controls']);
	expect((await leftButtons(page).first().boundingBox())!).toMatchObject({ x: 14, y: 14, width: 28, height: 28 });
	const vw = page.viewportSize()!.width;
	expect((await rightButtons(page).last().boundingBox())!).toMatchObject({ x: vw - 45, y: 14, width: 28, height: 28 });
	const style = (locator: ReturnType<typeof leftButtons>) => locator.evaluate((el) => {
		const css = getComputedStyle(el);
		return [css.backgroundColor, css.borderTop, css.color, css.borderRadius, css.boxShadow, getComputedStyle(el.querySelector('svg')!).width];
	});
	const day = ['rgb(255, 255, 255)', '1px solid rgb(22, 22, 21)', 'rgb(85, 82, 75)', '0px', 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px', '15px'];
	const night = ['rgb(42, 42, 39)', '1px solid rgb(60, 59, 54)', 'rgb(168, 165, 155)', '0px', 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px', '15px'];
	expect(await style(leftButtons(page).first())).toEqual(day);
	await leftButtons(page).first().hover();
	expect(await style(leftButtons(page).first())).toEqual(['rgb(255, 90, 31)', '1px solid rgb(22, 22, 21)', 'rgb(22, 22, 21)', '0px', day[4], '15px']);
	await page.mouse.move(640, 400);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	expect(await style(leftButtons(page).first())).toEqual(night);
	await leftButtons(page).first().hover();
	expect(await style(leftButtons(page).first())).toEqual(['rgb(255, 90, 31)', '1px solid rgb(255, 90, 31)', 'rgb(17, 17, 16)', '0px', night[4], '15px']);
});

test('S19 menu stacks right under ✕, dismisses and keeps real handlers and focus', async ({ page }) => {
	await open(page);
	const control = trigger(page);
	const item = (name: string | RegExp) => toolbar(page).getByRole('button', { name, exact: typeof name === 'string' });
	await control.click();
	await expect(control).toHaveAttribute('aria-expanded', 'true');
	await expect(control.locator('svg')).toHaveAttribute('data-icon', 'x');
	expect(await control.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).borderTop])).toEqual([
		'rgb(255, 90, 31)', '1px solid rgb(22, 22, 21)'
	]);
	expect(await labels(menuItems(page))).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR']);
	await expectRightAligned(page, menuItems(page), 4);
	for (const [theme, scheme, triggerColor, itemStyle] of [
		['day', 'light', 'rgb(22, 22, 21)', 'rgb(255, 255, 255), 1px solid rgb(22, 22, 21), rgb(85, 82, 75)'],
		['night', 'dark', 'rgb(17, 17, 16)', 'rgb(42, 42, 39), 1px solid rgb(60, 59, 54), rgb(168, 165, 155)']
	] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
		else await expect(page.locator('html')).not.toHaveClass(/dark/);
		await expect(control, theme).toHaveCSS('color', triggerColor);
		expect(await menuItems(page).nth(0).evaluate((el) => [
			getComputedStyle(el).backgroundColor, getComputedStyle(el).borderTop, getComputedStyle(el).color
		].join(', '))).toBe(itemStyle);
	}
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	for (const name of ['Settings', 'Camera settings', 'Theme: System', 'Enter AR']) {
		await page.keyboard.press('Tab');
		await expect(item(name)).toBeFocused();
	}
	await page.keyboard.press('Escape');
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toBeFocused();
	await expect(control).toHaveAttribute('aria-expanded', 'false');

	await control.click();
	await expect(menuItems(page)).toHaveCount(4);
	await page.mouse.click(600, 500);
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toHaveAttribute('aria-expanded', 'false');

	await control.click();
	await item('Camera settings').click();
	const panel = page.getByRole('dialog', { name: 'Camera settings' });
	await expect(panel).toBeVisible();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toHaveAttribute('aria-expanded', 'false');
	await expect(panel).toBeFocused();
	const zoom = panel.getByRole('slider', { name: /Zoom/ });
	const zoomBefore = await zoom.inputValue();
	await zoom.focus();
	await zoom.press('ArrowRight');
	await expect(zoom).not.toHaveValue(zoomBefore);
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toBeFocused();

	await control.click();
	const theme = toolbar(page).getByRole('button', { name: /^Theme:/ });
	await theme.click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toBeFocused();
	await expect(control).toHaveAttribute('aria-expanded', 'false');
	await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
	await control.click();
	await expect(toolbar(page).getByRole('button', { name: 'Theme: Light', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(control).toBeFocused();

	await control.click();
	await item('Enter AR').click();
	const ar = page.getByRole('dialog', { name: 'AR mode requirements', exact: true });
	await expect(ar).toBeVisible();
	await expect(menuItems(page)).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(ar).toHaveCount(0);
	await expect(control).toBeFocused();

	await control.click();
	await item('Settings').click();
	await expect(page).toHaveURL(/\/app\/settings(?:\/[^?]*)?$/);
});

test('T9i supported AR selection closes the menu and keeps AR callbacks', async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'xr', {
			configurable: true,
			value: { isSessionSupported: async () => true }
		});
	});
	await open(page);
	const readSupport = () =>
		page.evaluate(async () => {
			const path = '/src/lib/stores/ar.svelte.ts';
			return (await import(/* @vite-ignore */ path)).arStore.supported;
		});
	await expect.poll(readSupport).toBe(true);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/ar.svelte.ts';
		const { arStore } = await import(/* @vite-ignore */ path);
		const calls: string[] = [];
		(window as unknown as { t9iArCalls: string[] }).t9iArCalls = calls;
		arStore.enter = async () => { calls.push('enter'); };
		arStore.exit = async () => { calls.push('exit'); };
	});
	const calls = () => page.evaluate(() => (window as unknown as { t9iArCalls: string[] }).t9iArCalls);
	const control = trigger(page);
	await control.click();
	await toolbar(page).getByRole('button', { name: 'Enter AR', exact: true }).click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toBeFocused();
	await expect.poll(calls).toEqual(['enter']);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/ar.svelte.ts';
		(await import(/* @vite-ignore */ path)).arStore.setActive(true);
	});
	await control.click();
	const exitAr = toolbar(page).getByRole('button', { name: 'Exit AR', exact: true });
	await expect(exitAr).toHaveAttribute('aria-pressed', 'true');
	await exitAr.click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(control).toBeFocused();
	await expect.poll(calls).toEqual(['enter', 'exit']);
	await expect(page.getByRole('dialog', { name: 'AR mode requirements', exact: true })).toHaveCount(0);
});

test('S19 keeps Tauri overlay/quit gating and the 3-left/5-right desktop order', async ({ page }) => {
	await page.addInitScript(() => {
		const calls: string[] = [];
		(window as unknown as { t9hCalls: string[] }).t9hCalls = calls;
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback: () => 1,
				async invoke(command: string) {
					calls.push(command);
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					return command.startsWith('plugin:event|') ? 1 : null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await open(page);
	const calls = () => page.evaluate(() => (window as unknown as { t9hCalls: string[] }).t9hCalls);
	expect(await labels(leftButtons(page))).toEqual(['Open photo mode', 'Open memory graph', 'Photoboard']);
	expect(await labels(rightButtons(page))).toEqual([
		'Clear chat history', 'Open reminders', 'Launch overlay', 'App info', 'Controls'
	]);
	const vw = page.viewportSize()!.width;
	expect((await rightButtons(page).first().boundingBox())!).toMatchObject({ x: vw - 45 - 4 * 36, y: 14, width: 28, height: 28 });
	await trigger(page).click();
	expect(await labels(menuItems(page))).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR', 'Quit Modora']);
	await expectRightAligned(page, menuItems(page), 5);
	await expect(trigger(page)).toBeFocused();
	for (let index = 0; index < 5; index++) {
		await page.keyboard.press('Tab');
		await expect(menuItems(page).nth(index)).toBeFocused();
	}
	await page.keyboard.press('Escape');
	await expect(menuItems(page)).toHaveCount(0);
	await expect(trigger(page)).toBeFocused();
	await toolbar(page).getByRole('button', { name: 'Launch overlay', exact: true }).click();
	await expect.poll(calls).toContain('show_overlay');
	await trigger(page).click();
	await toolbar(page).getByRole('button', { name: 'Quit Modora', exact: true }).click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(trigger(page)).toBeFocused();
	await expect.poll(calls).toContain('quit_app');
});

test('S19 toolbars clear the wake status across immersive, dock-left, full and narrow', async ({ page }) => {
	test.setTimeout(90_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const cases = [
		['immersive', 1280, 800, { chatDisplayMode: 'bubble' }],
		['full-right', 1280, 800, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' }],
		['full-left', 1280, 800, { chatDisplayMode: 'sidebar', sidebarPosition: 'left', chatWindowSplit: 'full' }],
		['50-50-left', 1280, 800, { chatDisplayMode: 'sidebar', sidebarPosition: 'left', chatWindowSplit: '50-50' }],
		['70-30-left', 1280, 800, { chatDisplayMode: 'sidebar', sidebarPosition: 'left', chatWindowSplit: '70-30' }],
		['narrow-left', 390, 844, { chatDisplayMode: 'sidebar', sidebarPosition: 'left', chatWindowSplit: '70-30' }]
	] as const;
	for (const [name, width, height, display] of cases) {
		await page.setViewportSize({ width, height });
		await openApp(page, { ...display, keepScreenAwake: true });
		await expect(page.locator('.companion-stage-badge, .z-hanko'), name).toHaveCount(0);
		const wake = (await page.getByRole('button', { name: /Turn off keep screen awake/ }).boundingBox())!;
		expect((await toolbar(page).locator('.top-left-buttons').boundingBox())!, name).toMatchObject({ x: 14, y: 14 });
		for (const group of [leftButtons(page), rightButtons(page)]) {
			for (const box of await Promise.all((await group.all()).map((b) => b.boundingBox()))) {
				expect(overlaps(box!, wake), name).toBe(false);
				expect(box!.y, name).toBe(14);
				expect(box!.y + box!.height, name).toBeLessThan(68);
			}
		}
	}
});
