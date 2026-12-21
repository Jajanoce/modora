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
async function badgeContainment(page: Page) {
	return page.evaluate(() => {
		const stage = document.querySelector('.stage-container')!.getBoundingClientRect();
		const badge = document.querySelector('.companion-stage-badge .z-hanko')!.getBoundingClientRect();
		const split = document.querySelector('.split-btn')?.getBoundingClientRect();
		const round = (value: number) => Math.round(value * 100) / 100;
		return {
			width: round(badge.width),
			height: round(badge.height),
			top: round(badge.top - stage.top),
			right: round(stage.right - badge.right),
			inside: badge.left >= stage.left && badge.top >= stage.top &&
				badge.right <= stage.right && badge.bottom <= stage.bottom,
			overlapSplit: Boolean(split) && badge.left < split!.right && split!.left < badge.right &&
				badge.top < split!.bottom && split!.top < badge.bottom
		};
	});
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
		const ink = scheme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(236, 234, 228)';
		const plate = scheme === 'light' ? 'rgb(184, 179, 164)' : 'rgb(58, 57, 51)';
		const seam = scheme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(10, 10, 9)';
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
			return { image: css.backgroundImage, opacity: css.opacity };
		});
		expect(vignette.opacity).toBe('0.7');
		expect(vignette.image).toContain('radial-gradient(at 50% 55%');
		expect(vignette.image).toContain(stageTone);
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

		const badge = page.locator('.companion-stage-badge .z-hanko');
		await expect(badge).toBeVisible();
		await expect(badge).toHaveAttribute('aria-hidden', 'true');
		await expect(badge).toHaveCSS('pointer-events', 'none');
		await expect(badge.locator('button, a, [tabindex]')).toHaveCount(0);
		await expect(badge).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(badge).toHaveCSS('border-top', `1px solid ${ink}`);
		await expect(badge).toHaveCSS('outline-style', 'solid');
		await expect(badge).toHaveCSS('outline-width', '1px');
		await expect(badge).toHaveCSS('outline-color', 'rgb(255, 90, 31)');
		await expect(badge).toHaveCSS('outline-offset', '-5px');
		await expect(badge).toHaveCSS('box-shadow', `${plate} 3px 3px 0px 0px, ${seam} 4px 4px 0px 0px`);
		const glyph = badge.locator('svg');
		await expect(glyph).toHaveCount(1);
		await expect(glyph).toHaveAttribute('viewBox', '0 0 24 24');
		await expect(glyph).toHaveAttribute('aria-hidden', 'true');
		await expect(glyph).toHaveAttribute('focusable', 'false');
		await expect(glyph).toHaveCSS('width', '26px');
		await expect(glyph).toHaveCSS('height', '26px');
		await expect(glyph.locator('path')).toHaveAttribute('d', 'M3 8l3-5 3 4h6l3-4 3 5v10H3z');
		await expect(glyph.locator('path')).toHaveAttribute('fill', '#111110');
		await expect(glyph.locator('rect')).toHaveCount(3);
		expect(await glyph.locator('rect').evaluateAll((els) => els.map((el) =>
			[el.getAttribute('x'), el.getAttribute('y'), el.getAttribute('width'), el.getAttribute('height'), el.getAttribute('fill')]
		))).toEqual([
			['7', '11', '3', '3', '#FF5A1F'], ['14', '11', '3', '3', '#FF5A1F'], ['10', '16', '4', '2', '#ECEAE4']
		]);
		await expect(badge.locator('img')).toHaveCount(0);
		await expect.poll(() => badgeContainment(page)).toEqual({
			width: 42, height: 42, top: 14, right: 14, inside: true, overlapSplit: false
		});

		const inert = await page.evaluate(() => {
			const stage = document.querySelector('.stage-container')!.getBoundingClientRect();
			const badge = document.querySelector('.companion-stage-badge .z-hanko')!.getBoundingClientRect();
			const probes = [
				{ x: stage.right - 150, y: stage.top + 140 },
				{ x: stage.left + 150, y: stage.bottom - 140 },
				{ x: badge.left + badge.width / 2, y: badge.top + badge.height / 2 }
			];
			return probes.map(({ x, y }) => {
				const hit = document.elementFromPoint(x, y);
				return Boolean(hit?.closest('.companion-stage-art, .companion-stage-badge, .z-hanko, .z-stage-arcs'));
			});
		});
		expect(inert).toEqual([false, false, false]);

		const stageBox = (await page.locator('.stage-container').boundingBox())!;
		const canvasBox = (await page.locator('.stage-container canvas').first().boundingBox())!;
		expect(Math.abs(canvasBox.width - stageBox.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(canvasBox.height - stageBox.height)).toBeLessThanOrEqual(1);

		if (captureDir) await captureThemes(page, captureDir, '70-30-dock-right');
	});
}

test('T9g badge stays inside the avatar stage in every split and Immersive', async ({ page }) => {
	const captureDir = process.env.MODORA_T9G_CAPTURES;
	test.setTimeout(captureDir ? 300_000 : 120_000);
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const badge = page.locator('.companion-stage-badge .z-hanko');

	for (const side of ['right', 'left'] as const) {
		await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' });
		const button = page.locator('.split-btn');
		await expect(button).toBeVisible();
		for (const split of ['full', '50-50', '70-30'] as const) {
			if (split !== 'full') await button.click();
			await expect(button).toHaveAttribute('data-state', split);
			await expect.poll(() => badgeContainment(page)).toEqual({
				width: 42, height: 42, top: 14, right: 14, inside: true, overlapSplit: false
			});
			if (captureDir && (side === 'right' || split === '70-30'))
				await captureThemes(page, captureDir, `${split}-dock-${side}`);
		}
	}

	await openApp(page, { chatDisplayMode: 'bubble', sidebarPosition: 'right', chatWindowSplit: '50-50' });
	await expect(page.locator('.split-btn')).toHaveCount(0);
	await expect(badge).toBeVisible();
	await expect.poll(() => badgeContainment(page)).toEqual({
		width: 42, height: 42, top: 14, right: 14, inside: true, overlapSplit: false
	});
	if (captureDir) await captureThemes(page, captureDir, 'immersive');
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

	// Narrow companion keeps the badge inside the stage and inert.
	await page.setViewportSize(VIEWPORT_SIZE);
	await expect.poll(() => badgeContainment(page)).toEqual({
		width: 42, height: 42, top: 14, right: 14, inside: true, overlapSplit: false
	});
});
