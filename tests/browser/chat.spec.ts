import { test, expect, type Locator } from '@playwright/test';
import { openApp, setLoading, snap } from './helpers';

for (const mode of ['bubble', 'sidebar']) {
	test(`${mode}: input keeps focus during a turn and does not steal it back`, async ({ page }) => {
		await openApp(page, { chatDisplayMode: mode });
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		await input.focus();
		await snap(page, `${mode}-composer-focused.png`);
		await setLoading(page, true);
		await expect(input).toHaveAttribute('readonly', '');
		await expect(input).toBeFocused();
		await setLoading(page, false);
		await expect(input).not.toHaveAttribute('readonly', '');
		await expect(input).toBeFocused();
		await setLoading(page, true);
		await page.getByRole('button', { name: 'App info', exact: true }).focus();
		await setLoading(page, false);
		await expect(input).not.toBeFocused();
	});
}

test('IME confirmation does not send; touch users have a send button', async ({ page }) => {
	await openApp(page);
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('こんにちは');
	await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
	await expect(input).toHaveValue('こんにちは');
	await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
});

test('user messages remain selectable and long text fits the window', async ({
	page,
	context,
	browserName
}) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'A'.repeat(250));
	});
	const bubble = page.locator('.message.user .bubble');
	await expect(bubble).toBeVisible();
	const result = await bubble.evaluate((el) => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		return {
			text: selection.toString(),
			select:
				getComputedStyle(el).getPropertyValue('user-select') ||
				getComputedStyle(el).getPropertyValue('-webkit-user-select'),
			overflows: el.scrollWidth > el.clientWidth
		};
	});
	expect(result.text.trim()).toBe('A'.repeat(250));
	expect(result.select).toBe('text');
	expect(result.overflows).toBe(false);
	if (browserName === 'chromium') {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await page.keyboard.press('ControlOrMeta+c');
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('A'.repeat(250));
	}
});

const LAYOUT_SPLIT = { balanced: '50-50', avatar: '70-30', full: 'full' } as const;
// Minimum gap between the composer's inner border edge and its draft, mood selector and icons.
const COMPOSER_INSET = 14;
async function composerInset(composer: Locator) {
	return composer.evaluate((frame) => {
		const style = getComputedStyle(frame);
		const outer = frame.getBoundingClientRect();
		const inner = {
			left: outer.left + parseFloat(style.borderLeftWidth), right: outer.right - parseFloat(style.borderRightWidth),
			top: outer.top + parseFloat(style.borderTopWidth), bottom: outer.bottom - parseFloat(style.borderBottomWidth)
		};
		const parts = ['textarea', '.companion-stats-trigger', 'button'].flatMap((s) => [...frame.querySelectorAll(s)]);
		if (parts.length < 5) return -1; // draft, mood selector, attach, voice and send must all be present
		return Math.min(...parts.map((part) => part.getBoundingClientRect()).flatMap((box) =>
			[box.left - inner.left, inner.right - box.right, box.top - inner.top, inner.bottom - box.bottom]));
	});
}
for (const [mode, layout] of [['sidebar', 'balanced'], ['sidebar', 'avatar'], ['sidebar', 'full'], ['bubble', '']] as const)
test(`${mode}${layout ? ` (${layout})` : ''}: streamed reply keeps focus and uses Modora styling`, { tag: '@avatar' }, async ({ page }) => {
	const captureDir = process.env.MODORA_LAYOUT_CAPTURES;
	test.setTimeout(captureDir ? 150_000 : 75_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: mode, ...(layout ? { chatWindowSplit: LAYOUT_SPLIT[layout] } : {}) });
	const layoutButton = page.locator('.split-btn');
	const floating = mode === 'bubble' || layout === 'full';
	let finishReply!: () => void;
	const replyReady = new Promise<void>((resolve) => {
		finishReply = resolve;
	});
	await page.route('**/api/chat', async (route) => {
		await replyReady;
		// The immersive bubble gets a reply long enough to overflow its 120px cap.
		const more = mode === 'bubble' ? ' This reply keeps going for a while.'.repeat(8) : '';
		const reply =
			`Hello again!${more}` + '\n```json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n```';
		await route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` });
	});
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
		// The first-meeting scene is a modal that rightly takes focus; this test is about the composer
		const eventsPath = '/src/lib/engine/events.ts';
		const dataPath = '/src/lib/data/events/index.ts';
		const { eventsApi } = await import(/* @vite-ignore */ eventsPath);
		const { allEvents } = await import(/* @vite-ignore */ dataPath);
		await eventsApi.recordCompletedEvent(allEvents.find((e: { id: string }) => e.id === 'first_conversation'));
	});
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	try {
		await expect(input).toHaveAttribute('readonly', '');
		await expect(input).toBeFocused();
	} finally {
		finishReply();
	}
	const reply = page.locator(mode === 'sidebar' ? '.message.assistant .bubble' : '.speech-bubble');
	await expect(reply).toContainText('Hello again!', { timeout: 20_000 });
	await expect(input).not.toHaveAttribute('readonly', '');
	await expect(input).toBeFocused();
	await page.keyboard.type('My next message');
	await expect(input).toHaveValue('My next message');

	await expect(reply).toHaveCSS('border-top-width', '1px');
	await expect(reply).toHaveCSS('border-radius', '0px');
	await expect(reply.locator('.z-flap')).toHaveCSS('width', '15px');

	// ZInput (§4.13): Rubik 16/400 entry, hard shadow, plain tool buttons and the signal send.
	await expect(input).toHaveCSS('font-weight', '400');
	await expect(input).toHaveCSS('font-size', '16px');
	await expect(input).toHaveCSS('font-family', /^Rubik/);
	const frame = page.locator(mode === 'sidebar' ? '.chat-window .input-wrapper' : '.bottom-chat-bar .input-wrapper');
	await expect(frame).toHaveCSS('box-shadow', floating ? /5px 5px 0px/ : /3px 3px 0px/);
	const send = page.getByRole('button', { name: 'Send message', exact: true });
	await page.mouse.move(1, 400); // the pointer still rests on Send after clicking it
	await expect(send).toHaveCSS('width', floating ? '34px' : '54px');
	if (floating) {
		await expect(send).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(send).toHaveCSS('clip-path', 'none');
		expect(await send.evaluate(el => getComputedStyle(el, '::before').display)).toBe('none');
	} else {
		await expect.poll(() => send.evaluate(el => {
			const css = getComputedStyle(el, '::before');
			return [css.clipPath, css.backgroundColor];
		})).toEqual(['polygon(0px 0px, 100% 0px, 100% 100%, 14px 100%, 0px calc(100% - 14px))', 'rgb(255, 90, 31)']);
	}
	await expect(send).toHaveCSS('color', 'rgb(22, 22, 21)');
	for (const name of ['Attach an image', 'Voice input']) {
		await expect(page.getByRole('button', { name, exact: true })).toHaveCSS('border', floating ? '1px solid rgb(22, 22, 21)' : '2px solid rgb(22, 22, 21)');
	}
	if (mode === 'bubble') {
		await expect(page.locator('.speech-bubble-container')).toHaveCSS('display', 'none');
	}
	if (mode === 'sidebar') {
		const panel = page.getByRole('region', { name: 'Chat window' });
		const header = panel.locator('.window-header');
		await expect(page.locator('.companion-stage-name')).toBeHidden();
		if (layout === 'full') {
			await expect.soft(header).toBeHidden();
			await expect.soft(panel.locator('.messages')).toBeHidden();
			await expect(input).toBeVisible();
		} else {
			await expect(header).toBeVisible();
			await expect(page.locator('.toolbar-right').getByRole('button', { name: 'Clear chat history' })).toBeEnabled();
			const toolbar = (await page.locator('.top-left-buttons').boundingBox())!;
			const panelBox = (await panel.boundingBox())!;
			expect.soft(toolbar).toMatchObject({ x: 14, y: 14 });
			expect.soft(toolbar.x + toolbar.width).toBeLessThanOrEqual(panelBox.x);
		}
		await expect.soft(panel).toHaveCSS('padding-inline-start', '24px');
		await expect(panel.locator('.z-rings.z-deco--br circle')).toHaveCount(3);
		await expect(panel.locator('.z-rings.z-deco--tl circle')).toHaveCount(2);
		const user = panel.locator('.message.user');
		await expect(user.getByText('You', { exact: true })).toHaveText('You');
		await expect(user.locator('.bubble')).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	}
	if (mode === 'bubble') {
		const caption = page.locator('.companion-stage-name');
		await expect(caption).toBeHidden();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.locator('.bottom-chat-bar')).toBeVisible();
		await expect.soft(caption).toBeHidden();
		await expect(page.locator('.companion-avatar-plate')).toHaveCount(0);
		await expect(layoutButton).toBeHidden();
		await expect(page.locator('.speech-bubble-container')).toBeHidden();
	}
	// Opt-in review captures use a fresh context and the mocked reply above.
	{
		const composer = page.locator(mode === 'sidebar' ? '.chat-window .input-wrapper' : '.bottom-chat-bar .input-wrapper');
		for (const [shot, width, height] of [
			[layout, 1280, 800],
			...(captureDir && layout === 'balanced' ? [['narrow', 390, 844] as const] : []),
			...(captureDir && layout === 'full' ? [['full-narrow', 390, 844] as const] : [])
		] as const) {
			await page.setViewportSize({ width, height });
			// Review captures show the composer focused with the typed draft.
			await input.focus();
			await page.mouse.move(width / 2, 0);
			for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
				await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
				await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
				await expect.soft(composer).toHaveCSS('border-top', floating ? '1px solid rgb(255, 90, 31)' : `2px solid ${scheme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(255, 90, 31)'}`);
				await expect.soft(composer).toHaveCSS('border-radius', '0px');
				if (floating) {
					await expect.soft(composer).toHaveCSS('padding', '0px 8px 8px 10px');
				} else {
					// L22-5: the draft, mood selector and tool icons keep clear of the frame's inner edges.
					expect.soft(await composerInset(composer), `${shot} ${theme} composer inset`).toBeGreaterThanOrEqual(COMPOSER_INSET);
				}
				if (layout && layout !== 'full' && shot === layout) {
					const divider = page.locator('.layout-divider');
					await expect.soft(divider).toHaveCSS('background-color', scheme === 'light' ? 'rgb(85, 82, 75)' : 'rgb(168, 165, 155)');
					await expect.soft(divider).toHaveCSS('opacity', '0.85');
					await expect.soft(divider).toHaveCSS('width', '1px');
					await expect.soft(divider).toHaveCSS('height', `${height}px`);
				}
				if (shot === layout && (mode === 'bubble' || layout === 'balanced')) {
					const flap = reply.locator('.z-flap');
					const edge = scheme === 'light' ? 'rgb(85, 82, 75)' : 'rgb(168, 165, 155)';
					await expect.soft(reply).toHaveCSS('filter', 'none');
					await expect.soft(reply).toHaveCSS('box-shadow', 'none');
					await expect.soft(flap).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
					await expect.soft(flap).toHaveCSS('border-left-color', edge);
					await expect.soft(flap).toHaveCSS('clip-path', /^polygon/);
					if (captureDir && layout === 'balanced') {
						const box = (await reply.boundingBox())!;
						await page.screenshot({ path: `${captureDir}/companion-${theme}-bubble-detail.png`, animations: 'disabled',
							clip: { x: box.x - 5, y: box.y - 5, width: box.width + 13, height: box.height + 13 } });
					}
				}
				if (captureDir && layout && layout !== 'avatar') await page.screenshot({ path: `${captureDir}/companion-${theme}-${shot}.png`, animations: 'disabled' });
			}
		}
	}
});

test('T9m: keyboard focus keeps the floating send square and immersive privacy uses the button recipe', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'bubble' });
	const bar = page.locator('.bottom-chat-bar');
	const input = bar.getByRole('textbox', { name: 'Message' });
	await input.fill('Keyboard draft');
	await bar.getByRole('button', { name: 'Voice input' }).focus();
	await page.keyboard.press('Tab');
	const send = bar.getByRole('button', { name: 'Send message' });
	await expect(send).toBeFocused();
	await expect(send).toHaveCSS('outline', 'rgb(22, 22, 21) solid 3px');
	await expect(send).toHaveCSS('outline-offset', '3px');
	await expect.soft(send).toHaveCSS('clip-path', 'none');
	await expect.soft(send).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	expect.soft(await send.evaluate(el => getComputedStyle(el, '::before').display)).toBe('none');
	const captureDir = process.env.MODORA_LAYOUT_CAPTURES;
	if (captureDir) for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await page.screenshot({ path: `${captureDir}/companion-${theme}-immersive.png`, animations: 'disabled' });
	}
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.requestPrivacyNotice();
	});
	const notice = page.getByRole('dialog', { name: 'Photo privacy' });
	const ack = notice.getByRole('button', { name: 'Got it' });
	await expect.soft(ack).toHaveCSS('border-radius', '0px');
	await expect.soft(ack).toHaveCSS('border-top-width', '2px');
	await expect.soft(ack).toHaveCSS('box-shadow', /3px 3px 0px/);
	await expect.soft(ack).toHaveCSS('font-family', /Rubik/);
	await ack.press('Enter');
	await expect(notice).toBeHidden();
	await expect(input).toHaveValue('Keyboard draft');
});

test('T9m: floating send hover swaps the signal fill without a chamfer', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'bubble' });
	const bar = page.locator('.bottom-chat-bar');
	await bar.getByRole('textbox', { name: 'Message' }).fill('Hover draft');
	const send = bar.getByRole('button', { name: 'Send message' });
	await expect(send).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	await send.hover();
	await expect.poll(() => send.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgb(255, 90, 31)');
	expect(await send.evaluate(el => getComputedStyle(el, '::before').display)).toBe('none');
});

test('recording keeps a visible composer state beyond colour in both themes', async ({ page }) => {
	// Test-only Web Speech stand-in: start and stop succeed without a microphone.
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
	await page.setViewportSize({ width: 1280, height: 800 });
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const composer = page.locator('.chat-window .input-wrapper');
	await expect(composer).toHaveCSS('border-top-style', 'solid');
	await page.getByRole('button', { name: 'Voice input', exact: true }).click();
	await expect(composer).toHaveClass(/recording/);
	const stop = page.getByRole('button', { name: 'Stop recording', exact: true });
	await expect(stop).toHaveCSS('animation-name', /recording-pulse/);
	const word = composer.getByText('Listening...', { exact: true });
	await expect(word).toBeVisible();
	expect(await word.evaluate((el) => getComputedStyle(el, '::before').borderRadius)).toBe('0px');
	for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await expect(composer).toHaveCSS('border-top', '2px dashed rgb(255, 90, 31)');
		await expect(stop).toHaveCSS('animation-name', 'none');
		const captureDir = process.env.MODORA_LAYOUT_CAPTURES;
		if (captureDir) await page.screenshot({ path: `${captureDir}/companion-${theme}-recording.png`, animations: 'disabled' });
	}
	await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
	await expect(composer).not.toHaveClass(/recording/);
	await expect(composer).toHaveCSS('border-top-style', 'solid');
});

test('copy actions copy each message and show failure without changing the conversation', async ({
	page,
	context,
	browserName
}) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Please keep **this text**.');
		chatStore.addMessage('assistant', 'Here is your reply.');
	});
	await expect(page.locator('.message.assistant .bubble')).toHaveText('Here is your reply.');
	for (const theme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: theme });
		if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
		else await expect(page.locator('html')).not.toHaveClass(/dark/);
		await snap(page, `chat-bubbles-${theme}.png`);
	}
	if (browserName === 'chromium')
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	else
		await page.evaluate(() =>
			Object.defineProperty(navigator, 'clipboard', {
				configurable: true,
				value: {
					writeText: async (text: string) => {
						(window as any).copiedText = text;
					}
				}
			})
		);
	const copy = page.locator('.message.user').getByRole('button', { name: 'Copy message' });
	await copy.click();
	await expect(copy).toHaveAttribute('title', 'Copied');
	await expect(copy).toHaveText('');
	expect(
		await page.evaluate(() =>
			navigator.clipboard.readText ? navigator.clipboard.readText() : (window as any).copiedText
		)
	).toBe('Please keep **this text**.');
	await page.evaluate(() =>
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: {
				writeText: async () => {
					throw new DOMException('Denied', 'NotAllowedError');
				}
			}
		})
	);
	const reply = page.locator('.message.assistant');
	await reply.getByRole('button', { name: 'Copy message' }).click();
	await expect(reply.getByRole('status')).toContainText('Could not copy');
	await expect(reply.locator('.bubble')).toHaveText('Here is your reply.');
	await expect(reply.getByRole('button', { name: 'Copy message' })).toBeEnabled();
});

// Silent 16-bit mono WAV; enough for the real decode, playback and lip-sync path.
function silentWav(seconds: number, rate = 24000) {
	const bytes = Math.round(seconds * rate) * 2;
	const wav = Buffer.alloc(44 + bytes);
	wav.write('RIFF', 0);
	wav.writeUInt32LE(36 + bytes, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(rate, 24);
	wav.writeUInt32LE(rate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(bytes, 40);
	return wav;
}

test('replies are spoken with Fish Audio through the web proxy', { tag: '@avatar' }, async ({ page }) => {
	await page.addInitScript(() => {
		const played: number[] = [];
		(window as Window & { playedAudio?: number[] }).playedAudio = played;
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.buffer) played.push(this.buffer.duration);
			return start.apply(this, args);
		};
	});
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const requests: { headers: Record<string, string>; body: unknown }[] = [];
	await page.route('**/api/tts/fish-audio', async (route) => {
		requests.push({ headers: route.request().headers(), body: route.request().postDataJSON() });
		await route.fulfill({ contentType: 'audio/wav', body: silentWav(0.5) });
	});
	await page.route('**/api/chat', (route) => {
		const reply =
			'Hello there.\n```json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n```';
		return route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` });
	});
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		settingsStore.setProviderConfig('fish-audio', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'fish-audio',
			activeModel: 's2.1-pro-free',
			activeVoiceId: 'https://fish.audio/m/4f14b263c4ee418b9193de6ab1123015/'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
		await modulesStore.setModuleEnabled('speech', true);
	});

	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hi');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	const played = () =>
		page.evaluate(() => (window as Window & { playedAudio?: number[] }).playedAudio ?? []);
	await expect.poll(async () => (await played()).length).toBe(1);
	// Decoding resamples to the device rate (44.1 kHz on Linux CI), which can shift the length by a sample.
	expect((await played())[0]).toBeCloseTo(0.5, 3);
	expect(requests).toHaveLength(1);
	expect(requests[0].headers.authorization).toBe('Bearer browser-test-only');
	expect(requests[0].headers.model).toBe('s2.1-pro-free');
	expect(requests[0].body).toEqual({
		text: 'Hello there.',
		reference_id: '4f14b263c4ee418b9193de6ab1123015',
		format: 'mp3',
		prosody: { speed: 1 }
	});
});

test('chat errors are dismissable alerts, return the message, and a stopped reply leaves no empty bubble', async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	let fail = true;
	await page.route('**/api/chat', async (route) => {
		if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Upstream exploded"}' });
		await new Promise(() => {});
	});
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
	});
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	const alert = page.getByRole('alert');
	await expect(alert).toBeVisible();
	await expect(page.locator('.message.assistant')).toHaveCount(0);
	// The failed message goes back to the composer instead of staying as a bubble
	await expect(input).toHaveValue('Hello there');
	await expect(page.locator('.message.user')).toHaveCount(0);
	await alert.getByRole('button', { name: 'Dismiss', exact: true }).press('Enter');
	await expect(alert).toHaveCount(0);

	fail = false;
	await input.fill('Are you there?');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await page.getByRole('button', { name: 'Stop reply', exact: true }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Stopped' })).toBeVisible();
	await expect(input).not.toHaveAttribute('readonly', '');
	// Stopping is deliberate, so that message stays put
	await expect(page.locator('.message.user')).toHaveCount(1);
	await expect(page.locator('.message.assistant')).toHaveCount(0);
});

test('T9k shared bubble recipes: YOU, MODORA fold, labels and copy icon in both themes', async ({
	page,
	context,
	browserName
}) => {
	const captureDir = process.env.MODORA_T9K_CAPTURES;
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', chatWindowSplit: '70-30', typingIndicatorDelayMs: 0 });
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Hello Modora!');
		chatStore.addMessage('assistant', 'Hello! Ready when you are.');
	});
	const panel = page.getByRole('region', { name: 'Chat window' });
	const user = panel.locator('.message.user');
	const bot = panel.locator('.message.assistant');
	const userBubble = user.locator('.bubble');
	const botBubble = bot.locator('.bubble');
	await expect(userBubble).toBeVisible();
	await expect(botBubble).toBeVisible();
	const userLabel = user.locator(':scope > span');
	const botLabel = bot.locator(':scope > span');
	await expect(userLabel).toHaveText('You');
	await expect(botLabel).toHaveText('Modora');
	const labelStyle = (loc: Locator) => loc.evaluate((el) => {
		const s = getComputedStyle(el);
		return { family: s.fontFamily, size: s.fontSize, spacing: parseFloat(s.letterSpacing), color: s.color, transform: s.textTransform, weight: s.fontWeight };
	});
	const bubbleStyle = (loc: Locator) => loc.evaluate((el) => {
		const s = getComputedStyle(el);
		return [s.backgroundColor, s.borderTop, s.color, s.fontWeight, s.boxShadow];
	});
	const modoraStyle = (loc: Locator) => loc.evaluate((el) => {
		const s = getComputedStyle(el);
		const before = getComputedStyle(el, '::before');
		const after = getComputedStyle(el, '::after');
		const flap = getComputedStyle(el.querySelector('.z-flap')!);
		const plate = getComputedStyle(el.querySelector('.z-bubble-plate')!);
		const seam = getComputedStyle(el.querySelector('.z-bubble-seam')!);
		return {
			fold: s.getPropertyValue('--bubble-fold-size').trim(), fill: after.backgroundColor, text: s.color,
			border: before.backgroundColor, inset: [before.top, before.left], clip: after.clipPath,
			plate: plate.backgroundColor, plateClip: plate.clipPath, seam: seam.backgroundColor,
			flap: [flap.width, flap.height, flap.borderLeftColor, flap.borderBottomColor, flap.backgroundImage, flap.clipPath]
		};
	});
	const copyStyle = (copy: Locator) => copy.evaluate((el) => {
		const s = getComputedStyle(el);
		const icon = getComputedStyle(el.querySelector('svg')!);
		return { color: s.color, opacity: s.opacity, bg: s.backgroundColor, border: s.borderTopWidth, padding: s.padding, radius: s.borderRadius, icon: [icon.width, icon.height, icon.strokeWidth, icon.strokeLinecap] };
	});

	const dayLabel = { size: '9.5px', spacing: 1.33, color: 'rgb(127, 123, 114)', transform: 'uppercase', weight: '400' };
	const userLabelDay = await labelStyle(userLabel);
	expect(userLabelDay.family).toContain('JetBrains Mono');
	expect(userLabelDay).toMatchObject(dayLabel);
	const botLabelDay = await labelStyle(botLabel);
	expect(botLabelDay.family).toContain('JetBrains Mono');
	expect(botLabelDay).toMatchObject(dayLabel);
	expect(await bubbleStyle(userBubble)).toEqual([
		'rgb(255, 90, 31)', '1px solid rgb(236, 234, 228)', 'rgb(22, 22, 21)', '700',
		'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	]);
	expect(await user.evaluate((el) => getComputedStyle(el).alignItems)).toBe('flex-end');
	const userMsgBox = (await user.boundingBox())!;
	const userBubbleBox = (await userBubble.boundingBox())!;
	expect(Math.abs(userMsgBox.x + userMsgBox.width - (userBubbleBox.x + userBubbleBox.width))).toBeLessThanOrEqual(1);
	const modoraDay = await modoraStyle(botBubble);
	expect(modoraDay).toMatchObject({ fold: '14px', fill: 'rgb(255, 255, 255)', text: 'rgb(22, 22, 21)', border: 'rgb(85, 82, 75)', inset: ['-1px', '-1px'], plate: 'rgb(184, 179, 164)', seam: 'rgb(22, 22, 21)' });
	expect(modoraDay.clip).toMatch(/13px/);
	expect(modoraDay.plateClip).toMatch(/14px/);
	expect(modoraDay.flap.slice(0, 4)).toEqual(['15px', '15px', 'rgb(85, 82, 75)', 'rgb(85, 82, 75)']);
	expect(modoraDay.flap[4]).toContain('rgb(228, 225, 216)');
	expect(modoraDay.flap[4]).toContain('rgb(85, 82, 75)');
	expect(modoraDay.flap[5]).toMatch(/^polygon/);

	const copy = user.getByRole('button', { name: 'Copy message' });
	const botCopy = bot.getByRole('button', { name: 'Copy message' });
	const copyBox = (await copy.boundingBox())!;
	expect([copyBox.width, copyBox.height]).toEqual([22, 20]);
	expect(copyBox.y).toBeGreaterThanOrEqual(userBubbleBox.y + userBubbleBox.height);
	expect(Math.abs(copyBox.x + copyBox.width - (userBubbleBox.x + userBubbleBox.width))).toBeLessThanOrEqual(1);
	const botCopyBox = (await botCopy.boundingBox())!;
	const botBubbleBox = (await botBubble.boundingBox())!;
	expect(botCopyBox.y).toBeGreaterThanOrEqual(botBubbleBox.y + botBubbleBox.height);
	expect(Math.abs(botCopyBox.x - botBubbleBox.x)).toBeLessThanOrEqual(1);
	expect(await copyStyle(copy)).toEqual({ color: 'rgb(127, 123, 114)', opacity: '0.8', bg: 'rgba(0, 0, 0, 0)', border: '0px', padding: '0px', radius: '0px', icon: ['13px', '13px', '1.8px', 'square'] });
	await copy.hover();
	await expect(copy).toHaveCSS('color', 'rgb(192, 58, 7)');
	await expect(copy).toHaveCSS('opacity', '1');
	await expect(copy).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	if (captureDir) {
		await page.mouse.move(0, 0);
		await page.screenshot({ path: `${captureDir}/docked-bubbles-day.png`, animations: 'disabled' });
		await copy.hover();
		await copy.screenshot({ path: `${captureDir}/copy-hover-day.png`, animations: 'disabled' });
	}
	await page.mouse.move(0, 0);

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(userLabel).toHaveCSS('color', 'rgb(124, 121, 111)');
	await expect(botBubble).toHaveCSS('color', 'rgb(236, 234, 228)');
	const userLabelNight = await labelStyle(userLabel);
	expect(userLabelNight.family).toContain('JetBrains Mono');
	expect(userLabelNight).toMatchObject({ ...dayLabel, color: 'rgb(124, 121, 111)' });
	expect(await bubbleStyle(userBubble)).toEqual([
		'rgb(255, 90, 31)', '1px solid rgb(236, 234, 228)', 'rgb(22, 22, 21)', '700',
		'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	]);
	const modoraNight = await modoraStyle(botBubble);
	expect(modoraNight).toMatchObject({ fold: '14px', fill: 'rgb(42, 42, 39)', text: 'rgb(236, 234, 228)', border: 'rgb(168, 165, 155)', plate: 'rgb(58, 57, 51)', seam: 'rgb(10, 10, 9)' });
	expect(modoraNight.flap.slice(0, 4)).toEqual(['15px', '15px', 'rgb(168, 165, 155)', 'rgb(168, 165, 155)']);
	expect(modoraNight.flap[4]).toContain('rgb(69, 68, 63)');
	expect(modoraNight.flap[4]).toContain('rgb(168, 165, 155)');
	expect(await copyStyle(copy)).toEqual({ color: 'rgb(124, 121, 111)', opacity: '0.8', bg: 'rgba(0, 0, 0, 0)', border: '0px', padding: '0px', radius: '0px', icon: ['13px', '13px', '1.8px', 'square'] });
	await copy.hover();
	await expect(copy).toHaveCSS('color', 'rgb(255, 122, 71)');
	if (captureDir) {
		await page.mouse.move(0, 0);
		await page.screenshot({ path: `${captureDir}/docked-bubbles-night.png`, animations: 'disabled' });
		await copy.hover();
		await copy.screenshot({ path: `${captureDir}/copy-hover-night.png`, animations: 'disabled' });
	}
	if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	else await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => ((window as unknown as { t9kCopied?: string }).t9kCopied = text) } }));
	await copy.click();
	await expect(copy).toHaveAttribute('title', 'Copied');
	expect(await page.evaluate(() => navigator.clipboard.readText ? navigator.clipboard.readText() : (window as unknown as { t9kCopied?: string }).t9kCopied)).toBe('Hello Modora!');
});

test('T9k typing indicator: three 6px square animated dots inside MODORA and no copy while typing', async ({ page }) => {
	const captureDir = process.env.MODORA_T9K_CAPTURES;
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
	await openApp(page, { chatDisplayMode: 'sidebar', chatWindowSplit: '70-30', typingIndicatorDelayMs: 0, waitToneEnabled: false });
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
	});
	let finish!: () => void;
	const pending = new Promise<void>((resolve) => (finish = resolve));
	await page.route('**/api/chat', async (route) => {
		await pending;
		await route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('All done.')}\n` });
	});
	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Are you there?');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	const panel = page.getByRole('region', { name: 'Chat window' });
	const typing = panel.locator('.message.typing');
	await expect(typing.locator('.z-typing-dots')).toBeVisible();
	await expect(typing.locator(':scope > span')).toHaveText('Modora');
	await expect(typing.locator('.z-chat-bubble--modora .z-typing-dots')).toHaveCount(1);
	const dots = await typing.locator('.z-typing-dots span').evaluateAll((els) => els.map((el) => {
		const s = getComputedStyle(el);
		return { size: [s.width, s.height], color: s.backgroundColor, radius: s.borderTopLeftRadius, animation: s.animationName, duration: s.animationDuration, delay: s.animationDelay };
	}));
	expect(dots).toHaveLength(3);
	for (const dot of dots) expect(dot).toMatchObject({ size: ['6px', '6px'], color: 'rgb(127, 123, 114)', radius: '0px', animation: 'z-typing-dot', duration: '1s' });
	expect(dots.map((dot) => dot.delay)).toEqual(['0s', '0.15s', '0.3s']);
	await expect(typing.getByRole('button', { name: 'Copy message' })).toHaveCount(0);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const reduced = await typing.locator('.z-typing-dots span').evaluateAll((els) => els.map((el) => {
		const s = getComputedStyle(el);
		return [s.animationName, s.transform, s.opacity, s.width];
	}));
	for (const dot of reduced) expect(dot).toEqual(['none', 'none', '1', '6px']);
	if (captureDir) {
		await page.screenshot({ path: `${captureDir}/typing-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${captureDir}/typing-night.png`, animations: 'disabled' });
	}
	finish();
	await expect(panel.locator('.z-typing-dots')).toHaveCount(0, { timeout: 20_000 });
});

