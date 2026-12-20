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
	})).toEqual(['#232321', '#ff5a1f', '#131312']);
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

test('the overlay reply stays a docked bubble without the Companion chat recipes', async ({ page }) => {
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
	await input.press('Enter');
	const docked = page.locator('.speech-bubble-container.docked');
	await expect(docked).toContainText('Hello from the overlay.');
	await expect(docked.locator('.z-chat-bubble, .z-flap')).toHaveCount(0);
	// No speaker label: the bubble is the container's only child.
	await expect(docked.locator(':scope > :not(.speech-bubble)')).toHaveCount(0);
	await expect(docked.locator('.bubble-tail-down')).toBeAttached();
});
