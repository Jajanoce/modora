import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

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

test('Part5 T3 full avatar removes underside tails in Day/Night and preserves the two-message stack and Day edge', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1280, height: 800 });
	await openApp(page, FULL_AVATAR);

	await addMessage(page, 'user', 'Tail probe user');
	await addMessage(page, 'assistant', 'Tail probe reply');
	const user = page.locator('.full-avatar-user-message');
	const modora = page.locator('.speech-bubble-container');
	await expect(user).toContainText('Tail probe user');
	await expect(modora.locator('.message')).toHaveText('Tail probe reply');
	await expect(page.locator('.full-avatar-entry')).toHaveCount(2);
	await expect(modora.locator('.bubble-tail, .bubble-tail-down')).toHaveCount(0);
	await expect(user.locator('.bubble-tail, .bubble-tail-down')).toHaveCount(0);
	await settled(page);

	// Preserved L2 stack: user right above Modora left, never a third box.
	const userBounds = (await user.boundingBox())!;
	const modoraBounds = (await modora.boundingBox())!;
	expect(userBounds.x + userBounds.width).toBeGreaterThan(1280 / 2);
	expect(modoraBounds.x + modoraBounds.width).toBeLessThan(1280 / 2);
	expect(userBounds.y + userBounds.height).toBeLessThan(modoraBounds.y);

	for (const spec of Object.values(THEMES)) {
		await page.emulateMedia({
			colorScheme: spec.scheme as 'light' | 'dark',
			reducedMotion: 'reduce'
		});
		await expect(page.locator('html')).toHaveClass(spec.dark ? /dark/ : /^(?!.*dark)/);
		expect(
			await modora.evaluate((el) => {
				const after = getComputedStyle(el, '::after');
				return { content: after.content, width: after.width, height: after.height };
			})
		).toMatchObject({ content: 'none' });
		expect(
			await user.locator('.bubble').evaluate((el) => getComputedStyle(el, '::after').content)
		).toBe('none');

		const bubble = await modora.locator('.speech-bubble').evaluate((el) => {
			const css = getComputedStyle(el);
			return {
				padding: css.padding,
				borderTop: css.borderTop,
				background: css.backgroundColor,
				radius: css.borderTopLeftRadius,
				shadow: css.boxShadow,
				color: css.color,
				fontSize: css.fontSize,
				textAlign: css.textAlign
			};
		});
		expect(bubble).toEqual({
			padding: '12px',
			borderTop: `1px solid ${spec.ink2}`,
			background: spec.l2,
			radius: '0px',
			shadow: spec.cardShadow,
			color: spec.ink,
			fontSize: '13.5px',
			textAlign: 'center'
		});

		const userCard = await user.locator('.bubble').evaluate((el) => {
			const css = getComputedStyle(el);
			return {
				background: css.backgroundColor,
				borderTop: css.borderTop,
				shadow: css.boxShadow,
				color: css.color
			};
		});
		expect(userCard).toEqual({
			background: 'rgb(255, 90, 31)',
			borderTop: `1px solid ${spec.userEdge}`,
			shadow: spec.btnShadow,
			color: 'rgb(22, 22, 21)'
		});
	}
});

test('Part5 T3 overlay docked bubble removes underside tails in Day/Night and preserves its card', async ({ page }) => {
	test.setTimeout(120_000);
	await page.addInitScript(() => {
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			contentType: 'text/plain',
			body: `0:${JSON.stringify('Overlay tail probe reply.')}\n`
		})
	);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await configureChat(page);
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('Tail probe');
	const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
	await input.press('Enter');
	expect((await response).ok()).toBe(true);

	const docked = page.locator('.speech-bubble-container.docked');
	await expect(docked.locator('.message')).toHaveText('Overlay tail probe reply.');
	await expect(docked.locator('.bubble-tail, .bubble-tail-down')).toHaveCount(0);
	await expect(docked.locator('.z-chat-bubble, .z-flap')).toHaveCount(0);
	await expect(docked.locator(':scope > :not(.speech-bubble)')).toHaveCount(0);
	await settled(page);

	for (const spec of Object.values(THEMES)) {
		await page.emulateMedia({
			colorScheme: spec.scheme as 'light' | 'dark',
			reducedMotion: 'reduce'
		});
		await expect(page.locator('html')).toHaveClass(spec.dark ? /dark/ : /^(?!.*dark)/);
		expect(
			await docked.evaluate((el) => {
				const after = getComputedStyle(el, '::after');
				return { content: after.content };
			})
		).toEqual({ content: 'none' });
		// The docked card transitions its shadow between themes.
		await expect
			.poll(() => docked.locator('.speech-bubble').evaluate((el) => getComputedStyle(el).boxShadow))
			.toBe(spec.cardShadow);
		const bubble = await docked.locator('.speech-bubble').evaluate((el) => {
			const css = getComputedStyle(el);
			return {
				padding: css.padding,
				borderTop: css.borderTop,
				background: css.backgroundColor,
				radius: css.borderTopLeftRadius,
				shadow: css.boxShadow,
				color: css.color,
				fontSize: css.fontSize,
				textAlign: css.textAlign
			};
		});
		expect(bubble).toEqual({
			padding: '12px',
			borderTop: `1px solid ${spec.edge}`,
			background: spec.l2,
			radius: '0px',
			shadow: spec.cardShadow,
			color: spec.ink,
			fontSize: '13px',
			textAlign: 'center'
		});
		const box = (await docked.locator('.speech-bubble').boundingBox())!;
		expect(Math.abs(box.x + box.width / 2 - 1280 / 2)).toBeLessThanOrEqual(1);
		expect(Math.abs(box.y + box.height - (800 - 112))).toBeLessThanOrEqual(1);
	}
});
