import { test, expect, type Page, type Locator } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { openApp, waitForHydration } from './helpers';

async function stubTauri(page: Page) {
	await page.addInitScript(() => {
		const calls: string[] = [];
		(window as unknown as { v322Calls: string[] }).v322Calls = calls;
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

const labels = (locator: Locator) => locator.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));

function iconOf(button: Locator) {
	return button.evaluate((el) => {
		const svg = el.querySelector('svg');
		if (!svg) throw new Error(`missing svg in ${el.getAttribute('aria-label')}`);
		const css = getComputedStyle(svg);
		return {
			icon: svg.getAttribute('data-icon'),
			viewBox: svg.getAttribute('viewBox'),
			fill: css.fill,
			strokeAttr: svg.getAttribute('stroke'),
			stroke: css.stroke,
			color: getComputedStyle(el).color,
			strokeWidthAttr: svg.getAttribute('stroke-width'),
			strokeWidth: css.strokeWidth,
			cap: css.strokeLinecap,
			join: css.strokeLinejoin,
			hidden: svg.getAttribute('aria-hidden'),
			focusable: svg.getAttribute('focusable'),
			width: css.width,
			height: css.height,
			paths: [...svg.querySelectorAll('path')].map((node) => node.getAttribute('d')),
			circles: [...svg.querySelectorAll('circle')].map((node) => [node.getAttribute('cx'), node.getAttribute('cy'), node.getAttribute('r')]),
			rects: [...svg.querySelectorAll('rect')].map((node) => [node.getAttribute('x'), node.getAttribute('y'), node.getAttribute('width'), node.getAttribute('height')])
		};
	});
}

type IconInfo = Awaited<ReturnType<typeof iconOf>>;

function expectDefaults(icon: IconInfo, name: string, size = '15px') {
	expect(icon.icon, name).toBe(name);
	expect(icon.viewBox, name).toBe('0 0 24 24');
	expect(icon.fill, name).toBe('none');
	expect(icon.strokeAttr, name).toBe('currentColor');
	expect(icon.stroke, name).toBe(icon.color);
	expect(icon.strokeWidthAttr, name).toBe('1.8');
	expect(icon.strokeWidth, name).toBe('1.8px');
	expect(icon.cap, name).toBe('square');
	expect(icon.join, name).toBe('miter');
	expect(icon.hidden, name).toBe('true');
	expect(icon.focusable, name).toBe('false');
	expect([icon.width, icon.height], name).toEqual([size, size]);
}

async function openOverlay(page: Page, mode: 'light' | 'dark') {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.addInitScript((colorMode) => {
		localStorage.setItem('colorMode', colorMode);
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	}, mode);
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
}

test('V32-2 toolbar icon system maps V3.2 glyphs, defaults and real controls in Día and Noche', async ({ page }) => {
	const captureDir = process.env.MODORA_V32_2_CAPTURES;
	if (captureDir) await mkdir(captureDir, { recursive: true });
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await stubTauri(page);
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	const left = () => page.locator('.top-toolbar .top-left-buttons .toolbar-icon');
	const right = () => page.locator('.toolbar-right .button-row > .toolbar-icon, .toolbar-right .reminder-wrapper > .toolbar-icon');
	const menu = () => page.locator('.top-toolbar .cluster .toolbar-icon');
	const trigger = page.locator('.top-toolbar .cluster-trigger');

	expect(await labels(left())).toEqual(['Open photo mode', 'Open memory graph', 'Photoboard']);
	expect(await labels(right())).toEqual(['Clear chat history', 'Open reminders', 'Launch overlay', 'App info', 'Controls']);
	const leftIcons = await Promise.all((await left().all()).map(iconOf));
	expect(leftIcons.map((i) => i.icon)).toEqual(['photo', 'brain', 'image']);
	leftIcons.forEach((icon, index) => expectDefaults(icon, ['photo', 'brain', 'image'][index]));
	expect(leftIcons[0].paths).toContain('M3 7h4l2-3h6l2 3h4v13H3z');
	expect(leftIcons[0].circles).toContainEqual(['12', '13', '3.6']);
	expect(leftIcons[1].paths[0]).toMatch(/^M12 4\.5/);
	expect(leftIcons[2].rects).toContainEqual(['3', '4', '18', '16']);
	const rightIcons = await Promise.all((await right().all()).map(iconOf));
	expect(rightIcons.map((i) => i.icon)).toEqual(['trash', 'bell', 'overlay', 'info', 'menu']);
	rightIcons.forEach((icon, index) => expectDefaults(icon, ['trash', 'bell', 'overlay', 'info', 'menu'][index]));
	expect(rightIcons[2].rects).toContainEqual(['3', '4', '18', '12']);
	expect(rightIcons[2].paths).toContain('M8 20h8M12 16v4');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-2-toolbar-day.png`, animations: 'disabled' });

	await trigger.click();
	expect(await labels(menu())).toEqual(['Settings', 'Camera settings', 'Theme: System', 'Enter AR', 'Quit Modora']);
	const triggerOpen = await iconOf(trigger);
	expectDefaults(triggerOpen, 'x');
	expect(triggerOpen.paths).toContain('M5 5l14 14M19 5L5 19');
	const menuIcons = await Promise.all((await menu().all()).map(iconOf));
	expect(menuIcons.map((i) => i.icon)).toEqual(['gear', 'camera', 'monitor', 'cube', 'power']);
	menuIcons.forEach((icon, index) => expectDefaults(icon, ['gear', 'camera', 'monitor', 'cube', 'power'][index]));
	expect(menuIcons[0].circles).toContainEqual(['12', '12', '6.5']);
	expect(menuIcons[1].paths).toContain('M16 10l5-3v10l-5-3');
	expect(menuIcons[2].rects).toContainEqual(['3', '4', '18', '12']);
	expect(menuIcons[3].paths).toContain('M12 3l8 4.5v9L12 21l-8-4.5v-9z');
	expect(menuIcons[4].paths).toContain('M12 3v9');
	await expect(page.locator('.top-toolbar .cluster [data-icon="wand"]')).toHaveCount(0);
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-2-menu-day.png`, animations: 'disabled' });
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	const nightLeft = await Promise.all((await left().all()).map(iconOf));
	nightLeft.forEach((icon, index) => expectDefaults(icon, ['photo', 'brain', 'image'][index]));
	expect(nightLeft[0].stroke).toBe('rgb(168, 165, 155)');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-2-toolbar-night.png`, animations: 'disabled' });
	await trigger.click();
	const nightTrigger = await iconOf(trigger);
	expectDefaults(nightTrigger, 'x');
	expect(nightTrigger.stroke).toBe('rgb(17, 17, 16)');
	if (captureDir) await page.screenshot({ path: `${captureDir}/v32-2-menu-night.png`, animations: 'disabled' });
	await menu().nth(1).click();
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toHaveCount(0);
	await expect(trigger).toBeFocused();
});

test('V32-2 FloatingChatIcon uses the V3.2 chat glyph, keeps toggle/focus and Day/Night', async ({ page }) => {
	const captureDir = process.env.MODORA_V32_2_CAPTURES;
	if (captureDir) await mkdir(captureDir, { recursive: true });
	for (const mode of ['light', 'dark'] as const) {
		await openOverlay(page, mode);
		const chat = page.locator('.chat-controls .floating-chat-icon');
		await expect(chat).toHaveAccessibleName('Open chat');
		const closed = await iconOf(chat);
		expectDefaults(closed, 'chat', '16px');
		expect(closed.paths).toContain('M3 4h18v13H9l-5 4v-4H3z');
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-2-overlay-${mode === 'light' ? 'day' : 'night'}.png`, animations: 'disabled' });
		await chat.click();
		await expect(chat).toHaveAccessibleName('Collapse chat');
		await expect(page.locator('.quick-chat-popover')).toBeVisible();
		const open = await iconOf(chat);
		expectDefaults(open, 'x', '16px');
		expect(open.paths).toContain('M5 5l14 14M19 5L5 19');
		await chat.click();
		await expect(chat).toHaveAccessibleName('Open chat');
		await expect(page.locator('.quick-chat-popover')).toHaveCount(0);
		expect((await iconOf(chat)).paths).toContain('M3 4h18v13H9l-5 4v-4H3z');
	}
});

test('V32-2 preserves explicit stroke overrides, attach semantics and filled brand/provider glyphs', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await stubTauri(page);
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	const attach = page.getByRole('button', { name: 'Attach an image', exact: true });
	const attachIcon = await iconOf(attach);
	expectDefaults(attachIcon, 'attach', '20px');
	expect(attachIcon.paths).toContain('M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14 7.5');

	await page.locator('.top-toolbar').getByRole('button', { name: 'App info', exact: true }).click();
	const about = page.getByRole('dialog', { name: 'About Modora' });
	await expect(about).toBeVisible();
	const github = await about.locator('.row-icon svg').evaluate((svg) => ({
		fill: getComputedStyle(svg).fill,
		fillAttr: svg.getAttribute('fill'),
		paths: [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d')).join('').length
	}));
	expect(github.fill).not.toBe('none');
	expect(github.fillAttr).toBe('currentColor');
	expect(github.paths).toBeGreaterThan(1000);
	await about.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(about).toHaveCount(0);

	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Custom', exact: true }).click();
	const uploadDialog = page.getByRole('dialog', { name: 'Upload Custom Model' });
	await expect(uploadDialog).toBeVisible();
	const upload = await uploadDialog.locator('.uploader svg').evaluate((svg) => ({
		icon: svg.getAttribute('data-icon'),
		strokeWidthAttr: svg.getAttribute('stroke-width'),
		strokeWidth: getComputedStyle(svg).strokeWidth,
		cap: getComputedStyle(svg).strokeLinecap,
		join: getComputedStyle(svg).strokeLinejoin
	}));
	expect(upload).toEqual({ icon: 'upload', strokeWidthAttr: '1.5', strokeWidth: '1.5px', cap: 'square', join: 'miter' });
	await uploadDialog.getByRole('button', { name: 'Close model upload', exact: true }).click();

	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await page.getByRole('switch', { name: 'Chat (LLM)', exact: true }).check();
	const dropdown = page.locator('.dropdown-trigger').first();
	await expect(dropdown).toBeVisible();
	await dropdown.click();
	const providerPath = page.locator('.provider-icon svg path').first();
	await expect(providerPath).toBeVisible();
	expect(await providerPath.evaluate((node) => getComputedStyle(node).fill)).not.toBe('none');
});
