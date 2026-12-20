import { test, expect } from '@playwright/test';
import { openApp, snap } from './helpers';

for (const [size, width, height] of [['desktop', 1280, 800], ['narrow', 390, 844]] as const) {
	test(`Companion stage is static and decorative at ${size}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
		await openApp(page, { chatDisplayMode: 'sidebar', keepScreenAwake: true });
		const art = page.locator('.companion-stage-art');
		await expect(art).toHaveAttribute('aria-hidden', 'true');
		await expect(art).toHaveCSS('pointer-events', 'none');
		await expect(art.locator('a, button, [tabindex]')).toHaveCount(0);
		await expect(art.locator('.z-rings circle')).toHaveCount(6);
		await expect(art.locator('.z-seg-rings circle')).toHaveCount(3);
		await expect(art.locator('.z-seg-rings')).toHaveCSS('animation-name', 'none');
		const backdrop = page.locator('.photo-bg-layer');
		await expect(backdrop).toHaveCSS('background-size', '40px 40px, 40px 40px');
		await expect(backdrop).toHaveCSS('background-image', /linear-gradient.*linear-gradient/);
		await expect(art.locator('.companion-avatar-plate')).toHaveCount(0);
		await expect(page.locator('.companion-stage-name')).toHaveText('Modora');
		const markBox = (await art.locator('.companion-stage-hanko').boundingBox())!;
		const wake = page.getByRole('button', { name: /Turn off keep screen awake/ });
		await expect(wake).toBeVisible();
		const wakeBox = (await wake.boundingBox())!;
		expect(markBox.x + markBox.width).toBeLessThanOrEqual(wakeBox.x);
		const canvas = page.locator('.stage-container canvas').first();
		await expect(canvas).toBeVisible();
		await page.evaluate(async () => {
			const path = '/src/lib/stores/vrm.svelte.ts';
			(await import(/* @vite-ignore */ path)).vrmStore.setLoading(true);
		});
		const stage = page.locator('.companion-stage');
		await expect(stage.locator('.loading-dots')).toBeVisible();
		const layers = await stage.evaluate((node) =>
			['.companion-stage-art', '.vrm-stage', '.loading-dots'].map((selector) =>
				Number(getComputedStyle(node.querySelector(selector)!).zIndex) || 0
			)
		);
		expect(layers[1]).toBeGreaterThan(layers[0]);
		expect(layers[2]).toBeGreaterThan(layers[1]);
		await page.evaluate(async () => {
			const path = '/src/lib/stores/vrm.svelte.ts';
			(await import(/* @vite-ignore */ path)).vrmStore.setLoading(false);
		});
		const sceneBox = (await canvas.boundingBox())!;
		const artBox = (await art.boundingBox())!;
		expect(sceneBox.x).toBe(artBox.x);
		expect(sceneBox.width).toBe(artBox.width);
		await expect(stage.locator('.vrm-stage')).toHaveCSS('mask-image', 'none');
		if (size === 'narrow') {
			await expect(page.getByRole('button', { name: /^Change layout:/ })).toBeHidden();
			expect(sceneBox.width).toBe(width);
			expect(sceneBox.y).toBeGreaterThanOrEqual(markBox.y + markBox.height);
			for (const control of await page.locator('.top-left-buttons button, .top-right-buttons button').filter({ visible: true }).all()) {
				const box = (await control.boundingBox())!;
				expect(markBox.y).toBeGreaterThanOrEqual(box.y + box.height);
			}
		}
		const captureDir = process.env.MODORA_STAGE_CAPTURES;
		for (const theme of ['day', 'night'] as const) {
			await page.evaluate((night) => document.documentElement.classList.toggle('dark', night), theme === 'night');
			const hanko = art.locator(`img[src$="hanko-${theme}-32.svg"]`);
			await expect(hanko).toBeVisible();
			await expect(hanko).toHaveCSS('width', '52px');
			await expect(art.locator(`img:not([src$="hanko-${theme}-32.svg"])`)).toBeHidden();
			if (captureDir) await page.screenshot({ path: `${captureDir}/companion-${theme}-${size}.png`, animations: 'disabled' });
		}
	});
}


test('sidebar layout cycles on the divider and keeps stats and photo mode usable', { tag: '@avatar' }, async ({ page }) => {
	// Three photo-mode round trips with a live software-rendered avatar.
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const cycle = page.getByRole('button', { name: /^Change layout:/ });
	const stage = page.locator('.stage-container');
	const canvas = stage.locator('canvas').first();
	const panel = page.getByRole('region', { name: 'Chat window' });
	// Compare a grid line with its adjacent cell in the composited scene, over the live canvas.
	const pixels = await page.screenshot({ clip: { x: 40, y: 55, width: 4, height: 1 } });
	const [line, cell] = await page.evaluate(async (base64) => {
		const image = new Image();
		image.src = `data:image/png;base64,${base64}`;
		await image.decode();
		const context = document.createElement('canvas').getContext('2d')!;
		context.drawImage(image, 0, 0);
		const { data } = context.getImageData(0, 0, 4, 1);
		return [data[0], data[8]];
	}, pixels.toString('base64'));
	expect(Math.abs(cell - line)).toBeGreaterThan(5);
	for (const [mode, fraction] of [['Balanced', 0.5], ['Avatar', 0.75], ['Stacked', 1]] as const) {
		await expect(cycle).toHaveAccessibleName(`Change layout: ${mode}`);
		const scene = (await stage.boundingBox())!;
		const chat = (await panel.boundingBox())!;
		const button = (await cycle.boundingBox())!;
		expect(scene.width / 1280).toBeCloseTo(fraction, 2);
		if (fraction === 1) {
			expect(chat.width).toBe(1280);
			expect(chat.y).toBeCloseTo(scene.y + scene.height, 0);
			expect(button.y + button.height / 2).toBeCloseTo(chat.y, 0);
		} else {
			expect(chat.x).toBeCloseTo(scene.x + scene.width, 0);
			expect(chat.width / 1280).toBeCloseTo(1 - fraction, 2);
			expect(button.x + button.width / 2).toBeCloseTo(chat.x, 0);
		}
		await expect.poll(() => canvas.evaluate((node) => {
			const el = node as HTMLCanvasElement;
			return Math.abs(el.width / el.height - el.clientWidth / el.clientHeight);
		})).toBeLessThan(0.01);
		expect((await canvas.boundingBox())!.width).toBe(scene.width);
		const stats = page.getByRole('button', { name: 'Companion stats', exact: true });
		await stats.click();
		await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeVisible();
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Open photo mode' }).click();
		const photo = page.getByRole('region', { name: 'Photo mode' });
		await expect(photo).toBeVisible();
		await expect(cycle).toBeHidden();
		await photo.getByRole('button', { name: 'Exit photo mode' }).click();
		await expect(cycle).toHaveAccessibleName(`Change layout: ${mode}`);
		if (mode === 'Balanced') {
			await cycle.focus();
			await page.keyboard.press('Tab');
			await page.keyboard.press('Shift+Tab');
			await expect(cycle).toBeFocused();
			await expect(cycle).toHaveCSS('outline-width', '3px');
			await page.keyboard.press('Enter');
			await expect(cycle).toBeFocused();
		} else await cycle.click();
	}
	await expect(cycle).toHaveAccessibleName('Change layout: Balanced');
	await page.setViewportSize({ width: 760, height: 800 });
	await expect(cycle).toBeHidden();
	expect((await panel.boundingBox())!.width).toBe(760);
});

for (const mode of ['bubble', 'sidebar']) {
	test(`${mode} shares the composer and opens read-only stats above its toolbar`, async ({
		page
	}) => {
		await openApp(page, { chatDisplayMode: mode });
		await page.evaluate(async () => {
			const path = '/src/lib/stores/character.svelte.ts';
			const { characterStore } = await import(/* @vite-ignore */ path);
			characterStore.setAppMode('dating_sim');
			Object.assign(characterStore.state, {
				name: 'Hana',
				energy: 72,
				affection: 650,
				trust: 48,
				intimacy: 32,
				comfort: 81,
				respect: 90,
				daysKnown: 23,
				totalInteractions: 1234,
				currentStreak: 4,
				longestStreak: 9
			});
		});
		const snapshot = () =>
			page.evaluate(async () => {
				const path = '/src/lib/stores/character.svelte.ts';
				return JSON.stringify((await import(/* @vite-ignore */ path)).characterStore.state);
			});
		const before = await snapshot();
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		const trigger = page.getByRole('button', { name: 'Companion stats', exact: true });
		await expect(input).toHaveAttribute('rows', '2');
		await expect(input).toHaveAttribute('wrap', 'soft');
		await expect(trigger).toHaveText('Hana');
		await expect(page.locator('.mood-fab')).toHaveCount(0);
		const field = (await input.boundingBox())!;
		const button = (await trigger.boundingBox())!;
		expect(button.y).toBeGreaterThanOrEqual(field.y + field.height);
		await snap(page, `${mode}-composer.png`, { animations: 'disabled' });
		await trigger.click();
		const panel = page.getByRole('dialog', { name: 'Companion stats' });
		await expect(panel).toBeVisible();
		await expect(
			panel
				.locator('.metric')
				.filter({ has: page.getByText('Energy', { exact: true }) })
				.locator('dd')
		).toHaveText('72%');
		await expect(
			panel
				.locator('.metric')
				.filter({ has: page.getByText('Affection', { exact: true }) })
				.locator('dd')
		).toHaveText('65%');
		await expect(
			panel
				.locator('.metric')
				.filter({ has: page.getByText('Trust', { exact: true }) })
				.locator('dd')
		).toHaveText('48%');
		await expect(panel.locator('.activity')).toContainText('1,234');
		await expect(panel.locator('.activity')).toContainText(/Day streak\s*4/);
		await expect(panel).toHaveAttribute('data-side', 'top');
		const box = (await panel.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
		expect(box.y + box.height).toBeLessThanOrEqual(button.y);
		await snap(page, `${mode}-stats.png`, { animations: 'disabled' });
		await page.keyboard.press('Escape');
		await expect(panel).not.toBeVisible();
		await expect(trigger).toBeFocused();
		await trigger.click();
		await expect(panel).toBeVisible();
		await expect(panel).toBeFocused();
		// The upward panel covers the field on narrow screens. Dismiss from the scene first.
		await page
			.locator('.stage-container canvas')
			.first()
			.click({ position: { x: 5, y: 80 } });
		await expect(panel).not.toBeVisible();
		await input.click();
		await expect(input).toBeFocused();
		expect(await snapshot()).toBe(before);
	});

	test(`${mode} stats fit above a keyboard and respect companion mode`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openApp(page, { chatDisplayMode: mode });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
		await page.evaluate(async () => {
			document.documentElement.classList.add('dark');
			const path = '/src/lib/stores/character.svelte.ts';
			const { characterStore } = await import(/* @vite-ignore */ path);
			characterStore.setAppMode('companion');
			characterStore.updatePersona({ name: 'A character with a very long display name' });
			Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 420 });
			window.visualViewport!.dispatchEvent(new Event('resize'));
		});
		const trigger = page.getByRole('button', { name: 'Companion stats', exact: true });
		await expect
			.poll(async () => {
				const box = (await trigger.boundingBox())!;
				return box.y + box.height;
			})
			.toBeLessThanOrEqual(420);
		await trigger.click();
		const panel = page.getByRole('dialog', { name: 'Companion stats' });
		await expect(panel).toBeVisible();
		await expect(panel.getByRole('region', { name: 'Relationship stats' })).toHaveCount(0);
		await expect(panel.getByRole('region', { name: 'Character stats' })).toBeVisible();
		await expect(panel.getByRole('link', { name: 'Character settings' })).toBeVisible();
		await expect(async () => {
			const box = (await panel.boundingBox())!;
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.y + box.height).toBeLessThanOrEqual((await trigger.boundingBox())!.y);
		}).toPass({ timeout: 5000 });
		const details = panel.getByRole('region', { name: 'Stats details' });
		await details.focus();
		await details.press('End');
		await expect.poll(() => details.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
		await snap(page, `${mode}-short-stats.png`, { animations: 'disabled' });
		await page.evaluate(async () => {
			const path = '/src/lib/stores/photomode.svelte.ts';
			(await import(/* @vite-ignore */ path)).photomodeStore.enter();
		});
		const photo = page.getByRole('region', { name: 'Photo mode' });
		await expect(photo).toBeVisible();
		await expect(panel).not.toBeVisible();
		await expect(page.locator('.companion-stage-art')).toHaveCount(0);
		await expect(page.locator('.stage-container canvas')).toBeVisible();
		await photo.getByRole('button', { name: 'Exit photo mode' }).click();
		await expect(photo).not.toBeVisible();
		await expect(page.locator('.companion-stage-art')).toBeVisible();
		await trigger.click();
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel).not.toBeVisible();
		await page.getByRole('button', { name: 'Open photo mode' }).click();
		await expect(photo).toBeVisible();
	});
}
