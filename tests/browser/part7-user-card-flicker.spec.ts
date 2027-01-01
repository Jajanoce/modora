import { test, expect, type Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { openApp } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';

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

async function settledFrames(page: Page) {
	await page.evaluate(
		() =>
			new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

async function setAvatarReference(page: Page, reference: Record<string, number>) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await settledFrames(page);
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

async function setStreamingPartial(page: Page, content: string) {
	await page.evaluate(async (content) => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.updateLastMessage(content);
	}, content);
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

function replyWith(dialogue: string) {
	return `${dialogue}\n\`\`\`json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n\`\`\`\n`;
}

type DecodedPng = { width: number; height: number; rgb: Uint8Array };

function decodePng(buffer: Buffer): DecodedPng {
	expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	const idat: Buffer[] = [];
	while (offset < buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		offset += 12 + length;
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			expect(data[12], 'non-interlaced PNG').toBe(0);
		} else if (type === 'IDAT') {
			idat.push(data);
		} else if (type === 'IEND') {
			break;
		}
	}
	expect(bitDepth, '8-bit PNG').toBe(8);
	expect([2, 6], 'RGB or RGBA PNG').toContain(colorType);
	const raw = inflateSync(Buffer.concat(idat));
	const bytesPerPixel = colorType === 6 ? 4 : 3;
	const stride = width * bytesPerPixel;
	const pixels = new Uint8Array(height * stride);
	let rawOffset = 0;
	for (let y = 0; y < height; y += 1) {
		const filter = raw[rawOffset];
		rawOffset += 1;
		for (let x = 0; x < stride; x += 1) {
			const value = raw[rawOffset + x];
			const left = x >= bytesPerPixel ? pixels[y * stride + x - bytesPerPixel] : 0;
			const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
			const upLeft = y > 0 && x >= bytesPerPixel ? pixels[(y - 1) * stride + x - bytesPerPixel] : 0;
			let decoded: number;
			if (filter === 0) decoded = value;
			else if (filter === 1) decoded = (value + left) & 0xff;
			else if (filter === 2) decoded = (value + up) & 0xff;
			else if (filter === 3) decoded = (value + ((left + up) >> 1)) & 0xff;
			else if (filter === 4) {
				const p = left + up - upLeft;
				const pa = Math.abs(p - left);
				const pb = Math.abs(p - up);
				const pc = Math.abs(p - upLeft);
				const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
				decoded = (value + predictor) & 0xff;
			} else {
				throw new Error(`unsupported PNG filter ${filter}`);
			}
			pixels[y * stride + x] = decoded;
		}
		rawOffset += stride;
	}
	const rgb = new Uint8Array(width * height * 3);
	for (let i = 0; i < width * height; i += 1) {
		rgb[i * 3] = pixels[i * bytesPerPixel];
		rgb[i * 3 + 1] = pixels[i * bytesPerPixel + 1];
		rgb[i * 3 + 2] = pixels[i * bytesPerPixel + 2];
	}
	return { width, height, rgb };
}

const STREAM_TEXT =
	'This is the long streaming reply that wraps across several lines so the card keeps growing as each word arrives while the user message card stays painted in every frame.';

test('Part7 user card stays painted in place without transform restarts while the reply streams and grows', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1920, height: 1080 });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 0 });
	await setAvatarReference(page, {
		bodyLeft: 760,
		bodyRight: 1160,
		viewportWidth: 1920,
		viewportHeight: 1080
	});
	await configureChat(page);
	await addMessage(page, 'user', 'History question');
	await addMessage(page, 'assistant', 'History reply');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(2);

	const reply = holdReply();
	await page.route('**/api/chat', async (route) => {
		reply.started();
		await reply.gate;
		await route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(replyWith(STREAM_TEXT))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Tracked question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await reply.request;
	await expect(input).toHaveAttribute('readonly', '');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await expect(page.locator('.full-avatar-entry--user').last()).toContainText('Tracked question');
	await expect(
		page.locator('.full-avatar-entry--modora').last().locator('.z-typing-dots')
	).toHaveCount(1);

	const tracked = await page.evaluate(() => {
		type Sample = {
			t: number;
			connected: boolean;
			visible: boolean;
			effectiveOpacity: number;
			ownOpacity: number;
			top: number;
			left: number;
			width: number;
			height: number;
			hitInside: boolean;
			assistantKind: string | null;
			assistantHeight: number;
			userTransformAnimations: number;
			userAnimationCount: number;
			streamingPhase: boolean;
		};
		const entries = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
		const userEntry = entries.find((entry) => entry.textContent?.includes('Tracked question'))!;
		const userCard = userEntry.querySelector<HTMLElement>('.bubble')!;
		const effectiveOpacity = (el: Element) => {
			let value = 1;
			let node: Element | null = el;
			while (node) {
				const op = Number(getComputedStyle(node).opacity);
				if (Number.isFinite(op)) value *= op;
				node = node.parentElement;
			}
			return value;
		};
		const track = {
			running: true,
			userEntry,
			userCard,
			userKey: userEntry.getAttribute('data-entry-key')!,
			streamingSeen: false,
			samples: [] as Sample[]
		};
		(window as any).__part7Flicker = track;
		const sample = () => {
			const modora = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry--modora')].at(-1);
			const kind = modora?.getAttribute('data-entry-kind') ?? null;
			if (kind === 'streaming') track.streamingSeen = true;
			const rect = track.userCard.getBoundingClientRect();
			const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
			const animations = track.userEntry.getAnimations();
			const properties = animations.flatMap((animation) => {
				const effect = animation.effect as KeyframeEffect | null;
				return (effect?.getKeyframes?.() ?? []).flatMap((frame: Keyframe) =>
					Object.keys(frame).filter(
						(property) => !['offset', 'easing', 'composite', 'computedOffset'].includes(property)
					)
				);
			});
			const entryStyle = getComputedStyle(track.userEntry);
			const cardStyle = getComputedStyle(track.userCard);
			track.samples.push({
				t: performance.now(),
				connected: track.userEntry.isConnected && track.userCard.isConnected,
				visible:
					rect.width > 2 &&
					rect.height > 2 &&
					entryStyle.visibility === 'visible' &&
					entryStyle.display !== 'none' &&
					cardStyle.visibility === 'visible' &&
					cardStyle.display !== 'none',
				effectiveOpacity: effectiveOpacity(track.userEntry) * effectiveOpacity(track.userCard),
				ownOpacity: Number(entryStyle.opacity) * Number(cardStyle.opacity),
				top: rect.top,
				left: rect.left,
				width: rect.width,
				height: rect.height,
				hitInside: Boolean(hit && track.userEntry.contains(hit)),
				assistantKind: kind,
				assistantHeight: modora?.querySelector<HTMLElement>('.speech-bubble')?.getBoundingClientRect().height ?? 0,
				userTransformAnimations: properties.filter((property) => property === 'transform').length,
				userAnimationCount: animations.length,
				streamingPhase: track.streamingSeen
			});
			if (track.running) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
		return { userKey: track.userKey };
	});

	// Stream the reply manually chunk by chunk while the held request has not settled,
	// so every chunk updates the same assistant card and grows the stack.
	const words = STREAM_TEXT.split(' ');
	let partial = '';
	for (let index = 0; index < words.length; index += 1) {
		partial += `${words[index]} `;
		await setStreamingPartial(page, partial);
		await settledFrames(page);
	}
	await expect(
		page.locator(`[data-entry-key="${tracked.userKey}"] .full-avatar-user-message .bubble`)
	).toContainText('Tracked question');

	// Pixel check: while the reply card is at its largest streaming height, the user
	// card's painted fill and text pixels are present on screen.
	const clip = (await page
		.locator(`[data-entry-key="${tracked.userKey}"] .full-avatar-user-message .bubble`)
		.boundingBox())!;
	const shot = await page.screenshot({
		clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height }
	});
	const decoded = decodePng(shot);
	let fillPixels = 0;
	let darkPixels = 0;
	for (let pixel = 0; pixel < decoded.width * decoded.height; pixel += 1) {
		const r = decoded.rgb[pixel * 3];
		const g = decoded.rgb[pixel * 3 + 1];
		const b = decoded.rgb[pixel * 3 + 2];
		if (r > 200 && g > 60 && g < 130 && b < 90) fillPixels += 1;
		if (r < 70 && g < 70 && b < 70) darkPixels += 1;
	}
	expect(fillPixels, 'user card fill painted').toBeGreaterThan(decoded.width * decoded.height * 0.2);
	expect(darkPixels, 'user card text painted').toBeGreaterThan(20);

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(
		page.locator(`[data-entry-key="${tracked.userKey}"] .full-avatar-user-message .bubble`)
	).toContainText('Tracked question');
	await settledFrames(page);
	await settledFrames(page);

	const result = await page.evaluate(() => {
		const track = (window as any).__part7Flicker;
		track.running = false;
		const currentEntry = document.querySelector<HTMLElement>(
			`[data-entry-key="${track.userKey}"]`
		);
		return {
			sameEntry: currentEntry === track.userEntry,
			sameCard: currentEntry?.querySelector('.full-avatar-user-message .bubble') === track.userCard,
			samples: track.samples
		};
	});

	expect(result.sameEntry, 'user entry stays mounted').toBe(true);
	expect(result.sameCard, 'user card stays mounted').toBe(true);
	const samples = result.samples as Array<{
		t: number;
		connected: boolean;
		visible: boolean;
		effectiveOpacity: number;
		ownOpacity: number;
		top: number;
		left: number;
		width: number;
		height: number;
		hitInside: boolean;
		assistantKind: string | null;
		assistantHeight: number;
		userTransformAnimations: number;
		userAnimationCount: number;
		streamingPhase: boolean;
	}>;
	expect(samples.length, 'rAF samples across send, typing, streaming and reply').toBeGreaterThan(20);
	const streaming = samples.filter((sample) => sample.streamingPhase);
	expect(streaming.length, 'streaming frames sampled').toBeGreaterThan(10);
	const heights = streaming.map((sample) => sample.assistantHeight);
	expect(
		Math.max(...heights) - Math.min(...heights),
		'reply card grows while streaming'
	).toBeGreaterThan(20);

	let previousTop: number | null = null;
	let previousLeft: number | null = null;
	const transformFrames: number[] = [];
	for (const sample of samples) {
		expect(sample.connected, `frame ${Math.round(sample.t)} user card mounted`).toBe(true);
		expect(sample.visible, `frame ${Math.round(sample.t)} user card visible`).toBe(true);
		expect(sample.effectiveOpacity, `frame ${Math.round(sample.t)} effective opacity`).toBeGreaterThan(
			0.999
		);
		expect(sample.ownOpacity, `frame ${Math.round(sample.t)} own opacity`).toBeGreaterThan(0.999);
		expect(sample.hitInside, `frame ${Math.round(sample.t)} user card topmost at its center`).toBe(
			true
		);
		if (previousTop !== null) {
			expect(
				sample.top,
				`frame ${Math.round(sample.t)} only rises (${previousTop} -> ${sample.top})`
			).toBeLessThanOrEqual(previousTop + 0.25);
		}
		if (previousLeft !== null) {
			expect(
				sample.left,
				`frame ${Math.round(sample.t)} stays in its column (${previousLeft} -> ${sample.left})`
			).toBeCloseTo(previousLeft, 1);
		}
		previousTop = sample.top;
		previousLeft = sample.left;
	}
	for (const sample of streaming) {
		if (sample.userTransformAnimations > 0 || sample.userAnimationCount > 0) {
			transformFrames.push(Math.round(sample.t));
		}
	}
	expect(
		transformFrames,
		'user card must not restart FLIP transform animations while the assistant card grows'
	).toEqual([]);
});
