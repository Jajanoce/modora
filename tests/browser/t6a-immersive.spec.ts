import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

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

function replyWith(dialogue: string) {
	return `${dialogue}\n\`\`\`json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n\`\`\``;
}

async function visibleMessageBoxes(page: Page) {
	return page.locator('.message, .speech-bubble, .speech-bubble-container, .z-chat-bubble').evaluateAll((elements) =>
		elements
			.filter((element) => {
				const node = element as HTMLElement & {
					checkVisibility?: (options?: object) => boolean;
				};
				return node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
			})
			.map((element) => element.className)
	);
}

test('T6a immersive hides Modora and user message boxes while keeping the composer usable', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	// A persisted full split must not leak the full-avatar bubble into Immersive.
	await openApp(page, { chatDisplayMode: 'bubble', chatWindowSplit: 'full', typingIndicatorDelayMs: 0 });
	await configureChat(page);

	const replies = [replyWith('Hidden immersive reply.'), replyWith('Second hidden reply.')];
	let nextCall = 0;
	let releaseFirst!: () => void;
	const firstGate = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route('**/api/chat', async (route) => {
		const call = nextCall++;
		if (call === 0) await firstGate;
		const reply = replies[Math.min(call, replies.length - 1)];
		await route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` });
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await expect(input).toBeVisible();
	await expect(page.locator('.bottom-chat-bar')).toBeVisible();
	await input.fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	await expect(input).toHaveAttribute('readonly', '');
	// Typing must not bring back a Modora card while the reply is pending.
	expect(await visibleMessageBoxes(page)).toEqual([]);
	await expect(page.locator('.speech-bubble-container')).toHaveCount(0);

	releaseFirst();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	expect(await visibleMessageBoxes(page)).toEqual([]);
	await expect(page.locator('.speech-bubble-container')).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(page.locator('.chat-window')).toHaveAttribute('aria-hidden', 'true');
	// The exchange is stored in the hidden chat history, never discarded.
	await expect(page.locator('.chat-window .message')).toHaveCount(2);
	await expect(page.locator('.chat-window .message.user .bubble')).toHaveText('Hello there');
	await expect(page.locator('.chat-window .message.assistant .bubble')).toContainText('Hidden immersive reply.');
	await expect(input).toBeVisible();
	await expect(input).toHaveValue('');

	await input.fill('Second question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(input).toHaveAttribute('readonly', '');
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	expect(await visibleMessageBoxes(page)).toEqual([]);
	await expect(page.locator('.speech-bubble-container')).toHaveCount(0);
	await expect(page.locator('.chat-window .message')).toHaveCount(4);
	await expect(page.locator('.chat-window .message.user .bubble').last()).toHaveText('Second question');
	await expect(page.locator('.chat-window .message.assistant .bubble').last()).toContainText('Second hidden reply.');
	await expect(input).toBeVisible();
	await input.fill('Still usable');
	await expect(input).toHaveValue('Still usable');
});

test('T6a immersive keeps an LLM provider error visible as an alert', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'bubble' });
	await configureChat(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: '{"error":"Upstream exploded"}'
		})
	);

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await expect(input).toBeVisible();
	await input.fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	const alert = page.getByRole('alert');
	await expect(alert).toBeVisible();
	await expect(alert).toContainText('Upstream exploded');
	expect(await visibleMessageBoxes(page)).toEqual([]);
	await expect(page.locator('.speech-bubble-container')).toHaveCount(0);
	await expect(page.locator('.chat-window .message')).toHaveCount(0);
	// The failed message returns to the composer instead of becoming a user box.
	await expect(input).toHaveValue('Hello there');
	await alert.getByRole('button', { name: 'Dismiss', exact: true }).press('Enter');
	await expect(alert).toHaveCount(0);
	await expect(input).toBeVisible();
	await input.fill('Still usable');
	await expect(input).toHaveValue('Still usable');
});

test('T6a full avatar still shows its SpeechBubble', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' });
	await configureChat(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith('Full avatar reply.'))}\n`
		})
	);

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Show the reply');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	const bubble = page.locator('.speech-bubble-container');
	await expect(bubble).toBeVisible();
	await expect(bubble.locator('.message')).toContainText('Full avatar reply.');
	await expect(page.locator('.speech-bubble-container')).toHaveCount(1);
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
});
