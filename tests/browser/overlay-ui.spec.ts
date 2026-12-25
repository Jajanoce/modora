import { test, expect, type Page } from '@playwright/test';
import { openApp, setLoading, waitForHydration, snap } from './helpers';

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
	await expect(overlay.locator('.scene-container canvas[data-engine]')).toBeVisible();
	await expect(overlay.locator('.vrm-scene-fallback')).toHaveCount(0);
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
	{ mode: 'light', paper: 'rgb(255, 255, 255)', field: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)', edge: 'rgb(22, 22, 21)', zInk: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', focus: 'rgb(22, 22, 21)' },
	{ mode: 'dark', paper: 'rgb(42, 42, 39)', field: 'rgb(53, 53, 48)', ink: 'rgb(207, 203, 194)', edge: 'rgb(60, 59, 54)', zInk: 'rgb(207, 203, 194)', shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px', cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset', focus: 'rgb(255, 110, 56)' }
]) {
	test(`overlay chrome uses Modora recipes in ${theme.mode}`, async ({ page }) => {
		await page.addInitScript(({ mode, withoutAvatar }) => {
			localStorage.setItem('colorMode', mode);
			if (withoutAvatar) (globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		}, { mode: theme.mode, withoutAvatar: !process.env.VISUAL_REVIEW });
		await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
		await page.goto('/overlay');
		await waitForHydration(page);

		for (const selector of ['html', 'body', '.overlay-app', '.overlay-container']) {
			await expect(page.locator(selector)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}
		await expect(page.locator('.overlay-frame')).toHaveCount(0);
		const expectFrame = async (element: ReturnType<typeof page.locator>, background: string) => {
			await expect(element).toHaveCSS('border-radius', '0px');
			await expect(element).toHaveCSS('border-top', theme.mode === 'dark' ? '1px solid rgba(236, 234, 228, 0.16)' : `1px solid ${theme.ink}`);
			await expect(element).toHaveCSS('background-color', background);
			await expect(element).toHaveCSS('box-shadow', theme.shadow);
		};
		const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
		const chat = page.getByRole('button', { name: 'Open chat', exact: true });
		await expectFrame(camera, theme.paper);
		await camera.focus();
		await expect(camera).toHaveCSS('outline', `${theme.focus} solid 3px`);
		await expect(camera).toHaveCSS('outline-offset', '3px');
		await camera.press('Enter');
		const panel = page.getByRole('dialog', { name: 'Camera settings' });
		await expect(panel).toHaveCSS('border-radius', '0px');
		await expect(panel).toHaveCSS('border-top', `1px solid ${theme.edge}`);
		await expect(panel).toHaveCSS('background-color', theme.paper);
		await expect(panel).toHaveCSS('box-shadow', theme.cardShadow);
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
		const popoverInput = page.locator('.chat-bar-container .input-wrapper');
		await expect(popoverInput).toHaveCSS('border-radius', '0px');
		await expect(popoverInput).toHaveCSS('border-top', `1px solid ${theme.ink}`);
		await expect(popoverInput).toHaveCSS('background-color', theme.field);
		await expect(popoverInput).toHaveCSS('box-shadow', 'none');
		await expect(send).toHaveCSS('color', theme.mode === 'light' ? 'rgb(22, 22, 21)' : 'rgb(17, 17, 16)');
		await expect(send).toHaveCSS('width', '34px');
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

async function completeFirstConversation(page: Page) {
	await page.evaluate(async () => {
		const eventsPath = '/src/lib/engine/events.ts';
		const dataPath = '/src/lib/data/events/index.ts';
		const { eventsApi } = await import(/* @vite-ignore */ eventsPath);
		const { allEvents } = await import(/* @vite-ignore */ dataPath);
		await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
	});
}

async function configureOverlayChat(page: Page, speech = false) {
	await page.evaluate(async (withSpeech) => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
		if (withSpeech) {
			settingsStore.setProviderConfig('fish-audio', { apiKey: 'browser-test-only' });
			await modulesStore.setModuleSettings('speech', {
				...modulesStore.getModuleSettings('speech'),
				activeProvider: 'fish-audio',
				activeModel: 's2.1-pro-free',
				activeVoiceId: 'https://fish.audio/m/4f14b263c4ee418b9193de6ab1123015/'
			});
			await modulesStore.setModuleEnabled('speech', true);
		}
	}, speech);
	await completeFirstConversation(page);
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
		await expect(toggle).toHaveCSS('border-top', theme.dark ? '1px solid rgba(236, 234, 228, 0.16)' : `1px solid ${theme.ink}`);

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

type DockTheme = {
	mode: 'light' | 'dark';
	l2: string;
	l3: string;
	l4: string;
	edge: string;
	zInk: string;
	inEdge: string;
	ink: string;
	ink2: string;
	onSignal: string;
	shadow: string;
	plate: string;
	seam: string;
};
const dockThemes: DockTheme[] = [
	{
		mode: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)',
		edge: 'rgb(22, 22, 21)', zInk: 'rgb(22, 22, 21)', inEdge: '1px solid rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)', onSignal: 'rgb(22, 22, 21)',
		shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		plate: 'rgb(184, 179, 164)', seam: 'rgb(22, 22, 21)'
	},
	{
		mode: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)',
		edge: 'rgb(60, 59, 54)', zInk: 'rgb(207, 203, 194)', inEdge: '1px solid rgba(236, 234, 228, 0.16)', ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)', onSignal: 'rgb(17, 17, 16)',
		shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		plate: 'rgb(58, 57, 51)', seam: 'rgb(10, 10, 9)'
	}
];

type DockBox = { x: number; y: number; width: number; height: number };

for (const theme of dockThemes) {
	test(`T9o overlay dock uses V3 square geometry and controls in ${theme.mode}`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9O_CAPTURES;
		await openRail(page, theme.mode);
		await expect(page.locator('html')).toHaveClass(theme.mode === 'dark' ? /dark/ : /^(?!.*dark).*$/);
		const bar = page.locator('.chat-controls');
		const face = bar.locator('.chat-controls-face');
		await expect(bar).toHaveCSS('position', 'fixed');
		await expect(bar).toHaveCSS('bottom', '18px');
		await expect(bar).toHaveCSS('border-radius', '0px');
		await expect(face).toHaveCSS('background-color', theme.l2);
		await expect(face).toHaveCSS('border-top', `1px solid ${theme.edge}`);
		await expect(face).toHaveCSS('box-shadow', 'rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset');
		expect(await bar.evaluate((el) => {
			const css = getComputedStyle(el, '::after');
			return { background: css.backgroundColor, shadow: css.boxShadow, transform: css.transform, opacity: css.opacity };
		})).toEqual({ background: theme.plate, shadow: `${theme.seam} 1px 1px 0px 0px`, transform: 'matrix(1, 0, 0, 1, 5, 5)', opacity: '1' });
		const barBox = (await bar.boundingBox())!;
		expect(Math.abs(barBox.y + barBox.height - (800 - 18))).toBeLessThanOrEqual(1);
		expect(Math.abs(barBox.x + barBox.width / 2 - 640)).toBeLessThanOrEqual(1);

		const selector = bar.getByRole('button', { name: 'Companion stats', exact: true });
		const mic = bar.getByRole('button', { name: 'Quick voice input', exact: true });
		const chat = bar.locator('.floating-chat-icon');
		await expect(selector).toBeVisible();
		await expect(mic).toBeVisible();
		await expect(chat).toBeVisible();
		await expect(chat).toHaveAccessibleName('Open chat');
		const [sBox, mBox, cBox] = (await Promise.all([selector, mic, chat].map((loc) => loc.boundingBox()))) as DockBox[];
		expect(sBox.x).toBeLessThan(mBox.x);
		expect(mBox.x).toBeLessThan(cBox.x);
		expect([mBox.width, mBox.height]).toEqual([30, 30]);
		expect([cBox.width, cBox.height]).toEqual([30, 30]);
		expect(sBox.height).toBeCloseTo(30, 1);
		for (const control of [mic, chat]) {
			await expect(control).toHaveCSS('background-color', theme.l3);
			await expect(control).toHaveCSS('border-top', theme.inEdge);
			await expect(control).toHaveCSS('box-shadow', 'none');
			await expect(control).toHaveCSS('border-radius', '0px');
			await expect(control).toHaveCSS('color', theme.ink2);
		}
		await expect(selector).toHaveCSS('background-color', theme.l3);
		await expect(selector).toHaveCSS('border-top', theme.inEdge);
		await expect(selector).toHaveCSS('box-shadow', 'none');
		const selectorStyle = await selector.evaluate((el) => {
			const css = getComputedStyle(el);
			return { family: css.fontFamily, size: css.fontSize, weight: css.fontWeight, color: css.color };
		});
		expect(selectorStyle.family).toContain('JetBrains Mono');
		expect(selectorStyle).toMatchObject({ size: '10.5px', weight: '700', color: theme.ink });

		await mic.hover();
		await expect(mic).toHaveCSS('background-color', theme.l4);
		await expect(mic).toHaveCSS('color', theme.ink);
		await chat.hover();
		await expect(chat).toHaveCSS('background-color', theme.l4);
		await chat.click();
		await expect(chat).toHaveAccessibleName('Collapse chat');
		await expect(chat).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(chat).toHaveCSS('color', theme.onSignal);
		await expect(chat).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
		if (captureDir) {
			const box = (await bar.boundingBox())!;
			await page.screenshot({
				path: `${captureDir}/overlay-dock-${theme.mode}.png`, omitBackground: true, animations: 'disabled',
				clip: { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: box.width + 32, height: box.height + 32 }
			});
		}
	});
}

for (const theme of dockThemes) {
	test(`T9o quick chat popover sits above the dock with Quick message field in ${theme.mode}`, async ({ page }) => {
		test.setTimeout(90_000);
		const captureDir = process.env.MODORA_T9O_CAPTURES;
		await openRail(page, theme.mode);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const bar = page.locator('.chat-controls');
		const chat = bar.locator('.floating-chat-icon');
		await expect(page.locator('.chat-bar-container')).toHaveCount(0);
		await chat.click();
		const container = page.locator('.chat-bar-container');
		const pop = page.locator('.quick-chat-popover');
		await expect(pop).toBeVisible();
		await expect(bar.getByRole('button', { name: 'Quick voice input', exact: true })).toBeVisible();
		await expect(container).toHaveCSS('position', 'fixed');
		await expect(container).toHaveCSS('bottom', '82px');
		const popBox = (await pop.boundingBox())!;
		expect(Math.abs(popBox.width - 380)).toBeLessThanOrEqual(1);
		expect(Math.abs(popBox.x + popBox.width / 2 - 640)).toBeLessThanOrEqual(1);
		expect(Math.abs(popBox.y + popBox.height - (800 - 82))).toBeLessThanOrEqual(1);
		await expect(pop).toHaveCSS('background-color', theme.l2);
		await expect(pop).toHaveCSS('border-top', theme.inEdge);
		await expect(pop).toHaveCSS('box-shadow', theme.shadow);
		await expect(pop).toHaveCSS('border-radius', '0px');
		await expect(pop.getByText('Say something to Modora.', { exact: true })).toBeVisible();
		const input = pop.getByRole('textbox', { name: 'Message', exact: true });
		await expect(input).toHaveAttribute('placeholder', 'Quick message...');
		const send = pop.getByRole('button', { name: 'Send message', exact: true });
		await expect(send).toBeDisabled();
		await expect(send).toHaveCSS('width', '34px');
		await expect(send).toHaveCSS('height', '34px');
		await expect(send).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(pop.locator('.input-wrapper')).toHaveCSS('background-color', theme.l3);
		if (captureDir) {
			await page.screenshot({ path: `${captureDir}/overlay-quick-chat-${theme.mode}.png`, omitBackground: true, animations: 'disabled' });
		}

		await page.keyboard.press('Escape');
		await expect(pop).toHaveCount(0);
		const open = page.getByRole('button', { name: 'Open chat', exact: true });
		await expect(open).toBeFocused();
		await open.click();
		await expect(pop).toBeVisible();
		await page.setViewportSize({ width: 390, height: 800 });
		const narrowBox = (await pop.boundingBox())!;
		expect(Math.abs(narrowBox.width - 350)).toBeLessThanOrEqual(1);
		expect(Math.abs(narrowBox.x + narrowBox.width / 2 - 195)).toBeLessThanOrEqual(1);
		expect(Math.abs(narrowBox.y + narrowBox.height - (800 - 82))).toBeLessThanOrEqual(1);
		await page.getByRole('button', { name: 'Collapse chat', exact: true }).click();
		await expect(pop).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Open chat', exact: true })).toHaveCount(1);
	});
}

test('T9o quick chat sends through the existing companion pipeline and keeps messages in the popover', async ({ page }) => {
	test.setTimeout(90_000);
	await openRail(page, 'light');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.route('**/api/chat', (route) =>
		route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Hello from the dock.')}\n` })
	);
	await configureOverlayChat(page);
	const bar = page.locator('.chat-controls');
	const chat = bar.locator('.floating-chat-icon');
	await chat.click();
	const pop = page.locator('.quick-chat-popover');
	const input = pop.getByPlaceholder('Quick message...');
	await input.fill('Hi from the dock');
	const send = pop.getByRole('button', { name: 'Send message', exact: true });
	await expect(send).toBeEnabled();
	const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
	await input.press('Enter');
	expect((await response).ok()).toBe(true);
	await expect(pop).toHaveCount(0);
	await expect(page.locator('.speech-bubble-container.docked .message')).toHaveText('Hello from the dock.');
	await chat.click();
	await expect(pop).toBeVisible();
	await expect(pop.getByText('Hi from the dock', { exact: true })).toBeVisible();
	await expect(pop.getByText('Hello from the dock.', { exact: true })).toBeVisible();
	await expect(input).toHaveValue('');
});

test('T9o quick chat surfaces TTS playback errors through the shared hint', async ({ page }) => {
	test.setTimeout(90_000);
	await openRail(page, 'light');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.route('**/api/chat', (route) =>
		route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Hello with voice.')}\n` })
	);
	await page.route('**/api/tts/fish-audio', (route) =>
		route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Voice offline.' }) })
	);
	await configureOverlayChat(page, true);
	await page.locator('.chat-controls .floating-chat-icon').click();
	const pop = page.locator('.quick-chat-popover');
	const input = pop.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Speak please');
	await input.press('Enter');
	const toast = page.locator('.toasts.bottom .toast');
	await expect(toast).toBeVisible();
	await expect(toast).toContainText('Fish Audio error 503: Voice offline.');
});

test('T9o quick chat marks the field busy and readonly while loading with Stop reply', async ({ page }) => {
	await openRail(page, 'light');
	await page.locator('.chat-controls .floating-chat-icon').click();
	const pop = page.locator('.quick-chat-popover');
	const input = pop.getByRole('textbox', { name: 'Message', exact: true });
	await expect(input).toHaveAttribute('aria-busy', 'false');
	await setLoading(page, true);
	await expect(input).toHaveAttribute('aria-busy', 'true');
	await expect(input).toHaveAttribute('readonly', '');
	await expect(pop.getByRole('button', { name: 'Stop reply', exact: true })).toBeVisible();
	await expect(pop.getByRole('button', { name: 'Send message', exact: true })).toHaveCount(0);
	await setLoading(page, false);
	await expect(input).toHaveAttribute('aria-busy', 'false');
	await expect(input).not.toHaveAttribute('readonly', '');
	await expect(pop.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
});

test('T9o quick chat ignores form submits during IME composition', async ({ page }) => {
	test.setTimeout(90_000);
	await openRail(page, 'light');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	let requests = 0;
	await page.route('**/api/chat', (route) => {
		requests++;
		return route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Reply after IME.')}\n` });
	});
	await configureOverlayChat(page);
	await page.locator('.chat-controls .floating-chat-icon').click();
	const pop = page.locator('.quick-chat-popover');
	const input = pop.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('こんにちは');
	await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'こんにちは' })));
	await input.evaluate((el) => (el.closest('form') as HTMLFormElement).requestSubmit());
	await page.waitForTimeout(150);
	expect(requests).toBe(0);
	await expect(pop).toBeVisible();
	await expect(input).toHaveValue('こんにちは');
	await input.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'こんにちは' })));
	const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
	await input.evaluate((el) => (el.closest('form') as HTMLFormElement).requestSubmit());
	expect((await response).ok()).toBe(true);
	await expect(pop).toHaveCount(0);
});

test('T9o overlay dock mic keeps its voice recording state', async ({ page }) => {
	await page.addInitScript(() => {
		class FakeRecognition extends EventTarget {
			onstart: (() => void) | null = null;
			onend: (() => void) | null = null;
			start() { this.onstart?.(); }
			stop() { this.onend?.(); }
			abort() { this.onend?.(); }
		}
		Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
	});
	await openRail(page, 'light');
	const bar = page.locator('.chat-controls');
	await bar.getByRole('button', { name: 'Quick voice input', exact: true }).click();
	await expect(bar.getByRole('button', { name: 'Stop recording', exact: true })).toBeVisible();
	await bar.getByRole('button', { name: 'Stop recording', exact: true }).click();
	await expect(bar.getByRole('button', { name: 'Quick voice input', exact: true })).toBeVisible();
});
