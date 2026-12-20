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
		await expect(art).toHaveCSS('background-size', '40px 40px, 40px 40px');
		const plate = art.locator('.companion-avatar-plate');
		await expect(plate).toHaveCSS('border-top-width', '2px');
		await expect(page.locator('.companion-stage-name')).toHaveText('Modora');
		const markBox = (await art.locator('.companion-stage-hanko').boundingBox())!;
		const wake = page.getByRole('button', { name: /Turn off keep screen awake/ });
		await expect(wake).toBeVisible();
		const wakeBox = (await wake.boundingBox())!;
		expect(markBox.x + markBox.width).toBeLessThanOrEqual(wakeBox.x);
		const plateBox = (await plate.boundingBox())!;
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
		if (size === 'desktop') expect(markBox.x + markBox.width).toBeLessThanOrEqual(plateBox.x);
		else {
			const controls = await page.locator('.top-left-buttons button, .top-right-buttons button')
				.filter({ visible: true }).all();
			expect(controls.length).toBeGreaterThanOrEqual(6);
			for (const control of controls) {
				const box = (await control.boundingBox())!;
				expect(plateBox.y).toBeGreaterThanOrEqual(box.y + box.height);
				expect(markBox.y).toBeGreaterThanOrEqual(box.y + box.height);
			}
			expect(plateBox.y).toBeGreaterThanOrEqual(markBox.y + markBox.height);
			// Base Companion uses the full viewport width at this breakpoint.
			const sceneBox = (await canvas.boundingBox())!;
			expect(sceneBox.width).toBe(width);
			expect(plateBox.width).toBe(sceneBox.width);
			expect(plateBox.y).toBe(sceneBox.y);
			expect(plateBox.height).toBe(sceneBox.height);
			await expect(page.locator('.stage-container .vrm-stage')).toHaveCSS('mask-image', 'none');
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
