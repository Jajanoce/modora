import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { waitForHydration } from './helpers';
type Mode = 'light' | 'dark';
const captureDir = process.env.MODORA_T11_SHOTS;
const T = {
	light: { ink: 'rgb(22, 22, 21)', edge: 'rgb(22, 22, 21)', plate: 'rgb(184, 179, 164)', seam: 'rgb(22, 22, 21)', btn: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px' },
	dark: { ink: 'rgba(236, 234, 228, 0.16)', edge: 'rgb(60, 59, 54)', plate: 'rgb(58, 57, 51)', seam: 'rgb(10, 10, 9)', btn: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px' }
} as const;
async function openOverlay(page: Page, options: { autoHide?: boolean; border?: boolean; mode?: Mode; reducedMotion?: 'reduce' | 'no-preference'; opaqueFailFirst?: number; borderFailFirst?: number } = {}) {
	const { autoHide = false, border = false, mode = 'light', reducedMotion = 'no-preference', opaqueFailFirst = 0, borderFailFirst = 0 } = options;
	await page.setViewportSize({ width: 1280, height: 800 }); await page.emulateMedia({ colorScheme: mode === 'dark' ? 'dark' : 'light', reducedMotion });
	await page.addInitScript(({ mode, autoHide, border }) => {
		localStorage.setItem('colorMode', mode); localStorage.setItem('modora-display', JSON.stringify({ textRevealSpeed: 'off', autoHideControls: autoHide, disableWindowBorder: border })); (globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	}, { mode, autoHide, border });
	await page.addInitScript(({ opaqueFailFirst, borderFailFirst }) => {
		const opaque = { attempts: 0, calls: [] as boolean[] };
		const border = { attempts: 0, calls: [] as Array<{ enabled: boolean; applied: boolean }> };
		(globalThis as { __modoraOpaque?: typeof opaque }).__modoraOpaque = opaque;
		(globalThis as { __modoraBorder?: typeof border }).__modoraBorder = border;
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'overlay' } }, transformCallback: () => 1,
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					if (command === 'set_overlay_no_blur') return true;
					if (command === 'set_overlay_opaque') { const applied = ++opaque.attempts > opaqueFailFirst; opaque.calls.push(applied); return applied; }
					if (command === 'set_overlay_no_border') {
						const enabled = args?.enabled === true;
						const applied = ++border.attempts > borderFailFirst;
						border.calls.push({ enabled, applied });
						return applied;
					}
					if (command === 'plugin:window|get_all_windows') return ['main', 'overlay'];
					if (command === 'plugin:window|outer_position') return { x: 0, y: 0 };
					if (command === 'plugin:window|scale_factor') return 1;
					if (command.startsWith('plugin:event|')) return 1;
					if (command.startsWith('plugin:global-shortcut|')) return true;
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	}, { opaqueFailFirst, borderFailFirst });
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort()); await page.goto('/overlay'); await waitForHydration(page, false);
	await expect(page.locator('html')).toHaveClass(mode === 'dark' ? /dark/ : /^(?!.*dark)/);
}
async function settleFocused(page: Page) {
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await page.waitForFunction(() => { const root = document.querySelector('.overlay-container'); return root?.getAttribute('data-focus') === 'focused' && !root.hasAttribute('data-phase'); });
}
const SNAPSHOT = async (action: string) => {
	if (action === 'blur') window.dispatchEvent(new Event('blur')); if (action === 'focus') window.dispatchEvent(new Event('focus'));
	if (action !== 'read') {
		await new Promise(requestAnimationFrame);
		for (const el of document.querySelectorAll('.resize-tab, .rail-btn, .chat-controls, .chat-controls-face')) getComputedStyle(el).transform;
		await new Promise((resolve) => setTimeout(resolve, 40));
		await new Promise(requestAnimationFrame);
	}
	const root = document.querySelector<HTMLElement>('.overlay-container')!;
	const animated = new Set<string>();
	for (const animation of document.getAnimations()) for (const frame of (animation.effect as KeyframeEffect)?.getKeyframes() ?? []) for (const key of Object.keys(frame)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) animated.add(key);
	const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
	const centerHit = document.elementsFromPoint(640, 400).map((el) => (el as HTMLElement).className ?? '');
	return {
		autohide: root.getAttribute('data-autohide'), focus: root.getAttribute('data-focus'), phase: root.getAttribute('data-phase'), stage: root.getAttribute('data-stage'),
		animated: [...animated].sort(), animations: document.getAnimations().length, centerHit,
		resizeTransform: css('.resize-tab').transform, railTransform: css('.rail-btn').transform, faceTransform: css('.chat-controls-face').transform
	};
};
for (const mode of ['light', 'dark'] as const) {
	test(`V34-T11.2 auto-hide off keeps the overlay controls visible (${mode})`, async ({ page }) => {
		test.setTimeout(90_000);
		await openOverlay(page, { mode });
		const root = page.locator('.overlay-container'), rail = page.locator('.rail-btn'), chat = page.locator('.chat-controls'), face = chat.locator('.chat-controls-face');
		await expect(root).toHaveAttribute('data-autohide', 'off');
		await expect(root).toHaveAttribute('data-focus', 'focused');
		await expect(chat).toHaveCSS('opacity', '1');
		await expect(face).toHaveCSS('padding', '6px');
		await expect(face).toHaveCSS('border-top', `1px solid ${T[mode].edge}`);
		await expect(face).toHaveCSS('box-shadow', 'rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset');
		expect(await chat.evaluate((el) => { const css = getComputedStyle(el, '::after'); return { opacity: css.opacity, transform: css.transform }; })).toEqual({ opacity: '1', transform: 'matrix(1, 0, 0, 1, 5, 5)' });
		await expect(page.locator('.overlay-frame')).toHaveCount(0);
		expect(await rail.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }))).toEqual(Array.from({ length: 6 }, (_, i) => [1233, 12 + i * 38, 30, 30]));
		const railBox = (await page.locator('.overlay-rail').boundingBox())!;
		await page.mouse.move(railBox.x + railBox.width - 1, railBox.y + 10);
		await expect(rail.first()).toHaveCSS('opacity', '1');
		await expect(rail.first()).toHaveCSS('pointer-events', 'auto');
		await expect(page.locator('.resize-tab')).toHaveCSS('opacity', '1');
	});
}
test('V34-T12 applies 100% overlay opacity on mount with one retry and on both focus states', async ({ page }) => {
	test.setTimeout(90_000);
	await openOverlay(page, { opaqueFailFirst: 1 });
	const calls = () => page.evaluate(() => (globalThis as { __modoraOpaque?: { calls: boolean[] } }).__modoraOpaque?.calls ?? []);
	await expect.poll(calls).toEqual([false, true]);
	await page.evaluate(() => window.dispatchEvent(new Event('blur')));
	await expect.poll(calls).toEqual([false, true, true]);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect.poll(calls).toEqual([false, true, true, true]);
});
test('V34-T14 overlay border applies on mount with one retry and reapplies on focus with the current setting', async ({ page }) => {
	test.setTimeout(90_000);
	await openOverlay(page, { border: true, borderFailFirst: 1 });
	const calls = () => page.evaluate(() => (globalThis as { __modoraBorder?: { calls: Array<{ enabled: boolean; applied: boolean }> } }).__modoraBorder?.calls ?? []);
	await expect.poll(calls).toEqual([
		{ enabled: true, applied: false },
		{ enabled: true, applied: true }
	]);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setDisableWindowBorder(false);
	});
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect.poll(calls).toEqual([
		{ enabled: true, applied: false },
		{ enabled: true, applied: true },
		{ enabled: false, applied: true }
	]);
});

test('V34-T14 overlay border focus listener is removed after client-side navigation away from the overlay', async ({ page }) => {
	test.setTimeout(90_000);
	await openOverlay(page, { border: false });
	const calls = () => page.evaluate(() => (globalThis as { __modoraBorder?: { calls: Array<{ enabled: boolean; applied: boolean }> } }).__modoraBorder?.calls ?? []);
	await expect.poll(calls).toEqual([{ enabled: false, applied: true }]);
	// Switch to the browser navigation path so the overlay component unmounts
	// client-side without reloading the page or losing the mock.
	await page.evaluate(() => {
		const target = window as unknown as Record<string, unknown>;
		target.__savedTauriInternals = target.__TAURI_INTERNALS__;
		target.__savedTauriEventInternals = target.__TAURI_EVENT_PLUGIN_INTERNALS__;
		delete target.__TAURI_INTERNALS__;
		delete target.__TAURI_EVENT_PLUGIN_INTERNALS__;
	});
	await page.getByRole('button', { name: 'Open Settings, keep avatar visible', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings/);
	await expect(page.locator('.overlay-container')).toHaveCount(0);
	await page.evaluate(() => {
		const target = window as unknown as Record<string, unknown>;
		target.__TAURI_INTERNALS__ = target.__savedTauriInternals;
		target.__TAURI_EVENT_PLUGIN_INTERNALS__ = target.__savedTauriEventInternals;
	});
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await page.waitForTimeout(100);
	expect(await calls()).toEqual([{ enabled: false, applied: true }]);
});

test('V34-T11.2 blurred auto-hide blocks hover and clicks and reduced motion hides and shows instantly', async ({ page }) => {
	test.setTimeout(90_000);
	await openOverlay(page, { autoHide: true, reducedMotion: 'reduce' });
	await settleFocused(page);
	const root = page.locator('.overlay-container'), tab = page.locator('.resize-tab'), chat = page.locator('.chat-controls'), rail = page.locator('.rail-btn');
	await expect(root).toHaveAttribute('data-autohide', 'on');
	await expect(page.locator('.overlay-frame')).toHaveCount(0);
	for (const loc of [tab, chat]) await expect(loc).toHaveCSS('opacity', '1');
	for (const button of await rail.all()) await expect(button).toHaveCSS('opacity', '1');
	expect(await page.evaluate(SNAPSHOT, 'blur')).toMatchObject({ focus: 'blurred', phase: null, stage: null, animations: 0 });
	for (const loc of [tab, chat]) { await expect(loc).toHaveCSS('opacity', '0'); await expect(loc).toHaveCSS('pointer-events', 'none'); }
	for (const button of await rail.all()) { await expect(button).toHaveCSS('opacity', '0'); await expect(button).toHaveCSS('pointer-events', 'none'); }
	const railBox = (await page.locator('.overlay-rail').boundingBox())!, chatBox = (await chat.boundingBox())!;
	await page.mouse.move(railBox.x + railBox.width - 1, railBox.y + 10);
	await page.mouse.move(chatBox.x + chatBox.width / 2, chatBox.y + chatBox.height / 2);
	await page.waitForTimeout(100);
	await expect(tab).toHaveCSS('opacity', '0'); await expect(chat).toHaveCSS('opacity', '0');
	for (const button of await rail.all()) await expect(button).toHaveCSS('opacity', '0');
	await page.mouse.click(chatBox.x + chatBox.width - 14, chatBox.y + chatBox.height / 2);
	await expect(page.locator('.quick-chat-popover')).toHaveCount(0);
	await page.mouse.move(640, 300);
	expect(await page.evaluate(SNAPSHOT, 'focus')).toMatchObject({ focus: 'focused', phase: null, animations: 0, animated: [] });
	for (const loc of [tab, chat]) await expect(loc).toHaveCSS('opacity', '1');
	await expect(chat).toHaveCSS('pointer-events', 'auto');
	for (const button of await rail.all()) { await expect(button).toHaveCSS('opacity', '1'); await expect(button).toHaveCSS('pointer-events', 'auto'); }
	await page.locator('.chat-controls .floating-chat-icon').click();
	await expect(page.locator('.quick-chat-popover')).toBeVisible();
});
test('V34-T11.2 blur and focus run two stages with only transform and opacity animations', async ({ page }) => {
	test.setTimeout(90_000);
	await openOverlay(page, { autoHide: true });
	await settleFocused(page);
	const onlyGpu = (names: string[]) => { expect(names.length).toBeGreaterThan(0); for (const name of names) expect(['transform', 'opacity']).toContain(name); };
	const translation = (value: string) => { const p = value.match(/matrix\(([^)]+)\)/)?.[1].split(',').map(Number); return p ? { x: p[4], y: p[5] } : { x: 0, y: 0 }; };
	const leave1 = await page.evaluate(SNAPSHOT, 'blur');
	expect(leave1).toMatchObject({ autohide: 'on', focus: 'blurred', phase: 'leaving', stage: '1' });
	onlyGpu(leave1.animated);
	const resize = translation(leave1.resizeTransform), rail = translation(leave1.railTransform), dock = translation(leave1.faceTransform);
	expect(resize.x).toBeLessThan(0); expect(resize.y).toBeLessThan(0);
	expect(rail.x).toBeGreaterThan(0); expect(rail.y).toBe(0);
	expect(dock.x).toBe(0); expect(dock.y).toBeGreaterThan(0);
	await page.waitForFunction(() => { const r = document.querySelector('.overlay-container'); return r?.getAttribute('data-phase') === 'leaving' && r.getAttribute('data-stage') === '2'; });
	const leave2 = await page.evaluate(SNAPSHOT, 'read');
	expect(leave2).toMatchObject({ phase: 'leaving', stage: '2' }); onlyGpu(leave2.animated);
	await page.waitForFunction(() => { const r = document.querySelector('.overlay-container'); return r?.getAttribute('data-focus') === 'blurred' && !r.hasAttribute('data-phase'); });
	for (const selector of ['.resize-tab', '.chat-controls']) await expect(page.locator(selector)).toHaveCSS('opacity', '0');
	const enter1 = await page.evaluate(SNAPSHOT, 'focus');
	expect(enter1).toMatchObject({ focus: 'focused', phase: 'entering', stage: '1' }); onlyGpu(enter1.animated);
	await page.waitForFunction(() => { const r = document.querySelector('.overlay-container'); return r?.getAttribute('data-phase') === 'entering' && r.getAttribute('data-stage') === '2'; });
	const enter2 = await page.evaluate(SNAPSHOT, 'read');
	expect(enter2).toMatchObject({ phase: 'entering', stage: '2' }); onlyGpu(enter2.animated);
	await expect(page.locator('.overlay-frame')).toHaveCount(0);
	for (const snap of [leave1, leave2, enter1, enter2]) {
		expect(snap.centerHit.some((cls) => /resize-slot|rail-slot|chat-controls|resize-tab|rail-btn/.test(cls))).toBe(false);
	}
	await page.waitForFunction(() => { const r = document.querySelector('.overlay-container'); return r?.getAttribute('data-focus') === 'focused' && !r.hasAttribute('data-phase'); });
	await expect(page.locator('.resize-tab')).toHaveCSS('opacity', '1'); await expect(page.locator('.chat-controls')).toHaveCSS('opacity', '1');
	await expect.poll(() => page.evaluate(() => ({ resize: getComputedStyle(document.querySelector('.resize-tab')!).transform, rail: getComputedStyle(document.querySelector('.rail-btn')!).transform, face: getComputedStyle(document.querySelector('.chat-controls-face')!).transform }))).toEqual({ resize: 'none', rail: 'none', face: 'none' });
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	await expect(page.locator('.camera-panel')).toBeVisible();
});
for (const mode of ['light', 'dark'] as const) {
	test(`V34-T11.2 preserves Day/Night tokens and captures focused, mid-exit and blurred (${mode})`, async ({ page }) => {
		test.setTimeout(90_000);
		await openOverlay(page, { autoHide: true, mode });
		await settleFocused(page);
		const t = T[mode];
		const tabBox = (await page.locator('.resize-tab').boundingBox())!;
		expect([tabBox.x, tabBox.y, tabBox.width, tabBox.height]).toEqual([8, 8, 26, 26]);
		const railBox = (await page.locator('.overlay-rail .rail-btn').first().boundingBox())!;
		expect([railBox.x, railBox.y, railBox.width, railBox.height]).toEqual([1233, 12, 30, 30]);
		const dock = (await page.locator('.chat-controls').boundingBox())!;
		expect(dock.height).toBe(44); expect(Math.abs(dock.y + dock.height - 782)).toBeLessThanOrEqual(1); expect(Math.abs(dock.x + dock.width / 2 - 640)).toBeLessThanOrEqual(1);
		for (const selector of ['.resize-tab', '.rail-btn']) await expect(page.locator(selector).first()).toHaveCSS('border-top', `1px solid ${t.ink}`);
		await expect(page.locator('.overlay-frame')).toHaveCount(0);
		await expect(page.locator('.resize-tab')).toHaveCSS('box-shadow', t.btn);
		await expect(page.locator('.rail-btn').first()).toHaveCSS('box-shadow', t.btn);
		await expect(page.locator('.chat-controls-face')).toHaveCSS('border-top', `1px solid ${t.edge}`);
		await expect(page.locator('.chat-controls-face')).toHaveCSS('box-shadow', 'rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset');
		expect(await page.locator('.chat-controls').evaluate((el) => {
			const css = getComputedStyle(el, '::after');
			return { background: css.backgroundColor, shadow: css.boxShadow, transform: css.transform, opacity: css.opacity };
		})).toEqual({ background: t.plate, shadow: `${t.seam} 1px 1px 0px 0px`, transform: 'matrix(1, 0, 0, 1, 5, 5)', opacity: '1' });
		if (captureDir) { mkdirSync(captureDir, { recursive: true }); await page.screenshot({ path: `${captureDir}/${mode}-focused.png`, omitBackground: true, animations: 'allow' }); }
		await page.evaluate(() => window.dispatchEvent(new Event('blur')));
		await page.waitForTimeout(140);
		const pseudo = await page.locator('.resize-slot').evaluate((el) => ({
			wire: getComputedStyle(el, '::before').borderTopColor, wireWidth: getComputedStyle(el, '::before').borderTopWidth,
			plate: getComputedStyle(el, '::after').backgroundColor, seam: getComputedStyle(el, '::after').boxShadow
		}));
		expect(pseudo.wire).toBe(t.ink); expect(pseudo.wireWidth).toBe('1px'); expect(pseudo.plate).toBe(t.plate); expect(pseudo.seam).toContain(t.seam);
		if (captureDir) await page.screenshot({ path: `${captureDir}/${mode}-mid-exit.png`, omitBackground: true, animations: 'allow' });
		await page.waitForFunction(() => { const r = document.querySelector('.overlay-container'); return r?.getAttribute('data-focus') === 'blurred' && !r.hasAttribute('data-phase'); });
		if (captureDir) await page.screenshot({ path: `${captureDir}/${mode}-blurred.png`, omitBackground: true, animations: 'allow' });
	});
}
