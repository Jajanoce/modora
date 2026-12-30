import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

// T6d (S4a point 4): WebKitGTK composites the stage-colored radial vignette
// (.companion-stage-grid::after) with 1-level rounding bands centered inside the
// stage, which reads as faint dark rings across the Night background. The Night
// grid fade therefore lives in a mask on the grid itself; Day is untouched.
const VIEWPORT = { width: 1280, height: 800 };

async function stageBox(page: Page) {
	const box = await page.locator('.stage-container').boundingBox();
	if (!box) throw new Error('stage not visible');
	return box;
}

async function clipStats(page: Page, clip: { x: number; y: number; width: number; height: number }) {
	const png = await page.screenshot({ clip, animations: 'disabled' });
	return page.evaluate(async (b64) => {
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
		const canvas = document.createElement('canvas');
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(bitmap, 0, 0);
		const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		const colors = new Map<string, number>();
		for (let i = 0; i < data.length; i += 4) {
			const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
			colors.set(key, (colors.get(key) ?? 0) + 1);
		}
		return { width: canvas.width, height: canvas.height, colors: [...colors.entries()].sort((a, b) => b[1] - a[1]) };
	}, png.toString('base64'));
}

async function stageGridLineLuminance(page: Page, box: { x: number; y: number; width: number; height: number }) {
	// Capture one row across the stage to compare a central grid line with one near the edge.
	const png = await page.screenshot({
		clip: { x: box.x, y: box.y + 440, width: box.width, height: 1 },
		animations: 'disabled'
	});
	return page.evaluate(async (b64) => {
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
		const canvas = document.createElement('canvas');
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(bitmap, 0, 0);
		const row = ctx.getImageData(0, 0, canvas.width, 1).data;
		const lum = (x: number) => {
			const i = x * 4;
			return 0.2126 * row[i] + 0.7152 * row[i + 1] + 0.0722 * row[i + 2];
		};
		const peak = (center: number, radius: number) => {
			let best = 0;
			for (let x = Math.max(0, center - radius); x <= Math.min(canvas.width - 1, center + radius); x += 1) {
				best = Math.max(best, lum(x));
			}
			return best;
		};
		return { centerLine: peak(431, 3), edgeLine: peak(47, 3), base: lum(70) };
	}, png.toString('base64'));
}

test('T6d Night grid fade uses a grid mask, no stage-colored overlay, and keeps corner arcs', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');

	const grid = page.locator('.companion-stage-grid');
	await expect(grid).toBeVisible();
	await expect(page.locator('.companion-stage-art')).toHaveCSS('background-color', 'rgb(26, 26, 24)');

	const styles = await grid.evaluate((el) => {
		const after = getComputedStyle(el, '::after');
		const self = getComputedStyle(el);
		return {
			afterContent: after.content,
			afterBackgroundImage: after.backgroundImage,
			maskImage: self.maskImage,
			webkitMaskImage: self.webkitMaskImage
		};
	});
	// The stage-colored ::after overlay is what WebKitGTK quantizes into rings.
	expect(styles.afterContent).toBe('none');
	expect(styles.afterBackgroundImage).toBe('none');
	// The same radial grid fade is preserved as a mask on the grid lines alone.
	const mask = styles.maskImage !== 'none' ? styles.maskImage : styles.webkitMaskImage;
	expect(mask).toContain('radial-gradient');
	expect(mask).toContain('50% 55%');
	expect(mask).toContain('30%');
	expect(mask).toContain('0.3');

	const box = await stageBox(page);
	const flat = await clipStats(page, { x: box.x + 60, y: box.y + 60, width: 20, height: 20 });
	expect(flat.colors).toEqual([['26,26,24', 400]]);

	// The fade still dims grid lines toward the edge while keeping them in the center.
	const gridLines = await stageGridLineLuminance(page, box);
	expect(gridLines.centerLine - gridLines.base).toBeGreaterThan(2);
	expect(gridLines.centerLine - gridLines.edgeLine).toBeGreaterThan(1);

	const tr = page.locator('.z-stage-arcs--tr');
	const bl = page.locator('.z-stage-arcs--bl');
	await expect(tr).toBeVisible();
	await expect(bl).toBeVisible();
	await expect(tr.locator('circle')).toHaveCount(3);
	await expect(bl.locator('circle')).toHaveCount(3);
	await expect(bl.locator('path')).toHaveCount(1);
	await expect(tr.locator('circle').first()).toHaveCSS('stroke', 'rgba(236, 234, 228, 0.17)');
	await expect(bl.locator('path')).toHaveCSS('stroke', 'rgb(255, 90, 31)');
});

test('T6d Day grid vignette and background stay unchanged', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');

	const grid = page.locator('.companion-stage-grid');
	await expect(grid).toBeVisible();
	await expect(page.locator('.companion-stage-art')).toHaveCSS('background-color', 'rgb(243, 242, 238)');

	const styles = await grid.evaluate((el) => {
		const after = getComputedStyle(el, '::after');
		const self = getComputedStyle(el);
		return {
			afterContent: after.content,
			afterOpacity: after.opacity,
			afterBackgroundImage: after.backgroundImage,
			maskImage: self.maskImage,
			webkitMaskImage: self.webkitMaskImage
		};
	});
	expect(styles.afterContent).toBe('""');
	expect(styles.afterOpacity).toBe('0.7');
	expect(styles.afterBackgroundImage).toContain('radial-gradient');
	expect(styles.afterBackgroundImage).toContain('50% 55%');
	expect(styles.afterBackgroundImage).toContain('rgb(243, 242, 238)');
	expect(styles.maskImage).toBe('none');
	expect(styles.webkitMaskImage).toBe('none');

	const box = await stageBox(page);
	const flat = await clipStats(page, { x: box.x + 60, y: box.y + 60, width: 20, height: 20 });
	expect(flat.colors).toEqual([['243,242,238', 400]]);

	await expect(page.locator('.z-stage-arcs--tr')).toBeVisible();
	await expect(page.locator('.z-stage-arcs--bl')).toBeVisible();
	await expect(page.locator('.z-stage-arcs--tr circle').first()).toHaveCSS('stroke', 'rgba(22, 22, 21, 0.26)');
});
