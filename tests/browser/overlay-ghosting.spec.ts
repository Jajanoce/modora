import { expect, test, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type TestWindow = Window & {
	__MODORA_PLATFORM_WORKAROUNDS__?: { webkitCompositing?: boolean };
};

async function setWorkarounds(page: Page, flags: { webkitCompositing: boolean }) {
	await page.addInitScript((value) => {
		(window as TestWindow).__MODORA_PLATFORM_WORKAROUNDS__ = value;
	}, flags);
}

// Simulates a Tauri IPC lookup that never settles: only platform_workarounds is
// left pending, while the minimal event/window stubs keep overlay startup alive.
async function setPendingPlatformLookup(page: Page) {
	await page.addInitScript(() => {
		const never = new Promise<never>(() => {});
		let nextCallback = 1;
		(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label: 'overlay' } },
			invoke: (command: string) => {
				if (command === 'platform_workarounds') return never;
				if (command === 'plugin:event|listen') return Promise.resolve(1);
				return Promise.resolve(null);
			},
			transformCallback: () => nextCallback++,
			unregisterCallback: () => {},
			convertFileSrc: (path: string) => path
		};
		(window as Window & { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ =
			{ unregisterListener: () => {} };
	});
}

async function waitForRenderer(canvas: Locator) {
	await expect
		.poll(() => canvas.evaluate((el) => el.getAttribute('data-engine')))
		.toContain('three.js');
}

async function contextAttributes(canvas: Locator) {
	return canvas.evaluate((el: HTMLCanvasElement) => {
		const gl = el.getContext('webgl2');
		return gl?.getContextAttributes() ?? null;
	});
}

async function openOverlay(page: Page) {
	await page.goto('/overlay');
	await waitForHydration(page);
	const canvas = page.locator('.scene-container canvas').first();
	await expect(canvas).toBeVisible();
	await waitForRenderer(canvas);
	return canvas;
}

type CaptureSummary = {
	width: number;
	height: number;
	blobSize: number;
	covered: number;
	maxAlpha: number;
	point: { x: number; y: number };
	alphaAtPoint?: number;
};

const SENTINEL_PREVIEW = 'data:image/png;base64,SENTINEL';

// Strip the embedded VRM 0.x preview so VrmModel takes its 3D-render fallback.
function stripEmbeddedThumbnail(glb: Buffer): Buffer {
	const jsonLength = glb.readUInt32LE(12);
	const jsonEnd = 20 + jsonLength;
	const json = JSON.parse(glb.subarray(20, jsonEnd).toString('utf8'));
	if (json.extensions?.VRM?.meta) delete json.extensions.VRM.meta.texture;
	if (json.extensions?.VRMC_vrm?.meta) delete json.extensions.VRMC_vrm.meta.thumbnailImage;
	const newJson = Buffer.from(JSON.stringify(json), 'utf8');
	const paddedLength = Math.ceil(newJson.length / 4) * 4;
	const remaining = glb.subarray(jsonEnd);
	const totalLength = 20 + paddedLength + remaining.length;
	const out = Buffer.alloc(totalLength);
	glb.copy(out, 0, 0, 12);
	out.writeUInt32LE(totalLength, 8);
	out.writeUInt32LE(paddedLength, 12);
	out.writeUInt32LE(0x4e4f534a, 16);
	newJson.copy(out, 20);
	out.fill(0x20, 20 + newJson.length, 20 + paddedLength);
	remaining.copy(out, 20 + paddedLength);
	return out;
}

async function resetActivePreview(page: Page, dataUrl: string) {
	await expect
		.poll(
			async () => {
				try {
					return await page.evaluate(async (sentinel) => {
						const path = '/src/lib/stores/vrm-gallery.svelte.ts';
						const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
						if (!vrmGalleryStore.activeModelId) return false;
						await vrmGalleryStore.setModelPreview(vrmGalleryStore.activeModelId, sentinel);
						return true;
					}, dataUrl);
				} catch {
					// A transient dev-server reload destroys the execution context.
					return false;
				}
			},
			{ timeout: 20_000 }
		)
		.toBe(true);
}

async function previewAlpha(page: Page, dataUrl: string | null) {
	return page.evaluate(async (url) => {
		if (!url) return { width: 0, height: 0, opaque: 0 };
		const img = new Image();
		img.src = url;
		await img.decode();
		const canvas = document.createElement('canvas');
		canvas.width = img.naturalWidth || img.width;
		canvas.height = img.naturalHeight || img.height;
		const ctx = canvas.getContext('2d');
		if (!ctx) return { width: 0, height: 0, opaque: 0 };
		ctx.drawImage(img, 0, 0);
		const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		let opaque = 0;
		for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque += 1;
		return { width: canvas.width, height: canvas.height, opaque };
	}, dataUrl);
}

async function captureOverlay(
	page: Page,
	point?: { x: number; y: number }
): Promise<CaptureSummary | null> {
	return page.evaluate(async (samplePoint) => {
		const path = '/src/lib/stores/photomode.svelte.ts';
		const { photomodeStore } = await import(/* @vite-ignore */ path);
		photomodeStore.setBackground({ type: 'transparent' });
		const blob = await photomodeStore.capture(1);
		if (!blob) return null;
		const bitmap = await createImageBitmap(blob);
		const scratch = document.createElement('canvas');
		scratch.width = bitmap.width;
		scratch.height = bitmap.height;
		const ctx = scratch.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(bitmap, 0, 0);
		const { data, width, height } = ctx.getImageData(0, 0, scratch.width, scratch.height);
		let covered = 0;
		let maxAlpha = 0;
		let point = { x: 0, y: 0 };
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const alpha = data[(y * width + x) * 4 + 3];
				if (alpha > 0) covered += 1;
				if (alpha > maxAlpha) {
					maxAlpha = alpha;
					point = { x, y };
				}
			}
		}
		const summary: CaptureSummary = {
			width,
			height,
			blobSize: blob.size,
			covered,
			maxAlpha,
			point
		};
		if (samplePoint) {
			summary.alphaAtPoint = data[(samplePoint.y * width + samplePoint.x) * 4 + 3];
		}
		return summary;
	}, point ?? null);
}

test('overlay keeps preserveDrawingBuffer when webkitCompositing is not flagged', async ({
	page
}) => {
	await openApp(page);
	const canvas = await openOverlay(page);
	const attrs = await contextAttributes(canvas);
	expect(attrs).not.toBeNull();
	expect(attrs!.preserveDrawingBuffer).toBe(true);
	expect(attrs!.alpha).toBe(true);
});

test('overlay mounts with the legacy renderer when the workaround lookup never settles', async ({
	page
}) => {
	await setPendingPlatformLookup(page);
	await page.goto('/overlay');
	await waitForHydration(page);
	const canvas = page.locator('.scene-container canvas').first();
	// The bounded lookup wait is 1.5 s; allow startup/rendering headroom while
	// still failing if mounting is left tied to the pending lookup.
	await expect(canvas).toBeVisible({ timeout: 6_000 });
	await waitForRenderer(canvas);
	const attrs = await contextAttributes(canvas);
	expect(attrs).not.toBeNull();
	expect(attrs!.preserveDrawingBuffer).toBe(true);
	expect(attrs!.alpha).toBe(true);
});

test('flagged overlay disables preserveDrawingBuffer while the main scene keeps it', async ({
	page
}) => {
	await setWorkarounds(page, { webkitCompositing: true });
	await openApp(page);
	const mainCanvas = page.locator('.stage-container canvas').first();
	await expect(mainCanvas).toBeVisible();
	await waitForRenderer(mainCanvas);
	const mainAttrs = await contextAttributes(mainCanvas);
	expect(mainAttrs).not.toBeNull();
	expect(mainAttrs!.preserveDrawingBuffer).toBe(true);

	const overlayCanvas = await openOverlay(page);
	const overlayAttrs = await contextAttributes(overlayCanvas);
	expect(overlayAttrs).not.toBeNull();
	expect(overlayAttrs!.preserveDrawingBuffer).toBe(false);
	expect(overlayAttrs!.premultipliedAlpha).toBe(true);
	expect(overlayAttrs!.alpha).toBe(true);
});

test('flagged overlay falls back to the legacy renderer when flagged context creation is rejected', async ({
	page
}) => {
	await setWorkarounds(page, { webkitCompositing: true });
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			type: string,
			attributes?: WebGLContextAttributes
		) {
			if (
				(type === 'webgl2' || type === 'webgl') &&
				attributes?.preserveDrawingBuffer === false
			) {
				return null;
			}
			return original.call(this, type, attributes as never);
		} as typeof HTMLCanvasElement.prototype.getContext;
	});
	await openApp(page);
	const canvas = await openOverlay(page);
	await expect(page.locator('.vrm-scene-fallback')).toHaveCount(0);
	const attrs = await contextAttributes(canvas);
	expect(attrs).not.toBeNull();
	expect(attrs!.preserveDrawingBuffer).toBe(true);
	expect(attrs!.alpha).toBe(true);
});

test(
	'flagged overlay clears previously covered avatar pixels and photo capture still renders',
	{ tag: '@avatar' },
	async ({ page }) => {
		test.setTimeout(120_000);
		await setWorkarounds(page, { webkitCompositing: true });
		await openApp(page);
		const canvas = await openOverlay(page);
		const attrs = await contextAttributes(canvas);
		expect(attrs).not.toBeNull();
		expect(attrs!.preserveDrawingBuffer).toBe(false);

		await expect
			.poll(async () => (await captureOverlay(page))?.covered ?? 0, { timeout: 20_000 })
			.toBeGreaterThan(100);
		const before = await captureOverlay(page);
		expect(before).not.toBeNull();
		expect(before!.blobSize).toBeGreaterThan(0);
		expect(before!.maxAlpha).toBeGreaterThan(200);
		const point = before!.point;

		await page.evaluate(async () => {
			const path = '/src/lib/stores/display.svelte.ts';
			const { displayStore } = await import(/* @vite-ignore */ path);
			displayStore.setCamera({ panX: 1.5 }, 'overlay');
		});

		await expect
			.poll(async () => (await captureOverlay(page, point))?.alphaAtPoint ?? -1, {
				timeout: 20_000
			})
			.toBe(0);
		const after = await captureOverlay(page, point);
		expect(after).not.toBeNull();
		expect(after!.blobSize).toBeGreaterThan(0);
		expect(after!.alphaAtPoint).toBe(0);
	}
);

test(
	'flagged overlay renders a non-empty fallback thumbnail without preserveDrawingBuffer',
	{ tag: '@avatar' },
	async ({ page }) => {
		test.setTimeout(120_000);
		await setWorkarounds(page, { webkitCompositing: true });
		await page.route('**/models/AvatarSample_B.vrm', async (route) => {
			const response = await route.fetch();
			const body = stripEmbeddedThumbnail(await response.body());
			await route.fulfill({ response, body });
		});
		await openApp(page);
		await resetActivePreview(page, SENTINEL_PREVIEW);
		await openOverlay(page);

		let previewUrl: string | null = null;
		await expect
			.poll(
				async () => {
					previewUrl = await page
						.evaluate(async () => {
							const path = '/src/lib/stores/vrm-gallery.svelte.ts';
							const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
							return vrmGalleryStore.getActiveModel()?.previewUrl ?? null;
						})
						.catch(() => SENTINEL_PREVIEW);
					return previewUrl;
				},
				{ timeout: 20_000 }
			)
			.not.toBe(SENTINEL_PREVIEW);
		expect(previewUrl).not.toBeNull();
		const thumbnail = await previewAlpha(page, previewUrl);
		expect(thumbnail.width).toBeGreaterThan(0);
		expect(thumbnail.opaque).toBeGreaterThan(100);
	}
);
