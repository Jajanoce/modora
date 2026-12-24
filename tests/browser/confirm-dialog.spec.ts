import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_3_CAPTURES;
const chatDisplay = { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' };

async function openClearChat(page: Page) {
	await openApp(page, chatDisplay);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts'; const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Keep me');
	});
	const trigger = page.getByRole('button', { name: 'Clear chat history', exact: true });
	await trigger.click();
	const dialog = page.getByRole('dialog', { name: 'Delete all messages?' });
	await expect(dialog).toBeVisible();
	return { trigger, dialog };
}

test('shared confirmation cancels by Cancel, Escape and scrim, then accepts once', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const { trigger, dialog } = await openClearChat(page);
	const messages = page.locator('.chat-window .message');
	const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
	await expect(cancel).toBeFocused();
	for (let i = 0; i < 4; i++) {
		await page.keyboard.press('Tab');
		await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await cancel.click();
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(messages).toHaveCount(1);
	await trigger.click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(messages).toHaveCount(1);
	await trigger.click();
	await expect(dialog).toBeVisible();
	await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(messages).toHaveCount(1);
	await trigger.click();
	await dialog.getByRole('button', { name: 'Clear chat', exact: true }).evaluate((el) => {
		(el as HTMLButtonElement).click(); (el as HTMLButtonElement).click();
	});
	await expect(dialog).toHaveCount(0); await expect(messages).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Open reminders', exact: true })).toBeFocused();
});

test('shared V3.2 modal grammar renders day and night', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const { trigger, dialog } = await openClearChat(page);
	await expect(dialog.locator('.modal-kicker')).toHaveText('Chat');
	await expect(dialog).toHaveClass(/\bsm\b/);
	await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)');
	await expect(dialog).toHaveCSS('border-top', '1px solid rgb(22, 22, 21)');
	await expect(dialog).toHaveCSS('border-radius', '0px');
	await expect(dialog.locator('.modal-kicker')).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(dialog.locator('.modal-kicker')).toHaveCSS('color', 'rgb(192, 58, 7)');
	await expect(dialog.locator('.modal-kicker .sq')).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	await expect(dialog.locator('.modal-close')).toHaveCSS('width', '28px');
	await expect(dialog.locator('.modal-foot')).toHaveCSS('border-top-width', '1px');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-3-clear-chat-day.png`, animations: 'disabled' });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(dialog).toHaveCSS('background-color', 'rgb(42, 42, 39)');
	await expect(dialog).toHaveCSS('border-top-color', 'rgb(60, 59, 54)');
	await expect(dialog.locator('.modal-kicker')).toHaveCSS('color', 'rgb(255, 122, 71)');
	await expect(dialog.getByRole('button', { name: 'Clear chat', exact: true })).toHaveCSS('background-color', 'rgb(217, 56, 41)');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-3-clear-chat-night.png`, animations: 'disabled' });
	await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
});

const mcpSeed = [{ id: 'srv-1', name: 'Fixture MCP', transport: 'http', url: 'http://127.0.0.1:3100/mcp/fixture', auth: { type: 'none' }, askBeforeRun: true, enabled: true }];

test('MCP server removal confirms, cancels unchanged and invokes removal once', async ({ page }) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.addInitScript((seed) => localStorage.setItem('modora-mcp-v1', JSON.stringify(seed)), mcpSeed);
	await page.goto('/app/settings/mcp'); await waitForHydration(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/mcp.svelte.ts'; const { mcpStore } = await import(/* @vite-ignore */ path);
		const remove = mcpStore.removeServer; const calls: string[] = [];
		(window as unknown as { mcpRemovals: string[] }).mcpRemovals = calls;
		Object.assign(mcpStore, { removeServer: (id: string) => { calls.push(id); remove(id); } });
	});
	const trigger = page.getByRole('button', { name: 'Remove server', exact: true });
	const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('modora-mcp-v1')!));
	const removals = () => page.evaluate(() => (window as unknown as { mcpRemovals: string[] }).mcpRemovals);
	await trigger.click();
	const dialog = page.getByRole('dialog', { name: 'Remove server?' });
	await expect(dialog).toBeVisible(); await expect(dialog).toContainText('Fixture MCP'); await expect(dialog).toContainText('deleted from this device');
	await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
	if (captureDir) {
		await page.screenshot({ path: `${captureDir}/v32-3-mcp-remove-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${captureDir}/v32-3-mcp-remove-night.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	}
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused(); await expect(trigger).toBeVisible();
	expect(await stored()).toHaveLength(1); expect(await removals()).toEqual([]);
	await trigger.click(); await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeVisible();
	await trigger.click(); await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0); await expect(trigger).toBeVisible(); expect(await stored()).toHaveLength(1);
	await trigger.click();
	await dialog.getByRole('button', { name: 'Remove server', exact: true }).evaluate((el) => {
		(el as HTMLButtonElement).click(); (el as HTMLButtonElement).click();
	});
	await expect(dialog).toHaveCount(0);
	await expect(page.getByText('No servers configured. Add one above to get started.')).toBeVisible();
	expect(await stored()).toEqual([]); expect(await removals()).toEqual(['srv-1']);
	await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeFocused();
});
