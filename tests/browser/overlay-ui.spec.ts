import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration, snap } from './helpers';

test('overlay controls work with keyboard and touch and theme changes sync between windows', async ({ page, context }) => {
	test.setTimeout(90_000);
	await openApp(page);
	await page.goto('/app/settings/display');
	const overlay = await context.newPage();
	await overlay.goto('/overlay');
	await waitForHydration(overlay);
	await page.getByRole('group', { name: 'Color mode' }).getByRole('button', { name: 'Dark', exact: true }).click();
	await expect(overlay.locator('html')).toHaveClass(/dark/);
	await expect(overlay.locator('.overlay-app')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	const camera = overlay.getByRole('button', { name: 'Camera settings', exact: true });
	await camera.focus();
	await expect(camera).toHaveCSS('opacity', '1');
	await camera.press('Enter');
	const panel = overlay.locator('.camera-panel');
	await expect(panel).toBeVisible();
	expect(await panel.evaluate(el => {
		const style = getComputedStyle(el);
		return ['--t3-surface-overlay', '--accent', '--accent-contrast'].map(name =>
			style.getPropertyValue(name).trim().toLowerCase()
		);
	})).toEqual(['#2a2a27', '#ff5a1f', '#111110']);
	await overlay.keyboard.press('Escape');
	await expect(overlay.locator('.camera-panel')).toHaveCount(0);
	await expect(camera).toBeFocused();
	const lock = overlay.getByRole('button', { name: 'Lock position', exact: true });
	await lock.focus();
	await lock.press('Enter');
	await expect(overlay.getByRole('button', { name: 'Unlock position', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await overlay.reload();
	await waitForHydration(overlay);
	await expect(overlay.getByRole('button', { name: 'Unlock position', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await overlay.getByRole('button', { name: 'Open chat', exact: true }).click();
	const input = overlay.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Keep my overlay draft');
	await input.press('Escape');
	await expect(input).toHaveCount(0);
	await expect(overlay.getByRole('button', { name: 'Open chat', exact: true })).toBeFocused();
	await overlay.getByRole('button', { name: 'Open chat', exact: true }).click();
	await expect(input).toHaveValue('Keep my overlay draft');
	await overlay.getByRole('button', { name: 'Collapse chat', exact: true }).click();
	await overlay.getByRole('button', { name: 'Companion stats', exact: true }).click();
	const stats = overlay.getByRole('dialog', { name: 'Companion stats' });
	await expect(stats.locator('.companion-state-summary')).toBeVisible();
	await snap(overlay, 'overlay-stats-dark.png');
	await stats.getByRole('link', { name: 'Character settings' }).click();
	await expect(overlay).toHaveURL(/app\/settings\/persona\?view=state$/);
	expect(await overlay.locator('body').evaluate(el => el.style.background)).toBe('');
	await overlay.close();
});

for (const theme of [
	{ mode: 'light', paper: 'rgb(255, 255, 255)', field: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', focus: 'rgb(22, 22, 21)' },
	{ mode: 'dark', paper: 'rgb(42, 42, 39)', field: 'rgb(53, 53, 48)', ink: 'rgb(207, 203, 194)', shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px', focus: 'rgb(255, 110, 56)' }
]) {
	test(`overlay chrome uses Modora recipes in ${theme.mode}`, async ({ page }) => {
		await page.addInitScript(({ mode, withoutAvatar }) => {
			localStorage.setItem('colorMode', mode);
			if (withoutAvatar) (globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		}, { mode: theme.mode, withoutAvatar: !process.env.VISUAL_REVIEW });
		await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
		await page.goto('/overlay');
		await waitForHydration(page);

		for (const selector of ['html', 'body', '.overlay-app', '.overlay-container', '.overlay-frame']) {
			await expect(page.locator(selector)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}
		const expectFrame = async (element: ReturnType<typeof page.locator>, background: string) => {
			await expect(element).toHaveCSS('border-radius', '0px');
			await expect(element).toHaveCSS('border-top', `2px solid ${theme.ink}`);
			await expect(element).toHaveCSS('background-color', background);
			await expect(element).toHaveCSS('box-shadow', theme.shadow);
		};
		const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
		const chat = page.getByRole('button', { name: 'Open chat', exact: true });
		await expectFrame(camera, theme.paper);
		await expectFrame(chat, theme.paper);
		await expectFrame(page.getByRole('button', { name: 'Quick voice input' }), theme.paper);
		await expectFrame(page.locator('.chat-controls'), theme.paper);
		await camera.focus();
		await expect(camera).toHaveCSS('outline', `${theme.focus} solid 3px`);
		await expect(camera).toHaveCSS('outline-offset', '3px');
		await camera.press('Enter');
		const panel = page.getByRole('dialog', { name: 'Camera settings' });
		await expectFrame(panel, theme.paper);
		await expect(panel).toHaveCSS('backdrop-filter', 'none');
		await expect(panel.getByRole('button', { name: 'Reset camera' })).toBeDisabled();
		const zoom = panel.getByRole('slider', { name: /Zoom/ });
		await zoom.focus();
		await snap(page, `overlay-camera-${theme.mode}.png`, { omitBackground: true, animations: 'disabled' });
		await zoom.press('ArrowRight');
		await expect(panel.getByRole('button', { name: 'Reset camera' })).toBeEnabled();
		await panel.getByRole('button', { name: 'Reset camera' }).click();
		await expect(panel.getByRole('button', { name: 'Reset camera' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);

		await chat.click();
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		const send = page.getByRole('button', { name: 'Send message', exact: true });
		await expect(send).toBeDisabled();
		await input.fill('Hello, Modora.');
		await expect(send).toBeEnabled();
		await expectFrame(page.locator('.chat-bar-container .input-wrapper'), theme.field);
		await expect(send).toHaveCSS('color', theme.mode === 'light' ? 'rgb(22, 22, 21)' : 'rgb(17, 17, 16)');
		await expect(send).toHaveCSS('width', '54px');
		await snap(page, `overlay-composer-${theme.mode}.png`, { omitBackground: true, animations: 'disabled' });
	});
}

test('the overlay reply stays a docked bubble without the Companion chat recipes', async ({ page }) => {
	await page.addInitScript(() => {
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.route('**/api/chat', (route) =>
		route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Hello from the overlay.')}\n` })
	);
	await page.goto('/overlay');
	await waitForHydration(page);
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
	});
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Hi');
	const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/chat');
	await input.press('Enter');
	expect((await response).ok()).toBe(true);
	await expect(input).toHaveCount(0);
	const docked = page.locator('.speech-bubble-container.docked');
	await expect(docked.locator('.message')).toHaveText('Hello from the overlay.');
	await expect(docked.locator('.z-chat-bubble, .z-flap')).toHaveCount(0);
	// No speaker label: the bubble is the container's only child.
	await expect(docked.locator(':scope > :not(.speech-bubble)')).toHaveCount(0);
	await expect(docked.locator('.bubble-tail-down')).toBeAttached();
});

type RailTheme = { mode: 'light' | 'dark'; dark: boolean; ink: string; onSignal: string };
const railThemes: RailTheme[] = [
	{ mode: 'light', dark: false, ink: 'rgb(22, 22, 21)', onSignal: 'rgb(22, 22, 21)' },
	{ mode: 'dark', dark: true, ink: 'rgb(207, 203, 194)', onSignal: 'rgb(17, 17, 16)' }
];
const railClip = { x: 1180, y: 0, width: 100, height: 260 };
const railLabels = [
	'Collapse bar',
	'Exit to main app',
	'Open Settings, keep avatar visible',
	'Camera settings',
	'Lock position'
];

async function openRail(page: Page, mode: RailTheme['mode']) {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.addInitScript((colorMode) => {
		localStorage.setItem('colorMode', colorMode);
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	}, mode);
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
}

async function revealRail(page: Page) {
	const box = (await page.locator('.overlay-rail').boundingBox())!;
	// The right padding is inside the rail but outside every button.
	await page.mouse.move(box.x + box.width - 1, box.y + 10);
}

for (const theme of railThemes) {
	test(`T9n overlay rail uses V3 geometry, order and orange hover in ${theme.mode}`, async ({ page }) => {
		await openRail(page, theme.mode);
		await expect(page.locator('html')).toHaveClass(theme.dark ? /dark/ : /^(?!.*dark).*$/);
		const rail = page.locator('.overlay-rail');
		await expect(rail).toHaveCSS('position', 'fixed');
		await expect(rail).toHaveCSS('top', '12px');
		await expect(rail).toHaveCSS('right', '14px');
		await expect(rail).toHaveCSS('display', 'flex');
		await expect(rail).toHaveCSS('flex-direction', 'column');
		await expect(rail).toHaveCSS('gap', '8px');
		await expect(rail).toHaveCSS('align-items', 'flex-end');
		const railBox = (await rail.boundingBox())!;
		expect(railBox.y).toBe(12);
		expect(railBox.x + railBox.width).toBe(1280 - 14);

		const buttons = rail.locator('.rail-btn');
		await expect(buttons).toHaveCount(5);
		expect(await buttons.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(railLabels);
		const boxes = (await Promise.all((await buttons.all()).map((button) => button.boundingBox()))).map((box) => box!);
		for (const [index, box] of boxes.entries()) {
			expect([box.width, box.height]).toEqual([30, 30]);
			expect(box.x).toBe(1280 - 17 - 30);
			expect(box.y).toBe(12 + index * (30 + 8));
		}
		for (const svg of await buttons.locator('svg').all()) {
			expect((await svg.boundingBox())!).toMatchObject({ width: 16, height: 16 });
		}

		const toggle = rail.locator('.rail-toggle');
		await expect(toggle).toHaveCount(1);
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await expect(toggle).toHaveAccessibleName('Collapse bar');
		await expect(toggle.locator('svg')).toHaveClass(/lucide-chevron-left/);
		await expect(toggle).toHaveCSS('border-radius', '0px');
		await expect(toggle).toHaveCSS('background-color', theme.mode === 'light' ? 'rgb(255, 255, 255)' : 'rgb(42, 42, 39)');
		await expect(toggle).toHaveCSS('border-top', `2px solid ${theme.ink}`);

		await revealRail(page);
		await expect(toggle).toHaveCSS('opacity', '1');
		await snap(page, `overlay-rail-${theme.mode}-expanded.png`, {
			omitBackground: true,
			animations: 'disabled',
			clip: railClip
		});

		for (let index = 0; index < 5; index++) {
			const button = buttons.nth(index);
			await button.hover();
			await expect(button).toHaveCSS('background-color', 'rgb(255, 90, 31)');
			await expect(button).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
			await expect(button).toHaveCSS('color', theme.onSignal);
			if (index === 0) {
				await snap(page, `overlay-rail-${theme.mode}-hover.png`, {
					omitBackground: true,
					animations: 'disabled',
					clip: railClip
				});
			}
		}
		await page.mouse.move(640, 400);
	});
}

for (const theme of railThemes) {
	test(`T9n overlay rail collapses and reopens keeping focus in ${theme.mode}`, async ({ page }) => {
		await openRail(page, theme.mode);
		const rail = page.locator('.overlay-rail');
		const toggle = rail.locator('.rail-toggle');
		const group = rail.locator('.overlay-rail-group');
		const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
		await expect(group).toBeVisible();
		await expect(camera).toBeVisible();
		await toggle.focus();
		await expect(toggle).toBeFocused();
		await toggle.press('Enter');
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await expect(toggle).toHaveAccessibleName('Expand bar');
		await expect(toggle.locator('svg')).toHaveClass(/lucide-chevron-right/);
		await expect(group).toBeHidden();
		await expect(camera).toBeHidden();
		await expect(rail.locator('.rail-btn:visible')).toHaveCount(1);
		await expect(toggle).toBeFocused();

		await toggle.evaluate((el) => (el as HTMLElement).blur());
		await revealRail(page);
		await expect(toggle).toHaveCSS('opacity', '1');
		await snap(page, `overlay-rail-${theme.mode}-collapsed.png`, {
			omitBackground: true,
			animations: 'disabled',
			clip: railClip
		});

		await toggle.focus();
		await toggle.press('Enter');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await expect(toggle).toHaveAccessibleName('Collapse bar');
		await expect(toggle.locator('svg')).toHaveClass(/lucide-chevron-left/);
		await expect(group).toBeVisible();
		await expect(camera).toBeVisible();
		await expect(rail.locator('.rail-btn:visible')).toHaveCount(5);
		await expect(toggle).toBeFocused();

		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-label', 'Expand bar');
		await expect(group).toBeHidden();
		await expect(toggle).toBeFocused();
		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-label', 'Collapse bar');
		await expect(group).toBeVisible();
		await expect(toggle).toBeFocused();
	});
}

test('T9n overlay rail keeps Tauri handlers, two-step quit, drag lock and focus order', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.addInitScript(() => {
		const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
		(window as unknown as { t9nCalls: typeof calls }).t9nCalls = calls;
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'overlay' } },
				transformCallback: () => 1,
				async invoke(command: string, args?: Record<string, unknown>) {
					calls.push({ command, args });
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					if (command === 'plugin:window|get_all_windows') return ['main', 'overlay'];
					if (command === 'plugin:window|outer_position') return { x: 0, y: 0 };
					if (command === 'plugin:window|scale_factor') return 1;
					if (command.startsWith('plugin:event|')) return 1;
					if (command.startsWith('plugin:global-shortcut|')) return true;
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	const calls = () =>
		page.evaluate(
			() =>
				(window as unknown as { t9nCalls: Array<{ command: string; args?: Record<string, unknown> }> }).t9nCalls
		);
	const rail = page.locator('.overlay-rail');
	const buttons = rail.locator('.rail-btn');
	await expect(buttons).toHaveCount(6);
	expect(await buttons.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual([
		...railLabels.slice(0, 4),
		'Lock position',
		'Quit Modora'
	]);
	const boxes = (await Promise.all((await buttons.all()).map((button) => button.boundingBox()))).map((box) => box!);
	for (const [index, box] of boxes.entries()) {
		expect([box.width, box.height]).toEqual([30, 30]);
		expect(box.x).toBe(1280 - 17 - 30);
		expect(box.y).toBe(12 + index * (30 + 8));
	}

	const quit = buttons.nth(5);
	await revealRail(page);
	await quit.hover();
	await expect(quit).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	await expect(quit).toHaveCSS('color', 'rgb(22, 22, 21)');
	await page.mouse.move(640, 400);

	const toggle = rail.locator('.rail-toggle');
	await toggle.focus();
	for (const name of [
		'Exit to main app',
		'Open Settings, keep avatar visible',
		'Camera settings',
		'Lock position',
		'Quit Modora'
	]) {
		await page.keyboard.press('Tab');
		await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
	}

	await page.evaluate(() => {
		(window as unknown as { t9nCalls: unknown[] }).t9nCalls.length = 0;
	});
	const scene = page.locator('.scene-container');
	await scene.dispatchEvent('mousedown');
	await expect
		.poll(async () =>
			(await calls()).some(
				(call) => call.command === 'plugin:window|start_dragging' && call.args?.label === 'overlay'
			)
		)
		.toBe(true);

	const lock = buttons.nth(4);
	await lock.focus();
	await lock.press('Enter');
	const unlock = page.getByRole('button', { name: 'Unlock position', exact: true });
	await expect(unlock).toHaveAttribute('aria-pressed', 'true');
	await expect(unlock).toBeFocused();
	expect(await page.evaluate(() => localStorage.getItem('modora-overlay-locked'))).toBe('true');
	const dragCallsBefore = (await calls()).filter((call) => call.command === 'plugin:window|start_dragging').length;
	await scene.dispatchEvent('mousedown');
	await page.waitForTimeout(100);
	expect((await calls()).filter((call) => call.command === 'plugin:window|start_dragging').length).toBe(dragCallsBefore);

	const settings = page.getByRole('button', { name: 'Open Settings, keep avatar visible', exact: true });
	await settings.focus();
	await settings.press('Enter');
	await expect
		.poll(async () =>
			(await calls()).some(
				(call) => call.command === 'plugin:event|emit_to' && call.args?.event === 'modora-open-settings'
			)
		)
		.toBe(true);
	const settingsCalls = await calls();
	expect(
		settingsCalls.some((call) => call.command === 'plugin:window|show' && call.args?.label === 'main')
	).toBe(true);
	expect(
		settingsCalls.some((call) => call.command === 'plugin:window|set_focus' && call.args?.label === 'main')
	).toBe(true);
	const emitted = settingsCalls.find(
		(call) => call.command === 'plugin:event|emit_to' && call.args?.event === 'modora-open-settings'
	);
	expect(emitted?.args).toMatchObject({
		target: { kind: 'AnyLabel', label: 'main' },
		event: 'modora-open-settings',
		payload: { path: '/app/settings' }
	});
	await expect(settings).toBeFocused();

	const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
	await camera.focus();
	await camera.press('Enter');
	const panel = page.getByRole('dialog', { name: 'Camera settings' });
	await expect(panel).toBeVisible();
	await expect(camera).toHaveAttribute('aria-expanded', 'true');
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect(camera).toBeFocused();

	await page.evaluate(() => {
		(window as unknown as { t9nCalls: unknown[] }).t9nCalls.length = 0;
	});
	const exit = page.getByRole('button', { name: 'Exit to main app', exact: true });
	await exit.focus();
	await exit.press('Enter');
	await expect
		.poll(async () =>
			(await calls()).some(
				(call) => call.command === 'plugin:window|hide' && call.args?.label === 'overlay'
			)
		)
		.toBe(true);
	const exitCalls = await calls();
	expect(exitCalls.some((call) => call.command === 'plugin:window|show' && call.args?.label === 'main')).toBe(true);
	expect(
		exitCalls.some((call) => call.command === 'plugin:window|set_focus' && call.args?.label === 'main')
	).toBe(true);
	await expect(exit).toBeFocused();

	await page.evaluate(() => {
		(window as unknown as { t9nCalls: unknown[] }).t9nCalls.length = 0;
	});
	await quit.focus();
	await quit.press('Enter');
	await expect(quit).toHaveAccessibleName('Click again to quit Modora');
	await expect(quit).toHaveClass(/rail-btn-danger/);
	await expect(quit).toBeFocused();
	await page.waitForTimeout(100);
	expect((await calls()).some((call) => call.command === 'quit_app')).toBe(false);
	await quit.press('Enter');
	await expect
		.poll(async () => (await calls()).some((call) => call.command === 'quit_app'), { timeout: 10_000 })
		.toBe(true);
});

test('T9n exit-to-main icon differs from the collapse toggle icon', async ({ page }) => {
	await openRail(page, 'light');
	const toggle = page.locator('.overlay-rail .rail-toggle');
	const exit = page.locator('.overlay-rail .rail-btn').nth(1);
	await expect(exit).toHaveAccessibleName('Exit to main app');
	await expect(exit).toHaveAttribute('title', 'Back to app');
	const iconOf = (locator: ReturnType<typeof page.locator>) =>
		locator.locator('svg').evaluate((el) => ({
			cls: el.getAttribute('class') ?? '',
			glyph: [...el.querySelectorAll('path, circle, rect, line, polyline, polygon')]
				.map((node) => node.outerHTML)
				.join('')
		}));
	const collapseIcon = await iconOf(toggle);
	const exitIcon = await iconOf(exit);
	expect(exitIcon.glyph).not.toBe(collapseIcon.glyph);
	expect(exitIcon.cls).not.toMatch(/lucide-chevron-left|lucide-chevron-right|lucide-power/);
});

test('T9n S16/S18 collapsed rail leaves tab order and armed quit cancels on blur', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.addInitScript(() => {
		const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
		(window as unknown as { t9nCalls: typeof calls }).t9nCalls = calls;
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'overlay' } },
				transformCallback: () => 1,
				async invoke(command: string, args?: Record<string, unknown>) {
					calls.push({ command, args });
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					if (command === 'plugin:window|get_all_windows') return ['main', 'overlay'];
					if (command === 'plugin:window|outer_position') return { x: 0, y: 0 };
					if (command === 'plugin:window|scale_factor') return 1;
					if (command.startsWith('plugin:event|')) return 1;
					if (command.startsWith('plugin:global-shortcut|')) return true;
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	const rail = page.locator('.overlay-rail');
	const toggle = rail.locator('.rail-toggle');
	const quit = rail.locator('.rail-btn').nth(5);
	const calls = () =>
		page.evaluate(
			() =>
				(window as unknown as { t9nCalls: Array<{ command: string; args?: Record<string, unknown> }> }).t9nCalls
		);

	await toggle.focus();
	await toggle.press('Space');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await page.keyboard.press('Tab');
	expect(await page.evaluate(() => !!document.activeElement?.closest('.overlay-rail'))).toBe(false);
	await toggle.focus();
	await toggle.press('Space');
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');

	await quit.focus();
	await quit.press('Enter');
	await expect(quit).toHaveAccessibleName('Click again to quit Modora');
	await page.keyboard.press('Tab');
	await expect(quit).toHaveAccessibleName('Quit Modora');
	expect((await calls()).some((call) => call.command === 'quit_app')).toBe(false);

	await rail.getByRole('button', { name: 'Open Settings, keep avatar visible', exact: true }).click();
	await expect.poll(async () => (await calls()).some((call) => call.command === 'plugin:event|emit_to')).toBe(true);
	expect((await calls()).some((call) => call.command === 'plugin:window|hide')).toBe(false);
});
