import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };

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

async function settledBoxes(page: Page) {
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

async function setAvatarReference(page: Page, reference: Record<string, number>) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await settledBoxes(page);
}

async function rectOf(locator: ReturnType<Page['locator']>): Promise<Box> {
	const box = (await locator.boundingBox())!;
	return { ...box, right: box.x + box.width, bottom: box.y + box.height };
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

async function setTypingDelay(page: Page, ms: number) {
	await page.evaluate(async (ms) => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setTypingIndicatorDelayMs(ms);
	}, ms);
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

test('Part7 shows the last three messages with the newest bottom, the oldest top and each side preserved', async ({
	page
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, FULL_AVATAR);
	await setAvatarReference(page, {
		bodyLeft: 760,
		bodyRight: 1160,
		viewportWidth: 1920,
		viewportHeight: 1080
	});
	await addMessage(page, 'user', 'Oldest user zero');
	await addMessage(page, 'assistant', 'Reply zero');
	await addMessage(page, 'user', 'Middle user one');
	await addMessage(page, 'assistant', 'Reply one');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await settledBoxes(page);

	const entries = await page.locator('.full-avatar-entry').evaluateAll((nodes) =>
		nodes.map((node) => {
			const card = node.querySelector<HTMLElement>(
				'.full-avatar-entry--user .bubble, .full-avatar-entry--modora .speech-bubble'
			)!;
			const box = card.getBoundingClientRect();
			return {
				key: node.getAttribute('data-entry-key'),
				kind: node.getAttribute('data-entry-kind'),
				text: node.textContent?.trim() ?? '',
				card: { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
			};
		})
	);
	expect(entries).toHaveLength(3);
	expect(entries.map((entry) => entry.text)).toEqual([
		expect.stringContaining('Reply zero'),
		expect.stringContaining('Middle user one'),
		expect.stringContaining('Reply one')
	]);
	expect(entries.map((entry) => entry.kind)).toEqual(['reply', 'user', 'reply']);
	expect(entries.map((entry) => entry.key)).toEqual([
		expect.stringMatching(/^assistant:/),
		expect.stringMatching(/^user:/),
		expect.stringMatching(/^assistant:/)
	]);
	expect(entries[0].card.y).toBeLessThan(entries[1].card.y);
	expect(entries[1].card.y).toBeLessThan(entries[2].card.y);
	expect(entries[0].card.right).toBeLessThan(1920 / 2);
	expect(entries[1].card.x).toBeGreaterThan(1920 / 2);
	expect(entries[2].card.right).toBeLessThan(1920 / 2);
});

test('Part7 moves the previous Modora card up a row with transform only when a new message arrives', async ({
	page
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await openApp(page, FULL_AVATAR);
	await setAvatarReference(page, {
		bodyLeft: 500,
		bodyRight: 780,
		viewportWidth: 1280,
		viewportHeight: 800
	});
	await addMessage(page, 'user', 'Question zero');
	await addMessage(page, 'assistant', 'Reply zero');
	await addMessage(page, 'user', 'Question one');
	await addMessage(page, 'assistant', 'Reply one');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await settledBoxes(page);

	const move = await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		const entry = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].find((node) =>
			node.textContent?.includes('Reply one')
		)!;
		const key = entry.getAttribute('data-entry-key')!;
		(window as any).__part7PreviousModora = entry;
		const beforeTop = entry.getBoundingClientRect().top;
		chatStore.addMessage('user', 'Question two');
		await new Promise<void>((done) => requestAnimationFrame(() => done()));
		const after = document.querySelector<HTMLElement>(`[data-entry-key="${key}"]`)!;
		const animations = after.getAnimations();
		const durations = animations.map((animation) => {
			const timing = animation.effect?.getTiming();
			return typeof timing?.duration === 'number' ? timing.duration : 0;
		});
		const properties = animations.flatMap((animation) => {
			const effect = animation.effect as KeyframeEffect | null;
			return (effect?.getKeyframes?.() ?? []).flatMap((frame: Keyframe) =>
				Object.keys(frame).filter(
					(property) => !['offset', 'easing', 'composite', 'computedOffset'].includes(property)
				)
			);
		});
		const frames: number[] = [];
		for (let frame = 0; frame < 18; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			frames.push(after.getBoundingClientRect().top);
		}
		return {
			beforeTop,
			finalTop: after.getBoundingClientRect().top,
			frames,
			durations,
			properties,
			sameNode: after === entry,
			keys: [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].map((node) =>
				node.getAttribute('data-entry-key')
			)
		};
	});

	expect(move.sameNode).toBe(true);
	expect(move.finalTop).toBeLessThan(move.beforeTop - 40);
	expect(new Set(move.frames.map((top) => Math.round(top))).size).toBeGreaterThan(2);
	expect(move.durations.some((duration) => duration > 0)).toBe(true);
	expect(new Set(move.properties)).toEqual(new Set(['transform']));
	expect(move.keys[1]).toMatch(/^assistant:/);
	expect(move.keys).toHaveLength(3);
});

test('Part7 keeps the user card mounted and visible across send, typing and reply, and the typing card becomes the reply', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await openApp(page, { ...FULL_AVATAR, typingIndicatorDelayMs: 10_000 });
	await setAvatarReference(page, {
		bodyLeft: 500,
		bodyRight: 780,
		viewportWidth: 1280,
		viewportHeight: 800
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
			body: `0:${JSON.stringify(replyWith('Tracked final reply.'))}\n`
		});
	});

	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Tracked question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await reply.request;
	await expect(input).toHaveAttribute('readonly', '');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	await expect(page.locator('.full-avatar-entry--user').last()).toContainText('Tracked question');

	const tracked = await page.evaluate(() => {
		const entries = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
		const userEntry = entries.find((entry) => entry.textContent?.includes('Tracked question'))!;
		const previousModora = entries.find((entry) => entry.textContent?.includes('History reply'))!;
		const userNode = userEntry.querySelector<HTMLElement>('.full-avatar-user-message')!;
		const allowed = new Set(['transform', 'opacity']);
		const track = {
			running: true,
			userEntry,
			userNode,
			userKey: userEntry.getAttribute('data-entry-key')!,
			previousModora,
			previousKey: previousModora.getAttribute('data-entry-key')!,
			beforeUserTop: userEntry.getBoundingClientRect().top,
			beforePreviousTop: previousModora.getBoundingClientRect().top,
			samples: [] as {
				connected: boolean;
				visible: boolean;
				userOpacity: number;
				entryOpacity: number;
				allowedAnimations: boolean;
			}[]
		};
		(window as any).__part7Track = track;
		const sample = () => {
			const entryRect = track.userEntry.getBoundingClientRect();
			const nodeRect = track.userNode.getBoundingClientRect();
			const animations = [
				...track.userEntry.getAnimations(),
				...track.userNode.getAnimations()
			];
			const properties = animations.flatMap((animation) => {
				const effect = animation.effect as KeyframeEffect | null;
				return (effect?.getKeyframes?.() ?? []).flatMap((frame: Keyframe) =>
					Object.keys(frame).filter(
						(property) => !['offset', 'easing', 'composite', 'computedOffset'].includes(property)
					)
				);
			});
			track.samples.push({
				connected: track.userEntry.isConnected && track.userNode.isConnected,
				visible: entryRect.width > 0 && entryRect.height > 0 && nodeRect.width > 0 && nodeRect.height > 0,
				userOpacity: Number(getComputedStyle(track.userNode).opacity),
				entryOpacity: Number(getComputedStyle(track.userEntry).opacity),
				allowedAnimations: properties.every((property) => allowed.has(property))
			});
			if (track.running) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
		return {
			userKey: track.userKey,
			previousKey: track.previousKey,
			beforeUserTop: track.beforeUserTop,
			beforePreviousTop: track.beforePreviousTop
		};
	});

	await setTypingDelay(page, 0);
	await expect(
		page.locator('.full-avatar-entry--modora').last().locator('.z-typing-dots')
	).toHaveCount(1);
	await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
	const afterDots = await page.evaluate(() => {
		const track = (window as any).__part7Track;
		const entries = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
		const typingEntry = entries.find((entry) => entry.getAttribute('data-entry-kind') === 'typing')!;
		track.typingEntry = typingEntry;
		track.typingKey = typingEntry.getAttribute('data-entry-key');
		track.typingContainer = typingEntry.querySelector('.speech-bubble-container');
		track.typingCard = typingEntry.querySelector('.speech-bubble');
		track.afterDotsUserTop = track.userEntry.getBoundingClientRect().top;
		track.afterDotsPreviousTop = track.previousModora.getBoundingClientRect().top;
		return {
			userTop: track.afterDotsUserTop,
			previousTop: track.afterDotsPreviousTop,
			typingKey: track.typingKey,
			sameUser: document.querySelector(`[data-entry-key="${track.userKey}"]`) === track.userEntry,
			samePrevious:
				document.querySelector(`[data-entry-key="${track.previousKey}"]`) === track.previousModora
		};
	});
	expect(afterDots.sameUser).toBe(true);
	expect(afterDots.samePrevious).toBe(true);
	expect(afterDots.userTop).toBeLessThan(tracked.beforeUserTop);
	expect(afterDots.previousTop).toBeLessThan(tracked.beforePreviousTop);

	await setStreamingPartial(page, '<thinking>plan</thinking>Hola parcial');
	await expect(
		page.locator(`[data-entry-key="${afterDots.typingKey}"] .speech-bubble-container .message`)
	).toHaveText('Hola parcial');
	const streaming = await page.evaluate(() => {
		const track = (window as any).__part7Track;
		const current = document.querySelector(`[data-entry-key="${track.typingKey}"]`);
		return {
			sameEntry: current === track.typingEntry,
			sameCard: current?.querySelector('.speech-bubble') === track.typingCard,
			sameContainer: current?.querySelector('.speech-bubble-container') === track.typingContainer
		};
	});
	expect(streaming).toEqual({ sameEntry: true, sameCard: true, sameContainer: true });

	reply.release();
	await expect(input).not.toHaveAttribute('readonly', '', { timeout: 20_000 });
	await expect(
		page.locator(`[data-entry-key="${afterDots.typingKey}"] .speech-bubble-container .message`)
	).toContainText('Tracked final reply.');
	await expect(
		page.locator(`[data-entry-key="${afterDots.typingKey}"] .speech-bubble-container .z-typing-dots`)
	).toHaveCount(0);
	await settledBoxes(page);

	const final = await page.evaluate(() => {
		const track = (window as any).__part7Track;
		track.running = false;
		const userEntry = document.querySelector<HTMLElement>(`[data-entry-key="${track.userKey}"]`);
		const userNode = userEntry?.querySelector('.full-avatar-user-message');
		const previous = document.querySelector<HTMLElement>(`[data-entry-key="${track.previousKey}"]`);
		const typing = document.querySelector<HTMLElement>(`[data-entry-key="${track.typingKey}"]`);
		return {
			sameUserEntry: userEntry === track.userEntry,
			sameUserNode: userNode === track.userNode,
			samePreviousEntry: previous === track.previousModora,
			sameTypingEntry: typing === track.typingEntry,
			sameTypingCard: typing?.querySelector('.speech-bubble') === track.typingCard,
			sameTypingContainer: typing?.querySelector('.speech-bubble-container') === track.typingContainer,
			typingKind: typing?.getAttribute('data-entry-kind'),
			samples: track.samples
		};
	});
	expect(final.sameUserEntry).toBe(true);
	expect(final.sameUserNode).toBe(true);
	expect(final.samePreviousEntry).toBe(true);
	expect(final.sameTypingEntry).toBe(true);
	expect(final.sameTypingCard).toBe(true);
	expect(final.sameTypingContainer).toBe(true);
	expect(final.typingKind).toBe('reply');
	expect(final.samples.length).toBeGreaterThan(5);
	for (const sample of final.samples) {
		expect(sample.connected, 'user card stays mounted').toBe(true);
		expect(sample.visible, 'user card keeps a non-zero box').toBe(true);
		expect(sample.userOpacity, 'user card text opacity').toBeGreaterThan(0.99);
		expect(sample.entryOpacity, 'user card entry opacity').toBeGreaterThan(0.99);
		expect(sample.allowedAnimations, 'only transform and opacity animate').toBe(true);
	}
});

test('Part7 same-side rows keep 16-20px of air plus label space and three cards fit without overlapping across viewports', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const longText =
		'Long message probe keeps a readable card and leaves a clear named gap while three rows stay inside every supported window size.';

	const fixtures = [
		{ width: 1920, height: 1080, bodyLeft: 760, bodyRight: 1160 },
		{ width: 960, height: 1080, bodyLeft: 280, bodyRight: 680 },
		{ width: 960, height: 600, bodyLeft: 372, bodyRight: 588 }
	];

	for (const fixture of fixtures) {
		const { width, height, bodyLeft, bodyRight } = fixture;
		await page.setViewportSize({ width, height });
		await clearMessages(page);
		await setAvatarReference(page, {
			bodyLeft,
			bodyRight,
			viewportWidth: width,
			viewportHeight: height
		});

		for (const role of ['assistant', 'user'] as const) {
			await clearMessages(page);
			for (let index = 0; index < 3; index += 1) {
				await addMessage(page, role, `${role} row ${index} ${longText}`);
			}
			const entries = page.locator(
				role === 'assistant' ? '.full-avatar-entry--modora' : '.full-avatar-entry--user'
			);
			await expect(entries).toHaveCount(3);
			await settledBoxes(page);
			const geometry = await page.evaluate((role) => {
				const rect = (element: Element) => {
					const box = element.getBoundingClientRect();
					return {
						x: box.x,
						y: box.y,
						width: box.width,
						height: box.height,
						right: box.right,
						bottom: box.bottom
					};
				};
				const entries = [
					...document.querySelectorAll<HTMLElement>(
						role === 'assistant' ? '.full-avatar-entry--modora' : '.full-avatar-entry--user'
					)
				];
				return entries.map((entry) => {
					const card =
						role === 'assistant'
							? entry.querySelector('.speech-bubble')!
							: entry.querySelector('.bubble')!;
					const label =
						role === 'assistant'
							? entry.querySelector('.speech-bubble-container > span:first-child')!
							: entry.querySelector('.full-avatar-user-message > span:first-child')!;
					return { card: rect(card), label: rect(label) };
				});
			}, role);
			expect(geometry).toHaveLength(3);
			for (let index = 0; index < geometry.length; index += 1) {
				const current = geometry[index];
				expect(current.label.y, `${role} ${width}x${height} label inside viewport`).toBeGreaterThanOrEqual(-0.5);
				expect(current.card.y, `${role} ${width}x${height} card inside viewport`).toBeGreaterThanOrEqual(-0.5);
				expect(current.card.bottom, `${role} ${width}x${height} card bottom`).toBeLessThanOrEqual(
					height + 0.5
				);
				if (index === 0) continue;
				const previous = geometry[index - 1];
				const labelHeight = current.label.height;
				const air = current.label.y - previous.card.bottom;
				const cardGap = current.card.y - previous.card.bottom;
				expect(labelHeight, `${role} ${width}x${height} label height`).toBeGreaterThanOrEqual(9.5);
				expect(air, `${role} ${width}x${height} row ${index} air ${air}px`).toBeGreaterThanOrEqual(16 - 0.5);
				expect(air, `${role} ${width}x${height} row ${index} air ${air}px`).toBeLessThanOrEqual(20 + 0.5);
				expect(
					cardGap,
					`${role} ${width}x${height} row ${index} card gap ${cardGap}px`
				).toBeGreaterThanOrEqual(16 + labelHeight - 0.5);
				expect(
					cardGap,
					`${role} ${width}x${height} row ${index} card gap ${cardGap}px`
				).toBeLessThanOrEqual(20 + labelHeight + 1.5);
				expect(current.card.y, `${role} ${width}x${height} no card overlap`).toBeGreaterThan(
					previous.card.bottom
				);
				expect(current.label.y, `${role} ${width}x${height} label does not touch previous card`).toBeGreaterThan(
					previous.card.bottom + 15.5
				);
			}
			const sorted = [...geometry].sort((a, b) => a.card.y - b.card.y);
			expect(sorted.map((item) => item.card.y)).toEqual(geometry.map((item) => item.card.y));
		}
	}
});

test('Part7 eviction takes the oldest card out of flow and the remaining rows rise once without bounce', async ({
	page
}) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);

	const fixtures = [
		{ width: 1920, height: 1080, bodyLeft: 760, bodyRight: 1160 },
		{ width: 960, height: 1080, bodyLeft: 280, bodyRight: 680 },
		{ width: 960, height: 600, bodyLeft: 372, bodyRight: 588 }
	];
	const schemes = ['light', 'dark'] as const;

	for (const scheme of schemes) {
		for (const fixture of fixtures) {
			const { width, height, bodyLeft, bodyRight } = fixture;
			await page.setViewportSize({ width, height });
			await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
			if (scheme === 'dark') {
				await expect(page.locator('html')).toHaveClass(/dark/);
			} else {
				await expect(page.locator('html')).not.toHaveClass(/dark/);
			}
			await clearMessages(page);
			await setAvatarReference(page, {
				bodyLeft,
				bodyRight,
				viewportWidth: width,
				viewportHeight: height
			});

			await addMessage(page, 'assistant', 'Evicted top row');
			await addMessage(page, 'user', 'Middle row');
			await addMessage(page, 'assistant', 'Bottom row');
			await expect(page.locator('.full-avatar-entry')).toHaveCount(3);
			await settledBoxes(page);

			const result = await page.evaluate(
				async ({ role, content }) => {
					type Sample = {
						key: string;
						kind: string;
						top: number;
						bottom: number;
						left: number;
						right: number;
						width: number;
						height: number;
						position: string;
						opacity: number;
					};
					type Frame = {
						t: number;
						stackTop: number;
						stackHeight: number;
						inFlowCount: number;
						entries: Sample[];
					};
					const stack = document.querySelector<HTMLElement>('[data-full-avatar-stack]')!;
					const beforeNodes = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
					const before = beforeNodes.map((node) => {
						const box = node.getBoundingClientRect();
						return {
							key: node.dataset.entryKey ?? '',
							kind: node.dataset.entryKind ?? '',
							top: box.top,
							bottom: box.bottom,
							height: box.height
						};
					});
					const topKey = before[0].key;
					const stackBefore = stack.getBoundingClientRect();
					const storePath = '/src/lib/stores/chat.svelte.ts';
					const { chatStore } = await import(/* @vite-ignore */ storePath);
					const start = performance.now();
					chatStore.addMessage(role, content);
					const frames: Frame[] = [];
					await new Promise<void>((resolve) => {
						const tick = () => {
							const t = performance.now() - start;
							const stackRect = stack.getBoundingClientRect();
							const nodes = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
							const entries: Sample[] = nodes.map((node) => {
								const box = node.getBoundingClientRect();
								const style = getComputedStyle(node);
								return {
									key: node.dataset.entryKey ?? '',
									kind: node.dataset.entryKind ?? '',
									top: box.top,
									bottom: box.bottom,
									left: box.left,
									right: box.right,
									width: box.width,
									height: box.height,
									position: style.position,
									opacity: Number(style.opacity)
								};
							});
							frames.push({
								t,
								stackTop: stackRect.top,
								stackHeight: stackRect.height,
								inFlowCount: entries.filter(
									(entry) => entry.position !== 'absolute' && entry.position !== 'fixed'
								).length,
								entries
							});
							const evicted = entries.find((entry) => entry.key === topKey);
							if ((t >= 650 && !evicted && frames.length >= 8) || t >= 2500) {
								resolve();
								return;
							}
							requestAnimationFrame(tick);
						};
						requestAnimationFrame(tick);
					});
					await new Promise<void>((done) =>
						requestAnimationFrame(() => requestAnimationFrame(() => done()))
					);
					const finalNodes = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')];
					const finalBox = stack.getBoundingClientRect();
					return {
						topKey,
						stackBefore: { top: stackBefore.top, height: stackBefore.height },
						before,
						frames,
						final: {
							stackHeight: finalBox.height,
							stackTop: finalBox.top,
							entries: finalNodes.map((node) => {
								const box = node.getBoundingClientRect();
								return {
									key: node.dataset.entryKey ?? '',
									kind: node.dataset.entryKind ?? '',
									top: box.top,
									bottom: box.bottom,
									height: box.height
								};
							})
						}
					};
				},
				{ role: 'user', content: 'New bottom row' }
			);

			const label = `${scheme} ${width}x${height}`;
			const remainingKeys = result.before.slice(1).map((entry) => entry.key);
			const finalKeys = result.final.entries.map((entry) => entry.key);
			expect(finalKeys, `${label} keeps the two survivors and appends the new row`).toHaveLength(3);
			expect(finalKeys.slice(0, 2), `${label} stable survivor keys`).toEqual(remainingKeys);
			expect(finalKeys[2], `${label} new key`).not.toBe(result.topKey);
			expect(finalKeys, `${label} evicted card removed`).not.toContain(result.topKey);

			expect(result.frames.length, `${label} samples every frame`).toBeGreaterThan(5);
			const evictedFrames = result.frames.filter((frame) =>
				frame.entries.some((entry) => entry.key === result.topKey)
			);
			expect(evictedFrames.length, `${label} evicted card is sampled while fading`).toBeGreaterThan(0);
			const evictedBefore = result.before[0];
			expect(
				evictedFrames.some((frame) => {
					const evicted = frame.entries.find((entry) => entry.key === result.topKey)!;
					return evicted.opacity < 0.999;
				}),
				`${label} evicted card fades`
			).toBe(true);

			let worstRetrocession = -Infinity;
			let worstRetrocessionKey = '';
			let worstRetrocessionFrame = -1;
			let maxStackHeight = -Infinity;
			let maxInFlow = -Infinity;
			for (let index = 0; index < result.frames.length; index += 1) {
				const frame = result.frames[index];
				maxStackHeight = Math.max(maxStackHeight, frame.stackHeight);
				maxInFlow = Math.max(maxInFlow, frame.inFlowCount);
				const evicted = frame.entries.find((entry) => entry.key === result.topKey);
				if (evicted) {
					expect(
						['absolute', 'fixed'],
						`${label} evicted card out of flow at frame ${index} (${evicted.position})`
					).toContain(evicted.position);
					expect(
						Math.abs(evicted.top - evictedBefore.top),
						`${label} evicted card stays at its last box at frame ${index} (${evicted.top} vs ${evictedBefore.top})`
					).toBeLessThanOrEqual(1);
					expect(
						Math.abs(evicted.height - evictedBefore.height),
						`${label} evicted card keeps its height at frame ${index}`
					).toBeLessThanOrEqual(1);
				}
				if (index === 0) continue;
				const previous = result.frames[index - 1];
				for (const key of finalKeys) {
					const currentEntry = frame.entries.find((entry) => entry.key === key);
					const previousEntry = previous.entries.find((entry) => entry.key === key);
					if (!currentEntry || !previousEntry) continue;
					const retrocession = currentEntry.top - previousEntry.top;
					if (retrocession > worstRetrocession) {
						worstRetrocession = retrocession;
						worstRetrocessionKey = key;
						worstRetrocessionFrame = index;
					}
					expect(
						retrocession,
						`${label} ${key} top retrocedes at frame ${index} (${previousEntry.top} -> ${currentEntry.top})`
					).toBeLessThanOrEqual(0.5);
				}
			}
			expect(maxInFlow, `${label} never has four in-flow rows (worst ${maxInFlow})`).toBeLessThanOrEqual(3);
			expect(
				maxStackHeight,
				`${label} stack height ${maxStackHeight} never exceeds settled ${result.final.stackHeight}`
			).toBeLessThanOrEqual(result.final.stackHeight + 1);

			for (const key of remainingKeys) {
				const beforeEntry = result.before.find((entry) => entry.key === key)!;
				const finalEntry = result.final.entries.find((entry) => entry.key === key)!;
				const samples = result.frames.map((frame) => ({
					frame,
					entry: frame.entries.find((entry) => entry.key === key)
				}));
				expect(
					samples.every(({ entry }) => entry !== undefined),
					`${label} ${key} sampled every frame`
				).toBe(true);
				const last = samples[samples.length - 1].entry!;
				expect(
					Math.abs(last.top - finalEntry.top),
					`${label} ${key} ends at its final row (${last.top} vs ${finalEntry.top})`
				).toBeLessThanOrEqual(0.5);
				expect(
					finalEntry.top,
					`${label} ${key} rises a row (${beforeEntry.top} -> ${finalEntry.top})`
				).toBeLessThan(beforeEntry.top - 20);
			}
			const retrocessionMessage = `${label} worst retrocession ${worstRetrocession} for ${worstRetrocessionKey} at frame ${worstRetrocessionFrame}`;
			expect(worstRetrocession, retrocessionMessage).toBeLessThanOrEqual(0.5);
		}
	}
});
