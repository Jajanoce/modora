import { test, expect, type Page } from '@playwright/test';

type Box = { x: number; y: number; width: number; height: number };
import { openApp, snap, waitForHydration } from './helpers';

for (const [size, width, height] of [['desktop', 1280, 800], ['narrow', 390, 844]] as const) {
	test(`Companion stage is static and decorative at ${size}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
		await openApp(page, { chatDisplayMode: 'sidebar', keepScreenAwake: true });
		const art = page.locator('.companion-stage-art');
		await expect(art).toHaveAttribute('aria-hidden', 'true');
		await expect(art).toHaveCSS('pointer-events', 'none');
		await expect(art.locator('a, button, [tabindex]')).toHaveCount(0);
		await expect(art.locator('.z-stage-arcs--tr circle')).toHaveCount(3);
		await expect(art.locator('.z-stage-arcs--bl circle')).toHaveCount(3);
		await expect(art.locator('.z-stage-arcs--bl path')).toHaveCount(1);
		await expect(art.locator('.z-rings, .z-seg-rings')).toHaveCount(0);
		await expect(art).toHaveCSS('animation-name', 'none');
		const grid = art.locator('.companion-stage-grid');
		await expect(grid).toBeVisible();
		await expect(grid).toHaveCSS('background-size', '192px 192px, 192px 192px, 48px 48px, 48px 48px');
		await expect(grid).toHaveCSS('background-image', /linear-gradient.*linear-gradient.*linear-gradient.*linear-gradient/);
		const vignette = await grid.evaluate((el) => {
			const css = getComputedStyle(el, '::after');
			return { image: css.backgroundImage, opacity: css.opacity };
		});
		expect(vignette.image).toContain('radial-gradient(');
		expect(vignette.opacity).toBe('0.7');
		await expect(art.locator('.companion-avatar-plate')).toHaveCount(0);
		await expect(page.locator('.companion-stage-name')).toHaveText('Modora');
		const markBox = (await page.locator('.companion-stage-badge').boundingBox())!;
		const wake = page.getByRole('button', { name: /Turn off keep screen awake/ });
		await expect(wake).toBeVisible();
		const wakeBox = (await wake.boundingBox())!;
		expect(markBox.x).toBeGreaterThan(wakeBox.x + wakeBox.width);
		expect(overlaps(markBox, wakeBox)).toBe(false);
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
			await expect(page.locator('.split-btn')).toBeHidden();
			await expectComposerAligned(page);
			expect(sceneBox.width).toBe(width);
			expect(artBox.height).toBe(height);
			expect(sceneBox.y + sceneBox.height / 2).toBeCloseTo(height / 2, 0);
			const panel = page.getByRole('region', { name: 'Chat window' });
			await expect(panel.locator('.messages')).toBeHidden();
			await expect(panel.locator('.window-header')).toBeHidden();
			await expect(panel.locator('.z-rings').first()).toBeHidden();
			await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(panel).toHaveCSS('border-top-width', '0px');
			expect(sceneBox.y).toBeGreaterThanOrEqual(markBox.y + markBox.height);
			for (const control of await page.locator('.top-left-buttons button, .top-right-buttons button').filter({ visible: true }).all()) {
				const box = (await control.boundingBox())!;
				// The wake indicator clears every top control; the badge is inert and
				// stays inside the stage in the S13 top-right corner.
				expect(overlaps(wakeBox, box)).toBe(false);
				expect(control).toHaveCSS('pointer-events', 'auto');
			}
			const stageBox = (await page.locator('.stage-container').boundingBox())!;
			expect(markBox.x).toBeGreaterThanOrEqual(stageBox.x);
			expect(markBox.y).toBeGreaterThanOrEqual(stageBox.y);
			expect(markBox.x + markBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width);
			expect(markBox.y + markBox.height).toBeLessThanOrEqual(stageBox.y + stageBox.height);
		}
		const captureDir = process.env.MODORA_STAGE_CAPTURES;
		const badge = page.locator('.companion-stage-badge .z-hanko');
		for (const theme of ['day', 'night'] as const) {
			await page.evaluate((night) => document.documentElement.classList.toggle('dark', night), theme === 'night');
			const glyph = badge.locator('svg');
			await expect(glyph).toBeVisible();
			await expect(glyph).toHaveAttribute('viewBox', '0 0 24 24');
			await expect(glyph).toHaveAttribute('focusable', 'false');
			await expect(glyph).toHaveCSS('width', '26px');
			await expect(glyph).toHaveCSS('height', '26px');
			await expect(glyph.locator('path')).toHaveAttribute('d', 'M3 8l3-5 3 4h6l3-4 3 5v10H3z');
			expect(await glyph.locator('rect').evaluateAll((els) => els.map((el) => el.getAttribute('fill'))))
				.toEqual(['#FF5A1F', '#FF5A1F', '#ECEAE4']);
			await expect(badge.locator('img')).toHaveCount(0);
			if (captureDir) await page.screenshot({ path: `${captureDir}/companion-${theme}-${size}.png`, animations: 'disabled' });
		}
	});
}


// One split button cycles full avatar → 50/50 → 70/30 → full avatar.
// Its accessible name states the state the next activation opens.
const STAGE_SHARE = { '50-50': 0.5, '70-30': 0.7, full: 1 } as const;
type Split = keyof typeof STAGE_SHARE;
const SPLIT_LABEL: Record<Split, string> = {
	full: 'Full avatar → 50/50 split',
	'50-50': '50/50 split → 70/30 split',
	'70-30': '70/30 split → full avatar'
};
// Arrow points toward where the chat panel opens / to the avatar, mirrored with dock Left.
const SPLIT_ARROW: Record<Split, { right: string; left: string }> = {
	full: { right: 'chevron-left', left: 'chevron-right' },
	'50-50': { right: 'chevron-right', left: 'chevron-left' },
	'70-30': { right: 'chevron-right', left: 'chevron-left' }
};
const VIEWPORT = { width: 1280, height: 800 } as const;
// A 4px strip across one stage grid line (48px cells, origin -1px), under the top controls.
const GRID_PROBE = { x: 47, y: 55, width: 4, height: 1 } as const;
const GRID_LINE_RED = 0; // red byte of the first probed pixel, on the line
const GRID_CELL_RED = 8; // red byte of the third probed pixel, inside the cell
const MIN_GRID_LINE_DELTA = 5;

const splitButton = (page: Page) => page.locator('.split-btn');

async function openSplit(page: Page, split: Split, side: 'left' | 'right' = 'right', scheme?: 'light' | 'dark') {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce', ...(scheme ? { colorScheme: scheme } : {}) });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: split });
	const button = splitButton(page);
	await expect(button).toHaveCount(1);
	await expect(button).toHaveAccessibleName(SPLIT_LABEL[split]);
	return button;
}

async function captureCompanionThemes(page: Page, dir: string, name: string) {
	for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await page.screenshot({ path: `${dir}/companion-${theme}-${name}.png`, animations: 'disabled' });
	}
}

async function expectComposerAligned(page: Page) {
	const composer = page.locator('.chat-window .input-wrapper');
	await expect(composer).toBeVisible();
	const viewportWidth = page.viewportSize()!.width;
	// Read one layout per sample and wait for the resize to reach the renderer.
	await expect.poll(() => composer.evaluate((el, width) => {
		const frame = el.getBoundingClientRect();
		const left = document.querySelector('.top-left-buttons')!.getBoundingClientRect();
		const right = document.querySelector('.top-right-buttons')!.getBoundingClientRect();
		return {
			leftAlignment: frame.left - left.left,
			rightAlignment: frame.right - right.right,
			symmetry: frame.left - (width - frame.right),
		};
	}, viewportWidth)).toEqual({ leftAlignment: 0, rightAlignment: 0, symmetry: 0 });
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function contrast(fore: string, back: string) {
	const lum = (rgb: string) => rgb.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map((v) => v / 255)
		.map((s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4))
		.reduce((sum, s, i) => sum + s * [0.2126, 0.7152, 0.0722][i], 0);
	const [hi, lo] = [lum(fore), lum(back)].sort((a, b) => b - a);
	return (hi + 0.05) / (lo + 0.05);
}

test('the stage grid shows through the live avatar canvas', { tag: '@avatar' }, async ({ page }) => {
	await openSplit(page, '50-50');
	const pixels = await page.screenshot({ clip: GRID_PROBE });
	const [line, cell] = await page.evaluate(async ([base64, probe, bytes]) => {
		const image = new Image();
		image.src = `data:image/png;base64,${base64}`;
		await image.decode();
		const context = document.createElement('canvas').getContext('2d')!;
		context.drawImage(image, 0, 0);
		const { data } = context.getImageData(0, 0, probe.width, probe.height);
		return bytes.map((byte) => data[byte]);
	}, [pixels.toString('base64'), GRID_PROBE, [GRID_LINE_RED, GRID_CELL_RED]] as const);
	expect(Math.abs(cell - line)).toBeGreaterThan(MIN_GRID_LINE_DELTA);
});

for (const [split, share] of Object.entries(STAGE_SHARE) as [Split, number][]) {
	test(`${split} layout sizes the stage and keeps stats and photo mode usable`, { tag: '@avatar' }, async ({ page }) => {
		test.setTimeout(75_000);
		const button = await openSplit(page, split);
		const stage = page.locator('.stage-container');
		const canvas = stage.locator('canvas').first();
		const panel = page.getByRole('region', { name: 'Chat window' });
		await expect.poll(async () => (await stage.boundingBox())!.width / VIEWPORT.width).toBeCloseTo(share, 2);
		const scene = (await stage.boundingBox())!;
		const chat = (await panel.boundingBox())!;
		if (split === 'full') {
			await expect(page.locator('.layout-divider')).toHaveCount(0);
			await expect(button).toHaveAccessibleName(SPLIT_LABEL.full);
			const buttonBox = (await button.boundingBox())!;
			expect.soft(buttonBox.width).toBe(26);
			expect.soft(buttonBox.height).toBe(26);
			expect.soft(buttonBox.x + buttonBox.width).toBe(VIEWPORT.width - 10);
			await expect(panel).toHaveCSS('border-top-width', '0px');
			await expect(panel.locator('.messages')).toBeHidden();
			const dock = panel.locator('.input-dock');
			await expect(dock).toBeVisible();
			await expect(dock).toHaveCSS('max-width', '600px');
			const frame = (await dock.boundingBox())!;
			expect.soft(frame.width).toBe(600);
			expect.soft(frame.x + frame.width / 2).toBeCloseTo(VIEWPORT.width / 2, 0);
			expect(scene.width * scene.height).toBeGreaterThanOrEqual(0.9 * VIEWPORT.width * VIEWPORT.height);
			const busy = ['.chat-window .input-wrapper', '.top-left-buttons', '.top-right-buttons'];
			for (const selector of busy) expect(overlaps(buttonBox, (await page.locator(selector).boundingBox())!), selector).toBe(false);
		} else {
			await expect(button.locator('svg')).toHaveClass(new RegExp(`lucide-${SPLIT_ARROW[split].right}`));
			expect(chat.x).toBeCloseTo(scene.x + scene.width, 0);
			expect(chat.width / VIEWPORT.width).toBeCloseTo(1 - share, 2);
			const frame = (await panel.locator('.input-wrapper').boundingBox())!;
			expect.soft(frame.x - chat.x).toBeCloseTo(24, 0);
			expect.soft(chat.x + chat.width - frame.x - frame.width).toBeCloseTo(24, 0);
			const buttonBox = (await button.boundingBox())!;
			expect(buttonBox.x + buttonBox.width / 2).toBeCloseTo(chat.x, 0);
		}
		await expect.poll(() => canvas.evaluate((node) => {
			const el = node as HTMLCanvasElement;
			return Math.abs(el.width / el.height - el.clientWidth / el.clientHeight);
		})).toBeLessThan(0.01);
		expect((await canvas.boundingBox())!.width).toBe(scene.width);
		await page.getByRole('button', { name: 'Companion stats', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeVisible();
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Open photo mode' }).click();
		const photo = page.getByRole('region', { name: 'Photo mode' });
		await expect(photo).toBeVisible();
		await expect(splitButton(page)).toBeHidden();
		await photo.getByRole('button', { name: 'Exit photo mode' }).click();
		await expect(button).toBeVisible();
		await expect(button).toHaveAccessibleName(SPLIT_LABEL[split]);
		if (split === 'full') {
			const narrowViewport = { width: 390, height: 844 };
			const inset = 16;
			await page.setViewportSize(narrowViewport);
			await expect(splitButton(page)).toBeHidden();
			await expectComposerAligned(page);
			const frame = (await panel.locator('.input-dock').boundingBox())!;
			expect(frame.x).toBe(inset);
			expect(frame.width).toBe(narrowViewport.width - 2 * inset);
		}
	});
}

for (const side of ['right', 'left'] as const) {
	test(`T9f split button cycles full → 50/50 → 70/30 → full with dock ${side}`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9F_CAPTURES;
		test.setTimeout(captureDir ? 180_000 : 60_000);
		await page.setViewportSize(VIEWPORT);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' });
		const button = splitButton(page);
		const divider = page.locator('.layout-divider');
		const stage = page.locator('.stage-container');
		const panel = page.getByRole('region', { name: 'Chat window' });
		const expectSplit = async (split: Split) => {
			await expect(button).toHaveAccessibleName(SPLIT_LABEL[split]);
			await expect(button).toHaveAttribute('title', SPLIT_LABEL[split]);
			await expect(button.locator('svg')).toHaveClass(new RegExp(`lucide-${SPLIT_ARROW[split][side]}`));
			await expect.poll(async () => Math.abs((await stage.boundingBox())!.width - VIEWPORT.width * STAGE_SHARE[split])).toBeLessThanOrEqual(1);
			const stageBox = (await stage.boundingBox())!;
			if (split === 'full') {
				await expect(divider).toHaveCount(0);
				expect(stageBox.x).toBe(0);
			} else {
				await expect(divider).toHaveCount(1);
				await expect.poll(async () => Math.abs((await panel.boundingBox())!.width - VIEWPORT.width * (1 - STAGE_SHARE[split]))).toBeLessThanOrEqual(1);
				const chatBox = (await panel.boundingBox())!;
				if (side === 'right') {
					expect(stageBox.x).toBe(0);
					expect(chatBox.x).toBeCloseTo(stageBox.x + stageBox.width, 0);
				} else {
					expect(chatBox.x).toBe(0);
					expect(stageBox.x).toBeCloseTo(chatBox.width, 0);
					expect(stageBox.x + stageBox.width).toBeCloseTo(VIEWPORT.width, 0);
				}
			}
			const box = (await button.boundingBox())!;
			expect([box.width, box.height]).toEqual([26, 26]);
			expect(Math.abs(box.y + box.height / 2 - VIEWPORT.height / 2)).toBeLessThanOrEqual(1);
			if (split === 'full') {
				if (side === 'right') expect(Math.abs(box.x + box.width - (VIEWPORT.width - 10))).toBeLessThanOrEqual(1);
				else expect(Math.abs(box.x - 10)).toBeLessThanOrEqual(1);
			} else {
				const chatBox = (await panel.boundingBox())!;
				const boundary = side === 'right' ? chatBox.x : chatBox.x + chatBox.width;
				expect(Math.abs(box.x + box.width / 2 - boundary)).toBeLessThanOrEqual(1);
			}
		};
		await expectSplit('full');
		if (captureDir) await captureCompanionThemes(page, captureDir, `full-dock-${side}`);
		for (const next of ['50-50', '70-30', 'full'] as const) {
			await button.click();
			await expectSplit(next);
			expect(await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!).chatWindowSplit)).toBe(next);
			if (next === '70-30') {
				await page.reload();
				await waitForHydration(page);
				await expectSplit('70-30');
			}
			if (captureDir) await captureCompanionThemes(page, captureDir, `${next}-dock-${side}`);
		}
	});
}

for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
	test(`T9f split button recipe, divider and focus in ${theme}`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9F_CAPTURES;
		test.setTimeout(captureDir ? 120_000 : 60_000);
		await page.setViewportSize(VIEWPORT);
		await openSplit(page, '70-30', 'right', scheme);
		const button = splitButton(page);
		const divider = page.locator('.layout-divider');
		const l1 = scheme === 'light' ? 'rgb(237, 235, 229)' : 'rgb(31, 31, 29)';
		const ink2 = scheme === 'light' ? 'rgb(85, 82, 75)' : 'rgb(168, 165, 155)';
		const arrow = scheme === 'light' ? 'rgb(192, 58, 7)' : 'rgb(255, 122, 71)';
		const focus = scheme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(255, 110, 56)';
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await expect(button).toHaveCSS('width', '26px');
		await expect(button).toHaveCSS('height', '26px');
		await expect(button).toHaveCSS('background-color', l1);
		await expect(button).toHaveCSS('border', '1px solid rgb(255, 90, 31)');
		await expect(button).toHaveCSS('border-radius', '0px');
		await expect(button).toHaveCSS('color', arrow);
		await expect(button).toHaveCSS('box-shadow', /3px 3px 0px 0px/);
		await expect(divider).toHaveCSS('width', '1px');
		await expect(divider).toHaveCSS('height', `${VIEWPORT.height}px`);
		await expect(divider).toHaveCSS('background-color', ink2);
		await expect(divider).toHaveCSS('opacity', '0.85');
		await button.focus();
		await expect(button).toBeFocused();
		await expect(button).toHaveCSS('outline', `${focus} solid 3px`);
		await expect(button).toHaveCSS('outline-offset', '3px');
		if (captureDir) await page.screenshot({ path: `${captureDir}/companion-${theme}-split-button-focus.png`, animations: 'disabled' });
	});
}

test('T9f existing Chat window record without a split opens at 70/30', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!));
	expect(saved.chatDisplayMode).toBe('sidebar');
	expect(saved).not.toHaveProperty('chatWindowSplit');
	const button = splitButton(page);
	await expect(button).toHaveAccessibleName(SPLIT_LABEL['70-30']);
	await expect(button.locator('svg')).toHaveClass(/lucide-chevron-right/);
	const stage = (await page.locator('.stage-container').boundingBox())!;
	const chat = (await page.getByRole('region', { name: 'Chat window' }).boundingBox())!;
	expect(Math.abs(stage.width - VIEWPORT.width * 0.7)).toBeLessThanOrEqual(1);
	expect(Math.abs(chat.width - VIEWPORT.width * 0.3)).toBeLessThanOrEqual(1);
});

test('T9f reset to defaults from Display restores the 70/30 companion split', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'left', chatWindowSplit: '50-50' });
	await expect(splitButton(page)).toHaveAccessibleName(SPLIT_LABEL['50-50']);
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Reset to defaults' }).click();
	expect((await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!))).chatWindowSplit).toBe('70-30');
	await page.goto('/app');
	await waitForHydration(page);
	await expect(splitButton(page)).toHaveAccessibleName(SPLIT_LABEL['70-30']);
	const stage = (await page.locator('.stage-container').boundingBox())!;
	const chat = (await page.getByRole('region', { name: 'Chat window' }).boundingBox())!;
	expect(Math.abs(stage.width - VIEWPORT.width * 0.7)).toBeLessThanOrEqual(1);
	expect(Math.abs(chat.width - VIEWPORT.width * 0.3)).toBeLessThanOrEqual(1);
	expect(stage.x).toBe(0);
	expect(chat.x).toBeCloseTo(stage.width, 0);
});

test('T9f split control is hidden in Immersive', async ({ page }) => {
	const captureDir = process.env.MODORA_T9F_CAPTURES;
	test.setTimeout(captureDir ? 120_000 : 45_000);
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'bubble', chatWindowSplit: '50-50' });
	await expect(splitButton(page)).toHaveCount(0);
	await expect(page.locator('.layout-divider')).toHaveCount(0);
	const stage = (await page.locator('.stage-container').boundingBox())!;
	expect(Math.abs(stage.width - VIEWPORT.width)).toBeLessThanOrEqual(1);
	if (captureDir) await captureCompanionThemes(page, captureDir, 'immersive');
});

test('T9f split button is keyboard operable and keeps focus and visible focus', async ({ page }) => {
	await page.setViewportSize(VIEWPORT);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const button = splitButton(page);
	await button.focus();
	await expect(button).toBeFocused();
	await expect(button).toHaveCSS('outline-width', '3px');
	await page.keyboard.press('Enter');
	await expect(button).toHaveAccessibleName(SPLIT_LABEL.full);
	await expect(button).toBeFocused();
	await expect(button.locator('svg')).toHaveClass(/lucide-chevron-left/);
	await page.keyboard.press('Space');
	await expect(button).toHaveAccessibleName(SPLIT_LABEL['50-50']);
	await expect(button).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(button).toHaveAccessibleName(SPLIT_LABEL['70-30']);
	await expect(button).toBeFocused();
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!).chatWindowSplit)).toBe('70-30');
});

test('T9f narrow viewport hides the split control and keeps the stacked composer fallback', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', chatWindowSplit: '70-30' });
	const button = splitButton(page);
	const stage = page.locator('.stage-container');
	await expect(button).toBeHidden();
	await expect(page.locator('.layout-divider')).toBeHidden();
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(390);
	const panel = page.getByRole('region', { name: 'Chat window' });
	await expect(panel.locator('.messages')).toBeHidden();
	await expect(panel.locator('.window-header')).toBeHidden();
	await expect(panel.locator('.input-wrapper')).toBeVisible();
	await expectComposerAligned(page);
	await page.setViewportSize(VIEWPORT);
	await expect(button).toBeVisible();
	await expect(button).toHaveAccessibleName(SPLIT_LABEL['70-30']);
	await expect.poll(async () => Math.abs((await stage.boundingBox())!.width - VIEWPORT.width * 0.7)).toBeLessThanOrEqual(1);
});

for (const split of Object.keys(STAGE_SHARE) as Split[]) {
	test(`${split}: the chat column is symmetric, decorated from its top-left and separates the fold`, async ({ page }) => {
		await openSplit(page, split);
		await page.evaluate(async () => {
			const path = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ path);
			chatStore.addMessage('assistant', 'Hello. Coffee?');
			chatStore.addMessage('user', 'Yes, please.');
		});
		const panel = page.getByRole('region', { name: 'Chat window' });
		const box = (await panel.boundingBox())!;
		const gaps = async (selector: string) => {
			const part = (await panel.locator(selector).first().boundingBox())!;
			return [part.x - box.x, box.x + box.width - part.x - part.width];
		};
		const parts = split === 'full' ? ['.input-wrapper'] : ['.window-header', '.input-wrapper'];
		for (const selector of parts) {
			const [left, right] = await gaps(selector);
			expect.soft(Math.abs(left - right), selector).toBeLessThanOrEqual(1);
		}
		if (split === 'full') return;
		const [modoraLeft] = await gaps('.message.assistant .bubble');
		const [, userRight] = await gaps('.message.user .bubble');
		expect.soft(Math.abs(modoraLeft - userRight), 'message bubbles').toBeLessThanOrEqual(1);
		expect(box.y).toBe(0);
		const corner = (await panel.locator('.z-rings.z-deco--tl').boundingBox())!;
		expect([corner.x, corner.y]).toEqual([box.x, box.y]);
		const label = (await panel.locator('.window-header').getByText('Chat · Modora').boundingBox())!;
		expect(label.x - box.x).toBeLessThanOrEqual(corner.width);
		expect(label.y + label.height - box.y).toBeLessThanOrEqual(corner.height);
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
			await expect(async () => {
				const colors = await panel.evaluate((node) => {
					const token = (name: string) => {
						const probe = node.appendChild(document.createElement('i'));
						probe.style.background = `var(${name})`;
						const value = getComputedStyle(probe).backgroundColor;
						probe.remove();
						return value;
					};
					const style = (selector: string) => getComputedStyle(node.querySelector(selector)!);
					return {
						panel: getComputedStyle(node).backgroundColor, canvas: token('--color-bg'),
						paper: getComputedStyle(node.querySelector('.z-chat-bubble--modora')!, '::after').backgroundColor,
						label: style('.window-header span').color, text: style('.z-chat-bubble--modora').color
					};
				});
				expect(colors.panel).not.toBe(colors.paper);
				const shift = contrast(colors.panel, 'rgb(0, 0, 0)') - contrast(colors.canvas, 'rgb(0, 0, 0)');
				expect(scheme === 'light' ? shift < 0 : shift > 0, `${scheme} panel tone`).toBe(true);
				for (const ink of [colors.label, colors.text]) expect(contrast(ink, colors.panel)).toBeGreaterThanOrEqual(4.5);
			}).toPass(); // theme colors settle after a short transition
		}
	});
}

for (const mode of ['bubble', 'sidebar']) {
	test(`${mode} shares the composer and opens read-only stats above its toolbar`, { tag: '@t6c' }, async ({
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
		if (mode === 'bubble') {
			const captureDir = process.env.MODORA_LAYOUT_CAPTURES;
			for (const [theme, scheme, unlit] of [['day', 'light', 'rgb(243, 242, 238)'], ['night', 'dark', 'rgb(53, 53, 48)']] as const) {
				await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
				await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
				for (const [label, lit] of [['Energy', 4], ['Affection', 3], ['Trust', 2]] as const) {
					const row = panel.locator('.metric').filter({ has: page.getByText(label, { exact: true }) });
					const cells = row.locator('.z-meter-cell');
					await expect.soft(cells).toHaveCount(5);
					if (await cells.count() !== 5) continue;
					await expect(row.locator('dt')).toHaveCSS('font', /800 10px.*JetBrains Mono/);
					for (const [i, cell] of (await cells.all()).entries()) {
						await expect(cell).toHaveCSS('width', '18px');
						await expect(cell).toHaveCSS('height', '10px');
						await expect(cell).toHaveCSS('border-top-width', '1px');
						await expect(cell).toHaveCSS('background-color', i < lit ? 'rgb(255, 90, 31)' : unlit);
					}
				}
				if (captureDir) await page.screenshot({ path: `${captureDir}/companion-${theme}-stats-open.png`, animations: 'disabled' });
			}
		}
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
		if (mode === 'sidebar') {
			await trigger.click();
			await panel.getByRole('link', { name: 'Character settings' }).click();
			await expect(page).toHaveURL(/persona\?view=state$/);
			const energy = page.getByRole('region', { name: 'Character stats' }).locator('.metric')
				.filter({ has: page.getByText('Energy', { exact: true }) });
			await expect(energy.locator('dd')).toHaveText('72%');
			await expect(energy.locator('.track')).toBeVisible();
			await expect(energy.locator('.track')).toHaveCSS('height', '4px');
			await expect(energy.locator('.track span')).toHaveAttribute('style', /width:\s*72%/);
			await expect(energy.locator('.z-meter-cell:visible')).toHaveCount(0);
		}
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
