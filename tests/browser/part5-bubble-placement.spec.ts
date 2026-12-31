import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

const userBox = (page: Page) => page.locator('.full-avatar-user-message');
const modoraBox = (page: Page) => page.locator('.speech-bubble-container');

async function addMessage(page: Page, role: 'user' | 'assistant', content: string) {
	await page.evaluate(
		async ({ role, content }) => {
			const path = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ path);
			chatStore.addMessage(role, content);
		},
		{ role, content }
	);
}

async function configureChat(page: Page) {
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const eventsPath = '/src/lib/engine/events.ts';
		const dataPath = '/src/lib/data/events/index.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
		const { eventsApi } = await import(/* @vite-ignore */ eventsPath);
		const { allEvents } = await import(/* @vite-ignore */ dataPath);
		await eventsApi.recordCompletedEvent(
			allEvents.find((event: { id: string }) => event.id === 'first_conversation')
		);
	});
}

async function settledBoxes(page: Page) {
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

function expectInsideViewport(box: { x: number; y: number; width: number; height: number }, width: number, height: number) {
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
}

test('Part5 T1 full avatar pulls Modora left and the user right of center, near the avatar, across 1920x1080, 960x1080 and 960x600', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);

	const insets: Record<string, { modora: number; user: number }> = {};
	const modoraWidths: Record<string, number> = {};
	const modoraHeights: Record<string, number> = {};
	const userWidths: Record<string, number> = {};

	for (const [width, height] of [
		[1920, 1080],
		[960, 1080],
		[960, 600]
	] as const) {
		const key = `${width}x${height}`;
		await page.setViewportSize({ width, height });
		await addMessage(page, 'user', 'Placement probe');
		const user = userBox(page);
		await expect(user).toBeVisible();
		await expect(user).toContainText('Placement probe');
		await expect(user).toHaveCount(1);
		expect(await modoraBox(page).count()).toBeLessThanOrEqual(1);
		await settledBoxes(page);
		const userBounds = (await user.boundingBox())!;
		const composer = (await page.locator('.chat-window.docked').boundingBox())!;
		expectInsideViewport(userBounds, width, height);
		const userInset = width - (userBounds.x + userBounds.width);
		expect(userInset).toBeGreaterThan(48);
		expect(userInset).toBeLessThan(width / 4);
		expect(userBounds.x).toBeGreaterThan(width / 2);
		expect(userBounds.y + userBounds.height).toBeLessThanOrEqual(composer.y - 8);
		userWidths[key] = userBounds.width;

		await addMessage(page, 'assistant', 'Same-size probe');
		const modora = modoraBox(page);
		await expect(modora).toBeVisible();
		await expect(modora.locator('.message')).toHaveText('Same-size probe');
		await expect(userBox(page)).toHaveCount(1);
		await expect(userBox(page)).toContainText('Placement probe');
		await expect(modora.locator('.speech-bubble')).toHaveCSS('font-size', '13.5px');
		await settledBoxes(page);
		const modoraBounds = (await modora.boundingBox())!;
		const composerAfter = (await page.locator('.chat-window.docked').boundingBox())!;
		expectInsideViewport(modoraBounds, width, height);
		const modoraInset = modoraBounds.x;
		expect(modoraInset).toBeGreaterThan(48);
		expect(modoraInset).toBeLessThan(width / 4);
		expect(modoraBounds.x + modoraBounds.width).toBeLessThan(width / 2);
		expect(modoraBounds.y + modoraBounds.height).toBeLessThanOrEqual(composerAfter.y - 8);
		expect(Math.abs(modoraInset - userInset)).toBeLessThanOrEqual(1);
		insets[key] = { modora: modoraInset, user: userInset };
		modoraWidths[key] = modoraBounds.width;
		modoraHeights[key] = modoraBounds.height;
	}

	// Responsive inward offsets grow with the window; boxes keep their natural
	// moderate size instead of scaling with the viewport.
	expect(insets['1920x1080'].modora).toBeGreaterThan(insets['960x1080'].modora + 24);
	expect(insets['1920x1080'].user).toBeGreaterThan(insets['960x1080'].user + 24);
	expect(Math.abs(modoraWidths['1920x1080'] - modoraWidths['960x1080'])).toBeLessThanOrEqual(1);
	expect(Math.abs(modoraHeights['1920x1080'] - modoraHeights['960x1080'])).toBeLessThanOrEqual(1);
	expect(Math.abs(userWidths['1920x1080'] - userWidths['960x1080'])).toBeLessThanOrEqual(1);
});

test('Part5 T1 long full-avatar boxes stay inside the viewport and above the composer at 960x600', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 600 });
	await openApp(page, FULL_AVATAR);
	const longText =
		'Long placement probe keeps the bubble readable above the floating composer while staying inside the viewport at every supported window size. '.repeat(
			4
		);

	await addMessage(page, 'user', longText);
	const user = userBox(page);
	await expect(user).toBeVisible();
	await settledBoxes(page);
	const userBounds = (await user.boundingBox())!;
	const composer = (await page.locator('.chat-window.docked').boundingBox())!;
	expectInsideViewport(userBounds, 960, 600);
	expect(userBounds.width).toBeLessThanOrEqual(441);
	expect(userBounds.y + userBounds.height).toBeLessThanOrEqual(composer.y - 8);

	await addMessage(page, 'assistant', longText);
	const modora = modoraBox(page);
	await expect(modora).toBeVisible();
	await settledBoxes(page);
	const modoraBounds = (await modora.boundingBox())!;
	const composerAfter = (await page.locator('.chat-window.docked').boundingBox())!;
	expectInsideViewport(modoraBounds, 960, 600);
	expect(modoraBounds.width).toBeLessThanOrEqual(441);
	expect(modoraBounds.height).toBeLessThanOrEqual(192);
	expect(modoraBounds.y).toBeGreaterThanOrEqual(0);
	expect(modoraBounds.y + modoraBounds.height).toBeLessThanOrEqual(composerAfter.y - 8);
});

test('Part5 T1 max width derives from the effective inset with an equal opposite margin for both roles', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 400, height: 800 });
	await openApp(page, FULL_AVATAR);
	const long = 'Long placement probe wraps inside the available inset span at a narrow viewport. '.repeat(4);
	const contracts = [
		{ role: 'user' as const, box: userBox(page), edge: (r: { x: number; width: number }) => ({ inset: 400 - (r.x + r.width), opposite: r.x }) },
		{ role: 'assistant' as const, box: modoraBox(page), edge: (r: { x: number; width: number }) => ({ inset: r.x, opposite: 400 - (r.x + r.width) }) }
	];
	for (const { role, box, edge } of contracts) {
		await addMessage(page, role, long);
		await expect(box).toBeVisible();
		await settledBoxes(page);
		const longBox = (await box.boundingBox())!;
		const { inset, opposite } = edge(longBox);
		expect(Math.abs(inset - 16)).toBeLessThanOrEqual(1);
		expect(opposite).toBeGreaterThanOrEqual(inset - 1);
		expect(Math.abs(longBox.width - (400 - 2 * inset))).toBeLessThanOrEqual(1);
		await addMessage(page, role, 'Short');
		const shortLocator = role === 'user' ? userBox(page).last() : modoraBox(page).last();
		await expect(shortLocator).toContainText('Short');
		await settledBoxes(page);
		const shortBox = (await shortLocator.boundingBox())!;
		expect(shortBox.width).toBeLessThan(longBox.width - 8);
		expect(edge(shortBox).opposite).toBeGreaterThan(inset + 8);
	}
});

test('Part5 T1 overlay already keeps its single Modora bubble centered near the avatar above the dock, with no user box', async ({ page }) => {
	test.setTimeout(120_000);
	await page.addInitScript(() => {
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify('Overlay centered reply.')}\n`
		})
	);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await configureChat(page);
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Hi');
	const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
	await input.press('Enter');
	expect((await response).ok()).toBe(true);
	await expect(page.locator('.speech-bubble-container.docked .message')).toHaveText(
		'Overlay centered reply.'
	);
	await expect(page.locator('.full-avatar-user-message')).toHaveCount(0);
	await expect(page.locator('.speech-bubble-container')).toHaveCount(1);

	for (const [width, height] of [
		[1280, 800],
		[960, 600],
		[1920, 1080]
	] as const) {
		await page.setViewportSize({ width, height });
		await settledBoxes(page);
		const stage = (await page.locator('.scene-container').boundingBox())!;
		const bubble = (await page.locator('.speech-bubble-container.docked').boundingBox())!;
		const tail = (await page.locator('.bubble-tail-down').boundingBox())!;
		const dock = (await page.locator('.chat-controls').boundingBox())!;
		const center = bubble.x + bubble.width / 2;
		const stageCenter = stage.x + stage.width / 2;
		expect(Math.abs(stageCenter - width / 2)).toBeLessThanOrEqual(1);
		expect(Math.abs(center - stageCenter)).toBeLessThanOrEqual(1);
		expect(bubble.x).toBeGreaterThan(48);
		expect(width - (bubble.x + bubble.width)).toBeGreaterThan(48);
		expect(Math.abs(bubble.x - (width - (bubble.x + bubble.width)))).toBeLessThanOrEqual(1);
		expectInsideViewport(bubble, width, height);
		expect(Math.abs(bubble.y + bubble.height - (height - 112))).toBeLessThanOrEqual(1);
		expect(bubble.y + bubble.height).toBeLessThanOrEqual(dock.y - 8);
		expect(tail.y + tail.height).toBeLessThanOrEqual(dock.y);
		expectInsideViewport(dock, width, height);
		expect(Math.abs(dock.y + dock.height - (height - 18))).toBeLessThanOrEqual(1);
		await expect(page.locator('.overlay-container .bubble-tail-down')).toHaveCount(1);
		await expect(page.getByRole('button', { name: 'Open chat', exact: true })).toBeVisible();
	}
});
