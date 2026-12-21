import { test, expect } from '@playwright/test';
import { openApp, waitForHydration, snap } from './helpers';

test('overlay controls work with keyboard and touch and theme changes sync between windows', async ({ page, context }) => {
	test.setTimeout(90_000);
	await openApp(page);
	await page.goto('/app/settings/display');
	const overlay = await context.newPage();
	await overlay.goto('/overlay');
	await waitForHydration(overlay);
	await page.getByRole('group', { name: 'Color theme' }).getByRole('button', { name: 'Dark', exact: true }).click();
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
