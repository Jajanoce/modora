import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';
const VIEWPORT = { width: 1280, height: 800 };
const VIEWPORT_SIZE = { width: 390, height: 844 };
async function captureThemes(page: Page, dir: string, name: string) {
	for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await page.screenshot({ path: `${dir}/companion-${theme}-${name}.png`, animations: 'disabled' });
	}
}
for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
	test(`T9g stage grid, arcs and badge match S13 in ${theme}`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9G_CAPTURES;
		test.setTimeout(captureDir ? 300_000 : 60_000);
		await page.setViewportSize(VIEWPORT);
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		const arcLine = scheme === 'light' ? 'rgba(22, 22, 21, 0.26)' : 'rgba(236, 234, 228, 0.17)';
		const stageTone = scheme === 'light' ? 'rgb(243, 242, 238)' : 'rgb(26, 26, 24)';
		const art = page.locator('.companion-stage-art');
		await expect(art).toHaveAttribute('aria-hidden', 'true');
		await expect(art).toHaveCSS('pointer-events', 'none');
		await expect(art.locator('a, button, [tabindex]')).toHaveCount(0);
		await expect(art.locator('.z-rings, .z-seg-rings')).toHaveCount(0);
		const grid = art.locator('.companion-stage-grid');
		await expect(grid).toBeVisible();
		await expect(grid).toHaveCSS('background-size', '192px 192px, 192px 192px, 48px 48px, 48px 48px');
		await expect(grid).toHaveCSS('background-position', '-1px -1px, -1px -1px, -1px -1px, -1px -1px');
		const gridImage = await grid.evaluate((el) => getComputedStyle(el).backgroundImage);
		expect(gridImage.match(/linear-gradient/g)).toHaveLength(4);
		const gridColors = [...gridImage.matchAll(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)]
			.map(([, r, g, b, a]) => ({ r: Number(r), g: Number(g), b: Number(b), a: Number(a) }));
		const channel = scheme === 'light' ? [22, 22, 21] : [236, 234, 228];
		const tones = scheme === 'light' ? [0.06, 0.11] : [0.034, 0.06];
		for (const tone of tones) {
			expect(gridColors.some((color) => color.r === channel[0] && color.g === channel[1] &&
				color.b === channel[2] && Math.abs(color.a - tone) < 0.002), `grid tone ${tone}`).toBe(true);
		}
		const vignette = await grid.evaluate((el) => {
			const css = getComputedStyle(el, '::after');
			const self = getComputedStyle(el);
			return {
				content: css.content,
				image: css.backgroundImage,
				opacity: css.opacity,
				mask: self.maskImage !== 'none' ? self.maskImage : self.webkitMaskImage
			};
		});
		if (scheme === 'light') {
			expect(vignette.opacity).toBe('0.7');
			expect(vignette.image).toContain('radial-gradient(at 50% 55%');
			expect(vignette.image).toContain(stageTone);
			expect(vignette.mask).toBe('none');
		} else {
			// Night fades the grid with a mask; no stage-colored overlay to band in WebKitGTK.
			expect(vignette.content).toBe('none');
			expect(vignette.image).toBe('none');
			expect(vignette.mask).toContain('radial-gradient(at 50% 55%');
			expect(vignette.mask).toContain('rgba(0, 0, 0, 0.3)');
			expect(vignette.mask).not.toContain(stageTone);
		}
		await expect(page.locator('.photo-bg-layer')).toHaveCount(0);
		const tr = art.locator('.z-stage-arcs--tr');
		await expect(tr).toHaveAttribute('width', '340');
		await expect(tr).toHaveAttribute('height', '340');
		await expect(tr).toHaveAttribute('viewBox', '0 0 340 340');
		await expect(tr).toHaveAttribute('aria-hidden', 'true');
		await expect(tr).toHaveAttribute('focusable', 'false');
		await expect(tr).toHaveCSS('position', 'absolute');
		await expect(tr).toHaveCSS('top', '0px');
		await expect(tr).toHaveCSS('right', '0px');
		await expect(tr).toHaveCSS('pointer-events', 'none');
		const trCircles = tr.locator('circle');
		await expect(trCircles).toHaveCount(3);
		for (const [index, radius] of ['140', '224', '308'].entries()) {
			const circle = trCircles.nth(index);
			await expect(circle).toHaveAttribute('cx', '340');
			await expect(circle).toHaveAttribute('cy', '0');
			await expect(circle).toHaveAttribute('r', radius);
			await expect(circle).toHaveAttribute('fill', 'none');
			await expect(circle).toHaveAttribute('stroke', 'var(--arc-line)');
			await expect(circle).toHaveAttribute('stroke-width', '1.4');
			await expect(circle).toHaveAttribute('stroke-dasharray', '8 8');
			await expect(circle).toHaveCSS('stroke', arcLine);
			await expect(circle).toHaveCSS('stroke-width', '1.4px');
			await expect(circle).toHaveCSS('stroke-dasharray', '8px, 8px');
		}
		const bl = art.locator('.z-stage-arcs--bl');
		await expect(bl).toHaveAttribute('width', '300');
		await expect(bl).toHaveAttribute('height', '300');
		await expect(bl).toHaveAttribute('viewBox', '0 0 300 300');
		await expect(bl).toHaveAttribute('aria-hidden', 'true');
		await expect(bl).toHaveAttribute('focusable', 'false');
		await expect(bl).toHaveCSS('position', 'absolute');
		await expect(bl).toHaveCSS('bottom', '0px');
		await expect(bl).toHaveCSS('left', '0px');
		await expect(bl).toHaveCSS('pointer-events', 'none');
		const blCircles = bl.locator('circle');
		await expect(blCircles).toHaveCount(3);
		for (const [index, radius] of ['80', '156', '232'].entries()) {
			const circle = blCircles.nth(index);
			await expect(circle).toHaveAttribute('cx', '0');
			await expect(circle).toHaveAttribute('cy', '300');
			await expect(circle).toHaveAttribute('r', radius);
			await expect(circle).toHaveAttribute('fill', 'none');
			await expect(circle).toHaveAttribute('stroke', 'var(--arc-line)');
			await expect(circle).toHaveAttribute('stroke-width', '1.2');
			await expect(circle).toHaveCSS('stroke', arcLine);
			await expect(circle).toHaveCSS('stroke-width', '1.2px');
			expect(await circle.getAttribute('stroke-dasharray')).toBeNull();
		}
		const orangeArc = bl.locator('path');
		await expect(orangeArc).toHaveCount(1);
		await expect(orangeArc).toHaveAttribute('d', 'M 0 68 A 232 232 0 0 1 232 300');
		await expect(orangeArc).toHaveAttribute('fill', 'none');
		await expect(orangeArc).toHaveAttribute('stroke', '#FF5A1F');
		await expect(orangeArc).toHaveAttribute('stroke-opacity', '.6');
		await expect(orangeArc).toHaveAttribute('stroke-width', '1.6');
		await expect(orangeArc).toHaveCSS('stroke', 'rgb(255, 90, 31)');
		await expect(orangeArc).toHaveCSS('stroke-opacity', '0.6');
		await expect(orangeArc).toHaveCSS('stroke-width', '1.6px');

		await expect(page.locator('.companion-stage-badge, .z-hanko')).toHaveCount(0);

		const inert = await page.evaluate(() => {
			const stage = document.querySelector('.stage-container')!.getBoundingClientRect();
			const probes = [
				{ x: stage.right - 150, y: stage.top + 140 },
				{ x: stage.left + 150, y: stage.bottom - 140 }
			];
			return probes.map(({ x, y }) => {
				const hit = document.elementFromPoint(x, y);
				return Boolean(hit?.closest('.companion-stage-art, .z-stage-arcs'));
			});
		});
		expect(inert).toEqual([false, false]);

		const stageBox = (await page.locator('.stage-container').boundingBox())!;
		const canvasBox = (await page.locator('.stage-container canvas').first().boundingBox())!;
		expect(Math.abs(canvasBox.width - stageBox.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(canvasBox.height - stageBox.height)).toBeLessThanOrEqual(1);

		if (captureDir) await captureThemes(page, captureDir, '70-30-dock-right');
	});
}

test('S19 stage has no cat badge in any split and Immersive', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' });
	const button = page.locator('.split-btn');
	for (const split of ['full', '50-50', '70-30'] as const) {
		if (split !== 'full') await button.click();
		await expect(button).toHaveAttribute('data-state', split);
		await expect(page.locator('.companion-stage-badge, .z-hanko')).toHaveCount(0);
	}
	await openApp(page, { chatDisplayMode: 'bubble', sidebarPosition: 'right', chatWindowSplit: '50-50' });
	await expect(page.locator('.split-btn')).toHaveCount(0);
	await expect(page.locator('.companion-stage-badge, .z-hanko')).toHaveCount(0);
});

test('T9g non-default scene background still overrides the default stage grid', async ({ page }) => {
	const captureDir = process.env.MODORA_T9G_CAPTURES;
	test.setTimeout(captureDir ? 240_000 : 75_000);
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '50-50' });
	const grid = page.locator('.companion-stage-grid');
	const layer = page.locator('.photo-bg-layer');
	await expect(grid).toBeVisible();
	await expect(layer).toHaveCount(0);

	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const panel = page.getByRole('dialog', { name: 'Camera settings' });
	await expect(panel).toBeVisible();

	await panel.getByRole('button', { name: 'White', exact: true }).click();
	await expect(grid).toHaveCount(0);
	await expect(layer).toBeVisible();
	await expect(layer).toHaveCSS('background-color', 'rgb(255, 255, 255)');

	await panel.getByRole('button', { name: 'Mist', exact: true }).click();
	await expect(grid).toHaveCount(0);
	await expect(layer).toHaveCSS('background-image', /linear-gradient/);
	if (captureDir) {
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await captureThemes(page, captureDir, 'background-mist');
		await page.getByRole('button', { name: 'Controls', exact: true }).click();
		await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
		await expect(panel).toBeVisible();
	}

	await panel.getByRole('button', { name: 'Dots', exact: true }).click();
	await expect(grid).toHaveCount(0);
	await expect(layer).toHaveCSS('background-image', /url\(/);

	await panel.getByRole('button', { name: 'Modora grid', exact: true }).click();
	await expect(grid).toBeVisible();
	await expect(layer).toHaveCount(0);

	await panel.getByRole('button', { name: 'White', exact: true }).click();
	await panel.getByRole('button', { name: 'Default', exact: true }).click();
	await expect(grid).toBeVisible();
	await expect(layer).toHaveCount(0);

	// Narrow companion keeps the stage and has no cat badge.
	await page.setViewportSize(VIEWPORT_SIZE);
	await expect(page.locator('.companion-stage-badge, .z-hanko')).toHaveCount(0);
});
