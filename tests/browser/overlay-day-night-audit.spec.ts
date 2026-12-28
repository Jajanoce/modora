import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

// Overlay Day/Night relief audit. Port is playwright.config.ts (5188); never 5173.
// Screenshots: set OVERLAY_AUDIT_SHOT_DIR to an absolute directory; otherwise
// captures go to Playwright's testInfo.outputPath().
type Mode = 'day' | 'night';
const THEMES = {
	day: {
		ink: 'rgb(22, 22, 21)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', plate: 'rgb(184, 179, 164)',
		seam: 'rgb(22, 22, 21)', zInk: 'rgb(22, 22, 21)', errorText: 'rgb(193, 0, 7)',
		shBtn: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px',
		layerShadow: 'rgb(22, 22, 21) 1px 1px 0px 0px', pillShadow: 'rgb(22, 22, 21) 2px 2px 0px 0px'
	},
	night: {
		ink: 'rgb(236, 234, 228)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', plate: 'rgb(58, 57, 51)',
		seam: 'rgb(10, 10, 9)', zInk: 'rgb(207, 203, 194)', errorText: 'rgb(255, 119, 122)',
		shBtn: 'rgb(58, 57, 51) 3px 3px 0px 0px',
		cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px',
		layerShadow: 'rgb(58, 57, 51) 1px 1px 0px 0px', pillShadow: 'rgb(58, 57, 51) 2px 2px 0px 0px'
	}
} as const;
const ONE_PX = ['1px', '1px', '1px', '1px'] as const;
const UNIT2_GEOMETRY = {
	quickClose: [785, 462, 34, 34], quickInput: [459, 675, 320, 34], meBubble: [701, 534, 113, 42],
	replyBubble: [524, 647, 232, 42], replyTail: [632, 680, 17, 17],
	statsClose: [837, 185, 34, 34], statsCell: [663, 319, 18, 10], cameraClose: [1177, 26, 34, 34]
};
const SIGNAL = 'rgb(255, 90, 31)';
const four = (color: string) => [color, color, color, color];

async function shoot(page: Page, name: string, animations: 'disabled' | 'allow' = 'disabled') {
	const shotDir = process.env.OVERLAY_AUDIT_SHOT_DIR;
	if (shotDir) mkdirSync(shotDir, { recursive: true });
	const path = shotDir ? `${shotDir}/${name}.png` : test.info().outputPath(`${name}.png`);
	await page.screenshot({ path, fullPage: true, omitBackground: true, animations });
	expect(statSync(path).size, path).toBeGreaterThan(1000);
	console.log(`Overlay audit shot: ${path}`);
	return path;
}

async function crop(page: Page, name: string, selector: string, pad = 10, scale = 3) {
	const shotDir = process.env.OVERLAY_AUDIT_SHOT_DIR;
	if (shotDir) mkdirSync(shotDir, { recursive: true });
	const path = shotDir ? `${shotDir}/${name}.png` : test.info().outputPath(`${name}.png`);
	const box = await page.locator(selector).first().boundingBox();
	if (!box) throw new Error(`crop target missing: ${selector}`);
	const client = await page.context().newCDPSession(page);
	try {
		const shot = await client.send('Page.captureScreenshot', {
			format: 'png', captureBeyondViewport: false,
			clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2, scale }
		});
		writeFileSync(path, Buffer.from(shot.data, 'base64'));
	} finally {
		await client.detach();
	}
	expect(statSync(path).size, path).toBeGreaterThan(1000);
	console.log(`Overlay audit crop: ${path}`);
	return path;
}

const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function readSurface(page: Page, selector: string) {
	return page.evaluate((selector) => {
		const el = document.querySelector(selector);
		if (!el) return null;
		const css = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return {
			box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
			widths: ['Top', 'Right', 'Bottom', 'Left'].map((side) => css.getPropertyValue(`border-${side.toLowerCase()}-width`)),
			colors: ['Top', 'Right', 'Bottom', 'Left'].map((side) => css.getPropertyValue(`border-${side.toLowerCase()}-color`)),
			boxShadow: css.boxShadow, radius: css.borderTopLeftRadius, color: css.color, backgroundColor: css.backgroundColor
		};
	}, selector);
}

async function readTail(page: Page) {
	return page.evaluate(() => {
		const el = document.querySelector('.speech-bubble-container.docked .bubble-tail-down');
		if (!el) return null;
		const css = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return {
			box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
			rightWidth: css.borderRightWidth, rightColor: css.borderRightColor,
			bottomWidth: css.borderBottomWidth, bottomColor: css.borderBottomColor, backgroundColor: css.backgroundColor
		};
	});
}

async function readRangeInput(page: Page) {
	return page.evaluate(() => {
		const el = document.querySelector('.camera-panel input[type="range"]');
		if (!el) return null;
		const css = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return { box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], appearance: css.appearance };
	});
}

function matches(label: string, actual: unknown, expected: Record<string, unknown>, failures: string[]) {
	for (const [key, value] of Object.entries(expected)) {
		const got = (actual as Record<string, unknown> | null)?.[key];
		if (JSON.stringify(got) !== JSON.stringify(value)) failures.push(`${label}.${key}: ${JSON.stringify(got)} != ${JSON.stringify(value)}`);
	}
}

async function openOverlay(page: Page, mode: Mode, options: { autoHide?: boolean; reducedMotion?: 'reduce' | 'no-preference' } = {}) {
	const { autoHide = false, reducedMotion = 'reduce' } = options;
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: mode === 'day' ? 'light' : 'dark', reducedMotion });
	await page.addInitScript(({ colorMode, autoHide }) => {
		localStorage.setItem('colorMode', colorMode);
		localStorage.setItem('modora-display', JSON.stringify({ textRevealSpeed: 'off', autoHideControls: autoHide }));
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		class FakeRecognition extends EventTarget {
			onstart: (() => void) | null = null;
			onend: (() => void) | null = null;
			start() { this.onstart?.(); }
			stop() { this.onend?.(); }
			abort() { this.onend?.(); }
		}
		Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'overlay' } }, transformCallback: () => 1,
				async invoke(command: string) {
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					if (command === 'set_overlay_no_blur' || command === 'set_overlay_opaque' || command === 'set_overlay_no_border') return true;
					if (command === 'plugin:window|get_all_windows') return [];
					if (command === 'plugin:window|outer_position') return { x: 0, y: 0 };
					if (command === 'plugin:window|scale_factor') return 1;
					if (command === 'plugin:window|is_focused') return true;
					if (command.startsWith('plugin:event|')) return 1;
					if (command.startsWith('plugin:global-shortcut|')) return true;
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	}, { colorMode: mode === 'day' ? 'light' : 'dark', autoHide });
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await expect(page.locator('html')).toHaveClass(mode === 'night' ? /dark/ : /^(?!.*dark)/);
}

async function revealRail(page: Page) {
	const box = (await page.locator('.overlay-rail').boundingBox())!;
	await page.mouse.move(box.x + box.width - 1, box.y + 10);
}

async function readChrome(page: Page) {
	return page.evaluate(() => {
		const boxOf = (el: Element) => {
			const css = getComputedStyle(el);
			return {
				widths: [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth],
				colors: [css.borderTopColor, css.borderRightColor, css.borderBottomColor, css.borderLeftColor],
				boxShadow: css.boxShadow, backgroundColor: css.backgroundColor, radius: css.borderTopLeftRadius
			};
		};
		const read = (selector: string) => boxOf(document.querySelector(selector)!);
		const pseudo = (selector: string, which: '::before' | '::after') => {
			const css = getComputedStyle(document.querySelector(selector)!, which);
			return {
				width: css.borderTopWidth, color: css.borderTopColor, boxShadow: css.boxShadow,
				backgroundColor: css.backgroundColor, opacity: css.opacity, transform: css.transform
			};
		};
		return {
			overlayAppBackground: getComputedStyle(document.querySelector('.overlay-app')!).backgroundColor,
			resizeTab: read('.resize-tab'),
			rail: [...document.querySelectorAll('.rail-btn')].map((el) => ({ label: el.getAttribute('aria-label'), ...boxOf(el) })),
			dockFace: read('.chat-controls-face'), stats: read('.companion-stats-trigger'),
			mic: read('.floating-mic-btn'), chat: read('.floating-chat-icon'),
			dockAfter: pseudo('.chat-controls', '::after'), resizeAfter: pseudo('.resize-slot', '::after'),
			railAfter: pseudo('.rail-slot', '::after'), resizeBefore: pseudo('.resize-slot', '::before'),
			railBefore: pseudo('.rail-slot', '::before'), dockBefore: pseudo('.chat-controls', '::before')
		};
	});
}

async function nightChromeOffenders(page: Page, rootSelector = '.overlay-container') {
	return page.evaluate(({ seam, zInk, rootSelector }) => {
		const failures: string[] = [];
		const root = document.querySelector(rootSelector);
		if (!root) return [`missing ${rootSelector}`];
		for (const el of root.querySelectorAll<HTMLElement>('*')) {
			const css = getComputedStyle(el);
			if (css.display === 'none' || css.visibility === 'hidden') continue;
			const label = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`;
			if (/inset/.test(css.boxShadow)) failures.push(`${label} inset shadow: ${css.boxShadow}`);
			if (css.boxShadow.includes(seam)) failures.push(`${label} Night seam shadow: ${css.boxShadow}`);
			const inked = (['top', 'right', 'bottom', 'left'] as const).filter((side) =>
				Number.parseFloat(css.getPropertyValue(`border-${side}-width`)) > 0 && css.getPropertyValue(`border-${side}-color`) === zInk
			);
			if (inked.length) failures.push(`${label} border uses --z-ink: ${inked.join(', ')}`);
		}
		return failures;
	}, { seam: THEMES.night.seam, zInk: THEMES.night.zInk, rootSelector });
}

type LayerRead = {
	wire: { width: string; color: string; opacity: string };
	plate: { backgroundColor: string; boxShadow: string; opacity: string; transform: string };
};
type AutoHideLayers = { resize: LayerRead; rail: LayerRead; dock: LayerRead };

async function readAutoHideLayers(page: Page): Promise<AutoHideLayers> {
	return page.evaluate(() => {
		const root = document.querySelector('.overlay-container')!;
		const read = (selector: string) => {
			const el = root.querySelector(selector)!;
			const before = getComputedStyle(el, '::before');
			const after = getComputedStyle(el, '::after');
			return {
				wire: { width: before.borderTopWidth, color: before.borderTopColor, opacity: before.opacity },
				plate: {
					backgroundColor: after.backgroundColor, boxShadow: after.boxShadow,
					opacity: after.opacity, transform: after.transform
				}
			};
		};
		return { resize: read('.resize-slot'), rail: read('.rail-slot'), dock: read('.chat-controls') };
	});
}

function checkAutoHideLayers(layers: AutoHideLayers, theme: (typeof THEMES)[Mode]) {
	expect(layers.resize.wire).toMatchObject({ width: '1px', color: theme.inEdge });
	expect(layers.rail.wire).toMatchObject({ width: '1px', color: theme.inEdge });
	expect(layers.dock.wire).toMatchObject({ width: '1px', color: theme.edge });
	for (const layer of [layers.resize, layers.rail, layers.dock]) {
		expect(layer.plate.backgroundColor).toBe(theme.plate);
		expect(layer.plate.boxShadow).toBe(theme.layerShadow);
		expect(layer.plate.boxShadow).not.toContain('inset');
	}
}

for (const mode of ['day', 'night'] as const) {
	test(`Overlay chrome follows Day/Night relief rules (${mode})`, async ({ page }) => {
		test.setTimeout(90_000);
		const theme = THEMES[mode];
		await openOverlay(page, mode);
		const chrome = await readChrome(page);

		expect(chrome.overlayAppBackground).toBe('rgba(0, 0, 0, 0)');
		expect(chrome.resizeTab.widths).toEqual(ONE_PX);
		expect(chrome.resizeTab.colors).toEqual(four(theme.inEdge));
		expect(chrome.resizeTab.boxShadow).toBe(theme.shBtn);
		expect(chrome.resizeTab.radius).toBe('0px');
		expect(chrome.rail).toHaveLength(6);
		for (const button of chrome.rail) {
			expect(button.widths, `${mode} ${button.label} widths`).toEqual(ONE_PX);
			expect(button.colors, `${mode} ${button.label} colors`).toEqual(four(theme.inEdge));
			expect(button.boxShadow, `${mode} ${button.label} shadow`).toBe(theme.shBtn);
		}
		expect(chrome.dockFace.widths).toEqual(ONE_PX);
		expect(chrome.dockFace.colors).toEqual(four(theme.edge));
		expect(chrome.dockFace.boxShadow).toBe('none');
		expect(chrome.dockFace.radius).toBe('0px');
		for (const [name, control] of [['stats', chrome.stats], ['mic', chrome.mic], ['chat', chrome.chat]] as const) {
			expect(control.widths, `${mode} ${name} widths`).toEqual(ONE_PX);
			expect(control.colors, `${mode} ${name} colors`).toEqual(four(theme.inEdge));
			expect(control.boxShadow, `${mode} ${name} shadow`).toBe('none');
		}
		expect(chrome.dockAfter).toMatchObject({
			backgroundColor: theme.plate, boxShadow: theme.layerShadow, opacity: '1', transform: 'matrix(1, 0, 0, 1, 5, 5)'
		});
		for (const layer of [chrome.resizeAfter, chrome.railAfter]) {
			expect(layer).toMatchObject({ backgroundColor: theme.plate, boxShadow: theme.layerShadow });
		}
		expect(chrome.railAfter.transform).toBe('matrix(1, 0, 0, 1, 3, 3)');
		expect(chrome.resizeBefore).toMatchObject({ width: '1px', color: theme.inEdge });
		expect(chrome.railBefore).toMatchObject({ width: '1px', color: theme.inEdge });
		expect(chrome.dockBefore).toMatchObject({ width: '1px', color: theme.edge });
		if (mode === 'night') {
			for (const shadow of [chrome.resizeTab.boxShadow, chrome.dockAfter.boxShadow, chrome.resizeAfter.boxShadow, chrome.railAfter.boxShadow]) {
				expect(shadow).not.toContain(theme.seam);
			}
			for (const wire of [chrome.resizeBefore, chrome.railBefore, chrome.dockBefore]) {
				expect(wire.color).not.toBe(theme.zInk);
				expect(wire.color).not.toBe('rgba(0, 0, 0, 0)');
			}
			expect(await nightChromeOffenders(page)).toEqual([]);
		} else {
			for (const shadow of [chrome.resizeTab.boxShadow, ...chrome.rail.map((button) => button.boxShadow), chrome.dockAfter.boxShadow, chrome.resizeAfter.boxShadow, chrome.railAfter.boxShadow]) {
				expect(shadow).toContain(theme.seam);
			}
		}

		await revealRail(page);
		await expect(page.locator('.rail-btn').first()).toHaveCSS('opacity', '1');
		await shoot(page, `overlay-chrome-${mode}`);

		const settings = page.getByRole('button', { name: 'Open Settings, keep avatar visible', exact: true });
		await settings.focus();
		await settings.press('Enter');
		await expect(page.locator('.window-error')).toBeVisible();
		await expect(page.locator('.window-error')).toContainText('The main window is unavailable');
		const alert = await page.evaluate(() => {
			const css = getComputedStyle(document.querySelector('.window-error')!);
			const buttonCss = getComputedStyle(document.querySelector('.window-error button')!);
			return {
				widths: [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth],
				colors: [css.borderTopColor, css.borderRightColor, css.borderBottomColor, css.borderLeftColor],
				boxShadow: css.boxShadow, radius: css.borderTopLeftRadius,
				buttonWidth: buttonCss.borderTopWidth, buttonColor: buttonCss.borderTopColor
			};
		});
		expect(alert.widths).toEqual(ONE_PX);
		expect(alert.colors).toEqual(four(theme.errorText));
		expect(alert.boxShadow).toBe(theme.shBtn);
		expect(alert.radius).toBe('0px');
		expect(alert.buttonWidth).toBe('1px');
		expect(alert.buttonColor).not.toBe('rgba(0, 0, 0, 0)');
		expect(alert.boxShadow).not.toContain('inset');
		if (mode === 'night') expect(alert.boxShadow).not.toContain(theme.seam);
		else expect(alert.boxShadow).toContain(theme.seam);
		await shoot(page, `overlay-window-error-${mode}`);
		if (mode === 'night') expect(await nightChromeOffenders(page)).toEqual([]);
		await page.getByRole('button', { name: 'Dismiss window error', exact: true }).click();
		await expect(page.locator('.window-error')).toHaveCount(0);

		// Web Speech is available only outside the Tauri webview; hide the stub for this state.
		await page.evaluate(() => {
			const target = window as unknown as Record<string, unknown>;
			target.__savedTauriInternals = target.__TAURI_INTERNALS__;
			delete target.__TAURI_INTERNALS__;
		});
		const mic = page.locator('.chat-controls').getByRole('button', { name: 'Quick voice input', exact: true });
		await mic.click();
		await expect(page.locator('.listening-pill')).toBeVisible();
		await page.mouse.move(640, 300);
		const pill = await page.evaluate(() => {
			const css = getComputedStyle(document.querySelector('.listening-pill')!);
			const recording = getComputedStyle(document.querySelector('.floating-mic-btn.recording')!);
			return {
				widths: [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth],
				colors: [css.borderTopColor, css.borderRightColor, css.borderBottomColor, css.borderLeftColor],
				boxShadow: css.boxShadow, radius: css.borderTopLeftRadius,
				recordingWidths: [recording.borderTopWidth, recording.borderRightWidth, recording.borderBottomWidth, recording.borderLeftWidth],
				recordingColor: recording.borderTopColor
			};
		});
		expect(pill.widths).toEqual(ONE_PX);
		expect(pill.colors).toEqual(four(theme.inEdge));
		expect(pill.boxShadow).toBe(theme.pillShadow);
		expect(pill.radius).toBe('0px');
		expect(pill.recordingWidths).toEqual(ONE_PX);
		expect(pill.recordingColor).toBe(SIGNAL);
		expect(pill.boxShadow).not.toContain('inset');
		if (mode === 'night') {
			expect(pill.colors).not.toContain(theme.zInk);
			expect(pill.boxShadow).not.toContain(theme.seam);
			expect(await nightChromeOffenders(page)).toEqual([]);
		} else expect(pill.boxShadow).toContain(theme.seam);
		await shoot(page, `overlay-listening-${mode}`);
		await page.locator('.chat-controls').getByRole('button', { name: 'Stop recording', exact: true }).click();
		await expect(page.locator('.listening-pill')).toHaveCount(0);
		await page.evaluate(() => {
			const target = window as unknown as Record<string, unknown>;
			target.__TAURI_INTERNALS__ = target.__savedTauriInternals;
			delete target.__savedTauriInternals;
		});

		// Hover/active states must not reintroduce the bright Night --z-ink border.
		await revealRail(page);
		const resizeTab = page.locator('.resize-tab');
		await expect(resizeTab).toHaveCSS('opacity', '1');
		await page.mouse.move(21, 21);
		const resizeHover = await resizeTab.evaluate((el) => {
			const css = getComputedStyle(el);
			return {
				widths: [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth],
				colors: [css.borderTopColor, css.borderRightColor, css.borderBottomColor, css.borderLeftColor]
			};
		});
		expect(resizeHover.widths).toEqual(ONE_PX);
		expect(resizeHover.colors).toEqual(four(theme.inEdge));

		const lock = page.getByRole('button', { name: 'Lock position', exact: true });
		await lock.focus();
		await lock.press('Enter');
		const active = page.getByRole('button', { name: 'Unlock position', exact: true });
		await expect(active).toHaveAttribute('aria-pressed', 'true');
		await page.mouse.move(640, 300);
		await expect(active).toHaveClass(/rail-btn-active/);
		const activeColors = await active.evaluate((el) => {
			const css = getComputedStyle(el);
			return [css.borderTopColor, css.borderRightColor, css.borderBottomColor, css.borderLeftColor];
		});
		expect(activeColors).toEqual(four(theme.inEdge));
		await active.press('Enter');
		await expect(page.getByRole('button', { name: 'Lock position', exact: true })).toHaveAttribute('aria-pressed', 'false');

		await revealRail(page);
		const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
		await camera.hover();
		await expect(camera).toHaveCSS('border-top-color', SIGNAL);
		await page.mouse.move(640, 300);
		await expect(camera).toHaveCSS('border-top-color', theme.inEdge);
		await expect(camera).toHaveCSS('border-left-color', theme.inEdge);
	});

	test(`Overlay auto-hide shadow decoupling keeps Day/Night relief (${mode})`, async ({ page }) => {
		test.setTimeout(90_000);
		const theme = THEMES[mode];
		await openOverlay(page, mode, { autoHide: true, reducedMotion: 'no-preference' });
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await page.waitForFunction(() => {
			const root = document.querySelector('.overlay-container');
			return root?.getAttribute('data-autohide') === 'on' && root.getAttribute('data-focus') === 'focused' && !root.hasAttribute('data-phase');
		});
		const focused = await readAutoHideLayers(page);
		checkAutoHideLayers(focused, theme);
		expect(focused.dock.plate.opacity).toBe('1');
		await shoot(page, `overlay-autohide-focused-${mode}`, 'allow');

		await page.evaluate(() => window.dispatchEvent(new Event('blur')));
		await page.waitForTimeout(140);
		const midExit = await readAutoHideLayers(page);
		checkAutoHideLayers(midExit, theme);
		for (const layer of [midExit.resize, midExit.rail, midExit.dock]) {
			expect(Number(layer.wire.opacity)).toBeGreaterThan(0);
			expect(Number(layer.plate.opacity)).toBeGreaterThan(0);
		}
		if (mode === 'night') {
			for (const layer of [midExit.resize, midExit.rail, midExit.dock]) {
				expect(layer.plate.boxShadow).not.toContain(theme.seam);
				expect(layer.wire.color).not.toBe(theme.zInk);
				expect(layer.wire.color).not.toBe('rgba(0, 0, 0, 0)');
			}
		}
		await shoot(page, `overlay-autohide-mid-exit-${mode}`, 'allow');
		await page.waitForFunction(() => {
			const root = document.querySelector('.overlay-container');
			return root?.getAttribute('data-focus') === 'blurred' && !root.hasAttribute('data-phase');
		});
		await expect.poll(async () => Number((await readAutoHideLayers(page)).resize.plate.opacity)).toBe(0);
		await expect.poll(async () => Number((await readAutoHideLayers(page)).dock.plate.opacity)).toBe(0);
		checkAutoHideLayers(await readAutoHideLayers(page), theme);
	});
}

for (const mode of ['day', 'night'] as const) {
	test(`Overlay Unit 2 quick chat, stats, camera and docked reply follow Day/Night relief (${mode})`, async ({ page }) => {
		test.setTimeout(120_000);
		const theme = THEMES[mode];
		const failures: string[] = [];
		await page.route('**/api/chat', (route) =>
			route.fulfill({ status: 200, contentType: 'text/plain', body: `0:${JSON.stringify('Respuesta acoplada de auditoría.')}\n` })
		);
		await openOverlay(page, mode);
		await page.evaluate(async () => {
			const modulesPath = '/src/lib/stores/modules.svelte.ts';
			const settingsPath = '/src/lib/stores/settings.svelte.ts';
			const eventsPath = '/src/lib/engine/events.ts';
			const dataPath = '/src/lib/data/events/index.ts';
			const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
			const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
			const { eventsApi } = await import(/* @vite-ignore */ eventsPath);
			const { allEvents } = await import(/* @vite-ignore */ dataPath);
			settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
			await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
			await modulesStore.setModuleEnabled('consciousness', true);
			await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
		});
		await page.evaluate(async () => {
			const chatPath = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ chatPath);
			chatStore.addMessage('user', 'Hola Modora');
			chatStore.addMessage('assistant', 'Respuesta breve');
		});

		await page.getByRole('button', { name: 'Open chat', exact: true }).click();
		const pop = page.locator('.quick-chat-popover');
		await expect(pop).toBeVisible();
		await expect(pop.locator('.quick-chat-message')).toHaveCount(2);
		const quick = {
			pop: await readSurface(page, '.quick-chat-popover'),
			close: await readSurface(page, '.quick-chat-close'),
			input: await readSurface(page, '.quick-chat-popover .input-wrapper'),
			me: await readSurface(page, '.quick-chat-message.me .quick-chat-bub')
		};
		matches('quick.popover', quick.pop, { widths: ONE_PX, colors: four(theme.inEdge), boxShadow: theme.cardShadow, radius: '0px' }, failures);
		matches('quick.close', quick.close, { widths: ONE_PX, colors: four(theme.inEdge), boxShadow: 'none', radius: '0px' }, failures);
		matches('quick.input', quick.input, { widths: ONE_PX, colors: four(theme.inEdge), boxShadow: 'none', radius: '0px' }, failures);
		matches('quick.me', quick.me, { widths: ONE_PX, colors: four(theme.edge), boxShadow: theme.shBtn, radius: '0px' }, failures);
		await shoot(page, `overlay-unit2-quick-chat-${mode}`);
		await crop(page, `unit2-quick-chat-popover-${mode}`, '.quick-chat-popover');
		await crop(page, `unit2-quick-chat-close-${mode}`, '.quick-chat-close');
		await crop(page, `unit2-quick-chat-form-${mode}`, '.quick-chat-form');
		await crop(page, `unit2-quick-chat-me-${mode}`, '.quick-chat-message.me .quick-chat-bub');
		if (mode === 'night') failures.push(...(await nightChromeOffenders(page)).map((f) => `quick ${f}`));

		// The overlay stubs Tauri for chrome; hide it so cloud chat uses /api/chat.
		await page.evaluate(() => {
			const target = window as unknown as Record<string, unknown>;
			target.__savedTauriInternals = target.__TAURI_INTERNALS__;
			delete target.__TAURI_INTERNALS__;
		});
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		await input.fill('Mensaje de auditoría');
		const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat');
		await input.press('Enter');
		expect((await response).ok()).toBe(true);
		await expect(pop).toHaveCount(0);
		await page.evaluate(() => {
			const target = window as unknown as Record<string, unknown>;
			target.__TAURI_INTERNALS__ = target.__savedTauriInternals;
			delete target.__savedTauriInternals;
		});
		const bubble = page.locator('.speech-bubble-container.docked');
		await expect(bubble.locator('.message')).toHaveText('Respuesta acoplada de auditoría.');
		const reply = { bubble: await readSurface(page, '.speech-bubble-container.docked .speech-bubble'), tail: await readTail(page) };
		matches('reply.bubble', reply.bubble, { widths: ONE_PX, colors: four(theme.edge), boxShadow: theme.cardShadow, radius: '0px', color: theme.ink }, failures);
		matches('reply.tail', reply.tail, { rightWidth: '1px', rightColor: theme.edge, bottomWidth: '1px', bottomColor: theme.edge }, failures);
		await shoot(page, `overlay-unit2-reply-bubble-${mode}`);
		await crop(page, `unit2-reply-bubble-${mode}`, '.speech-bubble-container.docked .speech-bubble');
		await crop(page, `unit2-reply-tail-${mode}`, '.speech-bubble-container.docked .bubble-tail-down', 14);
		if (mode === 'night') failures.push(...(await nightChromeOffenders(page)).map((f) => `reply ${f}`));
		await page.locator('.speech-bubble-container.docked .speech-bubble').click();
		await expect(page.locator('.speech-bubble-container')).toHaveCount(0);

		await page.getByRole('button', { name: 'Companion stats', exact: true }).click();
		const statsPop = page.locator('.companion-stats-popover');
		await expect(statsPop).toBeVisible();
		await settle(page);
		const stats = {
			pop: await readSurface(page, '.companion-stats-popover'),
			close: await readSurface(page, '.companion-stats-popover .stats-close'),
			cell: await readSurface(page, '.companion-stats-popover .z-meter-cell')
		};
		matches('stats.popover', stats.pop, { widths: ONE_PX, colors: four(theme.edge), boxShadow: theme.cardShadow, radius: '0px' }, failures);
		matches('stats.close', stats.close, { widths: ONE_PX, colors: four(theme.inEdge), boxShadow: 'none', radius: '0px' }, failures);
		matches('stats.cell', stats.cell, { widths: ONE_PX, colors: four(theme.inEdge) }, failures);
		await shoot(page, `overlay-unit2-stats-${mode}`);
		await crop(page, `unit2-stats-popover-${mode}`, '.companion-stats-popover');
		await crop(page, `unit2-stats-close-${mode}`, '.companion-stats-popover .stats-close');
		await crop(page, `unit2-stats-metric-${mode}`, '.companion-stats-popover .metric');
		await crop(page, `unit2-stats-tile-${mode}`, '.companion-stats-popover .activity > div');
		if (mode === 'night') failures.push(...(await nightChromeOffenders(page, '.companion-stats-popover')).map((f) => `stats ${f}`));
		await statsPop.getByRole('button', { name: 'Close companion stats' }).click();
		await expect(statsPop).toBeHidden();

		await revealRail(page);
		await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
		const cameraPanel = page.locator('.camera-panel');
		await expect(cameraPanel).toBeVisible();
		const disabledReset = await readSurface(page, '.camera-panel .btn-secondary');
		const zoom = page.getByRole('slider', { name: /Zoom/ });
		await zoom.focus();
		await zoom.press('ArrowRight');
		await expect(page.locator('.camera-panel .btn-secondary')).toBeEnabled();
		await expect(page.locator('.camera-panel .btn-secondary')).toHaveCSS('box-shadow', theme.shBtn);
		await settle(page);
		const camera = {
			panel: await readSurface(page, '.camera-panel'),
			close: await readSurface(page, '.camera-panel .panel-header .btn-icon'),
			value: await readSurface(page, '.camera-panel .control-value'),
			reset: await readSurface(page, '.camera-panel .btn-secondary'),
			range: await readRangeInput(page)
		};
		matches('camera.panel', camera.panel, { widths: ONE_PX, colors: four(theme.edge), boxShadow: theme.cardShadow, radius: '0px' }, failures);
		matches('camera.close', camera.close, { widths: ONE_PX, colors: four(theme.inEdge), boxShadow: 'none', radius: '0px' }, failures);
		matches('camera.value', camera.value, { widths: ONE_PX, colors: four(theme.inEdge) }, failures);
		matches('camera.reset.disabled', disabledReset, { widths: ONE_PX, colors: four(theme.edge), boxShadow: 'none' }, failures);
		matches('camera.reset', camera.reset, { widths: ONE_PX, colors: four(theme.edge), boxShadow: theme.shBtn }, failures);
		matches('camera.range', camera.range, { appearance: 'none' }, failures);
		await shoot(page, `overlay-unit2-camera-${mode}`);
		await crop(page, `unit2-camera-panel-${mode}`, '.camera-panel');
		await crop(page, `unit2-camera-close-${mode}`, '.camera-panel .panel-header .btn-icon');
		await crop(page, `unit2-camera-value-${mode}`, '.camera-panel .control-value');
		await crop(page, `unit2-camera-reset-${mode}`, '.camera-panel .btn-secondary');
		await crop(page, `unit2-camera-control-${mode}`, '.camera-panel .control');
		if (mode === 'night') failures.push(...(await nightChromeOffenders(page, '.camera-panel')).map((f) => `camera ${f}`));
		await page.keyboard.press('Escape');
		await expect(cameraPanel).toHaveCount(0);

		const geometry = {
			quickClose: quick.close!.box, quickInput: quick.input!.box, meBubble: quick.me!.box,
			replyBubble: reply.bubble!.box, replyTail: reply.tail!.box,
			statsClose: stats.close!.box, statsCell: stats.cell!.box, cameraClose: camera.close!.box
		};
		console.log(`Overlay Unit 2 geometry ${mode}: ${JSON.stringify(geometry)}`);
		expect(geometry).toEqual(UNIT2_GEOMETRY);
		expect(failures, failures.join('\n')).toEqual([]);
	});
}

test('Overlay color mode System, Light and Dark all reach html.dark', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await page.addInitScript(() => {
		localStorage.removeItem('colorMode');
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	const isDark = () => page.locator('html').evaluate((el) => el.classList.contains('dark'));
	const setMode = (colorMode: 'system' | 'light' | 'dark') =>
		page.evaluate((mode) => {
			localStorage.setItem('colorMode', mode);
			window.dispatchEvent(new StorageEvent('storage', { key: 'colorMode' }));
		}, colorMode);
	expect(await isDark(), 'System follows dark prefers-color-scheme').toBe(true);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await expect.poll(isDark, { message: 'System follows light prefers-color-scheme' }).toBe(false);
	await setMode('dark');
	expect(await isDark(), 'Forced Dark overrides light system').toBe(true);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	expect(await isDark(), 'Forced Dark ignores system change').toBe(true);
	await setMode('light');
	expect(await isDark(), 'Forced Light overrides dark system').toBe(false);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	expect(await isDark(), 'Forced Light stays light').toBe(false);
	await setMode('system');
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect.poll(isDark, { message: 'Returning to System follows dark' }).toBe(true);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await expect.poll(isDark, { message: 'Returning to System follows light' }).toBe(false);
});
