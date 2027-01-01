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
	return page.locator('.chat-window .message').evaluateAll((els) =>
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
	const day = ['rgb(255, 255, 255)', '1px solid rgb(22, 22, 21)', 'rgb(85, 82, 75)', '0px', 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px', '15px'];
	expect(await buttonStyles(leftButtons(page).first())).toEqual(day);
	expect(await buttonStyles(rightButtons(page).nth(3))).toEqual(day);
	const overlay = rightButtons(page).nth(2);
	expect(await overlay.evaluate((el) => {
		const css = getComputedStyle(el);
		return [css.backgroundColor, css.borderTop, css.color];
	})).toEqual(['rgb(255, 90, 31)', '1px solid rgb(22, 22, 21)', 'rgb(22, 22, 21)']);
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

test('V32-1 Companion toolbar chrome, arc mark and App info title in Día and Noche', async ({ page }) => {
	const captureDir = process.env.MODORA_V32_1_CAPTURES;
	await openCase(page, { chatWindowSplit: '70-30' }, { scheme: 'light' });
	const info = page.locator('.top-toolbar').getByRole('button', { name: 'App info', exact: true });
	await expect(info).toHaveAttribute('title', 'App info');
	const chrome = (locator: ReturnType<typeof leftButtons>) => locator.evaluate((el) => {
		const css = getComputedStyle(el);
		return { width: css.width, height: css.height, bg: css.backgroundColor, border: css.borderTop, color: css.color, shadow: css.boxShadow };
	});
	const left = leftButtons(page).first();
	const overlay = rightButtons(page).nth(2);
	const control = trigger(page);
	const day = {
		width: '28px', height: '28px', bg: 'rgb(255, 255, 255)', border: '1px solid rgb(22, 22, 21)', color: 'rgb(85, 82, 75)',
		shadow: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px'
	};
	const night = {
		width: '28px', height: '28px', bg: 'rgb(42, 42, 39)', border: '1px solid rgb(60, 59, 54)', color: 'rgb(168, 165, 155)',
		shadow: 'rgb(58, 57, 51) 2px 2px 0px 0px'
	};
	const dayAccent = { ...day, bg: 'rgb(255, 90, 31)', border: '1px solid rgb(22, 22, 21)', color: 'rgb(22, 22, 21)' };
	const nightAccent = { ...night, bg: 'rgb(255, 90, 31)', border: '1px solid rgb(255, 90, 31)', color: 'rgb(17, 17, 16)' };
	const rect = page.locator('.z-stage-arcs--bl rect');
	const rectChrome = () => rect.evaluate((el) => {
		const css = getComputedStyle(el);
		return { attrs: ['x', 'y', 'width', 'height', 'fill', 'fill-opacity'].map((name) => el.getAttribute(name)), fill: css.fill, opacity: css.fillOpacity };
	});

	expect(await chrome(left)).toEqual(day);
	expect(await chrome(overlay)).toEqual(dayAccent);
	await left.hover();
	expect(await chrome(left)).toEqual(dayAccent);
	await page.mouse.move(640, 400);
	await control.click();
	expect(await chrome(control)).toEqual(dayAccent);
	expect(await chrome(menuItems(page).first())).toEqual(day);
	await page.keyboard.press('Escape');
	await expect(rect).toHaveCount(1);
	expect(await rectChrome()).toEqual({ attrs: ['228', '296', '8', '4', '#FF5A1F', '.7'], fill: 'rgb(255, 90, 31)', opacity: '0.7' });
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-1-toolbar-day.png`, animations: 'disabled' });

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	expect(await chrome(left)).toEqual(night);
	expect(await chrome(overlay)).toEqual(nightAccent);
	await control.click();
	expect(await chrome(control)).toEqual(nightAccent);
	expect(await chrome(menuItems(page).first())).toEqual(night);
	await page.keyboard.press('Escape');
	await left.hover();
	expect(await chrome(left)).toEqual(nightAccent);
	await page.mouse.move(640, 400);
	expect(await rectChrome()).toEqual({ attrs: ['228', '296', '8', '4', '#FF5A1F', '.7'], fill: 'rgb(255, 90, 31)', opacity: '0.7' });
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-1-toolbar-night.png`, animations: 'disabled' });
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
		await clear.click();
		const confirm = page.getByRole('dialog', { name: 'Delete all messages?' });
		await expect(confirm).toBeVisible();
		await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(panel.locator('.message')).toHaveCount(4);
		await clear.click();
		await confirm.getByRole('button', { name: 'Clear chat', exact: true }).click();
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
	await expect(control.locator('svg')).toHaveAttribute('data-icon', 'x');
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

test('S19 Immersive shows no messages and full avatar shows the last three, both hide the clear button and keep the composer', async ({ page }) => {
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
		if (name === 'immersive') {
			await expect(page.locator('.speech-bubble-container, .full-avatar-user-message')).toHaveCount(0);
		} else {
			// Part 7: full avatar shows the last three stored messages, oldest above newest.
			await expect(page.locator('.speech-bubble-container, .full-avatar-user-message')).toHaveCount(3);
			await expect(page.locator('.full-avatar-user-message')).toContainText('Message 2');
			await expect(page.locator('.speech-bubble-container .message')).toHaveCount(2);
			await expect(page.locator('.speech-bubble-container .message').first()).toContainText('Message 1');
			await expect(page.locator('.speech-bubble-container .message').last()).toContainText('Message 3');
		}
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

async function captureThemes(page: Page, prefix: string) {
	for (const [theme, scheme] of [['day', 'light'], ['night', 'dark']] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		await page.screenshot({ path: `${prefix}-${theme}.png`, animations: 'disabled' });
	}
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

async function recordTransition(
	page: Page,
	action: 'split' | { mode: 'bubble' | 'sidebar' },
	frames = 4
) {
	return page.evaluate(async ({ action, frames }) => {
		let apply: () => void;
		if (typeof action === 'string') {
			apply = () => document.querySelector<HTMLElement>('.split-btn')!.click();
		} else {
			const path = '/src/lib/stores/display.svelte.ts';
			const { displayStore } = await import(/* @vite-ignore */ path);
			apply = () => displayStore.setChatDisplayMode(action.mode);
		}
		const count = () =>
			[...document.querySelectorAll('.chat-window .message, .speech-bubble-container, .full-avatar-user-message')].filter((el) => {
				const node = el as HTMLElement & { checkVisibility?: (options?: object) => boolean };
				return node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
			}).length;
		apply();
		await Promise.resolve();
		return new Promise<number[]>((resolve) => {
			const out: number[] = [];
			let remaining = frames;
			const tick = () => {
				out.push(count());
				if (--remaining > 0) {
					requestAnimationFrame(tick);
					return;
				}
				resolve(out);
			};
			requestAnimationFrame(tick);
		});
	}, { action, frames });
}

async function prepareChat(page: Page) {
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

async function holdChatReply(page: Page, reply: string) {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/api/chat', async (route) => {
		await gate;
		await route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` });
	});
	return () => release();
}

async function sendFromComposer(page: Page, text: string) {
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill(text);
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(input).toHaveAttribute('readonly', '');
	return input;
}

const T9M_CASES = [
	{
		name: 'immersive',
		root: '.bottom-chat-bar',
		composer: '.bottom-chat-bar .input-wrapper',
		positioner: '.bottom-chat-bar',
		display: (side: 'left' | 'right') => ({ chatDisplayMode: 'bubble', sidebarPosition: side })
	},
	{
		name: 'full',
		root: '.layout-full .chat-window',
		composer: '.layout-full .chat-window .input-dock .input-wrapper',
		positioner: '.layout-full .chat-window .input-dock',
		display: (side: 'left' | 'right') => ({ chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' })
	}
] as const;

for (const [width, height] of [[1280, 800], [700, 800], [390, 844]] as const) {
	test(`T9m floating composer centers bottom 20px at width min(600, 100% - 48) in Immersive and Avatar completo at ${width}`, async ({ page }) => {
		test.setTimeout(120_000);
		const expectedWidth = Math.min(600, width - 48);
		for (const mode of T9M_CASES) {
			for (const side of ['left', 'right'] as const) {
				await openCase(page, mode.display(side), { viewport: { width, height } });
				for (const selector of [mode.positioner, mode.composer]) {
					const box = (await page.locator(selector).boundingBox())!;
					const label = `${mode.name} ${side} ${selector}`;
					expect(Math.abs(box.width - expectedWidth), `${label} width`).toBeLessThanOrEqual(1);
					expect(Math.abs(box.x + box.width / 2 - width / 2), `${label} center`).toBeLessThanOrEqual(1);
					expect(Math.abs(height - (box.y + box.height) - 20), `${label} bottom`).toBeLessThanOrEqual(1);
				}
			}
		}
	});
}

for (const theme of ['day', 'night'] as const) {
	test(`T9m floating composer uses L1, orange border, card relief and grouped actions in ${theme}`, async ({ page }) => {
		test.setTimeout(120_000);
		const captureDir = process.env.MODORA_T9M_CAPTURES;
		const scheme = theme === 'day' ? 'light' : 'dark';
		const l1 = theme === 'day' ? 'rgb(237, 235, 229)' : 'rgb(31, 31, 29)';
		const plate = theme === 'day' ? 'rgb(184, 179, 164)' : 'rgb(58, 57, 51)';
		const inEdge = theme === 'day' ? '1px solid rgb(22, 22, 21)' : '1px solid rgba(236, 234, 228, 0.16)';
		const ink2 = theme === 'day' ? 'rgb(85, 82, 75)' : 'rgb(168, 165, 155)';
		const onSignal = theme === 'day' ? 'rgb(22, 22, 21)' : 'rgb(17, 17, 16)';
		for (const mode of T9M_CASES) {
			for (const side of ['left', 'right'] as const) {
				await openCase(page, mode.display(side), { scheme });
				const composer = page.locator(mode.composer);
				const frame = await composer.evaluate((el) => {
					const css = getComputedStyle(el);
					return { bg: css.backgroundColor, border: css.borderTop, radius: css.borderRadius, shadow: css.boxShadow, padding: css.padding };
				});
				const label = `${mode.name} ${side}`;
				expect(frame.bg, `${label} background`).toBe(l1);
				expect(frame.border, `${label} border`).toBe('1px solid rgb(255, 90, 31)');
				expect(frame.radius).toBe('0px');
				expect(frame.shadow).toBe(theme === 'day' ? `${plate} 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px` : `${plate} 5px 5px 0px 0px`);
				expect(frame.padding).toBe('0px 8px 8px 10px');
				const cardBox = (await composer.boundingBox())!;
				const root = page.locator(mode.root);
				const stats = root.locator('.companion-stats-trigger');
				const attach = root.getByRole('button', { name: 'Attach an image', exact: true });
				const voice = root.getByRole('button', { name: 'Voice input', exact: true });
				const send = root.getByRole('button', { name: 'Send message', exact: true });
				const [statsBox, attachBox, voiceBox, sendBox] = (await Promise.all([stats, attach, voice, send].map((loc) => loc.boundingBox()))) as Box[];
				expect(Math.abs(statsBox.x - (cardBox.x + 11)), `${label} selector left inset`).toBeLessThanOrEqual(1.5);
				expect(statsBox.x).toBeLessThan(attachBox.x);
				expect(Math.abs(voiceBox.x - (attachBox.x + 28 + 8)), `${label} attach gap`).toBeLessThanOrEqual(1.5);
				expect(Math.abs(sendBox.x - (voiceBox.x + 28 + 8)), `${label} voice gap`).toBeLessThanOrEqual(1.5);
				expect(Math.abs(cardBox.x + cardBox.width - (sendBox.x + sendBox.width) - 9), `${label} actions right inset`).toBeLessThanOrEqual(1.5);
				const center = attachBox.y + attachBox.height / 2;
				for (const box of [statsBox, attachBox, voiceBox, sendBox]) {
					expect(Math.abs(box.y + box.height / 2 - center), `${label} row center`).toBeLessThanOrEqual(1);
				}
				expect([attachBox.width, attachBox.height]).toEqual([28, 28]);
				expect([voiceBox.width, voiceBox.height]).toEqual([28, 28]);
				expect([sendBox.width, sendBox.height]).toEqual([34, 28]);
				expect(statsBox.height).toBeCloseTo(26, 1);
				const styleOf = (locator: typeof attach) => locator.evaluate((el) => {
					const css = getComputedStyle(el);
					return {
						width: css.width, height: css.height, bg: css.backgroundColor, border: css.borderTop,
						color: css.color, shadow: css.boxShadow, radius: css.borderRadius,
						family: css.fontFamily, size: css.fontSize, weight: css.fontWeight
					};
				});
				const iconRecipe = { width: '28px', height: '28px', bg: 'rgba(0, 0, 0, 0)', border: inEdge, color: ink2, shadow: 'none', radius: '0px' };
				expect(await styleOf(attach), `${label} attach`).toMatchObject(iconRecipe);
				expect(await styleOf(voice), `${label} voice`).toMatchObject(iconRecipe);
				expect(await styleOf(send), `${label} send`).toMatchObject({
					width: '34px', height: '28px', bg: 'rgb(255, 90, 31)', border: '1px solid rgb(255, 90, 31)',
					color: onSignal, shadow: 'none', radius: '0px'
				});
				expect(await send.evaluate((el) => {
					const css = getComputedStyle(el);
					return [css.clipPath, getComputedStyle(el, '::before').display];
				})).toEqual(['none', 'none']);
				const statsStyle = await styleOf(stats);
				expect(statsStyle).toMatchObject({ height: '26px', bg: 'rgba(0, 0, 0, 0)', border: inEdge, color: ink2, shadow: 'none', radius: '0px', size: '10.5px', weight: '700' });
				expect(statsStyle.family).toContain('JetBrains Mono');
				if (captureDir) await page.screenshot({ path: `${captureDir}/floating-${mode.name}-${side}-${theme}.png`, animations: 'disabled' });
			}
		}
		if (captureDir && theme === 'day') {
			await openCase(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '50-50' }, { scheme: 'light' });
			await page.screenshot({ path: `${captureDir}/docked-50-50-day.png`, animations: 'disabled' });
		}
	});
}

test('T9m hides the stage name label in Immersive and Avatar completo above 760px', async ({ page }) => {
	test.setTimeout(90_000);
	for (const mode of T9M_CASES) {
		for (const side of ['left', 'right'] as const) {
			await openCase(page, mode.display(side), { viewport: { width: 1280, height: 800 } });
			await expect(page.locator('.companion-stage-name'), `${mode.name} ${side}`).toBeHidden();
		}
	}
});

test('T9m keeps the stage name label only in the narrow docked fallback', async ({ page }) => {
	test.setTimeout(90_000);
	for (const display of [
		{ chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' },
		{ chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' }
	] as const) {
		await openCase(page, display, { viewport: { width: 390, height: 844 } });
		await expect(page.locator('.companion-stage-name')).toBeVisible();
	}
	await openCase(page, { chatDisplayMode: 'bubble', sidebarPosition: 'right' }, { viewport: { width: 390, height: 844 } });
	await expect(page.locator('.companion-stage-name')).toBeHidden();
});

test('T9m floating composer keeps the stats selector, IME guard, voice state and send control', async ({ page }) => {
	test.setTimeout(90_000);
	await page.addInitScript(() => {
		class FakeRecognition extends EventTarget {
			onstart: (() => void) | null = null;
			onend: (() => void) | null = null;
			start() { this.onstart?.(); }
			stop() { this.onend?.(); }
			abort() { this.onend?.(); }
		}
		Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
	});
	for (const mode of T9M_CASES) {
		await openCase(page, mode.display('right'), { tauri: false });
		const root = page.locator(mode.root);
		await root.getByRole('button', { name: 'Companion stats', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeVisible();
		await page.keyboard.press('Escape');
		const input = root.getByRole('textbox', { name: 'Message', exact: true });
		await input.fill('こんにちは');
		await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
		await expect(input).toHaveValue('こんにちは');
		await expect(root.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
		await root.getByRole('button', { name: 'Voice input', exact: true }).click();
		const wrapper = root.locator('.input-wrapper');
		await expect(wrapper).toHaveClass(/recording/);
		await expect(wrapper).toHaveCSS('border-top-style', 'dashed');
		await root.getByRole('button', { name: 'Stop recording', exact: true }).click();
		await expect(wrapper).not.toHaveClass(/recording/);
		await expect(root.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
	}
});

for (const side of ['left', 'right'] as const) {
	test(`T9l split cycle shows the last three messages in full avatar and restores full history in 50/50 and 70/30 (dock ${side})`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9L_CAPTURES;
		await openCase(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' });
		await addMessages(page, 6);
		const panel = page.getByRole('region', { name: 'Chat window' });
		expect(await panel.locator('.message')).toHaveCount(6);
		expect(await visibleMessages(page), 'full avatar docked history hidden').toBe(0);
		// Part 7: full avatar shows the last three stored messages, oldest above newest.
		await expect(page.locator('.full-avatar-user-message')).toContainText('Message 4');
		await expect(page.locator('.speech-bubble-container .message')).toHaveCount(2);
		await expect(page.locator('.speech-bubble-container .message').first()).toContainText('Message 3');
		await expect(page.locator('.speech-bubble-container .message').last()).toContainText('Message 5');
		await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
		const history = await panel.locator('.message').allTextContents();
		if (captureDir) await captureThemes(page, `${captureDir}/full-${side}`);

		expect(await recordTransition(page, 'split')).toEqual([6, 6, 6, 6]);
		await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '50-50');
		expect(await visibleMessages(page), '50/50').toBe(6);
		expect(await panel.locator('.message').allTextContents()).toEqual(history);
		if (captureDir) await captureThemes(page, `${captureDir}/docked-50-50-${side}`);

		expect(await recordTransition(page, 'split')).toEqual([6, 6, 6, 6]);
		await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '70-30');
		expect(await visibleMessages(page), '70/30').toBe(6);
		expect(await panel.locator('.message').allTextContents()).toEqual(history);
		if (captureDir) await captureThemes(page, `${captureDir}/docked-70-30-${side}`);

		expect(await recordTransition(page, 'split')).toEqual([3, 3, 3, 3]);
		await expect(page.locator('.split-btn')).toHaveAttribute('data-state', 'full');
		expect(await visibleMessages(page), 'full avatar again docked history hidden').toBe(0);
		await expect(page.locator('.full-avatar-user-message')).toContainText('Message 4');
		await expect(page.locator('.speech-bubble-container .message')).toHaveCount(2);
		await expect(page.locator('.speech-bubble-container .message').first()).toContainText('Message 3');
		await expect(page.locator('.speech-bubble-container .message').last()).toContainText('Message 5');
		expect(await panel.locator('.message').allTextContents()).toEqual(history);
	});

	test(`T9l docked and Immersive transition never shows a floating message and restores history (dock ${side})`, async ({ page }) => {
		await openCase(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: '50-50' });
		await addMessages(page, 5);
		const panel = page.getByRole('region', { name: 'Chat window' });
		await expect(panel.locator('.message')).toHaveCount(5);
		expect(await visibleMessages(page), '50/50').toBe(5);
		const history = await panel.locator('.message').allTextContents();

		expect(await recordTransition(page, { mode: 'bubble' })).toEqual([0, 0, 0, 0]);
		expect(await visibleMessages(page), 'immersive').toBe(0);
		await expect(page.locator('.chat-window')).toHaveAttribute('aria-hidden', 'true');

		const restored = await recordTransition(page, { mode: 'sidebar' });
		expect(restored.at(-1), 'docked restored frames').toBe(5);
		expect(restored.every((n) => n === 0 || n === 5), `docked restored frames: ${JSON.stringify(restored)}`).toBe(true);
		expect(await visibleMessages(page), 'docked restored').toBe(5);
		expect(await panel.locator('.message').allTextContents()).toEqual(history);
	});

	test(`T9l Immersive stays message-free while typing, sending and receiving and restores history when docked (dock ${side})`, async ({ page }) => {
		const captureDir = process.env.MODORA_T9L_CAPTURES;
		const reply = 'T9l immersive reply';
		await openCase(page, { chatDisplayMode: 'bubble', sidebarPosition: side, chatWindowSplit: '50-50' }, { tauri: false });
		await prepareChat(page);
		await addMessages(page, 2);
		expect(await visibleMessages(page), 'immersive before send').toBe(0);
		const finish = await holdChatReply(page, reply);
		const input = await sendFromComposer(page, 'T9l question from immersive');
		// T6a: Immersive has no Modora typing card; the full-avatar test below keeps
		// the typing-dots and reply-bubble coverage.
		await expect(page.locator('.speech-bubble-container')).toHaveCount(0);
		await expect(page.locator('.speech-bubble')).toHaveCount(0);
		expect(await visibleMessages(page), 'immersive while typing history').toBe(0);
		finish();
		await expect(input).not.toHaveAttribute('readonly', '');
		await expect(page.locator('.chat-window .message.assistant').last()).toContainText(reply);
		await expect(page.locator('.speech-bubble-container')).toHaveCount(0);
		await expect(page.locator('.speech-bubble')).toHaveCount(0);
		expect(await visibleMessages(page), 'immersive after reply history').toBe(0);
		if (captureDir && side === 'right') await captureThemes(page, `${captureDir}/immersive`);

		const restored = await recordTransition(page, { mode: 'sidebar' });
		expect(restored.at(-1), 'immersive return frames').toBe(4);
		expect(restored.every((n) => n === 0 || n === 4), `immersive return frames: ${JSON.stringify(restored)}`).toBe(true);
		const panel = page.getByRole('region', { name: 'Chat window' });
		await expect(panel.locator('.message')).toHaveCount(4);
		await expect(panel.locator('.message.assistant').last()).toContainText(reply);
	});

	test(`T9l full avatar keeps the responding card and three-row stack through typing and receiving at 50/50 (dock ${side})`, async ({ page }) => {
		const reply = 'T9l full avatar reply';
		await openCase(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' }, { tauri: false });
		await prepareChat(page);
		await addMessages(page, 2);
		expect(await visibleMessages(page), 'full before send docked history hidden').toBe(0);
		await expect(page.locator('.full-avatar-user-message')).toContainText('Message 0');
		await expect(page.locator('.speech-bubble-container .message')).toContainText('Message 1');
		const finish = await holdChatReply(page, reply);
		const input = await sendFromComposer(page, 'T9l question from full');
		await expect(page.locator('.chat-window .message.assistant.typing')).toHaveCount(1);
		// Part 7: the previous Modora reply is top left, the user message middle right
		// and the new Modora typing card bottom left.
		await expect(page.locator('.speech-bubble-container .z-typing-dots')).toHaveCount(1);
		await expect(page.locator('.speech-bubble-container')).toHaveCount(2);
		await expect(page.locator('.speech-bubble-container').last()).toBeVisible();
		await expect(page.locator('.speech-bubble-container').first().locator('.message')).toContainText('Message 1');
		await expect(page.locator('.full-avatar-user-message')).toHaveCount(1);
		await expect(page.locator('.full-avatar-user-message')).toContainText('T9l question from full');
		const typingBox = (await page.locator('.speech-bubble-container').last().boundingBox())!;
		expect(typingBox.x).toBeLessThan(640);
		expect(await visibleMessages(page), 'full while typing history').toBe(0);
		finish();
		await expect(input).not.toHaveAttribute('readonly', '');
		await expect(page.locator('.chat-window .message.assistant').last()).toContainText(reply);
		await expect(page.locator('.speech-bubble-container .message').last()).toContainText(reply);
		await expect(page.locator('.speech-bubble-container .z-typing-dots')).toHaveCount(0);
		await expect(page.locator('.full-avatar-user-message')).toHaveCount(1);
		await expect(page.locator('.full-avatar-user-message')).toContainText('T9l question from full');
		expect(await visibleMessages(page), 'full after reply history').toBe(0);

		expect(await recordTransition(page, 'split')).toEqual([4, 4, 4, 4]);
		await expect(page.locator('.split-btn')).toHaveAttribute('data-state', '50-50');
		const panel = page.getByRole('region', { name: 'Chat window' });
		await expect(panel.locator('.message')).toHaveCount(4);
		await expect(panel.locator('.message.assistant').last()).toContainText(reply);
	});

	test(`T9l narrow fallback (≤760) keeps the last three boxes in full avatar and composer reachable (dock ${side})`, async ({ page }) => {
		await openCase(page, { chatDisplayMode: 'sidebar', sidebarPosition: side, chatWindowSplit: 'full' }, { viewport: { width: 700, height: 800 } });
		await addMessages(page, 4);
		expect(await visibleMessages(page), 'narrow full docked history hidden').toBe(0);
		await expect(page.locator('.full-avatar-user-message')).toContainText('Message 2');
		await expect(page.locator('.speech-bubble-container .message')).toHaveCount(2);
		await expect(page.locator('.speech-bubble-container .message').first()).toContainText('Message 1');
		await expect(page.locator('.speech-bubble-container .message').last()).toContainText('Message 3');
		await expect(page.locator('.split-btn')).toHaveCSS('display', 'none');
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		await expect(input).toBeVisible();

		expect(await recordTransition(page, { mode: 'bubble' })).toEqual([0, 0, 0, 0]);
		expect(await visibleMessages(page), 'narrow immersive').toBe(0);
		await expect(input).toBeVisible();

		expect(await recordTransition(page, { mode: 'sidebar' })).toEqual([3, 3, 3, 3]);
		expect(await visibleMessages(page), 'narrow full restored docked history hidden').toBe(0);
		await expect(page.locator('.full-avatar-user-message')).toContainText('Message 2');
		await expect(page.locator('.speech-bubble-container .message')).toHaveCount(2);
		await expect(page.locator('.speech-bubble-container .message').first()).toContainText('Message 1');
		await expect(page.locator('.speech-bubble-container .message').last()).toContainText('Message 3');
		await expect(input).toBeVisible();
	});
}
