import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

type AvatarReference = {
	bodyLeft: number;
	bodyRight: number;
	faceLeft: number;
	faceRight: number;
};

const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';

const userBox = (page: Page) => page.locator('.full-avatar-user-message');
const modoraBox = (page: Page) => page.locator('.speech-bubble-container');
const userCard = (page: Page) => page.locator('.full-avatar-user-message .bubble');
const modoraCard = (page: Page) => page.locator('.speech-bubble-container .speech-bubble');
const userLabel = (page: Page) => page.locator('.full-avatar-user-message > span:first-child');
const modoraLabel = (page: Page) => page.locator('.speech-bubble-container > span:first-child');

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

async function setAvatarReference(page: Page, reference: AvatarReference) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await settledBoxes(page);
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

function expectInsideViewport(
	box: { x: number; y: number; width: number; height: number },
	width: number,
	height: number
) {
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
}

type Rect = { x: number; y: number; width: number; height: number; right: number; bottom: number };
async function rectOf(locator: ReturnType<Page['locator']>): Promise<Rect> {
	const box = (await locator.boundingBox())!;
	return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

const VIEWPORT_FIXTURES = [
	{
		width: 1920,
		height: 1080,
		reference: { bodyLeft: 760, bodyRight: 1160, faceLeft: 840, faceRight: 1080 } satisfies AvatarReference
	},
	{
		width: 960,
		height: 1080,
		reference: { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 } satisfies AvatarReference
	},
	{
		width: 960,
		height: 600,
		reference: { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 } satisfies AvatarReference
	}
] as const;

test('Part5 L11 anchors full-avatar cards to the avatar body edges in the upper-mid band with clear card spacing across 1920x1080, 960x1080 and 960x600', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);

	for (const fixture of VIEWPORT_FIXTURES) {
		const { width, height, reference } = fixture;
		await page.setViewportSize({ width, height });
		await setAvatarReference(page, reference);
		await clearMessages(page);

		await addMessage(page, 'user', 'Placement probe');
		await addMessage(page, 'assistant', 'Same-size probe');
		await expect(userBox(page)).toContainText('Placement probe');
		await expect(modoraBox(page).locator('.message')).toHaveText('Same-size probe');
		await settledBoxes(page);

		const modora = await rectOf(modoraBox(page));
		const user = await rectOf(userBox(page));
		const modoraCardBox = await rectOf(modoraCard(page));
		const userCardBox = await rectOf(userCard(page));
		const modoraLabelBox = await rectOf(modoraLabel(page));
		const userLabelBox = await rectOf(userLabel(page));
		const composer = await rectOf(page.locator('.chat-window.docked'));

		// Inner-facing card edges sit just outside the avatar torso, with the
		// preferred 16-24 CSS px gap, and stay clear of the face.
		const modoraBodyGap = reference.bodyLeft - modora.right;
		const userBodyGap = user.x - reference.bodyRight;
		expect(modoraBodyGap).toBeGreaterThanOrEqual(16);
		expect(modoraBodyGap).toBeLessThanOrEqual(24);
		expect(userBodyGap).toBeGreaterThanOrEqual(16);
		expect(userBodyGap).toBeLessThanOrEqual(24);
		expect(modora.right).toBeLessThanOrEqual(reference.faceLeft - 16);
		expect(user.x).toBeGreaterThanOrEqual(reference.faceRight + 16);
		expect(modora.right).toBeLessThan(width / 2);
		expect(user.x).toBeGreaterThan(width / 2);

		// The two-card stack sits around chest/shoulder height: inside the
		// 30-55% window band and above the composer, never in the bottom gutter.
		const visualTop = Math.min(
			userCardBox.y,
			modoraCardBox.y,
			userLabelBox.y,
			modoraLabelBox.y
		);
		const visualBottom = Math.max(userCardBox.bottom, modoraCardBox.bottom);
		expect(visualTop).toBeGreaterThanOrEqual(height * 0.3 - 1);
		expect(visualBottom).toBeLessThanOrEqual(height * 0.55 + 1);
		expect(visualBottom).toBeGreaterThan(height * 0.3);
		expect(visualBottom).toBeLessThanOrEqual(composer.y - 8);
		expectInsideViewport(modora, width, height);
		expectInsideViewport(user, width, height);

		// User above Modora: 12-16 px between card borders, labels outside the
		// cards and clear of the neighbouring card border.
		const gap = modoraCardBox.y - userCardBox.bottom;
		expect(gap).toBeGreaterThanOrEqual(12);
		expect(gap).toBeLessThanOrEqual(16);
		expect(userLabelBox.bottom).toBeLessThanOrEqual(userCardBox.y + 0.5);
		expect(modoraLabelBox.bottom).toBeLessThanOrEqual(modoraCardBox.y + 0.5);
		expect(modoraLabelBox.y).toBeGreaterThanOrEqual(userCardBox.bottom - 0.5);
		expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');

		// Reverse stack order (Modora above, user below) keeps the same spacing.
		await clearMessages(page);
		await addMessage(page, 'assistant', 'Modora top probe');
		await addMessage(page, 'user', 'User bottom probe');
		await expect(userBox(page)).toContainText('User bottom probe');
		await expect(modoraBox(page).locator('.message')).toHaveText('Modora top probe');
		await settledBoxes(page);
		const reverseModora = await rectOf(modoraCard(page));
		const reverseUser = await rectOf(userCard(page));
		const reverseModoraLabel = await rectOf(modoraLabel(page));
		const reverseUserLabel = await rectOf(userLabel(page));
		const reverseGap = reverseUser.y - reverseModora.bottom;
		expect(reverseGap).toBeGreaterThanOrEqual(12);
		expect(reverseGap).toBeLessThanOrEqual(16);
		expect(reverseUserLabel.y).toBeGreaterThanOrEqual(reverseModora.bottom - 0.5);
		expect(reverseModoraLabel.bottom).toBeLessThanOrEqual(reverseModora.y + 0.5);
		expect(reverseModora.y).toBeLessThan(reverseUser.y);
	}

	// A different explicit avatar reference moves the anchors with it; the
	// geometry is avatar-relative, not a fixed viewport inset.
	await page.setViewportSize({ width: 1920, height: 1080 });
	await setAvatarReference(page, { bodyLeft: 700, bodyRight: 1220, faceLeft: 800, faceRight: 1120 });
	await clearMessages(page);
	await addMessage(page, 'user', 'Moved body probe');
	await addMessage(page, 'assistant', 'Moved reply probe');
	await settledBoxes(page);
	const movedModora = await rectOf(modoraBox(page));
	const movedUser = await rectOf(userBox(page));
	expect(movedModora.right).toBeGreaterThanOrEqual(700 - 24);
	expect(movedModora.right).toBeLessThanOrEqual(700 - 16);
	expect(movedUser.x).toBeGreaterThanOrEqual(1220 + 16);
	expect(movedUser.x).toBeLessThanOrEqual(1220 + 24);
});

test('Part5 L11 long messages, resize and the narrow fallback keep cards inside the window, off the face, and non-overlapping', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 600 });
	await openApp(page, FULL_AVATAR);
	const longText =
		'Long placement probe keeps the bubble readable above the floating composer while staying inside the viewport at every supported window size. '.repeat(
			4
		);

	const compactReference: AvatarReference = { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 };
	await setAvatarReference(page, compactReference);
	await addMessage(page, 'user', 'User ' + longText);
	await addMessage(page, 'assistant', 'Modora ' + longText);
	await expect(userBox(page)).toBeVisible();
	await expect(modoraBox(page)).toBeVisible();
	await settledBoxes(page);

	const check = async (
		width: number,
		height: number,
		reference: AvatarReference,
		{ faceFallback = false }: { faceFallback?: boolean } = {}
	) => {
		await settledBoxes(page);
		const modora = await rectOf(modoraCard(page));
		const user = await rectOf(userCard(page));
		const modoraContainer = await rectOf(modoraBox(page));
		const userContainer = await rectOf(userBox(page));
		const modoraLabelBox = await rectOf(modoraLabel(page));
		const userLabelBox = await rectOf(userLabel(page));
		const composer = await rectOf(page.locator('.chat-window.docked'));

		expectInsideViewport(modoraContainer, width, height);
		expectInsideViewport(userContainer, width, height);
		expectInsideViewport(modora, width, height);
		expectInsideViewport(user, width, height);
		expect(modoraLabelBox.y).toBeGreaterThanOrEqual(0);
		expect(userLabelBox.y).toBeGreaterThanOrEqual(0);
		expect(modora.bottom).toBeLessThanOrEqual(composer.y - 8);
		expect(user.bottom).toBeLessThanOrEqual(composer.y - 8);
		expect(Math.max(modora.bottom, user.bottom)).toBeLessThanOrEqual(height);

		const gap = modora.y < user.y ? user.y - modora.bottom : modora.y - user.bottom;
		expect(gap).toBeGreaterThanOrEqual(12);
		expect(gap).toBeLessThanOrEqual(16);

		// Cards never cover the face, and both roles keep the current typography.
		expect(modora.right).toBeLessThanOrEqual(reference.faceLeft - 8);
		expect(user.x).toBeGreaterThanOrEqual(reference.faceRight + 8);
		if (!faceFallback) {
			expect(modora.right).toBeLessThanOrEqual(reference.bodyLeft - 16);
			expect(user.x).toBeGreaterThanOrEqual(reference.bodyRight + 16);
		}
		expect(modora.width).toBeLessThanOrEqual(441);
		expect(user.width).toBeLessThanOrEqual(441);
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).padding)).toBe('12px');
	};

	await check(960, 600, compactReference);

	// Resize with messages already mounted.
	await page.setViewportSize({ width: 960, height: 1080 });
	const tallReference: AvatarReference = { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 };
	await setAvatarReference(page, tallReference);
	await check(960, 1080, tallReference);

	// Narrow/long fallback: the torso gap is physically infeasible, so the
	// cards relax to the face-safety boundary without leaving the window,
	// covering the face, or scaling the type.
	await page.setViewportSize({ width: 400, height: 800 });
	const narrowReference: AvatarReference = { bodyLeft: 60, bodyRight: 340, faceLeft: 112, faceRight: 288 };
	await setAvatarReference(page, narrowReference);
	await check(400, 800, narrowReference, { faceFallback: true });
	const modoraNarrow = await rectOf(modoraCard(page));
	const userNarrow = await rectOf(userCard(page));
	expect(modoraNarrow.right).toBeLessThanOrEqual(narrowReference.faceLeft - 16);
	expect(userNarrow.x).toBeGreaterThanOrEqual(narrowReference.faceRight + 16);
	expect(modoraNarrow.width).toBeGreaterThan(40);
	expect(userNarrow.width).toBeGreaterThan(40);
});

test('Part5 L11 extreme avatar reference keeps both card lanes readable inside the window', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 600 });
	await openApp(page, FULL_AVATAR);
	await setAvatarReference(page, { bodyLeft: -2000, bodyRight: 2960, faceLeft: -1000, faceRight: 1960 });
	await addMessage(page, 'user', 'Extreme user probe');
	await addMessage(page, 'assistant', 'Extreme reply probe');
	await expect(userBox(page)).toContainText('Extreme user probe');
	await expect(modoraBox(page).locator('.message')).toHaveText('Extreme reply probe');
	await settledBoxes(page);
	const modora = await rectOf(modoraBox(page));
	const user = await rectOf(userBox(page));
	expectInsideViewport(modora, 960, 600);
	expectInsideViewport(user, 960, 600);
	expect(modora.width).toBeGreaterThan(120);
	expect(user.width).toBeGreaterThan(120);
	expect(modora.right).toBeLessThanOrEqual(480);
	expect(user.x).toBeGreaterThanOrEqual(480);
	const gap = modora.y < user.y ? user.y - modora.bottom : modora.y - user.bottom;
	expect(gap).toBeGreaterThanOrEqual(12);
	expect(gap).toBeLessThanOrEqual(16);
	expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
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
		expectInsideViewport(dock, width, height);
		expect(Math.abs(dock.y + dock.height - (height - 18))).toBeLessThanOrEqual(1);
		await expect(page.locator('.overlay-container .bubble-tail, .overlay-container .bubble-tail-down')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Open chat', exact: true })).toBeVisible();
	}
});
