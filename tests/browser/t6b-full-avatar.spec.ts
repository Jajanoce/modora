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
const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';
const AVATAR_REFERENCE_1280 = { bodyLeft: 500, bodyRight: 780, faceLeft: 552, faceRight: 728 };

async function setAvatarReference(page: Page, reference: typeof AVATAR_REFERENCE_1280) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

function expectModoraBodyEdge(bounds: { x: number; width: number }, reference = AVATAR_REFERENCE_1280) {
	expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(reference.bodyLeft - 24);
	expect(bounds.x + bounds.width).toBeLessThanOrEqual(reference.bodyLeft - 16);
}

function expectUserBodyEdge(bounds: { x: number }, reference = AVATAR_REFERENCE_1280) {
	expect(bounds.x).toBeGreaterThanOrEqual(reference.bodyRight + 16);
	expect(bounds.x).toBeLessThanOrEqual(reference.bodyRight + 24);
}

async function entryKey(page: Page, role: 'user' | 'modora') {
	return page.locator(`.full-avatar-entry--${role}`).getAttribute('data-entry-key');
}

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

async function clearMessages(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.clearMessages();
	});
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

async function expectStackedAbove(page: Page, upper: ReturnType<typeof userBox>, lower: ReturnType<typeof modoraBox>) {
	const upperBounds = (await upper.boundingBox())!;
	const lowerBounds = (await lower.boundingBox())!;
	expect(upperBounds.y + upperBounds.height).toBeLessThan(lowerBounds.y);
}

test('T6b full avatar stacks the user above Modora through typing delay, typing dots, streaming and settled', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 10_000 });
	await setAvatarReference(page, AVATAR_REFERENCE_1280);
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
	const userKey = await entryKey(page, 'user');
	const userBounds = (await userBox(page).boundingBox())!;
	expect(userBounds.x + userBounds.width).toBeGreaterThan(1280 / 2);
	expectUserBodyEdge(userBounds);
	expect(userBounds.x).toBeGreaterThanOrEqual(0);

	// Once responding starts, Modora's typing appears below left and the user rises above right.
	await setTypingDelay(page, 0);
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(1);
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('First user message');
	expect(await visibleBoxes(page)).toBe(2);
	const modoraKey = await entryKey(page, 'modora');
	const typingBounds = (await modoraBox(page).boundingBox())!;
	const typingUserBounds = (await userBox(page).boundingBox())!;
	expectModoraBodyEdge(typingBounds);
	expectUserBodyEdge(typingUserBounds);
	expect(typingUserBounds.y + typingUserBounds.height).toBeLessThan(typingBounds.y);

	// Streaming partial replaces the dots in the same left box with clean text.
	await setStreamingPartial(page, '<thinking>plan</thinking>Hola parcial');
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(modoraBox(page).locator('.message')).toHaveText('Hola parcial');
	await expect(modoraBox(page).locator('.message')).not.toContainText('thinking');
	await expect(userBox(page)).toHaveCount(1);
	expect(await visibleBoxes(page)).toBe(2);
	expect(await entryKey(page, 'user')).toBe(userKey);
	expect(await entryKey(page, 'modora')).toBe(modoraKey);
	const streamingBounds = (await modoraBox(page).boundingBox())!;
	const streamingUserBounds = (await userBox(page).boundingBox())!;
	expectModoraBodyEdge(streamingBounds);
	expect(streamingUserBounds.y + streamingUserBounds.height).toBeLessThan(streamingBounds.y);

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraBox(page)).toBeVisible();
	await expect(modoraBox(page).locator('.message')).toContainText('Final clean reply.');
	await expect(modoraBox(page).locator('.z-typing-dots')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('First user message');
	await expect(page.locator('.speech-bubble')).toHaveCount(1);
	expect(await visibleBoxes(page)).toBe(2);
	expect(await entryKey(page, 'user')).toBe(userKey);
	expect(await entryKey(page, 'modora')).toBe(modoraKey);
	const settledBounds = (await modoraBox(page).boundingBox())!;
	const settledUserBounds = (await userBox(page).boundingBox())!;
	expectModoraBodyEdge(settledBounds);
	expectUserBodyEdge(settledUserBounds);
	expect(settledUserBounds.y + settledUserBounds.height).toBeLessThan(settledBounds.y);
});

test('T6b full avatar alternates turns, rises Modora and evicts the previous user on the next send', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await setAvatarReference(page, AVATAR_REFERENCE_1280);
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
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('User message one');
	expect(await visibleBoxes(page)).toBe(2);
	await expectStackedAbove(page, userBox(page), modoraBox(page));
	const firstUserKey = await entryKey(page, 'user');
	const firstModoraKey = await entryKey(page, 'modora');

	await setTypingDelay(page, 10_000);
	await input.fill('User message two');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await second.request;
	await expect(input).toHaveAttribute('readonly', '');
	const modoraEntries = page.locator('.full-avatar-entry--modora');
	const userEntries = page.locator('.full-avatar-entry--user');
	// Before the dots are due, three rows are visible: the previous Modora
	// reply moves up above the new user, while the previous user is still top.
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await expect(userEntries).toHaveCount(2);
	await expect(modoraEntries).toHaveCount(1);
	await expect(userEntries.last()).toContainText('User message two');
	await expect(modoraEntries.locator('.message')).toContainText('Modora reply one.');
	expect(await visibleBoxes(page)).toBe(3);
	await expectStackedAbove(page, userEntries.first(), modoraEntries);
	await expectStackedAbove(page, modoraEntries, userEntries.last());
	expect(await modoraEntries.getAttribute('data-entry-key')).toBe(firstModoraKey);
	expect(await userEntries.last().getAttribute('data-entry-key')).not.toBe(firstUserKey);
	const secondUserKey = await userEntries.last().getAttribute('data-entry-key');
	expectUserBodyEdge((await userEntries.last().locator('.full-avatar-user-message').boundingBox())!);

	await setTypingDelay(page, 0);
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await expect(modoraEntries).toHaveCount(2);
	await expect(modoraEntries.last().locator('.z-typing-dots')).toHaveCount(1);
	await expect(modoraEntries.first().locator('.message')).toContainText('Modora reply one.');
	await expect(userEntries).toHaveCount(1);
	await expect(userEntries).toContainText('User message two');
	expect(await visibleBoxes(page)).toBe(3);
	await expectStackedAbove(page, modoraEntries.first(), userEntries);
	await expectStackedAbove(page, userEntries, modoraEntries.last());
	expect(await userEntries.getAttribute('data-entry-key')).toBe(secondUserKey);
	const secondModoraKey = await modoraEntries.last().getAttribute('data-entry-key');
	expect(secondModoraKey).not.toBe(firstModoraKey);

	await setStreamingPartial(page, 'Turn two partial');
	await expect(modoraEntries.last().locator('.message')).toHaveText('Turn two partial');
	await expect(modoraEntries.last().locator('.z-typing-dots')).toHaveCount(0);
	await expect(userEntries).toHaveCount(1);
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	expect(await visibleBoxes(page)).toBe(3);
	expect(await modoraEntries.last().getAttribute('data-entry-key')).toBe(secondModoraKey);

	second.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(modoraEntries.last().locator('.message')).toContainText('Modora reply two.');
	await expect(userEntries).toHaveCount(1);
	await expect(userEntries).toContainText('User message two');
	await expect(modoraEntries.first().locator('.message')).toContainText('Modora reply one.');
	expect(await visibleBoxes(page)).toBe(3);
	expect(await userEntries.getAttribute('data-entry-key')).toBe(secondUserKey);
	expect(await modoraEntries.first().getAttribute('data-entry-key')).toBe(firstModoraKey);
	expect(await modoraEntries.last().getAttribute('data-entry-key')).toBe(secondModoraKey);
	await expectStackedAbove(page, modoraEntries.first(), userEntries);
	await expectStackedAbove(page, userEntries, modoraEntries.last());
	expectModoraBodyEdge((await modoraEntries.last().locator('.speech-bubble-container').boundingBox())!);
	expect(await storedMessages(page)).toHaveLength(4);
});

test('T6b full avatar cleans incremental streaming markup without mutating history or remounting the box', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await setAvatarReference(page, AVATAR_REFERENCE_1280);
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
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Streaming question');
	expect(await visibleBoxes(page)).toBe(2);
	const modoraKey = await entryKey(page, 'modora');
	const userKey = await entryKey(page, 'user');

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
		await expect(userBox(page)).toHaveCount(1);
		expect(await visibleBoxes(page)).toBe(2);
		expect(await entryKey(page, 'modora')).toBe(modoraKey);
		expect(await entryKey(page, 'user')).toBe(userKey);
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
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Streaming question');
	expect(await visibleBoxes(page)).toBe(2);
	expect(await entryKey(page, 'modora')).toBe(modoraKey);
	expect(await entryKey(page, 'user')).toBe(userKey);
	const bounds = (await modoraBox(page).boundingBox())!;
	expectModoraBodyEdge(bounds);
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
	await expect(modoraBox(page).locator('.message')).toHaveCount(2);
	await expect(modoraBox(page).locator('.message').last()).toContainText('History reply two.');
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('History question two');
	expect(await visibleBoxes(page)).toBe(3);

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
	await expect(modoraBox(page).last()).toBeVisible();
	await expect(modoraBox(page).locator('.message').last()).toContainText('History reply two.');
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('History question two');
	expect(await visibleBoxes(page)).toBe(3);
	expect(await storedMessages(page)).toEqual(before);
});

test('T6b full avatar Mod Host projection suppresses only Modora entries through typing, streaming and settled', async ({ page }) => {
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
	await setAvatarReference(page, AVATAR_REFERENCE_1280);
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

	// The Modora entry is suppressed through every stage while the user entry
	// stays visible; the stack never pulls in a third archived message.
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Projection question');
	expect(await visibleBoxes(page)).toBe(1);

	await setStreamingPartial(page, 'Hidden');
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(1);
	expect(await visibleBoxes(page)).toBe(1);

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await page.evaluate(() => {
		(window as unknown as { isTauri: boolean }).isTauri = true;
	});
	const stored = await storedMessages(page);
	expect(stored.at(-1)).toEqual({ role: 'assistant', content: 'Hidden by the mod.' });
	await expect(modoraBox(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Projection question');
	expect(await visibleBoxes(page)).toBe(1);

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
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Projection question');
	expect(await visibleBoxes(page)).toBe(2);
	const bounds = (await modoraBox(page).boundingBox())!;
	expectModoraBodyEdge(bounds);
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

test('T6b full avatar stack stays inside 1920x1080, 960x1080, 960x540 and narrow 700x800', async ({ page }) => {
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
		await clearMessages(page);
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
		await expect(modoraBox(page)).toBeVisible();
		await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);
		expect(await visibleBoxes(page)).toBe(2);
		const stackedModora = (await modoraBox(page).boundingBox())!;
		const userBounds = (await user.boundingBox())!;
		expect(userBounds.x).toBeGreaterThanOrEqual(0);
		expect(userBounds.x + userBounds.width).toBeGreaterThan(width / 2);
		expect(userBounds.y).toBeGreaterThanOrEqual(0);
		expect(stackedModora.x + stackedModora.width).toBeLessThan(width / 2);
		expect(stackedModora.y + stackedModora.height).toBeLessThanOrEqual(userBounds.y);
		expect(stackedModora.x).toBeGreaterThanOrEqual(0);
		expect(userBounds.x + userBounds.width).toBeLessThanOrEqual(width);
		expect(userBounds.y + userBounds.height).toBeLessThanOrEqual(height);
		expect(stackedModora.y).toBeGreaterThanOrEqual(0);
		expect(stackedModora.x + stackedModora.width).toBeLessThanOrEqual(width);
		expect(stackedModora.y + stackedModora.height).toBeLessThanOrEqual(height);
	}
});

test('L2 full avatar rise animates and advances to the three-row stack without extra boxes', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await openApp(page, FULL_AVATAR);
	await addMessage(page, 'user', 'Rise user one');
	await expect(userBox(page)).toBeVisible();
	const beforeTop = (await userBox(page).boundingBox())!.y;

	const rise = await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		const stack = () => [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
		const boxes = () => [...document.querySelectorAll<HTMLElement>('.speech-bubble-container, .full-avatar-user-message')];
		const visibleCount = () =>
			boxes().filter((el) => el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false).length;
		chatStore.addMessage('assistant', 'Rise reply one');
		await new Promise<void>((done) => requestAnimationFrame(() => done()));
		const entries = stack();
		const userEntry = entries.find((el) => el.classList.contains('full-avatar-entry--user'))!;
		const animations = userEntry.getAnimations();
		const durations = animations.map((animation) => {
			const timing = animation.effect?.getTiming();
			return typeof timing?.duration === 'number' ? timing.duration : 0;
		});
		let maxDom = 0;
		let maxVisibleFrames = 0;
		for (let frame = 0; frame < 18; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			maxDom = Math.max(maxDom, stack().length);
			maxVisibleFrames = Math.max(maxVisibleFrames, visibleCount());
		}
		const entriesAfter = stack();
		return {
			animations: animations.length,
			durations,
			maxDom,
			maxVisibleFrames,
			currentVisible: visibleCount(),
			keys: entriesAfter.map((el) => el.getAttribute('data-entry-key')),
			texts: entriesAfter.map((el) => el.textContent ?? ''),
			userTop: userEntry.getBoundingClientRect().top
		};
	});
	expect(rise.animations).toBeGreaterThan(0);
	expect(rise.durations.some((duration) => duration > 0)).toBe(true);
	expect(rise.maxDom).toBeLessThanOrEqual(2);
	expect(rise.maxVisibleFrames).toBeLessThanOrEqual(2);
	expect(rise.currentVisible).toBe(2);
	expect(rise.userTop).toBeLessThan(beforeTop);
	expect(rise.keys[0]).toMatch(/^user:/);
	expect(rise.keys[1]).toMatch(/^assistant:/);
	expect(rise.texts[0]).toContain('Rise user one');
	expect(rise.texts[1]).toContain('Rise reply one');

	const next = await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		const stack = () => [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
		const boxes = () => [...document.querySelectorAll<HTMLElement>('.speech-bubble-container, .full-avatar-user-message')];
		const visibleCount = () =>
			boxes().filter((el) => el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false).length;
		chatStore.addMessage('user', 'Rise user two');
		let maxDom = 0;
		let maxVisibleFrames = 0;
		for (let frame = 0; frame < 18; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			maxDom = Math.max(maxDom, stack().length);
			maxVisibleFrames = Math.max(maxVisibleFrames, visibleCount());
		}
		const entries = stack();
		return {
			ids: chatStore.messages.map((message: { id: string }) => message.id),
			keys: entries.map((el) => el.getAttribute('data-entry-key')),
			texts: entries.map((el) => el.textContent ?? ''),
			maxDom,
			maxVisibleFrames,
			currentVisible: visibleCount()
		};
	});
	expect(next.keys).toEqual([
		`user:${next.ids[0]}`,
		`assistant:${next.ids[0]}:0`,
		`user:${next.ids[2]}`
	]);
	expect(next.texts[0]).toContain('Rise user one');
	expect(next.texts[1]).toContain('Rise reply one');
	expect(next.texts[2]).toContain('Rise user two');
	expect(next.maxDom).toBeLessThanOrEqual(3);
	expect(next.maxVisibleFrames).toBeLessThanOrEqual(3);
	expect(next.currentVisible).toBe(3);
});

test('L2 full avatar respects reduced motion for the rise', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, FULL_AVATAR);
	await addMessage(page, 'user', 'Reduce user');
	await expect(userBox(page)).toBeVisible();
	const topBefore = (await userBox(page).boundingBox())!.y;

	const info = await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('assistant', 'Reduce reply');
		await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
		const userEntry = document.querySelector<HTMLElement>('.full-avatar-entry--user')!;
		const modoraEntry = document.querySelector<HTMLElement>('.full-avatar-entry--modora')!;
		return {
			userAnimations: userEntry.getAnimations().length,
			modoraAnimations: modoraEntry.getAnimations().length,
			embeddedAnimations: [...userEntry.querySelectorAll('*'), ...modoraEntry.querySelectorAll('*')]
				.flatMap((el) => el.getAnimations())
				.length,
			userTop: userEntry.getBoundingClientRect().top,
			modoraTop: modoraEntry.getBoundingClientRect().top
		};
	});
	expect(info.userAnimations).toBe(0);
	expect(info.modoraAnimations).toBe(0);
	expect(info.embeddedAnimations).toBe(0);
	expect(info.userTop).toBeLessThan(info.modoraTop);
	expect(info.userTop).toBeLessThan(topBefore);
	await expect(userBox(page)).toHaveCount(1);
	await expect(modoraBox(page)).toHaveCount(1);
	expect(await visibleBoxes(page)).toBe(2);
});

test('T6b full avatar dismissal hides only that Modora entry without mutating history or backfilling', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, FULL_AVATAR);
	await addMessage(page, 'assistant', 'Archived reply');
	await addMessage(page, 'user', 'Older user');
	await addMessage(page, 'assistant', 'Older reply');
	await addMessage(page, 'user', 'Newest user');
	await addMessage(page, 'assistant', 'Newest reply');
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Newest user');
	await expect(modoraBox(page)).toHaveCount(2);
	await expect(modoraBox(page).last()).toContainText('Newest reply');
	expect(await visibleBoxes(page)).toBe(3);
	const before = await storedMessages(page);

	await modoraBox(page).last().locator('.speech-bubble').click();
	await expect(modoraBox(page)).toHaveCount(1);
	await expect(page.locator('.full-avatar-entry')).toHaveCount(2);
	await expect(modoraBox(page)).toContainText('Older reply');
	await expect(userBox(page)).toHaveCount(1);
	await expect(userBox(page)).toContainText('Newest user');
	expect(await visibleBoxes(page)).toBe(2);
	const stackText = await page.locator('.full-avatar-stack').textContent();
	expect(stackText).toContain('Older reply');
	expect(stackText).not.toContain('Archived reply');
	expect(stackText).not.toContain('Older user');
	expect(stackText).not.toContain('Newest reply');
	expect(await storedMessages(page)).toEqual(before);
});
