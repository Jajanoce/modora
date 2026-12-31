import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

const NATIVE_VIEWPORTS = [
	[1920, 1080],
	[960, 1080],
	[960, 600]
] as const;

const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';
const AVATAR_REFERENCES: Record<string, { bodyLeft: number; bodyRight: number; faceLeft: number; faceRight: number }> = {
	'1920x1080': { bodyLeft: 760, bodyRight: 1160, faceLeft: 840, faceRight: 1080 },
	'960x1080': { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 },
	'960x600': { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 }
};

async function setAvatarReference(page: Page, reference: { bodyLeft: number; bodyRight: number; faceLeft: number; faceRight: number }) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await settled(page);
}

const THEMES = {
	day: {
		scheme: 'light',
		dark: false,
		l2: 'rgb(255, 255, 255)',
		ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)',
		edge: 'rgb(22, 22, 21)',
		userEdge: 'rgb(22, 22, 21)',
		cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px',
		btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark',
		dark: true,
		l2: 'rgb(42, 42, 39)',
		ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)',
		edge: 'rgb(60, 59, 54)',
		userEdge: 'rgb(236, 234, 228)',
		cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px',
		btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px'
	}
} as const;

const PADDING = 12;
const LONG_TEXT =
	'Long message content wraps across several centered lines inside the capped card without side gutter waste. '.repeat(
		2
	);

type SideBox = { top: number; right: number; bottom: number; left: number };
type LineBox = { left: number; right: number; top: number; bottom: number; width: number; center: number };
type ChainNode = { tag: string; className: string; padding: SideBox; margin: SideBox };
type BubbleMetrics = {
	card: { x: number; y: number; width: number; height: number; right: number; bottom: number };
	text: { x: number; y: number; width: number; height: number; right: number; bottom: number };
	border: SideBox;
	padding: SideBox;
	computedPadding: SideBox;
	textAlign: string;
	lines: LineBox[];
	maxLineWidth: number;
	chain: ChainNode[];
	cardOverflowX: number;
	textOverflowX: number;
};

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

async function settled(page: Page) {
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

async function measureBubble(page: Page, cardSelector: string, textSelector: string): Promise<BubbleMetrics> {
	return page.locator(cardSelector).evaluate((card, selector) => {
		const text = card.querySelector(selector) as HTMLElement | null;
		if (!text) throw new Error(`Missing bubble text for ${selector}`);
		const readBox = (node: Element, prefix: 'padding' | 'margin'): SideBox => {
			const css = getComputedStyle(node);
			const read = (side: string) => parseFloat(css.getPropertyValue(`${prefix}-${side}`)) || 0;
			return { top: read('top'), right: read('right'), bottom: read('bottom'), left: read('left') };
		};
		const cardCss = getComputedStyle(card);
		const border: SideBox = {
			top: parseFloat(cardCss.borderTopWidth) || 0,
			right: parseFloat(cardCss.borderRightWidth) || 0,
			bottom: parseFloat(cardCss.borderBottomWidth) || 0,
			left: parseFloat(cardCss.borderLeftWidth) || 0
		};
		const cardRect = card.getBoundingClientRect();
		const textRect = text.getBoundingClientRect();
		const padding: SideBox = {
			top: textRect.top - cardRect.top - border.top,
			right: cardRect.right - textRect.right - border.right,
			bottom: cardRect.bottom - textRect.bottom - border.bottom,
			left: textRect.left - cardRect.left - border.left
		};
		const range = document.createRange();
		range.selectNodeContents(text);
		const lines: LineBox[] = [];
		for (const rect of range.getClientRects()) {
			if (rect.width <= 0.25 || rect.height <= 0.25) continue;
			const existing = lines.find((line) => Math.abs(line.top - rect.top) < 3);
			if (existing) {
				existing.left = Math.min(existing.left, rect.left);
				existing.right = Math.max(existing.right, rect.right);
				existing.top = Math.min(existing.top, rect.top);
				existing.bottom = Math.max(existing.bottom, rect.bottom);
				existing.width = existing.right - existing.left;
				existing.center = (existing.left + existing.right) / 2;
			} else {
				lines.push({
					left: rect.left,
					right: rect.right,
					top: rect.top,
					bottom: rect.bottom,
					width: rect.width,
					center: (rect.left + rect.right) / 2
				});
			}
		}
		lines.sort((a, b) => a.top - b.top);
		const chain: ChainNode[] = [];
		let node: HTMLElement | null = text;
		while (node && node !== card) {
			chain.push({
				tag: node.tagName.toLowerCase(),
				className: typeof node.className === 'string' ? node.className : '',
				padding: readBox(node, 'padding'),
				margin: readBox(node, 'margin')
			});
			node = node.parentElement;
		}
		return {
			card: {
				x: cardRect.x,
				y: cardRect.y,
				width: cardRect.width,
				height: cardRect.height,
				right: cardRect.right,
				bottom: cardRect.bottom
			},
			text: {
				x: textRect.x,
				y: textRect.y,
				width: textRect.width,
				height: textRect.height,
				right: textRect.right,
				bottom: textRect.bottom
			},
			border,
			padding,
			computedPadding: readBox(card, 'padding'),
			textAlign: cardCss.textAlign,
			lines,
			maxLineWidth: Math.max(...lines.map((line) => line.width)),
			chain,
			cardOverflowX: card.scrollWidth - card.clientWidth,
			textOverflowX: text.scrollWidth - text.clientWidth
		};
	}, textSelector);
}

function expectSymmetricPadding(metrics: BubbleMetrics) {
	const sides: (keyof SideBox)[] = ['top', 'right', 'bottom', 'left'];
	for (const side of sides) {
		expect(Math.abs(metrics.computedPadding[side] - PADDING), `computed ${side} padding`).toBeLessThanOrEqual(0.01);
		expect(Math.abs(metrics.padding[side] - PADDING), `actual ${side} padding`).toBeLessThanOrEqual(0.75);
	}
	const contentWidth =
		metrics.card.width - metrics.border.left - metrics.border.right - PADDING * 2;
	expect(Math.abs(metrics.text.width - contentWidth), 'text fills the card content box').toBeLessThanOrEqual(0.75);
	for (const node of metrics.chain) {
		for (const side of sides) {
			expect(node.padding[side], `${node.tag}.${node.className} ${side} padding`).toBeCloseTo(0, 5);
			expect(node.margin[side], `${node.tag}.${node.className} ${side} margin`).toBeCloseTo(0, 5);
		}
	}
}

function expectCentered(metrics: BubbleMetrics) {
	expect(metrics.textAlign).toBe('center');
	const cardCenter = metrics.card.x + metrics.card.width / 2;
	expect(Math.abs(metrics.text.x + metrics.text.width / 2 - cardCenter)).toBeLessThanOrEqual(0.75);
	expect(metrics.lines.length).toBeGreaterThan(0);
	for (const line of metrics.lines) {
		expect(Math.abs(line.center - cardCenter), 'line centered inside the card').toBeLessThanOrEqual(1.5);
	}
	expect(metrics.cardOverflowX).toBeLessThanOrEqual(1);
	expect(metrics.textOverflowX).toBeLessThanOrEqual(1);
}

function expectFittedWidth(metrics: BubbleMetrics, expectedLines: number) {
	expect(metrics.lines).toHaveLength(expectedLines);
	expect(metrics.computedPadding.left).toBe(metrics.computedPadding.right);
	const expectedWidth =
		metrics.maxLineWidth + PADDING * 2 + metrics.border.left + metrics.border.right;
	expect(Math.abs(metrics.card.width - expectedWidth), 'card fits its longest line, no side gutter').toBeLessThanOrEqual(
		1.5
	);
	expect(Math.abs(metrics.text.width - metrics.maxLineWidth), 'no empty side gutter').toBeLessThanOrEqual(1.5);
}

function expectCappedWidth(metrics: BubbleMetrics, cap: number) {
	expect(metrics.lines.length).toBeGreaterThanOrEqual(3);
	expect(Math.abs(metrics.card.width - cap), 'long text reaches the cap').toBeLessThanOrEqual(1.5);
	const contentWidth =
		metrics.card.width - metrics.border.left - metrics.border.right - PADDING * 2;
	expect(metrics.maxLineWidth, 'wrapped lines use the available width').toBeGreaterThan(contentWidth - 80);
}

async function expectFullAvatarStyles(page: Page, spec: (typeof THEMES)[keyof typeof THEMES]) {
	const styles = await page.evaluate(() => {
		const read = (selector: string) => {
			const el = document.querySelector(selector)!;
			const css = getComputedStyle(el);
			return {
				background: css.backgroundColor,
				borderTop: css.borderTop,
				shadow: css.boxShadow,
				color: css.color
			};
		};
		return {
			user: read('.full-avatar-user-message .bubble'),
			modora: read('.speech-bubble-container:not(.docked) .speech-bubble')
		};
	});
	expect(styles.user).toEqual({
		background: 'rgb(255, 90, 31)',
		borderTop: `1px solid ${spec.userEdge}`,
		shadow: spec.btnShadow,
		color: 'rgb(22, 22, 21)'
	});
	expect(styles.modora).toEqual({
		background: spec.l2,
		borderTop: `1px solid ${spec.ink2}`,
		shadow: spec.cardShadow,
		color: spec.ink
	});
}

async function expectOverlayStyles(
	page: Page,
	spec: (typeof THEMES)[keyof typeof THEMES]
) {
	const styles = await page.locator('.speech-bubble-container.docked .speech-bubble').evaluate((el) => {
		const css = getComputedStyle(el);
		return {
			background: css.backgroundColor,
			borderTop: css.borderTop,
			shadow: css.boxShadow,
			color: css.color,
			fontSize: css.fontSize,
			textAlign: css.textAlign
		};
	});
	expect(styles).toEqual({
		background: spec.l2,
		borderTop: `1px solid ${spec.edge}`,
		shadow: spec.cardShadow,
		color: spec.ink,
		fontSize: '13px',
		textAlign: 'center'
	});
}

test('Part5 T5 full avatar cards center content with equal padding and intrinsic width across roles, Day/Night and three native viewports', async ({
	page
}) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 1920, height: 1080 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, FULL_AVATAR);

	const scenarios = [
		{
			name: 'short',
			user: 'Hi',
			assistant: 'Ok',
			mode: 'fitted' as const,
			lines: { user: 1, assistant: 1 }
		},
		{
			name: 'multiline',
			user: 'Short line\nA longer middle line here\nLast',
			assistant: 'First reply line\nSecond reply line is longer\nEnd',
			mode: 'fitted' as const,
			lines: { user: 3, assistant: 3 }
		},
		{
			name: 'long',
			user: LONG_TEXT,
			assistant: LONG_TEXT,
			mode: 'capped' as const,
			lines: { user: 0, assistant: 0 }
		}
	];

	for (const theme of ['day', 'night'] as const) {
		const spec = THEMES[theme];
		await page.emulateMedia({ colorScheme: spec.scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(spec.dark ? /dark/ : /^(?!.*dark)/);

		for (const [width, height] of NATIVE_VIEWPORTS) {
			await page.setViewportSize({ width, height });
			const reference = AVATAR_REFERENCES[`${width}x${height}`];
			await setAvatarReference(page, reference);
			const sideMargin = width <= 760 ? 16 : 24;
			const modoraRight = reference.bodyLeft - 20;
			const userLeft = reference.bodyRight + 20;
			const cap = {
				user: Math.min(440, width - sideMargin - userLeft),
				assistant: Math.min(440, modoraRight - sideMargin)
			};

			for (const scenario of scenarios) {
				await clearMessages(page);
				await addMessage(page, 'user', scenario.user);
				await addMessage(page, 'assistant', scenario.assistant);
				await expect(page.locator('.full-avatar-user-message')).toHaveCount(1);
				await expect(page.locator('.speech-bubble-container')).toHaveCount(1);
				await settled(page);

				const userMetrics = await measureBubble(
					page,
					'.full-avatar-user-message .bubble',
					'p'
				);
				const modoraMetrics = await measureBubble(
					page,
					'.speech-bubble-container:not(.docked) .speech-bubble',
					'.message'
				);

				for (const [role, metrics] of [
					['user', userMetrics],
					['assistant', modoraMetrics]
				] as const) {
					expectSymmetricPadding(metrics);
					expectCentered(metrics);
					if (scenario.mode === 'capped') {
						expectCappedWidth(metrics, cap[role]);
					} else {
						expectFittedWidth(metrics, scenario.lines[role]);
					}
				}

				await expectFullAvatarStyles(page, spec);

				// Labels stay outside the cards, so the text inside keeps equal padding.
				const geometry = await page.evaluate(() => {
					const box = (selector: string) => {
						const rect = document.querySelector(selector)!.getBoundingClientRect();
						return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
					};
					return {
						userLabel: box('.full-avatar-user-message > span:first-child'),
						userCard: box('.full-avatar-user-message .bubble'),
						modoraLabel: box('.speech-bubble-container:not(.docked) > span:first-child'),
						modoraCard: box('.speech-bubble-container:not(.docked) .speech-bubble')
					};
				});
				expect(geometry.userLabel.y + geometry.userLabel.height).toBeLessThanOrEqual(
					geometry.userCard.y + 0.5
				);
				expect(geometry.modoraLabel.y + geometry.modoraLabel.height).toBeLessThanOrEqual(
					geometry.modoraCard.y + 0.5
				);
				expect(geometry.modoraLabel.y).toBeGreaterThanOrEqual(
					geometry.userCard.y + geometry.userCard.height - 0.5
				);
				await expect(page.locator('.bubble-tail, .bubble-tail-down')).toHaveCount(0);

				const userBox = (await page.locator('.full-avatar-user-message').boundingBox())!;
				const modoraBox = (await page.locator('.speech-bubble-container').boundingBox())!;
				expect(Math.abs(modoraBox.x + modoraBox.width - modoraRight)).toBeLessThanOrEqual(1.5);
				expect(Math.abs(userBox.x - userLeft)).toBeLessThanOrEqual(1.5);
				expect(userBox.y + userBox.height).toBeLessThan(modoraBox.y);
				if (scenario.name === 'short') {
					expect(modoraBox.x + modoraBox.width).toBeLessThan(width / 2);
					expect(userBox.x).toBeGreaterThan(width / 2);
				}
				expect(modoraBox.y >= 0 && modoraBox.x >= 0).toBe(true);
				expect(userBox.x >= 0 && userBox.y >= 0).toBe(true);
				expect(modoraBox.x + modoraBox.width).toBeLessThanOrEqual(width);
				expect(userBox.x + userBox.width).toBeLessThanOrEqual(width);
				expect(modoraBox.y + modoraBox.height).toBeLessThanOrEqual(height);
				expect(userBox.y + userBox.height).toBeLessThanOrEqual(height);
			}
		}
	}
});

test('Part5 T5 overlay docked Modora card centers content with equal padding and intrinsic width across Day/Night and three native viewports', async ({
	page
}) => {
	test.setTimeout(180_000);
	await page.addInitScript(() => {
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const replies = [
		{ text: 'Ok', mode: 'fitted' as const, lines: 1 },
		{
			text: 'First overlay line\nSecond overlay line is longer\nEnd',
			mode: 'fitted' as const,
			lines: 3
		},
		{ text: LONG_TEXT, mode: 'capped' as const, lines: 0 }
	];
	let currentReply = replies[0].text;
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify(currentReply)}\n`
		})
	);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await configureChat(page);

	for (const scenario of replies) {
		currentReply = scenario.text;
		await page.getByRole('button', { name: 'Open chat', exact: true }).click();
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		await input.fill('Overlay content probe');
		const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
		await input.press('Enter');
		expect((await response).ok()).toBe(true);
		const docked = page.locator('.speech-bubble-container.docked');
		await expect(docked.locator('.message')).toHaveText(scenario.text);
		await expect(docked.locator(':scope > :not(.speech-bubble)')).toHaveCount(0);
		await expect(page.locator('.full-avatar-user-message')).toHaveCount(0);
		await expect(page.locator('.bubble-tail, .bubble-tail-down')).toHaveCount(0);
		await settled(page);

		for (const theme of ['day', 'night'] as const) {
			const spec = THEMES[theme];
			await page.emulateMedia({ colorScheme: spec.scheme, reducedMotion: 'reduce' });
			await expect(page.locator('html')).toHaveClass(spec.dark ? /dark/ : /^(?!.*dark)/);

			for (const [width, height] of NATIVE_VIEWPORTS) {
				await page.setViewportSize({ width, height });
				await settled(page);
				const metrics = await measureBubble(
					page,
					'.speech-bubble-container.docked .speech-bubble',
					'.message'
				);
				expectSymmetricPadding(metrics);
				expectCentered(metrics);
				if (scenario.mode === 'capped') {
					expectCappedWidth(metrics, Math.min(340, width * 0.86));
				} else {
					expectFittedWidth(metrics, scenario.lines);
				}
				await expectOverlayStyles(page, spec);

				const containerBox = (await docked.boundingBox())!;
				const cardBox = (await docked.locator('.speech-bubble').boundingBox())!;
				const dockBox = (await page.locator('.chat-controls').boundingBox())!;
				expect(Math.abs(containerBox.x - cardBox.x)).toBeLessThanOrEqual(0.5);
				expect(Math.abs(containerBox.width - cardBox.width)).toBeLessThanOrEqual(0.5);
				expect(
					Math.abs(containerBox.x + containerBox.width / 2 - width / 2)
				).toBeLessThanOrEqual(1.5);
				expect(
					Math.abs(containerBox.y + containerBox.height - (height - 112))
				).toBeLessThanOrEqual(1.5);
				expect(containerBox.y + containerBox.height).toBeLessThanOrEqual(dockBox.y - 8);
				expect(containerBox.x).toBeGreaterThanOrEqual(0);
				expect(containerBox.x + containerBox.width).toBeLessThanOrEqual(width);
			}
		}
	}
});
