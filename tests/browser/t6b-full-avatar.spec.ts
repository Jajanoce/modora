import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

async function configureChat(page: Page, direct = false) {
	await page.evaluate(async (direct) => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const eventsPath = '/src/lib/engine/events.ts';
		const dataPath = '/src/lib/data/events/index.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', {
			apiKey: 'browser-test-only',
			...(direct ? { baseUrl: `${window.location.origin}/probe/v1` } : {})
		});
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
	}, direct);
}

function replyWith(dialogue: string) {
	return `${dialogue}\n\`\`\`json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n\`\`\`\n`;
}

const userBox = (page: Page) => page.locator('.full-avatar-user-message');
const modoraBox = (page: Page) => page.locator('.speech-bubble-container');
const fullAvatarInset = (width: number) => Math.min(320, Math.max(24, width * 0.16));

async function visibleBoxes(page: Page) {
	return page.locator('.speech-bubble-container, .full-avatar-user-message').evaluateAll((elements) =>
		elements.filter((element) => {
			const node = element as HTMLElement & { checkVisibility?: (options?: object) => boolean };
			return node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
		}).length
	);
}

async function storedMessages(page: Page) {
	return page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		return chatStore.messages.map((message: { role: string; content: string }) => ({
			role: message.role,
			content: message.content
		}));
	});
}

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

async function setStreamingPartial(page: Page, content: string) {
	await page.evaluate(async (content) => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.updateLastMessage(content);
	}, content);
}

async function setTypingDelay(page: Page, ms: number) {
	await page.evaluate(async (ms) => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setTypingIndicatorDelayMs(ms);
	}, ms);
}

function holdReply() {
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const request = new Promise<void>((resolve) => {
		started = resolve;
	});
	return { release: () => release(), started: () => started(), gate, request };
}

test('T6b full avatar keeps one box through typing delay, typing dots, streaming and settled', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 10_000 });
	await configureChat(page);

	const reply = holdReply();
	await page.route('**/api/chat', async (route) => {
		reply.started();
		await reply.gate;
		await route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith('Final clean reply.'))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('First user message');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await reply.request;
	await expect(input).toHaveAttribute('readonly', '');

	// Existing typing delay: the last committed user message is the only box.
	await expect(userBox(page)).toBeVisible();
	await expect(userBox(page)).toContainText('First user message');
	await expect(userBox(page).locator('.z-chat-bubble--user')).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	await expect(userBox(page).locator('.z-chat-bubble--user')).toHaveCSS('border-top-color', 'rgb(22, 22, 21)');
	await expect(modoraBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);
	const userBounds = (await userBox(page).boundingBox())!;
	expect(userBounds.x + userBounds.width).toBeGreaterThan(1280 / 2);
	expect(Math.abs(userBounds.x + userBounds.width - (1280 - fullAvatarInset(1280)))).toBeLessThanOrEqual(2);
	expect(userBounds.x).toBeGreaterThanOrEqual(0);

	// Once responding starts, the single box flips to Modora left with typing dots.
	await setTypingDelay(page, 0);
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(1);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	const typingBounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(typingBounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);

	// Streaming partial replaces the dots in the same left box with clean text.
	await setStreamingPartial(page, '<thinking>plan</thinking>Hola parcial');
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(modoraBox(page).locator('.message')).toHaveText('Hola parcial');
	await expect(modoraBox(page).locator('.message')).not.toContainText('thinking');
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	const streamingBounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(streamingBounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.message')).toContainText('Final clean reply.');
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(1);
	expect(await visibleBoxes(page)).toBe(1);
	const settledBounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(settledBounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);
});

test('T6b full avatar alternates turns and keeps only the latest box', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await configureChat(page);

	let call = 0;
	const second = holdReply();
	await page.route('**/api/chat', async (route) => {
		const current = call++;
		if (current === 1) {
			second.started();
			await second.gate;
		}
		const dialogue = current === 0 ? 'Modora reply one.' : 'Modora reply two.';
		await route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith(dialogue))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('User message one');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraBox(page).locator('.message')).toContainText('Modora reply one.');
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);

	await setTypingDelay(page, 10_000);
	await input.fill('User message two');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await second.request;
	await expect(input).toHaveAttribute('readonly', '');
	await expect(userBox(page)).toBeVisible();
	await expect(userBox(page)).toContainText('User message two');
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.getByText('Modora reply one.', { exact: true })).toBeHidden();
	expect(await visibleBoxes(page)).toBe(1);
	const userBounds = (await userBox(page).boundingBox())!;
	expect(Math.abs(userBounds.x + userBounds.width - (1280 - fullAvatarInset(1280)))).toBeLessThanOrEqual(2);

	await setTypingDelay(page, 0);
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(1);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);

	await setStreamingPartial(page, 'Turn two partial');
	await expect(modoraBox(page).locator('.message')).toHaveText('Turn two partial');
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);

	second.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraBox(page).locator('.message')).toContainText('Modora reply two.');
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	const modoraBounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(modoraBounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);
});

test('T6b full avatar cleans incremental streaming markup without mutating history', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await configureChat(page);

	const reply = holdReply();
	await page.route('**/api/chat', async (route) => {
		reply.started();
		await reply.gate;
		await route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith('Final streaming reply.'))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Streaming question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await reply.request;
	await expect(input).toHaveAttribute('readonly', '');
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(1);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);

	const stages = [
		{ raw: '<thinking>oculto</thinking>Hola', text: 'Hola' },
		{ raw: '<thinking>oculto</thinking>Hola speak({"text":"bonito"})', text: 'Hola bonito' },
		{
			raw: '<thinking>oculto</thinking>Hola speak({"text":"bonito"}) speak({"text":"incompleto',
			text: 'Hola bonito'
		},
		{
			raw: '<thinking>oculto</thinking>Hola speak({"text":"bonito"}) speak({"text":"incompleto"})',
			text: 'Hola bonito incompleto'
		},
		{
			raw: '<thinking>oculto</thinking>Hola speak({"text":"bonito"}) speak({"text":"incompleto"}) ```j',
			text: 'Hola bonito incompleto'
		},
		{
			raw: '<thinking>oculto</thinking>Hola speak({"text":"bonito"}) speak({"text":"incompleto"}) ```json\n{"mood_change":{"emotion":"happy"}}',
			text: 'Hola bonito incompleto'
		}
	];
	for (const stage of stages) {
		await setStreamingPartial(page, stage.raw);
		await expect(modoraBox(page).locator('.message')).toHaveText(stage.text);
		await expect(modoraBox(page).locator('.message')).not.toContainText('speak(');
		await expect(modoraBox(page).locator('.message')).not.toContainText('thinking');
		await expect(modoraBox(page).locator('.message')).not.toContainText('```');
		await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
		await expect(userBox(page)).toHaveCount(0);
		expect(await visibleBoxes(page)).toBe(1);
		// The cleaner is render-only: the stored streaming content stays raw.
		expect((await storedMessages(page)).at(-1)).toEqual({
			role: 'assistant',
			content: stage.raw
		});
	}

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraBox(page).locator('.message')).toContainText('Final streaming reply.');
	await expect(modoraBox(page).locator('.message')).not.toContainText('speak(');
	await expect(modoraBox(page).locator('.message')).not.toContainText('```json');
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	const bounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(bounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);
});

test('T6b full avatar keeps the stored chat history and shows all of it again in 50/50', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await configureChat(page);

	let call = 0;
	await page.route('**/api/chat', (route) => {
		const dialogue = call++ === 0 ? 'History reply one.' : 'History reply two.';
		return route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith(dialogue))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	for (const message of ['History question one', 'History question two']) {
		await input.fill(message);
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
		await expect(input).toHaveValue('');
	}

	const before = await storedMessages(page);
	expect(before).toEqual([
		{ role: 'user', content: 'History question one' },
		{ role: 'assistant', content: 'History reply one.' },
		{ role: 'user', content: 'History question two' },
		{ role: 'assistant', content: 'History reply two.' }
	]);
	await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);
	await expect(modoraBox(page).locator('.message')).toContainText('History reply two.');
	await expect(userBox(page)).toHaveCount(0);

	await page.locator('.split-btn').click();
	await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '50-50');
	await expect(page.locator('.main-content')).toHaveClass(/layout-balanced/);
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	const panel = page.getByRole('region', { name: 'Chat window' });
	await expect(panel.locator('.message')).toHaveCount(4);
	await expect(panel.locator('.message:visible')).toHaveCount(4);
	const texts = await panel.locator('.message .bubble').allTextContents();
	for (const expected of ['History question one', 'History reply one.', 'History question two', 'History reply two.']) {
		expect(texts.join('\n')).toContain(expected);
	}
	expect(await storedMessages(page)).toEqual(before);

	await page.locator('.split-btn').click();
	await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '70-30');
	await expect(page.locator('.message:visible')).toHaveCount(4);
	await page.locator('.split-btn').click();
	await expect(page.locator('.split-btn')).toHaveAttribute('data-state', 'full');
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.message')).toContainText('History reply two.');
	await expect(userBox(page)).toHaveCount(0);
	expect(await storedMessages(page)).toEqual(before);
});

test('T6b full avatar keeps the Mod Host projection hiding Modora through typing, streaming and settled without a user fallback', async ({ page }) => {
	await page.addInitScript(() => {
		let mode = 'hide-when-present';
		let owner: string | null = 'local.bubble-control';
		let revision = 1;
		let reads = 0;
		const callbacks = new Map<number, (event: unknown) => void>();
		let next = 0;
		let listener: number | undefined;
		const host = {
			get listening() {
				return listener !== undefined;
			},
			get reads() {
				return reads;
			},
			set(nextMode: string, nextOwner: string | null, nextRevision: number) {
				mode = nextMode;
				owner = nextOwner;
				revision = nextRevision;
			},
			emit(nextRevision: number) {
				callbacks.get(listener!)?.({
					event: 'mod-host-revision',
					id: 1,
					payload: { revision: nextRevision }
				});
			}
		};
		(window as unknown as { preserveHost: typeof host }).preserveHost = host;
		Object.assign(window, {
			isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback(callback: (event: unknown) => void) {
					callbacks.set(++next, callback);
					return next;
				},
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command === 'mod_host_projection') {
						reads += 1;
						return { revision, bubble: { owner, mode } };
					}
					if (command === 'plugin:event|listen') {
						if (args?.event === 'mod-host-revision') listener = Number(args.handler);
						return 1;
					}
					if (command === 'plugin:event|unlisten') return 1;
					if (command.startsWith('plugin:window|')) return null;
					return undefined;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await expect
		.poll(() =>
			page.evaluate(() => {
				const host = (window as unknown as { preserveHost: { listening: boolean; reads: number } }).preserveHost;
				return host.listening && host.reads >= 2;
			})
		)
		.toBe(true);
	await configureChat(page, true);
	const reply = holdReply();
	await page.route('**/probe/v1/chat/completions', async (route) => {
		reply.started();
		await reply.gate;
		await route.fulfill({
			status: 200,
			contentType: 'text/event-stream',
			body: `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hidden by the mod.' } }] })}\n\ndata: [DONE]\n\n`
		});
	});
	await page.evaluate(() => {
		(window as unknown as { isTauri: boolean }).isTauri = false;
	});
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Projection question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await reply.request;
	await expect(input).toHaveAttribute('readonly', '');

	// Typing, streaming and settled all select Modora; suppression leaves zero boxes.
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(0);

	await setStreamingPartial(page, 'Hidden');
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(0);

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await page.evaluate(() => {
		(window as unknown as { isTauri: boolean }).isTauri = true;
	});
	const stored = await storedMessages(page);
	expect(stored.at(-1)).toEqual({ role: 'assistant', content: 'Hidden by the mod.' });
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(0);

	await page.evaluate(() => {
		const host = (window as unknown as {
			preserveHost: {
				set: (mode: string, owner: string | null, revision: number) => void;
				emit: (revision: number) => void;
			};
		}).preserveHost;
		host.set('observe', 'local.bubble-control', 2);
		host.emit(2);
	});
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.message')).toContainText('Hidden by the mod.');
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(1);
	const bounds = (await modoraBox(page).boundingBox())!;
	expect(Math.abs(bounds.x - fullAvatarInset(1280))).toBeLessThanOrEqual(2);
});

test('T6b full avatar keeps an LLM provider error visible without stale boxes', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await configureChat(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: '{"error":"Upstream exploded"}'
		})
	);

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	const alert = page.getByRole('alert');
	await expect(alert).toBeVisible();
	await expect(alert).toContainText('Upstream exploded');
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	expect(await visibleBoxes(page)).toBe(0);
	expect(await storedMessages(page)).toEqual([]);
	await expect(input).toHaveValue('Hello there');
});

test('T6b leaves 50/50 and 70/30 history layout unchanged', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '50-50' });
	await configureChat(page);
	for (let i = 0; i < 4; i++) {
		await addMessage(page, i % 2 ? 'assistant' : 'user', `Unchanged ${i}`);
	}
	const panel = page.getByRole('region', { name: 'Chat window' });
	await expect(page.locator('.main-content')).toHaveClass(/layout-balanced/);
	await expect(panel.locator('.message')).toHaveCount(4);
	await expect(panel.locator('.message:visible')).toHaveCount(4);
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	const balanced = (await panel.boundingBox())!;
	expect(Math.abs(balanced.width - 640)).toBeLessThanOrEqual(1);

	await page.locator('.split-btn').click();
	await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '70-30');
	await expect(page.locator('.main-content')).toHaveClass(/layout-avatar/);
	await expect(panel.locator('.message')).toHaveCount(4);
	await expect(panel.locator('.message:visible')).toHaveCount(4);
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(0);
	const avatar = (await panel.boundingBox())!;
	expect(Math.abs(avatar.width - 384)).toBeLessThanOrEqual(1);
});

test('T6b single box stays inside 1920x1080, 960x1080, 960x540 and narrow 700x800', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);

	for (const [width, height] of [
		[1920, 1080],
		[960, 1080],
		[960, 540],
		[700, 800]
	] as const) {
		await page.setViewportSize({ width, height });
		await addMessage(page, 'assistant', `Reply at ${width}x${height}`);
		const modora = modoraBox(page);
		await expect(modora).toBeVisible();
		await expect(modora.locator('.message')).toContainText(`Reply at ${width}x${height}`);
		await expect(userBox(page)).toHaveCount(0);
		expect(await visibleBoxes(page)).toBe(1);
		const modoraBounds = (await modora.boundingBox())!;
		expect(modoraBounds.x).toBeGreaterThanOrEqual(0);
		expect(modoraBounds.x).toBeLessThan(width / 2);
		expect(modoraBounds.y).toBeGreaterThanOrEqual(0);
		expect(modoraBounds.x + modoraBounds.width).toBeLessThanOrEqual(width);
		expect(modoraBounds.y + modoraBounds.height).toBeLessThanOrEqual(height);

		await addMessage(page, 'user', `Question at ${width}x${height}`);
		const user = userBox(page);
		await expect(user).toBeVisible();
		await expect(user).toContainText(`Question at ${width}x${height}`);
		await expect(modoraBox(page)).toHaveCount(0);
		await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);
		expect(await visibleBoxes(page)).toBe(1);
		const userBounds = (await user.boundingBox())!;
		expect(userBounds.x).toBeGreaterThanOrEqual(0);
		expect(userBounds.x + userBounds.width).toBeGreaterThan(width / 2);
		expect(userBounds.y).toBeGreaterThanOrEqual(0);
		expect(userBounds.x + userBounds.width).toBeLessThanOrEqual(width);
		expect(userBounds.y + userBounds.height).toBeLessThanOrEqual(height);
	}
});
