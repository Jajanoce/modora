import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_4_CAPTURES;
const toolbar = (page: Page) => page.locator('.top-toolbar');
const menuItems = (page: Page) => toolbar(page).locator('.cluster .toolbar-icon');
const labels = (locator: Locator) => locator.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
const read = (locator: Locator, props: string[]) => locator.evaluate((el, props) => {
	const style = getComputedStyle(el);
	return Object.fromEntries(props.map((p) => [p.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), style.getPropertyValue(p)]));
}, props);

async function setTheme(page: Page, scheme: 'light' | 'dark') {
	await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
	const html = page.locator('html');
	if (scheme === 'dark') await expect(html).toHaveClass(/dark/);
	else await expect(html).not.toHaveClass(/dark/);
	await expect(html).toHaveCSS('color-scheme', scheme);
}

async function stubTauri(page: Page) {
	await page.addInitScript(() => {
		const calls: string[] = [];
		(window as unknown as { v324Calls: string[] }).v324Calls = calls;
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
}

async function mockWakeLock(page: Page) {
	await page.addInitScript(() => {
		let lock: EventTarget & { released: boolean; release: () => Promise<void> };
		Object.defineProperty(navigator, 'wakeLock', {
			configurable: true,
			value: {
				request: async () => (lock = Object.assign(new EventTarget(), {
					released: false,
					async release(this: EventTarget & { released: boolean }) {
						this.released = true;
						this.dispatchEvent(new Event('release'));
					}
				}))
			}
		});
		window.addEventListener('test-release-wake-lock', () => { void lock?.release(); });
	});
}

async function seedReminders(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const now = Date.now();
		await db.reminders.bulkAdd([
			{ content: 'Stretch and drink some water', triggerAt: new Date(now + 25 * 60_000), executed: 0, createdAt: new Date(), sessionId: 1 },
			{ content: 'Call mom', triggerAt: new Date(now + 120 * 60_000), executed: 0, createdAt: new Date(), sessionId: 1 },
			{ content: 'Take a break from the screen', triggerAt: new Date(now - 12 * 60_000), executed: 1, dismissed: 0, createdAt: new Date(), sessionId: 1 }
		]);
	});
	await page.reload();
	await waitForHydration(page);
}

const reminderStyles = (dropdown: Locator) => dropdown.evaluate((el) => {
	const read = (node: Element, props: string[]) => {
		const style = getComputedStyle(node);
		return Object.fromEntries(props.map((p) => [p.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), style.getPropertyValue(p)]));
	};
	const q = (sel: string) => el.querySelector(sel)!;
	return {
		dropdown: read(el, ['width', 'padding', 'background-color', 'border-top', 'box-shadow', 'margin-right', 'gap']),
		header: read(q('.reminder-header'), ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color', 'padding']),
		firedHeader: read(q('.reminder-header--fired'), ['color', 'margin-top', 'padding-top', 'border-top']),
		item: read(q('.reminder-item'), ['padding', 'gap', 'border-bottom-width', 'border-bottom-style', 'border-bottom-color', 'background-color']),
		content: read(q('.reminder-content'), ['font-size', 'font-weight', 'color', 'overflow-wrap']),
		time: read(q('.reminder-time'), ['font-family', 'font-size', 'color', 'margin-top']),
		firedTime: read(q('.reminder-item--fired .reminder-time'), ['color']),
		del: read(q('.reminder-delete'), ['width', 'height', 'background-color', 'border-top', 'box-shadow']),
		lastUpcomingBorder: getComputedStyle(el.querySelectorAll('.reminder-item')[1]).getPropertyValue('border-bottom-width')
	};
});

test('V32-4 Companion reminders match Day/Night design and keep delete/dismiss actions', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await seedReminders(page);
	const bell = toolbar(page).locator('.reminder-trigger');
	await expect(bell).toHaveAttribute('aria-label', 'Open reminders, 2 open');
	const attn = await bell.evaluate((el) => {
		const s = getComputedStyle(el, '::after');
		return { content: s.content, width: s.width, height: s.height, backgroundColor: s.backgroundColor, borderTop: s.borderTop };
	});
	expect(attn).toEqual({ content: '""', width: '7px', height: '7px', backgroundColor: 'rgb(255, 90, 31)', borderTop: '1px solid rgb(243, 242, 238)' });
	expect(await read(bell.locator('.reminder-badge'), ['top', 'right', 'min-width', 'height', 'padding', 'background-color', 'color', 'font-size', 'font-weight', 'line-height', 'border-top'])).toEqual({
		top: '-4px', right: '-4px', minWidth: '15px', height: '15px', padding: '0px 3px',
		backgroundColor: 'rgb(255, 90, 31)', color: 'rgb(22, 22, 21)', fontSize: '9px', fontWeight: '700', lineHeight: '9px', borderTop: '1px solid rgb(243, 242, 238)'
	});
	await bell.click();
	const dropdown = page.locator('.rem-dropdown');
	await expect(dropdown).toBeVisible();
	const day = await reminderStyles(dropdown);
	expect(day.dropdown).toMatchObject({ width: '300px', padding: '10px 12px 12px', backgroundColor: 'rgb(255, 255, 255)', borderTop: '1px solid rgb(22, 22, 21)', marginRight: '0px', gap: '4px' });
	expect(day.dropdown.boxShadow).toContain('rgb(184, 179, 164) 5px 5px 0px 0px');
	expect(day.header).toMatchObject({ fontSize: '9.5px', fontWeight: '700', textTransform: 'uppercase', color: 'rgb(127, 123, 114)', padding: '4px 0px 6px' });
	expect(day.header.fontFamily).toContain('JetBrains Mono');
	expect(parseFloat(day.header.letterSpacing)).toBeCloseTo(1.33, 1);
	expect(day.firedHeader).toEqual({ color: 'rgb(255, 176, 32)', marginTop: '6px', paddingTop: '10px', borderTop: '1px solid rgba(22, 22, 21, 0.16)' });
	expect(day.item).toMatchObject({ padding: '7px 0px', gap: '10px', borderBottomWidth: '1px', borderBottomStyle: 'dashed', backgroundColor: 'rgba(0, 0, 0, 0)' });
	expect(day.lastUpcomingBorder).toBe('0px');
	expect(day.content).toEqual({ fontSize: '12.5px', fontWeight: '500', color: 'rgb(22, 22, 21)', overflowWrap: 'anywhere' });
	expect(day.time).toMatchObject({ fontSize: '10px', color: 'rgb(127, 123, 114)', marginTop: '2px' });
	expect(day.time.fontFamily).toContain('JetBrains Mono');
	expect(day.firedTime.color).toBe('rgb(255, 176, 32)');
	expect(day.del).toEqual({ width: '24px', height: '24px', backgroundColor: 'rgba(0, 0, 0, 0)', borderTop: '1px solid rgba(0, 0, 0, 0)', boxShadow: 'none' });
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-reminders-day.png`, animations: 'disabled' });

	await setTheme(page, 'dark');
	await expect(dropdown).toHaveCSS('background-color', 'rgb(42, 42, 39)');
	const night = await reminderStyles(dropdown);
	expect(night.dropdown).toMatchObject({ backgroundColor: 'rgb(42, 42, 39)', borderTop: '1px solid rgb(60, 59, 54)' });
	expect(night.header.color).toBe('rgb(124, 121, 111)');
	expect(night.firedHeader).toMatchObject({ color: 'rgb(255, 176, 32)', borderTop: '1px solid rgba(236, 234, 228, 0.09)' });
	expect(night.item.borderBottomColor).toBe('rgba(236, 234, 228, 0.09)');
	expect(night.content.color).toBe('rgb(236, 234, 228)');
	expect(night.time.color).toBe('rgb(124, 121, 111)');
	expect(night.firedTime.color).toBe('rgb(255, 176, 32)');
	expect(await read(bell.locator('.reminder-badge'), ['background-color', 'color', 'border-top'])).toEqual({ backgroundColor: 'rgb(255, 90, 31)', color: 'rgb(17, 17, 16)', borderTop: '1px solid rgb(26, 26, 24)' });
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-reminders-night.png`, animations: 'disabled' });

	await setTheme(page, 'light');
	await page.getByRole('button', { name: 'Delete reminder' }).first().click();
	await expect(dropdown).toHaveCount(0);
	await expect(bell).toHaveAttribute('aria-label', 'Open reminders, 1 open');
	await bell.click();
	await page.getByRole('button', { name: 'Delete reminder' }).click();
	await expect(dropdown).toHaveCount(0);
	await expect(bell).toHaveAttribute('aria-label', 'Open reminders');
	expect(await bell.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('none');
	await bell.click();
	const empty = page.locator('.reminder-empty');
	await expect(empty).toHaveText('No open tasks or timers');
	expect(await read(empty, ['font-size', 'color', 'padding', 'text-align'])).toEqual({ fontSize: '12px', color: 'rgb(127, 123, 114)', padding: '6px 0px 8px', textAlign: 'start' });
	await page.getByRole('button', { name: 'Dismiss reminder' }).click();
	await expect(page.getByText('Fired or missed', { exact: true })).toHaveCount(0);
});

test('V32-4 Companion wake indicator matches Day/Night design, stays scoped and turns off', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await mockWakeLock(page);
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });
	const wake = page.getByRole('button', { name: 'Screen awake. Turn off keep screen awake' });
	await expect(wake).toBeVisible();
	const wakeProps = ['background-color', 'border-top', 'color', 'padding', 'gap', 'box-shadow', 'font-size', 'text-transform', 'letter-spacing', 'font-family'];
	const day = await read(wake, wakeProps);
	expect(day).toMatchObject({ backgroundColor: 'rgb(255, 255, 255)', borderTop: '1px solid rgb(22, 22, 21)', color: 'rgb(192, 58, 7)', padding: '5px 8px', gap: '6px', fontSize: '9.5px', textTransform: 'uppercase' });
	expect(day.boxShadow).toBe('rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px');
	expect(day.fontFamily).toContain('JetBrains Mono');
	expect(parseFloat(day.letterSpacing)).toBeCloseTo(0.95, 1);
	expect(await wake.locator('span').textContent()).toBe('Awake');
	expect(await wake.locator('svg').evaluate((el) => getComputedStyle(el).width)).toBe('12px');
	const box = (await wake.boundingBox())!;
	expect([box.x, box.y]).toEqual([14, 50]);
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-wake-day.png`, animations: 'disabled' });

	await setTheme(page, 'dark');
	await expect(wake).toHaveCSS('color', 'rgb(255, 122, 71)');
	const night = await read(wake, wakeProps);
	expect(night).toMatchObject({ backgroundColor: 'rgb(42, 42, 39)', borderTop: '1px solid rgb(255, 90, 31)', color: 'rgb(255, 122, 71)' });
	expect(night.boxShadow).toBe('rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-wake-night.png`, animations: 'disabled' });

	await setTheme(page, 'light');
	await page.evaluate(() => window.dispatchEvent(new Event('test-release-wake-lock')));
	const inactive = page.getByRole('button', { name: 'Screen wake lock inactive. Turn off keep screen awake' });
	await expect(inactive).toBeVisible();
	await expect(inactive).toHaveCSS('color', 'rgb(127, 123, 114)');
	expect(await read(inactive, ['background-color', 'border-top', 'color'])).toEqual({ backgroundColor: 'rgb(255, 255, 255)', borderTop: '1px solid rgb(22, 22, 21)', color: 'rgb(127, 123, 114)' });
	await expect(inactive.locator('span')).toHaveText('Inactive');
	await inactive.click();
	await expect(wake).toHaveCount(0);
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!).keepScreenAwake)).toBe(false);
});

test('V32-4 Companion menu keeps real actions, adds Quit-only separator and no Setup wizard', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await stubTauri(page);
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	const calls = () => page.evaluate(() => (window as unknown as { v324Calls: string[] }).v324Calls);
	const trigger = toolbar(page).getByRole('button', { name: 'Controls', exact: true });
	await trigger.click();
	await expect(trigger).toBeFocused();
	expect(await labels(menuItems(page))).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR', 'Quit Modora']);
	await expect(toolbar(page).locator('.cluster').getByRole('button', { name: /setup|wizard|wand/i })).toHaveCount(0);
	const arBox = (await toolbar(page).getByRole('button', { name: 'Enter AR', exact: true }).boundingBox())!;
	const quit = toolbar(page).getByRole('button', { name: 'Quit Modora', exact: true });
	const quitBox = (await quit.boundingBox())!;
	expect(quitBox.y - (arBox.y + arBox.height)).toBe(8);
	const separator = () => quit.evaluate((el) => {
		const style = getComputedStyle(el, '::before');
		return { content: style.content, width: style.width, height: style.height, backgroundColor: style.backgroundColor, position: style.position };
	});
	const daySep = await separator();
	expect(daySep).toMatchObject({ width: '22px', height: '1px', backgroundColor: 'rgba(22, 22, 21, 0.16)', position: 'absolute' });
	expect(daySep.content).not.toBe('none');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-menu-day.png`, animations: 'disabled' });

	await setTheme(page, 'dark');
	await expect.poll(async () => (await separator()).backgroundColor).toBe('rgba(236, 234, 228, 0.09)');
	const nightSep = await separator();
	expect(nightSep).toMatchObject({ width: '22px', height: '1px', backgroundColor: 'rgba(236, 234, 228, 0.09)', position: 'absolute' });
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-4-menu-night.png`, animations: 'disabled' });

	await setTheme(page, 'light');
	for (const name of ['Settings', 'Camera settings', 'Theme: System', 'Enter AR', 'Quit Modora']) {
		await page.keyboard.press('Tab');
		await expect(toolbar(page).getByRole('button', { name, exact: true })).toBeFocused();
	}
	await page.keyboard.press('Escape');
	await expect(menuItems(page)).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await trigger.click();
	await toolbar(page).getByRole('button', { name: 'Camera settings', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toBeVisible();
	await expect(menuItems(page)).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await trigger.click();
	await toolbar(page).getByRole('button', { name: 'Quit Modora', exact: true }).click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await expect.poll(calls).toContain('quit_app');
});

test('PRESERVE V32-4 overlay wake uses the V3.2 recipe and non-Tauri menu keeps four items without separator', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { keepScreenAwake: true });
	await page.goto('/overlay');
	await waitForHydration(page);
	const overlayWake = page.locator('.overlay-wake-status .wake-indicator');
	await expect(overlayWake).toBeVisible();
	expect(await overlayWake.getAttribute('class')).toContain('wake-indicator--companion');
	expect(await read(overlayWake, ['font-size', 'padding', 'background-color', 'color', 'border-top', 'box-shadow'])).toEqual({
		fontSize: '9.5px', padding: '5px 8px', backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(127, 123, 114)', borderTop: '1px solid rgb(22, 22, 21)',
		boxShadow: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px'
	});
	const overlayWakeBox = (await overlayWake.boundingBox())!;
	expect([overlayWakeBox.x, overlayWakeBox.y]).toEqual([16, 46]);

	await page.goto('/app');
	await waitForHydration(page);
	await toolbar(page).getByRole('button', { name: 'Controls', exact: true }).click();
	expect(await labels(menuItems(page))).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR']);
	await expect(toolbar(page).getByRole('button', { name: /quit|setup|wizard|wand/i })).toHaveCount(0);
	expect(await menuItems(page).evaluateAll((els) => els.map((el) => getComputedStyle(el, '::before').content))).toEqual(Array(4).fill('none'));
});
