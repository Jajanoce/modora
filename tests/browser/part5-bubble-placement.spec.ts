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
	faceLeft?: number;
	faceRight?: number;
	faceTop?: number;
	faceBottom?: number;
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
	displayMode?: string;
};

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };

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

async function settledBoxes(page: Page) {
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

function expectInsideViewport(box: { x: number; y: number; width: number; height: number }, width: number, height: number) {
	expect(box.x).toBeGreaterThanOrEqual(-0.5);
	expect(box.y).toBeGreaterThanOrEqual(-0.5);
	expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
}

async function rectOf(locator: ReturnType<Page['locator']>): Promise<Box> {
	const box = (await locator.boundingBox())!;
	return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

function expectSymmetricBodyGaps(modora: Box, user: Box, reference: AvatarReference, label: string) {
	const leftGap = reference.bodyLeft - modora.right;
	const rightGap = user.x - reference.bodyRight;
	expect(leftGap, `${label} modora gap ${leftGap}px`).toBeGreaterThanOrEqual(16 - 0.5);
	expect(leftGap, `${label} modora gap ${leftGap}px`).toBeLessThanOrEqual(24 + 0.5);
	expect(rightGap, `${label} user gap ${rightGap}px`).toBeGreaterThanOrEqual(16 - 0.5);
	expect(rightGap, `${label} user gap ${rightGap}px`).toBeLessThanOrEqual(24 + 0.5);
	expect(Math.abs(leftGap - rightGap), `${label} symmetric gaps`).toBeLessThanOrEqual(2);
}

const VIEWPORT_FIXTURES = [
	{
		width: 1920,
		height: 1080,
		reference: { bodyLeft: 760, bodyRight: 1160, viewportWidth: 1920, viewportHeight: 1080 } satisfies AvatarReference
	},
	{
		width: 960,
		height: 1080,
		reference: { bodyLeft: 280, bodyRight: 680, viewportWidth: 960, viewportHeight: 1080 } satisfies AvatarReference
	},
	{
		width: 960,
		height: 600,
		reference: { bodyLeft: 372, bodyRight: 588, viewportWidth: 960, viewportHeight: 600 } satisfies AvatarReference
	}
] as const;

test('Part5 placement anchors both full-avatar cards symmetrically 16-24px outside the rest torso in the chest band across three viewports', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const stage = page.locator('.vrm-stage');

	for (const fixture of VIEWPORT_FIXTURES) {
		const { width, height, reference } = fixture;
		await page.setViewportSize({ width, height });
		await settledBoxes(page);
		const stageBefore = await rectOf(stage);
		await clearMessages(page);
		await setAvatarReference(page, reference);
		await addMessage(page, 'user', 'Placement probe');
		await addMessage(page, 'assistant', 'Same-size probe');
		await expect(userBox(page)).toContainText('Placement probe');
		await expect(modoraBox(page).locator('.message')).toHaveText('Same-size probe');
		await settledBoxes(page);

		const label = `${width}x${height}`;
		const stack = page.locator('.full-avatar-stack');
		expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
		expect(await stack.getAttribute('data-user-anchor')).toBe('body');
		const modora = await rectOf(modoraCard(page));
		const user = await rectOf(userCard(page));
		const modoraLabelBox = await rectOf(modoraLabel(page));
		const userLabelBox = await rectOf(userLabel(page));
		const composer = await rectOf(page.locator('.chat-window.docked'));

		expectSymmetricBodyGaps(modora, user, reference, label);
		expect(modora.right).toBeLessThan(width / 2);
		expect(user.x).toBeGreaterThan(width / 2);

		const visualTop = Math.min(modora.y, user.y, modoraLabelBox.y, userLabelBox.y);
		const visualBottom = Math.max(modora.bottom, user.bottom);
		expect(visualTop, `${label} chest top`).toBeGreaterThanOrEqual(height * 0.3 - 1);
		expect(visualBottom, `${label} chest bottom`).toBeLessThanOrEqual(height * 0.55 + 1);
		expect(visualBottom, `${label} composer clearance`).toBeLessThanOrEqual(composer.y - 8);
		expectInsideViewport(modora, width, height);
		expectInsideViewport(user, width, height);

		const modoraFirst = modora.y < user.y;
		const upper = modoraFirst ? modora : user;
		const lower = modoraFirst ? user : modora;
		const lowerLabel = modoraFirst ? userLabelBox : modoraLabelBox;
		const gap = lower.y - upper.bottom;
		const labelSpace = lowerLabel.height + 1;
		expect(gap, `${label} card gap`).toBeGreaterThanOrEqual(16 + labelSpace - 0.5);
		expect(gap, `${label} card gap`).toBeLessThanOrEqual(20 + labelSpace + 1.5);
		const air = lowerLabel.y - upper.bottom;
		expect(air, `${label} label air`).toBeGreaterThanOrEqual(16 - 0.5);
		expect(air, `${label} label air`).toBeLessThanOrEqual(20 + 0.5);
		expect(userLabelBox.bottom).toBeLessThanOrEqual(user.y + 0.5);
		expect(modoraLabelBox.bottom).toBeLessThanOrEqual(modora.y + 0.5);
		expect(modoraLabelBox.y).toBeGreaterThanOrEqual(user.bottom - 0.5);
		expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
		expect(await rectOf(stage)).toEqual(stageBefore);

		// Reverse stack order (Modora above, user below) keeps the same gaps.
		await clearMessages(page);
		await addMessage(page, 'assistant', 'Modora top probe');
		await addMessage(page, 'user', 'User bottom probe');
		await expect(userBox(page)).toContainText('User bottom probe');
		await expect(modoraBox(page).locator('.message')).toHaveText('Modora top probe');
		await settledBoxes(page);
		const reverseModora = await rectOf(modoraCard(page));
		const reverseUser = await rectOf(userCard(page));
		expectSymmetricBodyGaps(reverseModora, reverseUser, reference, `${label} reverse`);
		const reverseModoraLabel = await rectOf(modoraLabel(page));
		const reverseUserLabel = await rectOf(userLabel(page));
		const reverseGap = reverseUser.y - reverseModora.bottom;
		const reverseLabelSpace = reverseUserLabel.height + 1;
		expect(reverseGap).toBeGreaterThanOrEqual(16 + reverseLabelSpace - 0.5);
		expect(reverseGap).toBeLessThanOrEqual(20 + reverseLabelSpace + 1.5);
		expect(reverseUserLabel.y - reverseModora.bottom).toBeGreaterThanOrEqual(16 - 0.5);
		expect(reverseUserLabel.y - reverseModora.bottom).toBeLessThanOrEqual(20 + 0.5);
		expect(reverseModoraLabel.y).toBeGreaterThanOrEqual(0);
		expect(reverseModora.y).toBeLessThan(reverseUser.y);
	}

	// A different rest torso reference moves the anchors with it.
	await page.setViewportSize({ width: 1920, height: 1080 });
	await setAvatarReference(page, { bodyLeft: 700, bodyRight: 1220, viewportWidth: 1920, viewportHeight: 1080 });
	await clearMessages(page);
	await addMessage(page, 'user', 'Moved body probe');
	await addMessage(page, 'assistant', 'Moved reply probe');
	await settledBoxes(page);
	const movedModora = await rectOf(modoraCard(page));
	const movedUser = await rectOf(userCard(page));
	expectSymmetricBodyGaps(movedModora, movedUser, { bodyLeft: 700, bodyRight: 1220 }, 'moved');
});

test('Part5 long messages, resize and narrow fallback keep readable cards inside the window without scaling or moving the avatar', async ({
	page
}) => {
	test.setTimeout(150_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 600 });
	await openApp(page, FULL_AVATAR);
	const stage = page.locator('.vrm-stage');
	const stageBefore = await rectOf(stage);
	const longText =
		'Long placement probe keeps the bubble readable above the floating composer while staying inside the viewport at every supported window size. '.repeat(
			4
		);
	const compactReference: AvatarReference = { bodyLeft: 372, bodyRight: 588, viewportWidth: 960, viewportHeight: 600 };
	await setAvatarReference(page, compactReference);
	await addMessage(page, 'user', 'User ' + longText);
	await addMessage(page, 'assistant', 'Modora ' + longText);
	await expect(userBox(page)).toBeVisible();
	await expect(modoraBox(page)).toBeVisible();
	await settledBoxes(page);

	const check = async (width: number, height: number, reference: AvatarReference, narrow = false) => {
		await settledBoxes(page);
		const stack = page.locator('.full-avatar-stack');
		const modora = await rectOf(modoraCard(page));
		const user = await rectOf(userCard(page));
		const modoraContainer = await rectOf(modoraBox(page));
		const userContainer = await rectOf(userBox(page));
		const modoraLabelBox = await rectOf(modoraLabel(page));
		const userLabelBox = await rectOf(userLabel(page));
		const composer = await rectOf(page.locator('.chat-window.docked'));
		const sideMargin = width <= 760 ? 16 : 24;

		expectInsideViewport(modoraContainer, width, height);
		expectInsideViewport(userContainer, width, height);
		expectInsideViewport(modora, width, height);
		expectInsideViewport(user, width, height);
		expect(modoraLabelBox.y).toBeGreaterThanOrEqual(0);
		expect(userLabelBox.y).toBeGreaterThanOrEqual(0);
		expect(modora.bottom).toBeLessThanOrEqual(composer.y - 8);
		expect(user.bottom).toBeLessThanOrEqual(composer.y - 8);
		expect(Math.max(modora.bottom, user.bottom)).toBeLessThanOrEqual(height);

		const modoraFirst = modora.y < user.y;
		const upper = modoraFirst ? modora : user;
		const lower = modoraFirst ? user : modora;
		const lowerLabel = modoraFirst ? userLabelBox : modoraLabelBox;
		const gap = lower.y - upper.bottom;
		const labelSpace = lowerLabel.height + 1;
		expect(gap).toBeGreaterThanOrEqual(16 + labelSpace - 0.5);
		expect(gap).toBeLessThanOrEqual(20 + labelSpace + 1.5);
		const air = lowerLabel.y - upper.bottom;
		expect(air).toBeGreaterThanOrEqual(16 - 0.5);
		expect(air).toBeLessThanOrEqual(20 + 0.5);

		const modoraAnchor = await stack.getAttribute('data-modora-anchor');
		const userAnchor = await stack.getAttribute('data-user-anchor');
		if (modoraAnchor === 'body') {
			const bodyGap = reference.bodyLeft - modora.right;
			expect(bodyGap).toBeGreaterThanOrEqual(16 - 0.5);
			expect(bodyGap).toBeLessThanOrEqual(24 + 0.5);
		} else {
			expect(modoraAnchor).toBe('gutter');
			expect(modora.x).toBeCloseTo(sideMargin, 0);
			expect(modora.width).toBeGreaterThanOrEqual(199);
			expect(modora.width).toBeLessThanOrEqual(201.5);
		}
		if (userAnchor === 'body') {
			const bodyGap = user.x - reference.bodyRight;
			expect(bodyGap).toBeGreaterThanOrEqual(16 - 0.5);
			expect(bodyGap).toBeLessThanOrEqual(24 + 0.5);
		} else {
			expect(userAnchor).toBe('gutter');
			expect(user.right).toBeCloseTo(width - sideMargin, 0);
			expect(user.width).toBeGreaterThanOrEqual(199);
			expect(user.width).toBeLessThanOrEqual(201.5);
		}
		if (narrow) {
			expect(modora.x).toBeCloseTo(16, 0);
			expect(user.right).toBeCloseTo(width - 16, 0);
		}
		expect(modora.width).toBeLessThanOrEqual(441);
		expect(user.width).toBeLessThanOrEqual(441);
		expect(modora.width).toBeGreaterThanOrEqual(199);
		expect(user.width).toBeGreaterThanOrEqual(199);
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).padding)).toBe('12px');
	};

	await check(960, 600, compactReference);

	await page.setViewportSize({ width: 960, height: 1080 });
	const tallReference: AvatarReference = { bodyLeft: 280, bodyRight: 680, viewportWidth: 960, viewportHeight: 1080 };
	await setAvatarReference(page, tallReference);
	await check(960, 1080, tallReference);

	await page.setViewportSize({ width: 400, height: 800 });
	const narrowReference: AvatarReference = { bodyLeft: 60, bodyRight: 340, viewportWidth: 400, viewportHeight: 800 };
	await setAvatarReference(page, narrowReference);
	await check(400, 800, narrowReference, true);
	const modoraNarrow = await rectOf(modoraCard(page));
	const userNarrow = await rectOf(userCard(page));
	expect(modoraNarrow.x).toBeCloseTo(16, 0);
	expect(modoraNarrow.width).toBeGreaterThanOrEqual(199);
	expect(modoraNarrow.width).toBeLessThanOrEqual(201.5);
	expect(modoraNarrow.right).toBeGreaterThan(narrowReference.bodyLeft);
	expect(userNarrow.x).toBeLessThan(narrowReference.bodyRight);
	expect(userNarrow.x + userNarrow.width).toBeCloseTo(384, 0);
	expect(userNarrow.width).toBeGreaterThanOrEqual(199);
	expect(userNarrow.width).toBeLessThanOrEqual(201.5);

	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await page.locator('.main-content').evaluate((el) => el.style.getPropertyValue('--full-avatar-stage-scale'))).toBe('');
	expect(await page.locator('.main-content').getAttribute('data-avatar-fallback')).toBeNull();
	await page.setViewportSize({ width: 960, height: 600 });
	await settledBoxes(page);
	expect(await rectOf(stage)).toEqual(stageBefore);
});

test('Part5 rejects stale reference coordinates after resize until fresh viewport geometry arrives and keeps no-avatar lanes readable', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');
	await setAvatarReference(page, {
		bodyLeft: 760,
		bodyRight: 1160,
		viewportWidth: 1920,
		viewportHeight: 1080
	});
	await addMessage(page, 'user', 'Stale viewport probe');
	await addMessage(page, 'assistant', 'Stale viewport reply');
	await settledBoxes(page);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(modora.right).toBeCloseTo(760 - 20, 0);
	expect(user.x).toBeCloseTo(1160 + 20, 0);

	await page.setViewportSize({ width: 960, height: 1080 });
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
	expect(modora.x).toBeCloseTo(24, 0);

	await setAvatarReference(page, {
		bodyLeft: 340,
		bodyRight: 620,
		viewportWidth: 960,
		viewportHeight: 1080
	});
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('body');
	expect(modora.right).toBeCloseTo(340 - 20, 0);
	expect(user.x).toBeCloseTo(620 + 20, 0);
	expectSymmetricBodyGaps(modora, user, { bodyLeft: 340, bodyRight: 620 }, 'fresh viewport');

	// No-avatar 400x800 fallback lanes stay readable, with gutter-pinned cards
	// allowed to overlap the absent avatar area.
	await page.setViewportSize({ width: 400, height: 800 });
	await clearMessages(page);
	await addMessage(page, 'user', 'Readable no avatar lane probe');
	await addMessage(page, 'assistant', 'Readable reply');
	await expect(userBox(page)).toContainText('Readable no avatar lane probe');
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
	expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');
	const noAvatarModora = await rectOf(modoraCard(page));
	const noAvatarUser = await rectOf(userCard(page));
	expect(noAvatarModora.x).toBeCloseTo(16, 0);
	expect(noAvatarUser.right).toBeCloseTo(384, 0);
	expect(noAvatarModora.width).toBeGreaterThan(100);
	expect(noAvatarUser.width).toBeGreaterThan(100);
	expectInsideViewport(noAvatarModora, 400, 800);
	expectInsideViewport(noAvatarUser, 400, 800);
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
