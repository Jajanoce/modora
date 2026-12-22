import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

type Box = { x: number; y: number; width: number; height: number };
const leftButtons = (page: Page) => page.locator('.top-toolbar .top-left-buttons .toolbar-icon');
const rightButtons = (page: Page) =>
	page.locator('.toolbar-right .button-row > .toolbar-icon, .toolbar-right .reminder-wrapper > .toolbar-icon');
const trigger = (page: Page) => page.locator('.top-toolbar .cluster-trigger');
const menuItems = (page: Page) => page.locator('.top-toolbar .cluster .toolbar-icon');
const scrim = (page: Page) => page.locator('.top-toolbar .corner-scrim');
const labels = (locator: ReturnType<typeof leftButtons>) =>
	locator.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));

async function stubTauri(page: Page) {
	await page.addInitScript(() => {
		const calls: string[] = [];
		(window as unknown as { s19Calls: string[] }).s19Calls = calls;
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback: () => 1,
				async invoke(command: string) {
					calls.push(command);
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					return command.startsWith('plugin:event|') ? 1 : null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
}

async function openCase(
	page: Page,
	display: Record<string, unknown>,
	options: { scheme?: 'light' | 'dark'; tauri?: boolean; viewport?: { width: number; height: number } } = {}
) {
	const { scheme = 'light', tauri = true, viewport = { width: 1280, height: 800 } } = options;
	await page.setViewportSize(viewport);
	await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
	if (tauri) await stubTauri(page);
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', ...display });
}

async function addMessages(page: Page, count = 3) {
	await page.evaluate(async (total) => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		for (let i = 0; i < total; i++) {
			chatStore.addMessage(i % 2 ? 'assistant' : 'user', `Message ${i}`);
		}
	}, count);
}

async function visibleMessages(page: Page) {
	return page.locator('.message, .speech-bubble-container').evaluateAll((els) =>
		els.filter((el) => {
			const check = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
			if (check) return check.call(el, { checkOpacity: true, checkVisibilityCSS: true });
			const style = getComputedStyle(el);
			const box = el.getBoundingClientRect();
			return style.display !== 'none' && style.visibility !== 'hidden' && !el.closest('[aria-hidden="true"]') && box.width > 0 && box.height > 0;
		}).length
	);
}

async function pixelRuns(page: Page, clip: { x: number; y: number; width: number; height: number }) {
	const png = await page.screenshot({ clip, animations: 'disabled' });
	const pixels = await page.evaluate(async (base64) => {
		const image = new Image();
		image.src = `data:image/png;base64,${base64}`;
		await image.decode();
		const canvas = document.createElement('canvas');
		canvas.width = image.width;
		canvas.height = image.height;
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(image, 0, 0);
		const { data } = ctx.getImageData(0, 0, image.width, image.height);
		const out: string[] = [];
		for (let i = 0; i < data.length; i += 4) out.push(`${data[i]},${data[i + 1]},${data[i + 2]}`);
		return out;
	}, png.toString('base64'));
	const runs: { color: string; length: number }[] = [];
	for (const color of pixels) {
		const last = runs.at(-1);
		if (last?.color === color) last.length += 1;
		else runs.push({ color, length: 1 });
	}
	return runs;
}

function expectPlateThenOneSeam(runs: { color: string; length: number }[], edge: string) {
	const plateIndex = runs.findIndex((run) => run.color === '184,179,164');
	expect(plateIndex, `${edge} runs: ${JSON.stringify(runs)}`).toBeGreaterThanOrEqual(0);
	const plate = runs[plateIndex];
	const seam = runs[plateIndex + 1];
	const after = runs[plateIndex + 2];
	expect(plate, `${edge} plate run: ${JSON.stringify(runs)}`).toMatchObject({ color: '184,179,164', length: 3 });
	expect(seam, `${edge} seam run: ${JSON.stringify(runs)}`).toMatchObject({ color: '22,22,21', length: 1 });
	expect(after?.color, `${edge} after seam: ${JSON.stringify(runs)}`).not.toBe('22,22,21');
}

test('S19 exact Companion buttons, square V3 style, and right corner placement', async ({ page }) => {
	const captureDir = process.env.MODORA_T9J_CAPTURES;
	await openCase(page, { chatWindowSplit: '70-30' });
	expect(await labels(leftButtons(page))).toEqual(['Open photo mode', 'Open memory graph', 'Photoboard']);
	expect(await labels(rightButtons(page))).toEqual([
		'Clear chat history', 'Open reminders', 'Launch overlay', 'App info', 'Controls'
	]);
	const leftBoxes = (await Promise.all((await leftButtons(page).all()).map((b) => b.boundingBox()))) as Box[];
	expect(leftBoxes.map(({ x, y, width, height }) => ({ x, y, width, height }))).toEqual(
		[0, 1, 2].map((i) => ({ x: 14 + i * 36, y: 14, width: 28, height: 28 }))
	);
	const rightBoxes = (await Promise.all((await rightButtons(page).all()).map((b) => b.boundingBox()))) as Box[];
	const vw = page.viewportSize()!.width;
	expect(rightBoxes.map(({ y, width, height }) => ({ y, width, height }))).toEqual(
		Array.from({ length: 5 }, () => ({ y: 14, width: 28, height: 28 }))
	);
	expect(rightBoxes[4].x + rightBoxes[4].width).toBe(vw - 17);
	for (let i = 1; i < rightBoxes.length; i++) {
		expect(rightBoxes[i].x - (rightBoxes[i - 1].x + rightBoxes[i - 1].width)).toBe(8);
	}
	const buttonStyles = async (locator: ReturnType<typeof leftButtons>) => locator.evaluate((el) => {
		const css = getComputedStyle(el);
		return [css.backgroundColor, css.borderTop, css.color, css.borderRadius, css.boxShadow, getComputedStyle(el.querySelector('svg')!).width];
	});
	const day = ['rgb(255, 255, 255)', '1px solid rgb(22, 22, 21)', 'rgb(85, 82, 75)', '0px', 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', '15px'];
	expect(await buttonStyles(leftButtons(page).first())).toEqual(day);
	expect(await buttonStyles(rightButtons(page).nth(3))).toEqual(day);
	const overlay = rightButtons(page).nth(2);
	expect(await overlay.evaluate((el) => {
		const css = getComputedStyle(el);
		return [css.backgroundColor, css.borderTop, css.color];
	})).toEqual(['rgb(255, 90, 31)', '1px solid rgb(255, 90, 31)', 'rgb(22, 22, 21)']);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
	expect(await overlay.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(17, 17, 16)');
	if (captureDir) {
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
		await page.screenshot({ path: `${captureDir}/docked-70-30-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
		await page.screenshot({ path: `${captureDir}/docked-70-30-night.png`, animations: 'disabled' });
	}
});

test('S19 clear chat lives in the docked toolbar and works in 50/50 and 70/30', async ({ page }) => {
	const captureDir = process.env.MODORA_T9J_CAPTURES;
	for (const split of ['50-50', '70-30'] as const) {
		await openCase(page, { chatWindowSplit: split });
		await expect(rightButtons(page)).toHaveCount(5);
		await addMessages(page, 4);
		const panel = page.getByRole('region', { name: 'Chat window' });
		await expect(panel.locator('.message')).toHaveCount(4);
		await expect(panel.getByRole('button', { name: 'Clear chat history' })).toHaveCount(0);
		const clear = rightButtons(page).first();
		await expect(clear).toBeEnabled();
		page.once('dialog', (dialog) => dialog.dismiss());
		await clear.click();
		await expect(panel.locator('.message')).toHaveCount(4);
		page.once('dialog', (dialog) => dialog.accept());
		await clear.click();
		await expect(panel.locator('.message')).toHaveCount(0);
		await addMessages(page, 30);
		const scrollTop = await panel.locator('.messages').evaluate((el) => el.scrollTop);
		expect(scrollTop).toBeGreaterThan(0);
		await expect(panel.locator('.messages')).toHaveCSS('overflow-y', 'auto');
		if (captureDir && split === '50-50') {
			for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
				await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
				await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
				await page.screenshot({ path: `${captureDir}/docked-50-50-${theme}.png`, animations: 'disabled' });
			}
		}
	}
});

test('S19 menu floats right-aligned without a box and lights the corner with a radial scrim', async ({ page }) => {
	const captureDir = process.env.MODORA_T9J_CAPTURES;
	await openCase(page, {});
	const control = trigger(page);
	await expect(scrim(page)).toHaveCount(0);
	await control.click();
	await expect(control).toHaveAttribute('aria-expanded', 'true');
	await expect(control.locator('svg')).toHaveClass(/lucide-x/);
	expect(await labels(menuItems(page))).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR', 'Quit Modora']);
	const menuBoxes = (await Promise.all((await menuItems(page).all()).map((b) => b.boundingBox()))) as Box[];
	const triggerBox = (await control.boundingBox())!;
	expect(menuBoxes).toHaveLength(5);
	for (const [index, box] of menuBoxes.entries()) {
		expect([box.width, box.height]).toEqual([28, 28]);
		expect(box.x).toBe(menuBoxes[0].x);
		expect(box.x + box.width).toBe(triggerBox.x + triggerBox.width);
		expect(box.y).toBe(triggerBox.y + triggerBox.height + 8 + index * 36);
	}
	const cluster = page.locator('.top-toolbar .cluster');
	expect(await cluster.evaluate((el) => {
		const css = getComputedStyle(el);
		return { background: css.backgroundImage, bgColor: css.backgroundColor, border: css.borderTopWidth, filter: css.filter };
	})).toEqual({
		background: 'none',
		bgColor: 'rgba(0, 0, 0, 0)',
		border: '0px',
		filter: 'drop-shadow(rgba(0, 0, 0, 0.3) 0px 10px 14px)'
	});
	const dayScrim = await scrim(page).evaluate((el) => {
		const css = getComputedStyle(el);
		const glow = getComputedStyle(el.querySelector('.glow')!);
		return {
			pointer: css.pointerEvents, width: css.width, height: css.height, top: css.top, right: css.right,
			border: css.borderTopWidth, bg: css.backgroundColor, mask: css.maskImage || css.webkitMaskImage,
			glow: glow.backgroundImage, circles: el.querySelectorAll('circle').length
		};
	});
	expect(dayScrim).toMatchObject({
		pointer: 'none', width: '400px', height: '400px', top: '0px', right: '0px',
		border: '0px', bg: 'rgba(0, 0, 0, 0)', circles: 0
	});
	expect(dayScrim.mask).toMatch(/radial-gradient\((circle )?400px at 100% 0px, rgb\(0, 0, 0\) 0px, rgb\(0, 0, 0\) 45%, rgba\(0, 0, 0, 0\) 100%\)/);
	expect(dayScrim.glow).toMatch(/radial-gradient\((circle )?400px at 100% 0px, rgba\(22, 22, 21, 0.3\) 0px/);
	expect(dayScrim.glow).toContain('rgba(22, 22, 21, 0) 100%');
	if (captureDir) await page.screenshot({ path: `${captureDir}/menu-open-day.png`, animations: 'disabled' });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
	await expect(cluster).toHaveCSS('filter', 'drop-shadow(rgba(255, 244, 230, 0.16) 0px 10px 14px)');
	const nightGlow = await page.locator('.corner-scrim .glow').evaluate((el) => getComputedStyle(el).backgroundImage);
	expect(nightGlow).toMatch(/radial-gradient\((circle )?400px at 100% 0px, rgba\(255, 244, 230, 0.26\) 0px/);
	expect(nightGlow).toContain('rgba(255, 244, 230, 0) 100%');
	if (captureDir) await page.screenshot({ path: `${captureDir}/menu-open-night.png`, animations: 'disabled' });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.keyboard.press('Escape');
	await expect(menuItems(page)).toHaveCount(0);
	await expect(scrim(page)).toHaveCount(0);
	await expect(control).toBeFocused();
	await control.click();
	await expect(scrim(page)).toHaveCount(1);
	await page.mouse.click(600, 500);
	await expect(menuItems(page)).toHaveCount(0);
	await expect(scrim(page)).toHaveCount(0);
	await control.click();
	await expect(menuItems(page)).toHaveCount(5);
	await control.click();
	await expect(menuItems(page)).toHaveCount(0);
	await expect(scrim(page)).toHaveCount(0);
	await expect(control).toBeFocused();
});

test('S19 removes the stage cat badge from every Companion mode', async ({ page }) => {
	for (const [name, display] of [
		['50-50', { chatDisplayMode: 'sidebar', chatWindowSplit: '50-50' }],
		['70-30', { chatDisplayMode: 'sidebar', chatWindowSplit: '70-30' }],
		['immersive', { chatDisplayMode: 'bubble' }],
		['full', { chatDisplayMode: 'sidebar', chatWindowSplit: 'full' }]
	] as const) {
		await openCase(page, display);
		await expect(page.locator('.companion-stage-badge, .z-hanko'), name).toHaveCount(0);
		await expect(page.locator('.stage-container')).toBeVisible();
	}
});

test('S19 Immersive and full avatar show no messages and hide the clear button while keeping the composer', async ({ page }) => {
	const captureDir = process.env.MODORA_T9J_CAPTURES;
	for (const [name, display, composer] of [
		['immersive', { chatDisplayMode: 'bubble' }, '.bottom-chat-bar .input-wrapper'],
		['full', { chatDisplayMode: 'sidebar', chatWindowSplit: 'full' }, '.chat-window .input-wrapper']
	] as const) {
		await openCase(page, display);
		await addMessages(page, 4);
		expect(await labels(leftButtons(page))).toHaveLength(3);
		expect(await labels(rightButtons(page))).toEqual(['Open reminders', 'Launch overlay', 'App info', 'Controls']);
		await expect(rightButtons(page).getByRole('button', { name: 'Clear chat history' })).toHaveCount(0);
		expect(await visibleMessages(page), name).toBe(0);
		await expect(page.locator(composer)).toBeVisible();
		await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
		if (captureDir) {
			for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
				await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
				await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
				await page.screenshot({ path: `${captureDir}/${name}-${theme}.png`, animations: 'disabled' });
			}
		}
	}
});

for (const [width, height] of [[1280, 800], [1920, 1080]] as const) {
	for (const side of ['left', 'right'] as const) {
		for (const split of ['50-50', '70-30'] as const) {
			test(`S19 CHAT · MODORA sits 18px from the divider with dock ${side} at ${split}, centers on the right buttons and clips scroll at ${width}`, async ({ page }) => {
				const captureDir = process.env.MODORA_DOCK18_CAPTURES;
				await openCase(page, { chatWindowSplit: split, sidebarPosition: side }, { viewport: { width, height } });
				await addMessages(page, 24);
				const panel = page.getByRole('region', { name: 'Chat window' });
				const header = panel.locator('.window-header');
				const title = header.getByText('Chat · Modora');
				const divider = (await page.locator('.layout-divider').boundingBox())!;
				await expect(title).toBeVisible();
				const titleBox = (await title.boundingBox())!;
				const rightButtonBox = (await rightButtons(page).first().boundingBox())!;
				if (side === 'right') expect(titleBox.x - divider.x).toBeCloseTo(18, 1);
				else expect(divider.x - (titleBox.x + titleBox.width)).toBeCloseTo(18, 1);
				expect(titleBox.y).toBeCloseTo(rightButtonBox.y, 1);
				expect(titleBox.height).toBeCloseTo(rightButtonBox.height, 1);
				expect(titleBox.y + titleBox.height / 2).toBeCloseTo(rightButtonBox.y + rightButtonBox.height / 2, 1);
				const headerBox = (await header.boundingBox())!;
				const messagesBox = (await panel.locator('.messages').boundingBox())!;
				const composerBox = (await panel.locator('.input-dock').boundingBox())!;
				expect(messagesBox.y).toBeCloseTo(headerBox.y + headerBox.height, 1);
				expect(messagesBox.y + messagesBox.height).toBeCloseTo(composerBox.y, 1);
				if (captureDir && split === '70-30') {
					for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
						await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
						await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
						await page.screenshot({ path: `${captureDir}/dock-${side}-${split}-${width}x${height}-${theme}.png`, animations: 'disabled' });
					}
				}
			});
		}
	}
}

test('S19 Modora Day bubble shadow is a 3px plate plus exactly 1px seam on right and bottom edges', async ({ page }) => {
	await openCase(page, { chatWindowSplit: '70-30' }, { scheme: 'light' });
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('assistant', 'Shadow geometry probe with enough text to span the bubble.');
	});
	const bubble = page.locator('.message.assistant .bubble').first();
	await expect(bubble).toBeVisible();
	await bubble.evaluate((el) => {
		const node = el as HTMLElement;
		node.style.width = '240px';
		node.style.maxWidth = 'none';
		// Keep the probe box on whole pixels so the 3px plate/1px seam rasterizes without subpixel antialias.
		node.style.lineHeight = '20px';
	});
	const box = (await bubble.boundingBox())!;
	const rightRuns = await pixelRuns(page, {
		x: Math.floor(box.x + box.width - 12), y: Math.floor(box.y + box.height / 2), width: 30, height: 1
	});
	expectPlateThenOneSeam(rightRuns, 'right');
	const bottomRuns = await pixelRuns(page, {
		x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height - 10), width: 1, height: 28
	});
	expectPlateThenOneSeam(bottomRuns, 'bottom');
	expect(await bubble.evaluate((el) => ({
		filter: getComputedStyle(el).filter,
		boxShadow: getComputedStyle(el).boxShadow
	}))).toEqual({ filter: 'none', boxShadow: 'none' });
});
