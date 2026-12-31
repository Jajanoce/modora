import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

type PoseRect = { kind: 'body' | 'face'; left: number; right: number; top: number; bottom: number };
type AvatarReference = {
	bodyLeft: number;
	bodyRight: number;
	faceLeft: number;
	faceRight: number;
	faceTop?: number;
	faceBottom?: number;
	poses?: PoseRect[];
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
};

type Box = { x: number; y: number; width: number; height: number };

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

function expectBodyGap(gap: number, label: string) {
	expect(gap, `${label} gap ${gap}px`).toBeGreaterThanOrEqual(16 - 0.5);
	expect(gap, `${label} gap ${gap}px`).toBeLessThanOrEqual(24 + 0.5);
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

function expectFaceClear(
	boxes: Rect[],
	face: { left: number; right: number; top: number; bottom: number },
	label: string
) {
	for (const box of boxes) {
		const overlaps =
			box.x < face.right && box.right > face.left && box.y < face.bottom && box.bottom > face.top;
		expect(overlaps, `${label} overlaps face`).toBe(false);
	}
}

function expectFaceClearReference(
	boxes: Rect[],
	reference: AvatarReference,
	label: string
) {
	if (reference.faceTop === undefined || reference.faceBottom === undefined) return;
	expectFaceClear(
		boxes,
		{
			left: reference.faceLeft,
			right: reference.faceRight,
			top: reference.faceTop,
			bottom: reference.faceBottom
		},
		label
	);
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
		{ narrow = false }: { narrow?: boolean } = {}
	) => {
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

		const gap = modora.y < user.y ? user.y - modora.bottom : modora.y - user.bottom;
		expect(gap).toBeGreaterThanOrEqual(12);
		expect(gap).toBeLessThanOrEqual(16);

		// Normal body lanes keep the L14 16-24px clearance; insufficient lanes
		// pin readable cards to the gutter and may overlap the body/arms, never
		// the actual face.
		expectFaceClearReference([modora, modoraLabelBox, user, userLabelBox], reference, `${width}x${height}`);
		if (reference.faceTop === undefined) {
			expect(modora.right).toBeLessThanOrEqual(reference.faceLeft - 16 + 0.5);
			expect(user.x).toBeGreaterThanOrEqual(reference.faceRight + 16 - 0.5);
		}
		if ((await stack.getAttribute('data-modora-anchor')) === 'body') {
			expectBodyGap(reference.bodyLeft - modora.right, 'modora');
		} else {
			expect(modora.x).toBeCloseTo(sideMargin, 0);
			expect(modora.width).toBeGreaterThanOrEqual(199);
			expect(modora.width).toBeLessThanOrEqual(201.5);
		}
		if ((await stack.getAttribute('data-user-anchor')) === 'body') {
			expectBodyGap(user.x - reference.bodyRight, 'user');
		} else {
			expect(user.right).toBeCloseTo(width - sideMargin, 0);
			expect(user.width).toBeGreaterThanOrEqual(199);
			expect(user.width).toBeLessThanOrEqual(201.5);
		}
		expect(modora.width).toBeLessThanOrEqual(441);
		expect(user.width).toBeLessThanOrEqual(441);
		expect(modora.width).toBeGreaterThanOrEqual(199);
		expect(user.width).toBeGreaterThanOrEqual(199);
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
		expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).padding)).toBe('12px');
		if (narrow) {
			expect(modora.x).toBeCloseTo(16, 0);
			expect(user.right).toBeCloseTo(width - 16, 0);
		}
	};

	await check(960, 600, compactReference);

	// Resize with messages already mounted.
	await page.setViewportSize({ width: 960, height: 1080 });
	const tallReference: AvatarReference = { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 };
	await setAvatarReference(page, tallReference);
	await check(960, 1080, tallReference);

	// Narrow/long fallback: the torso gap is physically infeasible, so the
	// cards pin to the minimum gutter with readable width and may overlap the
	// body, while the face band stays clear and the type/avatar never scales.
	await page.setViewportSize({ width: 400, height: 800 });
	const narrowReference: AvatarReference = {
		bodyLeft: 60,
		bodyRight: 340,
		faceLeft: 112,
		faceRight: 288,
		faceTop: 80,
		faceBottom: 200
	};
	await setAvatarReference(page, narrowReference);
	await check(400, 800, narrowReference, { narrow: true });
	const modoraNarrow = await rectOf(modoraCard(page));
	const userNarrow = await rectOf(userCard(page));
	// Body overlap is allowed in the fallback; face overlap is not.
	expect(modoraNarrow.x).toBeCloseTo(16, 0);
	expect(modoraNarrow.width).toBeGreaterThanOrEqual(199);
	expect(modoraNarrow.width).toBeLessThanOrEqual(201.5);
	expect(modoraNarrow.right).toBeGreaterThan(narrowReference.bodyLeft);
	expect(userNarrow.x).toBeLessThan(narrowReference.bodyRight);
	expect(userNarrow.x + userNarrow.width).toBeCloseTo(384, 0);
	expect(userNarrow.width).toBeGreaterThanOrEqual(199);
	expect(userNarrow.width).toBeLessThanOrEqual(201.5);
});

test('Part5 L14 Full-width body geometry pins readable cards without hiding or scaling the avatar, while bounded asymmetric geometry stays readable', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 600 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');
	const stage = page.locator('.vrm-stage');
	const stageBefore = await rectOf(stage);
	// Full-width torso with a real face span: readable gutter cards may overlap
	// hair/arm/clothing but stay clear of the face and avatar framing.
	const bodyWideReference: AvatarReference = {
		bodyLeft: -2000,
		bodyRight: 2960,
		faceLeft: 360,
		faceRight: 600,
		faceTop: 80,
		faceBottom: 200
	};
	await setAvatarReference(page, bodyWideReference);
	await addMessage(page, 'user', 'Extreme user probe that needs a readable card.');
	await addMessage(page, 'assistant', 'Extreme reply probe that needs a readable card.');
	await expect(userBox(page)).toContainText('Extreme user probe');
	await expect(modoraBox(page).locator('.message')).toHaveText('Extreme reply probe that needs a readable card.');
	await settledBoxes(page);
	expect(await stack.getAttribute('data-impossible')).toBe('false');
	expect(await stack.getAttribute('data-fallback')).toBeNull();
	expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
	expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');
	const bodyWideModora = await rectOf(modoraCard(page));
	const bodyWideUser = await rectOf(userCard(page));
	expect(bodyWideModora.width).toBeCloseTo(200, 0);
	expect(bodyWideUser.width).toBeCloseTo(200, 0);
	const bodyWideModoraLabel = await rectOf(modoraLabel(page));
	const bodyWideUserLabel = await rectOf(userLabel(page));
	expectFaceClearReference(
		[bodyWideModora, bodyWideModoraLabel, bodyWideUser, bodyWideUserLabel],
		bodyWideReference,
		'body-wide'
	);
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await page.locator('.main-content').evaluate((el) => el.style.getPropertyValue('--full-avatar-stage-scale'))).toBe('');
	expect(await page.locator('.main-content').getAttribute('data-avatar-fallback')).toBeNull();
	const stageAfter = await rectOf(stage);
	expect(stageAfter).toEqual(stageBefore);

	// A bounded asymmetric pose still yields two readable, body-relative cards
	// inside the window, with the avatar framing untouched.
	const boundedReference: AvatarReference = { bodyLeft: 260, bodyRight: 700, faceLeft: 320, faceRight: 640 };
	await setAvatarReference(page, boundedReference);
	await settledBoxes(page);
	const modora = await rectOf(modoraCard(page));
	const user = await rectOf(userCard(page));
	const modoraLabelBox = await rectOf(modoraLabel(page));
	const userLabelBox = await rectOf(userLabel(page));
	expect(await stack.getAttribute('data-impossible')).toBe('false');
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('body');
	expect(modora.width).toBeGreaterThan(80);
	expect(user.width).toBeGreaterThan(80);
	expectBodyGap(260 - modora.right, 'bounded modora');
	expectBodyGap(user.x - 700, 'bounded user');
	expectInsideViewport(modora, 960, 600);
	expectInsideViewport(user, 960, 600);
	const visualTop = Math.min(modora.y, user.y);
	const visualBottom = Math.max(modora.bottom, user.bottom);
	expect(visualTop).toBeGreaterThanOrEqual(600 * 0.3 - 1);
	expect(visualBottom).toBeLessThanOrEqual(600 * 0.55 + 1);
	const labelTop = Math.min(modoraLabelBox.y, userLabelBox.y);
	expect(labelTop).toBeGreaterThanOrEqual(0);
	const gap = modora.y < user.y ? user.y - modora.bottom : modora.y - user.bottom;
	expect(gap).toBeGreaterThanOrEqual(12);
	expect(gap).toBeLessThanOrEqual(16);
	expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
});

test('L18 keeps readable cards pinned to the gutter, clear of the face at chest height and never scales the avatar across roles, orders, themes and three viewports', async ({ page }) => {
	test.setTimeout(240_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const fixtures: {
		width: number;
		height: number;
		reference: AvatarReference;
		modoraAnchor: 'body' | 'gutter';
		userAnchor: 'body' | 'gutter';
	}[] = [
		{
			width: 1920,
			height: 1080,
			reference: { bodyLeft: 40, bodyRight: 1880, faceLeft: 840, faceRight: 1080, faceTop: 180, faceBottom: 500 },
			modoraAnchor: 'gutter',
			userAnchor: 'gutter'
		},
		{
			width: 960,
			height: 1080,
			reference: { bodyLeft: 280, bodyRight: 891, faceLeft: 360, faceRight: 600, faceTop: 120, faceBottom: 450 },
			modoraAnchor: 'body',
			userAnchor: 'gutter'
		},
		{
			width: 960,
			height: 600,
			reference: { bodyLeft: 20, bodyRight: 940, faceLeft: 414, faceRight: 546, faceTop: 80, faceBottom: 300 },
			modoraAnchor: 'gutter',
			userAnchor: 'gutter'
		}
	];
	const longUser = 'Another sample message needs a readable lane now.';
	const longModora = 'Sample reply needs a readable lane word too.';
	const shortUser = 'Sample message.';
	const shortModora = 'Sample reply.';
	const themes = [
		{ name: 'day', scheme: 'light', background: 'rgb(255, 255, 255)' },
		{ name: 'night', scheme: 'dark', background: 'rgb(42, 42, 39)' }
	] as const;

	for (const theme of themes) {
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		for (const fixture of fixtures) {
			const { width, height, reference, modoraAnchor, userAnchor } = fixture;
			await page.setViewportSize({ width, height });
			await settledBoxes(page);
			const stage = page.locator('.vrm-stage');
			const stageBefore = await rectOf(stage);
			const sideMargin = width <= 760 ? 16 : 24;
			for (const order of ['user-latest', 'modora-latest'] as const) {
				await clearMessages(page);
				await setAvatarReference(page, reference);
				if (order === 'user-latest') {
					await addMessage(page, 'user', longUser);
					await addMessage(page, 'assistant', longModora);
				} else {
					await addMessage(page, 'assistant', longModora);
					await addMessage(page, 'user', longUser);
				}
				await expect(userBox(page)).toContainText(longUser);
				await expect(modoraBox(page).locator('.message')).toHaveText(longModora);
				await settledBoxes(page);

				const stack = page.locator('.full-avatar-stack');
				expect(await stack.getAttribute('data-modora-anchor')).toBe(modoraAnchor);
				expect(await stack.getAttribute('data-user-anchor')).toBe(userAnchor);
				expect(await stack.getAttribute('data-impossible')).toBe('false');
				const modora = await rectOf(modoraCard(page));
				const user = await rectOf(userCard(page));
				const modoraLabelBox = await rectOf(modoraLabel(page));
				const userLabelBox = await rectOf(userLabel(page));
				const composer = await rectOf(page.locator('.chat-window.docked'));
				const label = `${theme.name} ${width}x${height} ${order}`;

				for (const [role, card] of [['modora', modora], ['user', user]] as const) {
					expect(card.width, `${label} ${role} readable width`).toBeGreaterThanOrEqual(198.5);
					expect(card.width, `${label} ${role} capped width`).toBeLessThanOrEqual(441);
					expectInsideViewport(card, width, height);
				}
				if (modoraAnchor === 'gutter') {
					expect(modora.width).toBeLessThanOrEqual(201.5);
					expect(modora.x).toBeCloseTo(sideMargin, 0);
				} else {
					expect(modora.right).toBeCloseTo(reference.bodyLeft - 20, 0);
					const bodyGap = reference.bodyLeft - modora.right;
					expect(bodyGap).toBeGreaterThanOrEqual(16 - 0.5);
					expect(bodyGap).toBeLessThanOrEqual(24 + 0.5);
				}
				if (userAnchor === 'gutter') {
					expect(user.width).toBeLessThanOrEqual(201.5);
					expect(user.right).toBeCloseTo(width - sideMargin, 0);
				} else {
					expect(user.x).toBeCloseTo(reference.bodyRight + 20, 0);
					const bodyGap = user.x - reference.bodyRight;
					expect(bodyGap).toBeGreaterThanOrEqual(16 - 0.5);
					expect(bodyGap).toBeLessThanOrEqual(24 + 0.5);
				}
				expectFaceClearReference(
					[modora, modoraLabelBox, user, userLabelBox],
					reference,
					`${label} long`
				);

				const cardTop = Math.min(modora.y, user.y);
				const visualBottom = Math.max(modora.bottom, user.bottom);
				expect(cardTop, `${label} chest top`).toBeGreaterThanOrEqual(height * 0.3 - 1);
				expect(visualBottom, `${label} chest bottom`).toBeLessThanOrEqual(
					height * 0.55 + height * 0.08 + 1
				);
				expect(visualBottom, `${label} composer clearance`).toBeLessThanOrEqual(composer.y - 8);
				const gap = modora.y < user.y ? user.y - modora.bottom : modora.y - user.bottom;
				expect(gap, `${label} card gap`).toBeGreaterThanOrEqual(12);
				expect(gap, `${label} card gap`).toBeLessThanOrEqual(16);

				expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
					theme.name === 'day' ? 'rgb(255, 255, 255)' : 'rgb(42, 42, 39)'
				);
				expect(await userCard(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 90, 31)');
				expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
				expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
				expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).padding)).toBe('12px');

				// The avatar never shrinks, moves or receives a message-driven fallback
				// transform; framing/animation remain independent of card layout.
				expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
				expect(
					await page.locator('.main-content').evaluate((el) => el.style.getPropertyValue('--full-avatar-stage-scale'))
				).toBe('');
				expect(await page.locator('.main-content').getAttribute('data-avatar-fallback')).toBeNull();
				expect(await rectOf(stage)).toEqual(stageBefore);

				// Short single-line messages keep their smaller natural width instead
				// of being forced to 200px or split letter-by-letter.
				await clearMessages(page);
				if (order === 'user-latest') {
					await addMessage(page, 'user', shortUser);
					await addMessage(page, 'assistant', shortModora);
				} else {
					await addMessage(page, 'assistant', shortModora);
					await addMessage(page, 'user', shortUser);
				}
				await expect(userBox(page)).toContainText(shortUser);
				await expect(modoraBox(page).locator('.message')).toHaveText(shortModora);
				await settledBoxes(page);
				const shortModoraCard = await rectOf(modoraCard(page));
				const shortUserCard = await rectOf(userCard(page));
				const shortModoraLabelBox = await rectOf(modoraLabel(page));
				const shortUserLabelBox = await rectOf(userLabel(page));
				expect(shortModoraCard.width).toBeLessThan(200);
				expect(shortUserCard.width).toBeLessThan(200);
				for (const [role, card] of [['modora', shortModoraCard], ['user', shortUserCard]] as const) {
					expect(card.width, `${label} short ${role} readable`).toBeGreaterThan(40);
					expect(card.height, `${label} short ${role} single line`).toBeLessThanOrEqual(50);
				}
				if (modoraAnchor === 'gutter') {
					expect(shortModoraCard.x).toBeCloseTo(sideMargin, 0);
				} else {
					expect(shortModoraCard.right).toBeCloseTo(reference.bodyLeft - 20, 0);
				}
				if (userAnchor === 'gutter') {
					expect(shortUserCard.right).toBeCloseTo(width - sideMargin, 0);
				} else {
					expect(shortUserCard.x).toBeCloseTo(reference.bodyRight + 20, 0);
				}
				expectFaceClearReference(
					[shortModoraCard, shortModoraLabelBox, shortUserCard, shortUserLabelBox],
					reference,
					`${label} short`
				);
				expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
				expect(await rectOf(stage)).toEqual(stageBefore);
			}
		}
	}
});

test('L20 face-safe band search clears centered and leaning faces with labels beyond the local cap without scaling the avatar', async ({ page }) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 960, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const longUser = 'Another sample message needs a readable lane now.';
	const longModora = 'Sample reply needs a readable lane word too.';
	const centered: AvatarReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 385,
		faceRight: 615,
		faceTop: 180,
		faceBottom: 560
	};
	// Measured live AvatarSample_B at 960x1080 Night idle_2: face bbox
	// x436..730, y232..608, wider than the fixed edge card at the local bands.
	const leaningRight: AvatarReference = {
		bodyLeft: 436,
		bodyRight: 902,
		faceLeft: 436,
		faceRight: 730,
		faceTop: 232,
		faceBottom: 608
	};
	const leaningLeft: AvatarReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 120,
		faceRight: 430,
		faceTop: 120,
		faceBottom: 608
	};
	for (const theme of ['day', 'night'] as const) {
		await page.emulateMedia({ colorScheme: theme === 'night' ? 'dark' : 'light', reducedMotion: 'reduce' });
		for (const order of ['user-latest', 'modora-latest'] as const) {
			const stage = page.locator('.vrm-stage');
			const stageBefore = await rectOf(stage);
			for (const [name, reference, expectRelocation] of [
				['centered', centered, false],
				['leaning-right', leaningRight, true],
				['leaning-left', leaningLeft, true]
			] as const) {
				await clearMessages(page);
				await setAvatarReference(page, reference);
				if (order === 'user-latest') {
					await addMessage(page, 'user', longUser);
					await addMessage(page, 'assistant', longModora);
				} else {
					await addMessage(page, 'assistant', longModora);
					await addMessage(page, 'user', longUser);
				}
				await expect(userBox(page)).toContainText(longUser);
				await expect(modoraBox(page).locator('.message')).toHaveText(longModora);
				await settledBoxes(page);

				const stack = page.locator('.full-avatar-stack');
				expect(await stack.getAttribute('data-impossible'), `${theme} ${name} ${order} impossible`).toBe('false');
				expect(await stack.getAttribute('data-face-relocated'), `${theme} ${name} ${order} relocated`).toBe(
					expectRelocation ? 'true' : 'false'
				);
				expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
				expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');
				const modora = await rectOf(modoraCard(page));
				const user = await rectOf(userCard(page));
				const modoraLabelBox = await rectOf(modoraLabel(page));
				const userLabelBox = await rectOf(userLabel(page));
				const composer = await rectOf(page.locator('.chat-window.docked'));
				const visualTop = Math.min(modora.y, user.y, modoraLabelBox.y, userLabelBox.y);
				const visualBottom = Math.max(modora.bottom, user.bottom);
				expectFaceClearReference(
					[modora, modoraLabelBox, user, userLabelBox],
					reference,
					`${theme} ${name} ${order}`
				);
				expect(modora.width).toBeGreaterThanOrEqual(198.5);
				expect(user.width).toBeGreaterThanOrEqual(198.5);
				expect(modora.x).toBeCloseTo(24, 0);
				expect(user.right).toBeCloseTo(960 - 24, 0);
				expect(visualBottom).toBeLessThanOrEqual(composer.y - 8);
				expect(visualBottom).toBeLessThanOrEqual(1080);
				expect(visualTop).toBeGreaterThanOrEqual(0);
				if (expectRelocation) {
					expect(visualBottom).toBeGreaterThan(1080 * 0.55 + 1080 * 0.08);
				} else {
					expect(visualBottom).toBeLessThanOrEqual(1080 * 0.55 + 1);
				}
				expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
				expect(await rectOf(stage)).toEqual(stageBefore);
				expect(await page.locator('.main-content').evaluate((el) => el.style.getPropertyValue('--full-avatar-stage-scale'))).toBe('');
			}
		}
	}
});

test('L20 ordinary-motion FLIP relocates away from a leaning face without any face-overlap frame', async ({ page }) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 960, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const longUser = 'Another sample message needs a readable lane now.';
	const longModora = 'Sample reply needs a readable lane word too.';
	const initial: AvatarReference = {
		bodyLeft: 436,
		bodyRight: 902,
		faceLeft: 436,
		faceRight: 760,
		faceTop: 80,
		faceBottom: 300
	};
	const leaning: AvatarReference = {
		bodyLeft: 436,
		bodyRight: 902,
		faceLeft: 436,
		faceRight: 730,
		faceTop: 232,
		faceBottom: 608
	};
	await setAvatarReference(page, initial);
	await addMessage(page, 'user', longUser);
	await expect(userBox(page)).toContainText(longUser);
	await settledBoxes(page);

	const result = await page.evaluate(
		async ({ longModora, leaning }) => {
			const chatPath = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ chatPath);
			const rect = (selector: string) => {
				const element = document.querySelector(selector);
				if (!element) return null;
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
			const sample = () => ({
				modoraCard: rect('.full-avatar-entry--modora .speech-bubble'),
				userCard: rect('.full-avatar-entry--user .bubble'),
				modoraLabel: rect('.full-avatar-entry--modora .speech-bubble-container > span:first-child'),
				userLabel: rect('.full-avatar-entry--user .full-avatar-user-message > span:first-child'),
				entries: document.querySelectorAll('.full-avatar-entry').length,
				impossible: document.querySelector('.full-avatar-stack')?.getAttribute('data-impossible') ?? null,
				stageTransform: getComputedStyle(document.querySelector('.vrm-stage')!).transform
			});
			chatStore.addMessage('assistant', longModora);
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			const animationsBefore = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].flatMap(
				(entry) => entry.getAnimations()
			);
			const before = sample();
			window.dispatchEvent(new CustomEvent('modora:avatar-stage-reference', { detail: leaning }));
			const immediate = sample();
			const frames = [];
			for (let frame = 0; frame < 18; frame += 1) {
				await new Promise<void>((done) => requestAnimationFrame(() => done()));
				frames.push(sample());
			}
			return {
				animationsBefore: animationsBefore.length,
				before,
				immediate,
				frames
			};
		},
		{ longModora, leaning }
	);
	expect(result.animationsBefore).toBeGreaterThan(0);
	const face = { left: leaning.faceLeft, right: leaning.faceRight, top: leaning.faceTop!, bottom: leaning.faceBottom! };
	const assertClear = (
		sample: {
			modoraCard: { x: number; y: number; right: number; bottom: number } | null;
			userCard: { x: number; y: number; right: number; bottom: number } | null;
			modoraLabel: { x: number; y: number; right: number; bottom: number } | null;
			userLabel: { x: number; y: number; right: number; bottom: number } | null;
			entries: number;
			impossible: string | null;
			stageTransform: string;
		},
		label: string
	) => {
		expect(sample.entries, `${label} entries`).toBeLessThanOrEqual(2);
		expect(sample.impossible, `${label} impossible`).toBe('false');
		expect(sample.stageTransform, `${label} stage`).toBe('none');
		expect(sample.modoraCard, `${label} modora`).not.toBeNull();
		expect(sample.userCard, `${label} user`).not.toBeNull();
		for (const [role, card, cardLabel] of [
			['modora', sample.modoraCard!, sample.modoraLabel!],
			['user', sample.userCard!, sample.userLabel!]
		] as const) {
			const box = {
				x: Math.min(card.x, cardLabel.x),
				y: Math.min(card.y, cardLabel.y),
				right: Math.max(card.right, cardLabel.right),
				bottom: Math.max(card.bottom, cardLabel.bottom)
			};
			const overlaps = box.x < face.right && box.right > face.left && box.y < face.bottom && box.bottom > face.top;
			expect(overlaps, `${label} ${role} overlaps leaning face`).toBe(false);
		}
	};
	for (const [key, sample] of [
		['immediate', result.immediate],
		...result.frames.map((sample, index) => [`frame-${index}`, sample] as const)
	] as const) {
		assertClear(sample, key);
	}
	expect(result.before.modoraCard).not.toBeNull();
	expect(result.before.userCard).not.toBeNull();
	expect(result.before.entries).toBe(2);
	const finalFrame = result.frames.at(-1)!;
	const visualBottom = Math.max(finalFrame.modoraCard!.bottom, finalFrame.userCard!.bottom);
	expect(visualBottom).toBeGreaterThan(1080 * 0.55 + 1080 * 0.08);
});

test('L21 true and partial face conflicts suppress only conflicting floating cards, preserve history and restore on safe pose', async ({ page }) => {
	test.setTimeout(180_000);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 960, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const safe: AvatarReference = {
		bodyLeft: 280,
		bodyRight: 680,
		faceLeft: 360,
		faceRight: 600,
		faceTop: 120,
		faceBottom: 450
	};
	const rightBlocked: AvatarReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 730,
		faceRight: 960,
		faceTop: 0,
		faceBottom: 1080
	};
	const leftBlocked: AvatarReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 0,
		faceRight: 230,
		faceTop: 0,
		faceBottom: 1080
	};
	const bothBlocked: AvatarReference = {
		bodyLeft: 0,
		bodyRight: 960,
		faceLeft: 0,
		faceRight: 960,
		faceTop: 0,
		faceBottom: 1080
	};
	const longUser = 'Another sample message needs a readable lane now.';
	const longModora = 'Sample reply needs a readable lane word too.';
	const stack = page.locator('.full-avatar-stack');
	const stage = page.locator('.vrm-stage');
	const stageBefore = await rectOf(stage);
	const history = () =>
		page.evaluate(async () => {
			const path = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ path);
			return chatStore.messages.map((message: { role: string; content: string }) => ({
				role: message.role,
				content: message.content
			}));
		});

	// Start safe, then trigger a right-side conflict mid-FLIP: the user entry
	// must be hidden immediately with its previous animation cancelled.
	await setAvatarReference(page, safe);
	await addMessage(page, 'user', longUser);
	await expect(userBox(page)).toContainText(longUser);
	await settledBoxes(page);
	const transition = await page.evaluate(
		async ({ longModora, rightBlocked }) => {
			const chatPath = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ chatPath);
			chatStore.addMessage('assistant', longModora);
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			const beforeEntry = document.querySelector<HTMLElement>('.full-avatar-entry--user')!;
			const beforeAnimations = beforeEntry.getAnimations().length;
			window.dispatchEvent(new CustomEvent('modora:avatar-stage-reference', { detail: rightBlocked }));
			const read = () => {
				const entry = document.querySelector<HTMLElement>('.full-avatar-entry--user')!;
				return {
					suppressed: entry.classList.contains('full-avatar-entry--suppressed'),
					animations: entry.getAnimations().length,
					visibility: getComputedStyle(entry).visibility
				};
			};
			const immediate = read();
			const frames = [];
			for (let frame = 0; frame < 10; frame += 1) {
				await new Promise<void>((done) => requestAnimationFrame(() => done()));
				frames.push(read());
			}
			return { beforeAnimations, immediate, frames };
		},
		{ longModora, rightBlocked }
	);
	expect(transition.beforeAnimations).toBeGreaterThan(0);
	expect(transition.immediate).toEqual({ suppressed: true, animations: 0, visibility: 'hidden' });
	for (const frame of transition.frames) {
		expect(frame).toEqual({ suppressed: true, animations: 0, visibility: 'hidden' });
	}
	await settledBoxes(page);

	const expectedHistory = [
		{ role: 'user', content: longUser },
		{ role: 'assistant', content: longModora }
	];
	expect(await history()).toEqual(expectedHistory);
	expect(await stack.getAttribute('data-modora-suppressed')).toBe('false');
	expect(await stack.getAttribute('data-user-suppressed')).toBe('true');
	expect(await stack.getAttribute('data-impossible')).toBe('true');
	expect(await stack.getAttribute('data-face-relocated')).toBe('true');
	await expect(modoraBox(page)).toBeVisible();
	await expect(userBox(page)).toBeHidden();
	expect(await stack.locator(':scope > .full-avatar-entry').count()).toBe(2);
	const rightModora = await rectOf(modoraCard(page));
	const rightModoraLabel = await rectOf(modoraLabel(page));
	expectFaceClearReference([rightModora, rightModoraLabel], rightBlocked, 'right-conflict modora');
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await rectOf(stage)).toEqual(stageBefore);

	const stable = await page.evaluate(async () => {
		const stackElement = document.querySelector<HTMLElement>('.full-avatar-stack')!;
		const modora = document.querySelector<HTMLElement>('.full-avatar-entry--modora .speech-bubble')!;
		const samples = [];
		for (let frame = 0; frame < 10; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			const rect = modora.getBoundingClientRect();
			samples.push({
				height: stackElement.getBoundingClientRect().height,
				x: rect.x,
				y: rect.y,
				width: rect.width,
				suppressed: stackElement.getAttribute('data-user-suppressed')
			});
		}
		return samples;
	});
	expect(new Set(stable.map((sample) => sample.height)).size).toBe(1);
	expect(new Set(stable.map((sample) => `${sample.x}|${sample.y}|${sample.width}`)).size).toBe(1);
	for (const sample of stable) expect(sample.suppressed).toBe('true');

	// Left-side conflict hides only Modora; the user card stays face-safe.
	await setAvatarReference(page, leftBlocked);
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-suppressed')).toBe('true');
	expect(await stack.getAttribute('data-user-suppressed')).toBe('false');
	await expect(modoraBox(page)).toBeHidden();
	await expect(userBox(page)).toBeVisible();
	const leftUser = await rectOf(userCard(page));
	const leftUserLabel = await rectOf(userLabel(page));
	expectFaceClearReference([leftUser, leftUserLabel], leftBlocked, 'left-conflict user');
	expect(await history()).toEqual(expectedHistory);
	expect(await stack.locator(':scope > .full-avatar-entry').count()).toBe(2);

	// Full-space conflict hides both cards without touching history or avatar.
	await setAvatarReference(page, bothBlocked);
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-suppressed')).toBe('true');
	expect(await stack.getAttribute('data-user-suppressed')).toBe('true');
	await expect(modoraBox(page)).toBeHidden();
	await expect(userBox(page)).toBeHidden();
	expect(await stack.getAttribute('data-impossible')).toBe('true');
	expect(await history()).toEqual(expectedHistory);
	expect(await stack.locator(':scope > .full-avatar-entry').count()).toBe(2);
	expect(
		await page
			.locator('.full-avatar-entry')
			.evaluateAll(
				(elements) =>
					elements.filter(
						(element) =>
							(element as HTMLElement & { checkVisibility?: (options?: object) => boolean }).checkVisibility?.({
								checkVisibilityCSS: true
							}) ?? false
					).length
			)
	).toBe(0);
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await rectOf(stage)).toEqual(stageBefore);

	// A safe pose restores both cards automatically; history is unchanged.
	await setAvatarReference(page, safe);
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-suppressed')).toBe('false');
	expect(await stack.getAttribute('data-user-suppressed')).toBe('false');
	expect(await stack.getAttribute('data-impossible')).toBe('false');
	await expect(modoraBox(page)).toBeVisible();
	await expect(userBox(page)).toBeVisible();
	const restoredModora = await rectOf(modoraCard(page));
	const restoredModoraLabel = await rectOf(modoraLabel(page));
	const restoredUser = await rectOf(userCard(page));
	const restoredUserLabel = await rectOf(userLabel(page));
	expectFaceClearReference(
		[restoredModora, restoredModoraLabel, restoredUser, restoredUserLabel],
		safe,
		'restored'
	);
	expect(await history()).toEqual(expectedHistory);
	expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
	expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
});

test('R4-001 route uses per-entry heights so a tall lower user card stays visible unless its own slot overlaps the face', async ({ page }) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 960, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');
	const stage = page.locator('.vrm-stage');
	const stageBefore = await rectOf(stage);
	const tall = 'Tall message probe keeps this card tall enough to span a vertical slot. '.repeat(12);
	const feasible: AvatarReference = { bodyLeft: 436, bodyRight: 902, faceLeft: 436, faceRight: 730, faceTop: 232, faceBottom: 608 };
	const blocked: AvatarReference = { ...feasible, faceBottom: 760 };
	const history = () => page.evaluate(async () => { const p = '/src/lib/stores/chat.svelte.ts'; const { chatStore } = await import(/* @vite-ignore */ p); return chatStore.messages.map((m: { role: string; content: string }) => ({ role: m.role, content: m.content })); });
	await setAvatarReference(page, feasible);
	await addMessage(page, 'assistant', tall);
	await addMessage(page, 'user', tall);
	await expect(userBox(page)).toBeVisible();
	await settledBoxes(page);
	const heights = await page.locator('.full-avatar-entry').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
	expect(Math.min(...heights)).toBeGreaterThan(150);
	const stored = await history();
	expect(await stack.getAttribute('data-user-suppressed')).toBe('false');
	await expect(userBox(page)).toBeVisible(); await expect(modoraBox(page)).toBeVisible();
	expectFaceClearReference([await rectOf(userCard(page)), await rectOf(userLabel(page)), await rectOf(modoraCard(page)), await rectOf(modoraLabel(page))], feasible, 'R4 feasible');
	await setAvatarReference(page, blocked);
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-suppressed')).toBe('false');
	expect(await stack.getAttribute('data-user-suppressed')).toBe('true');
	await expect(modoraBox(page)).toBeVisible(); await expect(userBox(page)).toBeHidden();
	expectFaceClearReference([await rectOf(modoraCard(page)), await rectOf(modoraLabel(page))], blocked, 'R4 blocked');
	expect(await stack.locator(':scope > .full-avatar-entry').count()).toBe(2);
	expect(await history()).toEqual(stored);
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await rectOf(stage)).toEqual(stageBefore);
	await setAvatarReference(page, feasible);
	await settledBoxes(page);
	await expect(userBox(page)).toBeVisible();
	expect(await history()).toEqual(stored);
});

const ASYMMETRIC_FIXTURES = [
	{
		width: 1920,
		height: 1080,
		reference: { bodyLeft: 760, bodyRight: 1350, faceLeft: 840, faceRight: 1080 }
	},
	{
		width: 960,
		height: 1080,
		reference: { bodyLeft: 280, bodyRight: 760, faceLeft: 360, faceRight: 600 }
	},
	{
		width: 960,
		height: 600,
		reference: { bodyLeft: 372, bodyRight: 720, faceLeft: 414, faceRight: 546 }
	}
] as const;

test('Part5 L14 asymmetric contours anchor both roles and both stack orders across three sizes and Day/Night', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);

	for (const theme of ['day', 'night'] as const) {
		await page.emulateMedia({ colorScheme: theme === 'night' ? 'dark' : 'light', reducedMotion: 'reduce' });
		for (const fixture of ASYMMETRIC_FIXTURES) {
			const { width, height, reference } = fixture;
			await page.setViewportSize({ width, height });
			await setAvatarReference(page, reference);
			for (const order of ['user-latest', 'modora-latest'] as const) {
				await clearMessages(page);
				if (order === 'user-latest') {
					await addMessage(page, 'user', 'Asymmetric user probe');
					await addMessage(page, 'assistant', 'Asymmetric reply probe');
				} else {
					await addMessage(page, 'assistant', 'Asymmetric reply probe');
					await addMessage(page, 'user', 'Asymmetric user probe');
				}
				await expect(userBox(page)).toContainText('Asymmetric user probe');
				await expect(modoraBox(page).locator('.message')).toHaveText('Asymmetric reply probe');
				await settledBoxes(page);

				const modoraCardBox = await rectOf(modoraCard(page));
				const userCardBox = await rectOf(userCard(page));
				const modoraLabelBox = await rectOf(modoraLabel(page));
				const userLabelBox = await rectOf(userLabel(page));
				const composer = await rectOf(page.locator('.chat-window.docked'));

				const modoraAnchor = await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor');
				const userAnchor = await page.locator('.full-avatar-stack').getAttribute('data-user-anchor');
				if (modoraAnchor === 'body') {
					expectBodyGap(reference.bodyLeft - modoraCardBox.right, `modora ${theme} ${width}x${height} ${order}`);
				} else {
					expect(modoraCardBox.x).toBeCloseTo(width <= 760 ? 16 : 24, 0);
				}
				if (userAnchor === 'body') {
					expectBodyGap(userCardBox.x - reference.bodyRight, `user ${theme} ${width}x${height} ${order}`);
				} else {
					expect(userCardBox.right).toBeCloseTo(width - (width <= 760 ? 16 : 24), 0);
				}
				expect(modoraCardBox.right).toBeLessThanOrEqual(reference.faceLeft - 16 + 0.5);
				expect(userCardBox.x).toBeGreaterThanOrEqual(reference.faceRight + 16 - 0.5);

				const visualTop = Math.min(
					userCardBox.y,
					modoraCardBox.y,
					userLabelBox.y,
					modoraLabelBox.y
				);
				const visualBottom = Math.max(userCardBox.bottom, modoraCardBox.bottom);
				expect(visualTop).toBeGreaterThanOrEqual(height * 0.3 - 1);
				expect(visualBottom).toBeLessThanOrEqual(height * 0.55 + 1);
				expect(visualBottom).toBeLessThanOrEqual(composer.y - 8);
				expectInsideViewport(modoraCardBox, width, height);
				expectInsideViewport(userCardBox, width, height);

				const gap = modoraCardBox.y < userCardBox.y
					? userCardBox.y - modoraCardBox.bottom
					: modoraCardBox.y - userCardBox.bottom;
				expect(gap).toBeGreaterThanOrEqual(12);
				expect(gap).toBeLessThanOrEqual(16);
				expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
					theme === 'day' ? 'rgb(255, 255, 255)' : 'rgb(42, 42, 39)'
				);
				expect(await userCard(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 90, 31)');
				expect(await modoraCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
				expect(await userCard(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13.5px');
			}
		}
	}
});

test('Part5 L14 pose profiles select the real card vertical band, pin an insufficient lane and flag impossible geometry', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');

	// Only the body box intersecting the actual card band reserves room; the
	// higher wide box outside the card range must be ignored.
	await setAvatarReference(page, {
		bodyLeft: 300,
		bodyRight: 1700,
		faceLeft: 840,
		faceRight: 1080,
		poses: [
			{ kind: 'body', left: 300, right: 1700, top: 300, bottom: 400 },
			{ kind: 'body', left: 760, right: 1350, top: 450, bottom: 620 },
			{ kind: 'face', left: 840, right: 1080, top: 150, bottom: 500 }
		]
	});
	await addMessage(page, 'user', 'Band probe');
	await addMessage(page, 'assistant', 'Band reply');
	await expect(modoraBox(page)).toBeVisible();
	await settledBoxes(page);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expectBodyGap(760 - modora.right, 'profile modora');
	expectBodyGap(user.x - 1350, 'profile user');
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('body');
	expect(await stack.getAttribute('data-impossible')).toBe('false');

	// Insufficient right lane: Modora stays body-anchored while the user card
	// pins to the minimum window gutter with readable width and body overlap.
	await setAvatarReference(page, {
		bodyLeft: 760,
		bodyRight: 1790,
		faceLeft: 840,
		faceRight: 1080,
		poses: [
			{ kind: 'body', left: 760, right: 1790, top: 450, bottom: 620 },
			{ kind: 'face', left: 840, right: 1080, top: 150, bottom: 500 }
		]
	});
	await clearMessages(page);
	await addMessage(page, 'user', 'Asymmetric right lane probe card needs readable width');
	await addMessage(page, 'assistant', 'Asymmetric left lane reply');
	await expect(userBox(page)).toContainText('Asymmetric right lane probe card');
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expectBodyGap(760 - modora.right, 'gutter modora');
	expect(user.right).toBeCloseTo(1920 - 24, 0);
	expect(user.width).toBeGreaterThanOrEqual(199);
	expect(user.width).toBeLessThanOrEqual(201.5);
	expect(user.x).toBeLessThan(1790);
	expect(user.x).toBeGreaterThanOrEqual(1080 + 16 - 0.5);
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');

	// At 960x1080 short messages keep their smaller natural width, so the
	// stack selects an adjacent chest band where both body lanes fit while
	// still staying inside the 30-55% band.
	await page.setViewportSize({ width: 960, height: 1080 });
	await setAvatarReference(page, {
		bodyLeft: 600,
		bodyRight: 951,
		faceLeft: 620,
		faceRight: 720,
		poses: [
			{ kind: 'body', left: 600, right: 951, top: 486, bottom: 594 },
			{ kind: 'body', left: 600, right: 800, top: 330, bottom: 450 },
			{ kind: 'face', left: 620, right: 720, top: 150, bottom: 500 }
		]
	});
	await clearMessages(page);
	await addMessage(page, 'user', 'Hi');
	await addMessage(page, 'assistant', 'Ok');
	await expect(userBox(page)).toContainText('Hi');
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	const modoraLabelBox = await rectOf(modoraLabel(page));
	const userLabelBox = await rectOf(userLabel(page));
	const visualTop = Math.min(modora.y, user.y, modoraLabelBox.y, userLabelBox.y);
	const visualBottom = Math.max(modora.bottom, user.bottom);
	expect(visualTop).toBeGreaterThanOrEqual(1080 * 0.3 - 1);
	expect(visualBottom).toBeLessThanOrEqual(1080 * 0.55 + 1);
	expectBodyGap(600 - modora.right, 'slot modora');
	expectBodyGap(user.x - 800, 'slot user');
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('body');
	expect(await stack.getAttribute('data-impossible')).toBe('false');

	// A face that blocks every allowed band is reported as impossible without
	// hiding cards or scaling the avatar.
	await page.setViewportSize({ width: 400, height: 800 });
	await setAvatarReference(page, {
		bodyLeft: 0,
		bodyRight: 400,
		faceLeft: 50,
		faceRight: 350,
		poses: [
			{ kind: 'body', left: 0, right: 400, top: 0, bottom: 800 },
			{ kind: 'face', left: 50, right: 350, top: 100, bottom: 400 }
		]
	});
	await clearMessages(page);
	await addMessage(page, 'user', 'Blocked');
	await addMessage(page, 'assistant', 'Blocked');
	await settledBoxes(page);
	expect(await stack.getAttribute('data-impossible')).toBe('true');
	expect(await stack.getAttribute('data-face-relocated')).toBe('true');
	expect(await stack.getAttribute('data-fallback')).toBeNull();
	expect(await page.locator('.vrm-stage').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
});

test('Part5 L14 correction: no-avatar 400x800 lanes and one-role recovery stay readable', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 400, height: 800 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');
	await addMessage(page, 'user', 'Readable no avatar lane probe');
	await addMessage(page, 'assistant', 'Readable reply');
	await expect(userBox(page)).toContainText('Readable no avatar lane probe');
	await settledBoxes(page);
	expect(await stack.getAttribute('data-impossible')).toBe('false'); expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
	const modora = await rectOf(modoraCard(page));
	const user = await rectOf(userCard(page));
	expect(modora.x).toBeCloseTo(16, 0); expect(user.right).toBeCloseTo(384, 0);
	expect(modora.width).toBeGreaterThan(100); expect(user.width).toBeGreaterThan(100);
	expectInsideViewport(modora, 400, 800);
	expectInsideViewport(user, 400, 800);
	await clearMessages(page);
	await setAvatarReference(page, {
		bodyLeft: 50,
		bodyRight: 355,
		faceLeft: 100,
		faceRight: 220,
		poses: [
			{ kind: 'body', left: 50, right: 355, top: 392, bottom: 500 },
			{ kind: 'body', left: 50, right: 260, top: 200, bottom: 390 },
			{ kind: 'face', left: 100, right: 220, top: 100, bottom: 190 }
		]
	});
	await addMessage(page, 'user', 'Recovered user lane probe');
	await expect(userBox(page)).toContainText('Recovered user lane probe');
	await settledBoxes(page);
	expect(await stack.getAttribute('data-impossible')).toBe('false');
	expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');
	const recovered = await rectOf(userCard(page));
	expect(recovered.right).toBeCloseTo(400 - 16, 0);
	expect(recovered.x).toBeLessThan(355);
	expect(recovered.width).toBeGreaterThan(150);
});

test('Part5 L14 rejects stale reference coordinates after resize until the scene publishes fresh viewport geometry', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	await setAvatarReference(page, {
		bodyLeft: 760,
		bodyRight: 1160,
		faceLeft: 840,
		faceRight: 1080,
		viewportWidth: 1920,
		viewportHeight: 1080
	});
	await addMessage(page, 'user', 'Stale viewport probe');
	await addMessage(page, 'assistant', 'Stale viewport reply');
	await settledBoxes(page);
	let modora = await rectOf(modoraCard(page));
	expect(Math.abs(modora.right - (760 - 20))).toBeLessThanOrEqual(1.5);

	await page.setViewportSize({ width: 960, height: 1080 });
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	expect(await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor')).toBe('gutter');
	expect(modora.x).toBeCloseTo(24, 0);
	expect(modora.right).toBeLessThanOrEqual(470 + 0.5);

	await setAvatarReference(page, {
		bodyLeft: 340,
		bodyRight: 700,
		faceLeft: 390,
		faceRight: 610,
		viewportWidth: 960,
		viewportHeight: 1080
	});
	await settledBoxes(page);
	modora = await rectOf(modoraCard(page));
	expect(Math.abs(modora.right - (340 - 20))).toBeLessThanOrEqual(1.5);
});

async function installLiveAvatarProbe(page: Page) {
	await page.evaluate(async () => {
		const vrmPath = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ vrmPath);
		const vrm = (vrmStore as unknown as { vrm: any }).vrm;
		if (!vrm) throw new Error('live avatar missing');
		let root: any = vrm.scene;
		while (root.parent) root = root.parent;
		let camera: any = null;
		root.traverse((obj: any) => {
			if (obj.isCamera) camera = obj;
		});
		if (!camera) throw new Error('live camera missing');
		const humanoid = vrm.humanoid;
		const bodyNames = [
			'spine', 'chest', 'upperChest',
			'leftShoulder', 'rightShoulder',
			'leftUpperArm', 'rightUpperArm',
			'leftLowerArm', 'rightLowerArm',
			'leftHand', 'rightHand'
		];
		const faceNames = ['head', 'neck'];
		const bodyBones = new Set(bodyNames.map((name) => humanoid.getRawBoneNode(name)).filter(Boolean));
		const faceBones = new Set(faceNames.map((name) => humanoid.getRawBoneNode(name)).filter(Boolean));
		const meshes: {
			mesh: any;
			neededIndices: number[];
			faceIndices: number[];
			bodyTriangles: [number, number, number][];
			xs: Float32Array;
			ys: Float32Array;
			valid: Uint8Array;
		}[] = [];
		vrm.scene.traverse((obj: any) => {
			if (!obj.isMesh || !obj.isSkinnedMesh) return;
			const name = `${obj.name} ${obj.parent?.name ?? ''}`;
			if (/hair/i.test(name)) return;
			const isFace = /face/i.test(name);
			const position = obj.geometry.getAttribute('position');
			const skinIndex = obj.geometry.getAttribute('skinIndex');
			const skinWeight = obj.geometry.getAttribute('skinWeight');
			if (!position || !skinIndex || !skinWeight) return;
			const bones = obj.skeleton.bones;
			const kinds = new Uint8Array(position.count);
			const faceIndices: number[] = [];
			for (let index = 0; index < position.count; index += 1) {
				let dominant = 0;
				let best = -1;
				for (let component = 0; component < 4; component += 1) {
					const weight = skinWeight.getComponent(index, component);
					if (weight > best) {
						best = weight;
						dominant = component;
					}
				}
				const bone = bones[skinIndex.getComponent(index, dominant)];
				if (isFace || faceBones.has(bone)) {
					kinds[index] = 2;
					faceIndices.push(index);
				} else if (bodyBones.has(bone)) {
					kinds[index] = 1;
				}
			}
			const indexAttr = obj.geometry.getIndex?.();
			const triangleCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(position.count / 3);
			const bodyTriangles: [number, number, number][] = [];
			const needed = new Set<number>(faceIndices);
			for (let triangle = 0; triangle < triangleCount; triangle += 1) {
				const base = triangle * 3;
				const a = indexAttr ? indexAttr.getX(base) : base;
				const b = indexAttr ? indexAttr.getX(base + 1) : base + 1;
				const c = indexAttr ? indexAttr.getX(base + 2) : base + 2;
				if (kinds[a] !== 1 && kinds[b] !== 1 && kinds[c] !== 1) continue;
				bodyTriangles.push([a, b, c]);
				needed.add(a);
				needed.add(b);
				needed.add(c);
			}
			meshes.push({
				mesh: obj,
				neededIndices: [...needed],
				faceIndices,
				bodyTriangles,
				xs: new Float32Array(position.count),
				ys: new Float32Array(position.count),
				valid: new Uint8Array(position.count)
			});
		});
		const Vector = vrm.scene.position.constructor;
		const vertex = new Vector();
		const edgeBandRange = (
			ax: number,
			ay: number,
			bx: number,
			by: number,
			top: number,
			bottom: number
		): [number, number] | null => {
			const minY = Math.min(ay, by);
			const maxY = Math.max(ay, by);
			if (maxY < top || minY > bottom) return null;
			if (Math.abs(ay - by) < 1e-9) {
				if (ay < top || ay > bottom) return null;
				return [Math.min(ax, bx), Math.max(ax, bx)];
			}
			const tTop = (top - ay) / (by - ay);
			const tBottom = (bottom - ay) / (by - ay);
			const t0 = Math.max(0, Math.min(tTop, tBottom));
			const t1 = Math.min(1, Math.max(tTop, tBottom));
			if (t0 > t1 + 1e-9) return null;
			const x0 = ax + (bx - ax) * t0;
			const x1 = ax + (bx - ax) * t1;
			return [Math.min(x0, x1), Math.max(x0, x1)];
		};
		(window as any).__l14Probe = {
			sample(top: number, bottom: number) {
				vrm.scene.updateMatrixWorld(true);
				camera.updateMatrixWorld();
				let bodyLeft = Infinity;
				let bodyRight = -Infinity;
				let faceLeft = Infinity;
				let faceRight = -Infinity;
				let faceTop = Infinity;
				let faceBottom = -Infinity;
				let bodyCount = 0;
				for (const data of meshes) {
					const { mesh, neededIndices, faceIndices, bodyTriangles, xs, ys, valid } = data;
					for (const index of neededIndices) {
						mesh.getVertexPosition(index, vertex);
						vertex.applyMatrix4(mesh.matrixWorld).project(camera);
						if (
							Number.isFinite(vertex.x) &&
							Number.isFinite(vertex.y)
						) {
							xs[index] = ((vertex.x + 1) / 2) * window.innerWidth;
							ys[index] = ((1 - vertex.y) / 2) * window.innerHeight;
							valid[index] = 1;
						} else {
							valid[index] = 0;
						}
					}
					for (const index of faceIndices) {
						if (!valid[index]) continue;
						if (xs[index] < faceLeft) faceLeft = xs[index];
						if (xs[index] > faceRight) faceRight = xs[index];
						if (ys[index] < faceTop) faceTop = ys[index];
						if (ys[index] > faceBottom) faceBottom = ys[index];
					}
					// Independent surface oracle: intersect actual mesh triangle
					// edges with the card band instead of filtering vertices.
					for (const [a, b, c] of bodyTriangles) {
						if (!valid[a] || !valid[b] || !valid[c]) continue;
						for (const [from, to] of [
							[a, b],
							[b, c],
							[c, a]
						] as const) {
							const range = edgeBandRange(xs[from], ys[from], xs[to], ys[to], top, bottom);
							if (!range) continue;
							if (range[0] < bodyLeft) bodyLeft = range[0];
							if (range[1] > bodyRight) bodyRight = range[1];
							bodyCount += 1;
						}
					}
				}
				return {
					body: bodyCount > 0 ? { left: bodyLeft, right: bodyRight, count: bodyCount } : null,
					face: { left: faceLeft, right: faceRight, top: faceTop, bottom: faceBottom }
				};
			}
		};
	});
}

async function liveSample(page: Page) {
	return page.evaluate(() => {
		const rect = (selector: string) => {
			const element = document.querySelector(selector);
			if (!element) return null;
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
		const modoraCard = rect('.full-avatar-entry--modora .speech-bubble')!;
		const userCard = rect('.full-avatar-entry--user .bubble')!;
		const modoraLabel = rect('.full-avatar-entry--modora .speech-bubble-container > span:first-child')!;
		const userLabel = rect('.full-avatar-entry--user .full-avatar-user-message > span:first-child')!;
		const stack = document.querySelector('.full-avatar-stack')!;
		const visualTop = Math.min(modoraCard.y, userCard.y, modoraLabel.y, userLabel.y);
		const visualBottom = Math.max(modoraCard.bottom, userCard.bottom);
		const contour = (window as any).__l14Probe.sample(visualTop, visualBottom);
		const face = contour.face;
		const refs = (window as any).__refs as any[];
		const last = refs[refs.length - 1] ?? null;
		return {
			width: window.innerWidth,
			height: window.innerHeight,
			modoraCard,
			userCard,
			modoraLabel,
			userLabel,
			visualTop,
			visualBottom,
			contour,
			face,
			modoraAnchor: stack.getAttribute('data-modora-anchor'),
			userAnchor: stack.getAttribute('data-user-anchor'),
			impossible: stack.getAttribute('data-impossible'),
			faceRelocated: stack.getAttribute('data-face-relocated'),
			stackBottom: stack.getBoundingClientRect().bottom,
			stageTransform: getComputedStyle(document.querySelector('.vrm-stage')!).transform,
			stageScale: (document.querySelector('.main-content') as HTMLElement).style.getPropertyValue(
				'--full-avatar-stage-scale'
			),
			avatarFallback: document.querySelector('.main-content')?.getAttribute('data-avatar-fallback') ?? null,
			refCount: refs.length,
			refHasBands: Array.isArray(last?.bands) && last.bands.length > 0,
			refViewportWidth: last?.viewportWidth,
			refViewportHeight: last?.viewportHeight,
			modoraBackground: getComputedStyle(document.querySelector('.full-avatar-entry--modora .speech-bubble')!).backgroundColor,
			userBackground: getComputedStyle(document.querySelector('.full-avatar-entry--user .bubble')!).backgroundColor
		};
	});
}

function assertLiveSample(
	sample: Awaited<ReturnType<typeof liveSample>>,
	label: string,
	{safety = true}: { safety?: boolean } = {}
) {
	const {
		width,
		height,
		modoraCard,
		userCard,
		modoraLabel,
		userLabel,
		visualTop,
		visualBottom,
		contour,
		face
	} = sample;
	expect(modoraCard.x, `${label} modora inside`).toBeGreaterThanOrEqual(-0.5);
	expect(userCard.right, `${label} user inside`).toBeLessThanOrEqual(width + 0.5);
	expect(modoraCard.right, `${label} cards ordered`).toBeLessThanOrEqual(userCard.x + 0.5);
	expect(visualTop, `${label} band top`).toBeGreaterThanOrEqual(height * 0.3 - 1);
	if (sample.faceRelocated === 'true') {
		// Extended face-safe search may move below the local 8% cap but stays
		// above the composer reserve.
		expect(visualBottom, `${label} extended band bottom`).toBeLessThanOrEqual(height - 160 + 1);
	} else {
		expect(visualBottom, `${label} band bottom`).toBeLessThanOrEqual(height * 0.55 + height * 0.08 + 1);
	}
	expect(modoraCard.height, `${label} modora single line`).toBeLessThanOrEqual(60);
	expect(userCard.height, `${label} user single line`).toBeLessThanOrEqual(60);
	const verticalGap = modoraCard.y < userCard.y
		? userCard.y - modoraCard.bottom
		: modoraCard.y - userCard.bottom;
	expect(verticalGap, `${label} vertical gap`).toBeGreaterThanOrEqual(12 - 0.5);
	expect(verticalGap, `${label} vertical gap`).toBeLessThanOrEqual(16 + 0.5);
	if (safety && contour.body) {
		const faceVerticalOverlap = face.bottom > visualTop && face.top < visualBottom;
		const leftContour = faceVerticalOverlap ? Math.min(contour.body.left, face.left) : contour.body.left;
		const rightContour = faceVerticalOverlap ? Math.max(contour.body.right, face.right) : contour.body.right;
		const modoraGap = leftContour - modoraCard.right;
		const userGap = userCard.x - rightContour;
		// Frozen placement sits 16-24 px outside the idle envelope; a narrower
		// current pose therefore keeps at least the minimum gap.
		if (sample.modoraAnchor === 'body') {
			expect(modoraGap, `${label} modora body gap ${modoraGap}`).toBeGreaterThanOrEqual(16 - 1);
		} else {
			expect(modoraCard.x, `${label} modora gutter pinned`).toBeLessThanOrEqual(24 + 2);
		}
		if (sample.userAnchor === 'body') {
			expect(userGap, `${label} user body gap ${userGap}`).toBeGreaterThanOrEqual(16 - 1);
		} else {
			expect(width - userCard.right, `${label} user gutter pinned`).toBeLessThanOrEqual(24 + 2);
		}
	}
	if (safety) {
		const faceBox = { x: face.left, y: face.top, right: face.right, bottom: face.bottom };
		for (const [role, box] of [
			['modora', { x: modoraCard.x, y: Math.min(modoraCard.y, modoraLabel.y), right: modoraCard.right, bottom: modoraCard.bottom }],
			['user', { x: userCard.x, y: Math.min(userCard.y, userLabel.y), right: userCard.right, bottom: userCard.bottom }]
		] as const) {
			const overlaps =
				box.x < faceBox.right && box.right > faceBox.x && box.y < faceBox.bottom && box.bottom > faceBox.y;
			expect(overlaps, `${label} ${role} overlaps actual face`).toBe(false);
		}
	}
	expect(sample.impossible, `${label} impossible`).toBe('false');
	expect(sample.refHasBands, `${label} live pose bands`).toBe(true);
	expect(sample.refViewportWidth, `${label} ref width`).toBeCloseTo(width, 0);
	expect(sample.refViewportHeight, `${label} ref height`).toBeCloseTo(height, 0);
	expect(sample.stageTransform, `${label} stage untransformed`).toBe('none');
	expect(sample.stageScale, `${label} no stage scale contract`).toBe('');
	expect(sample.avatarFallback, `${label} no avatar fallback attr`).toBeNull();
}

async function installLiveStores(page: Page) {
	await page.evaluate(async () => {
		const vrmPath = '/src/lib/stores/vrm.svelte.ts';
		const animPath = '/src/lib/stores/animation-library.svelte.ts';
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ vrmPath);
		const { animationLibraryStore } = await import(/* @vite-ignore */ animPath);
		const { chatStore } = await import(/* @vite-ignore */ chatPath);
		(window as any).__liveStores = { vrmStore, animationLibraryStore, chatStore };
	});
}

async function setOrder(page: Page, order: 'user-latest' | 'modora-latest') {
	await page.evaluate(() => {
		(window as any).__liveStores.chatStore.clearMessages();
	});
	if (order === 'user-latest') {
		await addMessage(page, 'assistant', 'Live reply');
		await addMessage(page, 'user', 'Live user');
	} else {
		await addMessage(page, 'user', 'Live user');
		await addMessage(page, 'assistant', 'Live reply');
	}
	await expect(page.locator('.full-avatar-user-message')).toContainText('Live user');
	await expect(page.locator('.speech-bubble-container .message')).toHaveText('Live reply');
}

async function clearLiveAnimation(page: Page) {
	await page.evaluate(() => {
		(window as any).__liveStores.vrmStore.setCurrentAnimation(null);
	});
}

async function setLiveAnimation(page: Page, url: string) {
	await page.evaluate((path) => {
		(window as any).__liveStores.vrmStore.setCurrentAnimation(path);
	}, url);
}

async function setIdlePoolLive(page: Page, ids: string[]) {
	await page.evaluate((value) => {
		(window as any).__liveStores.animationLibraryStore.setIdlePool(value);
	}, ids);
}

test('Part5 L14 ordinary-motion FLIP keeps both cards outside the avatar contour on every animation frame', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const reference = { bodyLeft: 760, bodyRight: 1350, faceLeft: 840, faceRight: 1080, faceTop: 180, faceBottom: 500 };
	await setAvatarReference(page, reference);
	await addMessage(page, 'user', 'Rise collision probe');
	await expect(userBox(page)).toContainText('Rise collision probe');
	await settledBoxes(page);

	const result = await page.evaluate(async () => {
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ chatPath);
		const rect = (selector: string) => {
			const element = document.querySelector(selector);
			if (!element) return null;
			const box = element.getBoundingClientRect();
			return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
		};
		const sample = () => ({
			modora: rect('.full-avatar-entry--modora .speech-bubble'),
			user: rect('.full-avatar-entry--user .bubble'),
			modoraLabel: rect('.full-avatar-entry--modora .speech-bubble-container > span:first-child'),
			userLabel: rect('.full-avatar-entry--user .full-avatar-user-message > span:first-child'),
			entries: document.querySelectorAll('.full-avatar-entry').length,
			stageTransform: getComputedStyle(document.querySelector('.vrm-stage')!).transform
		});
		const before = sample();
		chatStore.addMessage('assistant', 'Rise reply probe');
		await new Promise<void>((done) => requestAnimationFrame(() => done()));
		const animations = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].flatMap((entry) =>
			entry.getAnimations()
		);
		const durations = animations.map((animation) => {
			const timing = animation.effect?.getTiming();
			return typeof timing?.duration === 'number' ? timing.duration : 0;
		});
		const frames = [];
		for (let frame = 0; frame < 24; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			frames.push(sample());
		}
		return { before, animations: animations.length, durations, frames, final: sample() };
	});

	expect(result.animations).toBeGreaterThan(0);
	expect(result.durations.some((duration) => duration > 0)).toBe(true);
	expect(result.before.user).not.toBeNull();
	expect(result.before.user!.y).toBeGreaterThan(result.final.user!.y);
	const animatedYs = new Set(result.frames.map((frame) => frame.user && Math.round(frame.user.y * 2) / 2));
	expect(animatedYs.size).toBeGreaterThan(2);
	for (const [index, frame] of result.frames.entries()) {
		expect(frame.entries, `frame ${index} entries`).toBeLessThanOrEqual(2);
		expect(frame.modora, `frame ${index} modora present`).not.toBeNull();
		expect(frame.user, `frame ${index} user present`).not.toBeNull();
		const modora = frame.modora!;
		const user = frame.user!;
		expect(user.x, `frame ${index} user left gap`).toBeGreaterThanOrEqual(1350 + 16 - 0.5);
		expect(user.x, `frame ${index} user left gap`).toBeLessThanOrEqual(1350 + 24 + 0.5);
		expect(modora.right, `frame ${index} modora right gap`).toBeLessThanOrEqual(760 - 16 + 0.5);
		expect(modora.right, `frame ${index} modora right gap`).toBeGreaterThanOrEqual(760 - 24 - 0.5);
		expect(modora.right, `frame ${index} cards ordered`).toBeLessThanOrEqual(user.x + 0.5);
		const faceBox = { x: reference.faceLeft, y: reference.faceTop!, right: reference.faceRight, bottom: reference.faceBottom! };
		for (const [role, box] of [
			['modora', { x: modora.x, y: Math.min(modora.y, frame.modoraLabel!.y), right: modora.right, bottom: modora.bottom }],
			['user', { x: user.x, y: Math.min(user.y, frame.userLabel!.y), right: user.right, bottom: user.bottom }]
		] as const) {
			const overlaps = box.x < faceBox.right && box.right > faceBox.x && box.y < faceBox.bottom && box.bottom > faceBox.y;
			expect(overlaps, `frame ${index} ${role} face clear`).toBe(false);
		}
		expect(frame.stageTransform, `frame ${index} stage untransformed`).toBe('none');
		expectInsideViewport(modora, 1920, 1080);
		expectInsideViewport(user, 1920, 1080);
	}
	const finalModora = result.final.modora!;
	const finalUser = result.final.user!;
	const finalGap = finalModora.y < finalUser.y ? finalUser.y - finalModora.bottom : finalModora.y - finalUser.bottom;
	expect(finalGap).toBeGreaterThanOrEqual(12 - 0.5);
	expect(finalGap).toBeLessThanOrEqual(16 + 0.5);
});

async function waitForLiveReference(page: Page, width: number, height: number, minCount = 1) {
	await page.waitForFunction(
		({ width, height, minCount }) => {
			const refs = ((window as any).__refs ?? []) as {
				viewportWidth?: number;
				viewportHeight?: number;
				bands?: unknown[];
			}[];
			if (refs.length < minCount) return false;
			const last = refs[refs.length - 1];
			return (
				!!last &&
				Math.abs((last.viewportWidth ?? -1) - width) <= 0.5 &&
				Math.abs((last.viewportHeight ?? -1) - height) <= 0.5 &&
				Array.isArray(last.bands) &&
				last.bands.length > 0
			);
		},
		{ width, height, minCount },
		{ timeout: 120_000 }
	);
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

test('Part5 L14 live avatar real mesh contours stay non-overlapped through asymmetric motion across three sizes and both orders/themes', { tag: '@avatar' }, async ({ page }) => {
	test.setTimeout(420_000);
	await page.addInitScript(() => {
		(window as any).__refs = [];
		window.addEventListener('modora:avatar-stage-reference', (event) => {
			(window as any).__refs.push((event as CustomEvent).detail);
		});
	});
	await page.setViewportSize({ width: 1920, height: 1080 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, FULL_AVATAR);
	await installLiveStores(page);
	await setOrder(page, 'user-latest');
	await waitForLiveReference(page, 1920, 1080);
	await installLiveAvatarProbe(page);
	const allSamples: (Awaited<ReturnType<typeof liveSample>> & { label: string })[] = [];

	const collect = async (
		label: string,
		frames: number,
		interval: number,
		trigger?: () => Promise<void>,
		{ safety = true }: { safety?: boolean } = {}
	) => {
		if (trigger) await trigger();
		const series: Partial<Awaited<ReturnType<typeof liveSample>>>[] = [];
		let startRefCount = (await liveSample(page)).refCount;
		for (let frame = 0; frame < frames; frame += 1) {
			await page.waitForTimeout(interval);
			const sample = await liveSample(page);
			assertLiveSample(sample, `${label} frame ${frame}`, { safety });
			allSamples.push({ ...sample, label });
			series.push(sample);
		}
		const endRefCount = (await liveSample(page)).refCount;
		// Frozen placement: animation frames never publish new references or move cards.
		expect(endRefCount, `${label} frozen reference count`).toBe(startRefCount);
		const positions = series.map((sample) =>
			['modoraCard', 'userCard', 'modoraLabel', 'userLabel']
				.map((key) => {
					const box = (sample as any)[key];
					return `${box.x}|${box.y}|${box.width}|${box.height}`;
				})
				.join(';')
		);
		expect(new Set(positions).size, `${label} frozen card positions`).toBe(1);
		return { series, startRefCount, endRefCount };
	};

	let refCountBeforeEmote = (await liveSample(page)).refCount;
	const leftOut = await collect('1920 vrma_04 left-out transition', 7, 70, () => setLiveAnimation(page, '/animations/VRMA_04.vrma'), { safety: false });
	expect(leftOut.endRefCount).toBe(refCountBeforeEmote);
	const leftBodies = leftOut.series.map((sample) => sample.contour?.body).filter(Boolean);
	expect(leftBodies.length).toBeGreaterThan(6);
	const leftSpan = Math.max(...leftBodies.map((body) => body!.right - body!.left)) - Math.min(...leftBodies.map((body) => body!.right - body!.left));
	expect(leftSpan).toBeGreaterThan(40);
	const leftAsymmetry = Math.max(...leftBodies.map((body) => Math.abs((960 - body!.left) - (body!.right - 960))));
	expect(leftAsymmetry).toBeGreaterThan(40);

	await clearLiveAnimation(page);
	await setOrder(page, 'modora-latest');
	refCountBeforeEmote = (await liveSample(page)).refCount;
	const rightOut = await collect('1920 vrma_06 right-out transition', 7, 70, () => setLiveAnimation(page, '/animations/VRMA_06.vrma'), { safety: false });
	expect(rightOut.endRefCount).toBe(refCountBeforeEmote);
	const rightBodies = rightOut.series.map((sample) => sample.contour?.body).filter(Boolean);
	const rightAsymmetry = Math.max(...rightBodies.map((body) => Math.abs((960 - body!.left) - (body!.right - 960))));
	expect(rightAsymmetry).toBeGreaterThan(40);
	await clearLiveAnimation(page);

	// 960x1080 in Night: resize re-freezes a new reference; the idle loop with
	// arm/torso motion stays face/body safe while the cards remain static.
	let refCount = (await liveSample(page)).refCount;
	await page.setViewportSize({ width: 960, height: 1080 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await setOrder(page, 'user-latest');
	await setIdlePoolLive(page, ['idle_2']);
	await waitForLiveReference(page, 960, 1080, refCount + 1);
	const tall = await collect('960x1080 night idle_2 motion', 6, 70, undefined, { safety: true });
	expect(tall.startRefCount).toBeGreaterThan(refCount);
	const tallBodies = tall.series.map((sample) => sample.contour?.body).filter(Boolean);
	expect(tallBodies.length).toBeGreaterThan(4);
	const tallAsymmetry = Math.max(...tallBodies.map((body) => Math.abs((480 - body!.left) - (body!.right - 480))));
	expect(tallAsymmetry).toBeGreaterThan(25);
	expect(tall.series.at(-1)!.modoraBackground).toBe('rgb(42, 42, 39)');
	expect(tall.series.at(-1)!.userBackground).toBe('rgb(255, 90, 31)');

	// 960x600 Day: resize re-freezes again; an emote beyond the idle envelope
	// keeps frozen positions and the avatar unscaled (the emote's own silhouette
	// is outside the rest envelope and not chased per frame).
	refCount = (await liveSample(page)).refCount;
	await page.setViewportSize({ width: 960, height: 600 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await setOrder(page, 'modora-latest');
	await setIdlePoolLive(page, ['idle_1']);
	await waitForLiveReference(page, 960, 600, refCount + 1);
	const compact = await collect('960x600 day vrma_04 transition', 6, 70, () =>
		setLiveAnimation(page, '/animations/VRMA_04.vrma'), { safety: false }
	);
	expect(compact.startRefCount).toBeGreaterThan(refCount);
	const compactBodies = compact.series.map((sample) => sample.contour?.body).filter(Boolean);
	expect(compactBodies.length).toBeGreaterThan(4);
	const compactSpan = Math.max(...compactBodies.map((body) => body!.right - body!.left)) - Math.min(...compactBodies.map((body) => body!.right - body!.left));
	expect(compactSpan).toBeGreaterThan(15);
	const compactSample = compact.series.at(-1)!;
	expect(compactSample.modoraBackground).toBe('rgb(255, 255, 255)');
	const anchorPairs = new Set(allSamples.map((sample) => `${sample.modoraAnchor}/${sample.userAnchor}`));
	expect(anchorPairs.has('body/body')).toBe(true);
	expect(
		[...anchorPairs].every((pair) =>
			['body/body', 'body/gutter', 'gutter/body', 'gutter/gutter'].includes(pair)
		)
	).toBe(true);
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
