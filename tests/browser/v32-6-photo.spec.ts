import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_6_CAPTURES;
const panelOf = (page: Page) => page.getByRole('region', { name: 'Photo mode', exact: true });
const settle = (page: Page) =>
	page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function openPhoto(page: Page) {
	await page.getByRole('button', { name: 'Open photo mode', exact: true }).click();
	const panel = panelOf(page);
	await expect(panel).toBeVisible();
	return panel;
}

const photoStyles = (page: Page) =>
	page.evaluate(() => {
		const read = (sel: string, props: string[]) => {
			const s = getComputedStyle(document.querySelector(sel)!);
			return Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)]));
		};
		const box = document.querySelector('.photo-panel')!.getBoundingClientRect();
		const layers = Object.fromEntries(
			['.photo-vignette', '.photo-grid', '.frame-preview', '.sticker-layer'].map((sel) => {
				const s = getComputedStyle(document.querySelector(sel)!);
				return [sel, { z: s.zIndex, pe: s.pointerEvents }];
			})
		);
		const body = document.querySelector('.tab-content')!;
		return {
			box: [Math.round(box.x), Math.round(box.y), Math.round(box.width)],
			shell: read('.photo-panel', ['background-color', 'border-top-color', 'box-shadow', 'backdrop-filter', 'padding']),
			header: read('.panel-header', ['padding', 'border-bottom-width']),
			title: read('.panel-title', ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform']),
			sq: read('.panel-title .sq', ['width', 'height', 'background-color']),
			action: read('.panel-header .btn-icon', ['width', 'height']),
			status: getComputedStyle(document.querySelector('.photo-panel [role="status"]')!).color,
			tabs: read('[role="tablist"]', ['padding', 'gap', 'background-color', 'border-bottom-width']),
			active: read('[role="tab"][aria-selected="true"]', ['height', 'padding', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'background-color', 'border-top-color', 'color', 'box-shadow']),
			idle: read('[role="tab"]:not([aria-selected="true"])', ['color']),
			body: read('.tab-content', ['padding', 'gap', 'overflow-y']),
			bodyFits: body.scrollWidth <= body.clientWidth,
			capture: read('.capture-row', ['padding', 'gap', 'border-top-width']),
			timer: read('.capture-row [aria-label="3s self-timer"]', ['height', 'background-color', 'font-family', 'font-size', 'font-weight', 'text-transform']),
			swatch: read('.swatches button', ['width', 'height', 'border-top-width']),
			layers,
			bg: getComputedStyle(document.querySelector('.photo-bg-layer')!).backgroundColor,
			filter: getComputedStyle(document.querySelector('.vrm-stage')!).filter
		};
	});

test('V32-6 Photo mode matches the V3.2 shell, tabs, controls, capture and layers in Day/Night', async ({ page }) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });
	const panel = await openPhoto(page);
	await expect(page.locator('.wake-status')).toHaveCSS('display', 'none');
	await expect(page.locator('.photo-strip')).toHaveCount(0);
	await panel.getByRole('switch', { name: 'Thirds grid', exact: true }).check();
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	for (const name of ['White', 'Warm', 'Polaroid']) await panel.getByRole('button', { name, exact: true }).click();
	await panel.getByRole('switch', { name: 'Vignette', exact: true }).check();
	await panel.getByRole('tab', { name: 'Sticker', exact: true }).click();
	await panel.getByRole('button', { name: 'Modora logo', exact: true }).click();
	await expect(page.locator('.sticker-layer .sticker')).toHaveCount(1);
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	const timer = panel.getByRole('button', { name: '3s self-timer', exact: true });
	await timer.click();
	await expect(timer).toHaveAttribute('aria-pressed', 'true');
	await expect(timer).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	await timer.click();
	await expect(timer).toHaveAttribute('aria-pressed', 'false');
	const themes = {
		day: { scheme: 'light', l2: 'rgb(255, 255, 255)', edge: 'rgb(22, 22, 21)', ink3: 'rgb(127, 123, 114)', l3: 'rgb(243, 242, 238)', on: 'rgb(22, 22, 21)', ok: 'rgb(6, 104, 74)' },
		night: { scheme: 'dark', l2: 'rgb(42, 42, 39)', edge: 'rgb(60, 59, 54)', ink3: 'rgb(124, 121, 111)', l3: 'rgb(53, 53, 48)', on: 'rgb(17, 17, 16)', ok: 'rgb(52, 211, 153)' }
	} as const;
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await settle(page);
		const s = await photoStyles(page);
		expect.soft(s.box).toEqual([14, 14, 372]);
		expect.soft(s.shell).toMatchObject({ 'background-color': spec.l2, 'border-top-color': spec.edge, 'backdrop-filter': 'none', padding: '0px' });
		expect.soft(s.shell['box-shadow']).toContain('5px 5px 0px 0px');
		expect.soft(s.header).toMatchObject({ padding: '10px 8px 9px 12px', 'border-bottom-width': '1px' });
		expect.soft(s.title).toMatchObject({ 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase' });
		expect.soft(s.title['font-family']).toContain('JetBrains Mono');
		expect.soft(parseFloat(s.title['letter-spacing'])).toBeCloseTo(1.4, 1);
		expect.soft(s.sq).toEqual({ width: '7px', height: '7px', 'background-color': 'rgb(255, 90, 31)' });
		expect.soft(s.action).toEqual({ width: '24px', height: '24px' });
		expect.soft(s.status).toBe(spec.ok);
		expect.soft(s.tabs).toMatchObject({ padding: '6px 8px', gap: '2px', 'background-color': 'rgba(0, 0, 0, 0)', 'border-bottom-width': '1px' });
		expect.soft(s.active).toMatchObject({
			height: '26px', padding: '0px 6px', 'font-size': '9.5px', 'font-weight': '700', 'text-transform': 'uppercase',
			'background-color': 'rgb(255, 90, 31)', 'border-top-color': name === 'day' ? 'rgb(22, 22, 21)' : 'rgb(255, 90, 31)', color: spec.on
		});
		expect.soft(s.active['font-family']).toContain('JetBrains Mono');
		expect.soft(parseFloat(s.active['letter-spacing'])).toBeCloseTo(0.57, 1);
		expect.soft(s.idle.color).toBe(spec.ink3);
		expect.soft(s.body).toMatchObject({ padding: '14px', gap: '14px', 'overflow-y': 'auto' });
		expect.soft(s.bodyFits).toBe(true);
		expect.soft(s.capture).toMatchObject({ padding: '12px 14px 14px', gap: '10px', 'border-top-width': '1px' });
		expect.soft(s.timer).toMatchObject({ height: '30px', 'background-color': spec.l3, 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase' });
		expect.soft(s.timer['font-family']).toContain('JetBrains Mono');
		expect.soft(s.swatch).toMatchObject({ width: '34px', height: '34px', 'border-top-width': '1px' });
		expect.soft(s.layers).toEqual({
			'.photo-vignette': { z: '5', pe: 'none' }, '.photo-grid': { z: '6', pe: 'none' },
			'.frame-preview': { z: '7', pe: 'none' }, '.sticker-layer': { z: '8', pe: 'none' }
		});
		expect.soft(s.bg).toBe('rgb(255, 255, 255)');
		expect.soft(s.filter).toMatch(/saturate|sepia/);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-6-photo-${name}.png`, animations: 'disabled' });
	}
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 390, height: 844 });
	await settle(page);
	const narrow = await page.evaluate(() => {
		const box = document.querySelector('.photo-panel')!.getBoundingClientRect();
		const body = document.querySelector('.tab-content')!;
		return { box: [Math.round(box.x), Math.round(box.y), Math.round(box.width)], fitsHeight: box.y + box.height <= 844 - 14 + 1, fitsWidth: body.scrollWidth <= body.clientWidth };
	});
	expect.soft(narrow).toEqual({ box: [14, 14, 260], fitsHeight: true, fitsWidth: true });
	await expect(panel.locator('.capture-row').getByRole('button', { name: 'Capture', exact: true })).toBeVisible();
	await panel.getByRole('button', { name: 'Collapse panel', exact: true }).click();
	const pill = page.locator('.photo-pill');
	await expect(pill).toBeVisible();
	await expect(pill).toBeFocused();
	expect.soft(await pill.evaluate((el) => {
		const s = getComputedStyle(el);
		return { width: s.width, height: s.height, bg: s.backgroundColor, border: s.borderTopColor };
	})).toEqual({ width: '34px', height: '34px', bg: 'rgb(255, 255, 255)', border: 'rgb(22, 22, 21)' });
	await pill.click();
	await expect(panel).toBeVisible();
});

test('V32-6 preserves Photo on/off actions, draft, keyboard, countdown, compositing and download', async ({ page }) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });
	const input = page.locator('.chat-window textarea');
	const wake = page.getByRole('button', { name: /Turn off keep screen awake/ });
	await input.fill('Draft survives photo mode');
	await expect(wake).toBeVisible();
	const before = { wake: await wake.isVisible(), input: await input.inputValue(), toolbar: await page.locator('.top-toolbar button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))) };
	const panel = await openPhoto(page);
	const camera = panel.getByRole('tab', { name: 'Camera', exact: true });
	await camera.focus();
	await camera.press('ArrowRight');
	const pose = panel.getByRole('tab', { name: 'Pose', exact: true });
	await expect(pose).toBeFocused();
	await expect(pose).toHaveAttribute('aria-selected', 'true');
	await expect(input).toHaveValue('Draft survives photo mode');
	await expect(page.locator('.chat-window')).toBeHidden();
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	for (const [role, name] of [['button', 'White'], ['button', 'Warm'], ['button', 'Polaroid'], ['switch', 'Vignette']] as const) {
		await panel.getByRole(role, { name, exact: true }).click();
	}
	await expect(panel.getByRole('button', { name: 'Warm', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(panel.getByRole('button', { name: 'Polaroid', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(panel.getByRole('switch', { name: 'Vignette', exact: true })).toBeChecked();
	await panel.getByRole('tab', { name: 'Sticker', exact: true }).click();
	await panel.getByRole('button', { name: 'Modora logo', exact: true }).click();
	await expect(page.locator('.sticker-layer .sticker')).toHaveCount(1);
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	const downloadPromise = page.waitForEvent('download');
	await panel.getByRole('button', { name: 'Capture', exact: true }).click();
	const download = await downloadPromise;
	const filenameOk = /^modora-photo-\d+\.png$/.test(download.suggestedFilename());
	await expect(panel.getByRole('status')).toHaveText('Photo saved', { timeout: 20_000 });
	expect(filenameOk).toBe(true);
	const during = {
		tabs: await panel.getByRole('tab').allTextContents(), activeTab: await panel.getByRole('tab', { selected: true }).textContent(),
		warm: await panel.getByRole('button', { name: 'Warm', exact: true }).getAttribute('aria-pressed'),
		polaroid: await panel.getByRole('button', { name: 'Polaroid', exact: true }).getAttribute('aria-pressed'),
		vignette: await panel.getByRole('switch', { name: 'Vignette', exact: true }).isChecked(),
		sticker: await page.locator('.sticker-layer .sticker').count(), status: await panel.getByRole('status').textContent(), download: filenameOk
	};
	await panel.getByRole('tab', { name: 'Sticker', exact: true }).click();
	await panel.getByRole('button', { name: 'Remove sticker 1', exact: true }).click();
	await expect(page.locator('.sticker-layer .sticker')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect(input).toBeVisible();
	await expect(input).toHaveValue('Draft survives photo mode');
	const after = { panel: await panelOf(page).count(), input: await input.inputValue(), wake: await wake.isVisible(), chatVisible: await page.locator('.chat-window').isVisible() };
	const reopened = await openPhoto(page);
	const timer = reopened.getByRole('button', { name: '3s self-timer', exact: true });
	await timer.click();
	await expect(timer).toHaveAttribute('aria-pressed', 'true');
	await reopened.getByRole('button', { name: 'Snap', exact: true }).click();
	await expect(page.locator('.countdown')).toHaveText('3');
	const countdown = { timer: await timer.getAttribute('aria-pressed'), text: await page.locator('.countdown').textContent() };
	console.log(`V32-6-DIFF ${JSON.stringify({ before, during, after, countdown })}`);
	await reopened.getByRole('button', { name: 'Exit photo mode', exact: true }).click();
	await expect(panelOf(page)).toHaveCount(0);
	await expect(input).toBeVisible();
});
