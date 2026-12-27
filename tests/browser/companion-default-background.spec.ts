import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openApp } from './helpers';

const VIEWPORT = { width: 1280, height: 800 };
const EVIDENCE_DIR = join(process.env.TMPDIR || '/tmp', 'modora-companion-default-bg');

async function waitForScene(page: Page) {
	const canvas = page.locator('.stage-container canvas').first();
	await expect(canvas).toBeVisible();
	await expect.poll(() => canvas.evaluate((el) => el.getAttribute('data-engine'))).toContain('three.js');
	return canvas;
}

async function canvasSample(page: Page) {
	return page.evaluate(() => {
		const canvas = document.querySelector('.stage-container canvas') as HTMLCanvasElement | null;
		if (!canvas || canvas.height < 4) return null;
		const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
		if (!gl) return null;
		const pixel = new Uint8Array(4);
		gl.readPixels(4, canvas.height - 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
		return {
			alpha: pixel[3],
			contextAlpha: gl.getContextAttributes()?.alpha === true
		};
	});
}

// E2E skips the avatar, which fades .vrm-stage to opacity 0. Production shows
// that canvas once the model is ready, so reveal it before sampling the composite.
async function revealCanvas(page: Page) {
	await page.evaluate(() => {
		const stage = document.querySelector('.vrm-stage');
		if (stage instanceof HTMLElement) {
			stage.style.setProperty('opacity', '1', 'important');
			stage.style.setProperty('filter', 'none', 'important');
		}
	});
}

async function stageArtPixelCount(page: Page) {
	await revealCanvas(page);
	const art = page.locator('.companion-stage-art');
	const box = await art.boundingBox();
	if (!box) return 0;
	const png = await page.screenshot({
		animations: 'disabled',
		clip: { x: box.x + 40, y: box.y + 140, width: 96, height: 96 }
	});
	return page.evaluate(async (bytes) => {
		const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
		const scratch = document.createElement('canvas');
		scratch.width = bitmap.width;
		scratch.height = bitmap.height;
		const ctx = scratch.getContext('2d');
		if (!ctx) return 0;
		ctx.drawImage(bitmap, 0, 0);
		const { data } = ctx.getImageData(0, 0, scratch.width, scratch.height);
		const probe = document.createElement('span');
		probe.style.backgroundColor = 'var(--z-stage)';
		document.documentElement.appendChild(probe);
		const flat = getComputedStyle(probe).backgroundColor.match(/\d+/g)?.map(Number) ?? [];
		probe.remove();
		let differ = 0;
		for (let i = 0; i < data.length; i += 4) {
			if (
				Math.abs(data[i] - (flat[0] ?? 0)) > 2 ||
				Math.abs(data[i + 1] - (flat[1] ?? 0)) > 2 ||
				Math.abs(data[i + 2] - (flat[2] ?? 0)) > 2
			) differ += 1;
		}
		return differ;
	}, [...png]);
}

async function captureCorner(page: Page) {
	return page.evaluate(async () => {
		const path = '/src/lib/stores/photomode.svelte.ts';
		const { photomodeStore } = await import(/* @vite-ignore */ path);
		const blob = await photomodeStore.capture(1);
		if (!blob) return null;
		const bitmap = await createImageBitmap(blob);
		const scratch = document.createElement('canvas');
		scratch.width = bitmap.width;
		scratch.height = bitmap.height;
		const ctx = scratch.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(bitmap, 0, 0);
		const pixel = ctx.getImageData(8, 8, 1, 1).data;
		const probe = document.createElement('span');
		probe.style.backgroundColor = 'var(--bg-page)';
		document.documentElement.appendChild(probe);
		const expected = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return { r: pixel[0], g: pixel[1], b: pixel[2], a: pixel[3], expected };
	});
}

function parseRgb(color: string) {
	const parts = color.match(/\d+/g)?.map(Number) ?? [];
	return { r: parts[0] ?? -1, g: parts[1] ?? -1, b: parts[2] ?? -1 };
}

test('default scene background leaves the stage art visible and capture stays opaque', async ({ page }) => {
	test.setTimeout(90_000);
	mkdirSync(EVIDENCE_DIR, { recursive: true });
	await page.setViewportSize(VIEWPORT);
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		chatWindowSplit: '70-30',
		sceneBackground: { type: 'default' }
	});

	for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await expect(page.locator('.companion-stage-grid')).toBeVisible();
		await expect(page.locator('.z-stage-arcs--tr')).toBeVisible();
		await expect(page.locator('.z-stage-arcs--bl')).toBeVisible();
		await expect(page.locator('.photo-bg-layer')).toHaveCount(0);
		const canvas = await waitForScene(page);
		const attrs = await canvas.evaluate((el: HTMLCanvasElement) => el.getContext('webgl2')?.getContextAttributes() ?? null);
		expect(attrs?.alpha, `${theme} renderer alpha`).toBe(true);

		// Give the opaque plate time to attach if Scene still mounts it.
		const started = Date.now();
		await expect.poll(async () => {
			const sample = await canvasSample(page);
			if (!sample || Date.now() - started < 400) return -1;
			return sample.alpha;
		}, { timeout: 8_000 }).toBe(0);

		await expect.poll(() => stageArtPixelCount(page), { timeout: 8_000 }).toBeGreaterThan(8);

		const shot = await captureCorner(page);
		expect(shot, `${theme} capture`).not.toBeNull();
		const expected = parseRgb(shot!.expected);
		expect(shot!.a, `${theme} capture alpha`).toBe(255);
		expect(shot, `${theme} capture color`).toMatchObject(expected);
		expect(shot!.r + shot!.g + shot!.b, `${theme} capture is not black`).toBeGreaterThan(0);

		await revealCanvas(page);
		const evidence = join(EVIDENCE_DIR, `companion-${theme}-default-bg.png`);
		await page.screenshot({ path: evidence, animations: 'disabled' });
		console.log(`evidence screenshot: ${evidence}`);
	}
});

test('non-default scene background still composites its own plate', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		chatWindowSplit: '70-30',
		sceneBackground: { type: 'solid', value: '#ffffff' }
	});
	await expect(page.locator('.companion-stage-grid')).toHaveCount(0);
	await expect(page.locator('.photo-bg-layer')).toBeVisible();
	await expect(page.locator('.photo-bg-layer')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
	await waitForScene(page);
	await expect.poll(async () => (await canvasSample(page))?.alpha ?? -1).toBe(0);
	const shot = await captureCorner(page);
	expect(shot).toMatchObject({ r: 255, g: 255, b: 255, a: 255 });
});

test('photo-mode non-room override still composites its own background', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		sceneBackground: { type: 'default' }
	});
	await waitForScene(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/photomode.svelte.ts';
		const { photomodeStore } = await import(/* @vite-ignore */ path);
		photomodeStore.enter();
		photomodeStore.setBackground({ type: 'solid', value: '#ff00aa' });
	});
	await expect(page.locator('.companion-stage-art')).toHaveCount(0);
	await expect(page.locator('.photo-bg-layer')).toBeVisible();
	await expect.poll(async () => (await canvasSample(page))?.alpha ?? -1).toBe(0);
	const shot = await captureCorner(page);
	expect(shot).toMatchObject({ r: 255, g: 0, b: 170, a: 255 });
});
