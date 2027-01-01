import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_10_CAPTURES;
const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';
const AVATAR_REFERENCE_1280 = { bodyLeft: 500, bodyRight: 780, faceLeft: 552, faceRight: 728 }; const AVATAR_MODORA_RIGHT_1280 = AVATAR_REFERENCE_1280.bodyLeft - 20; const AVATAR_SIDE_MARGIN_1280 = 24;
const themes = {
	day: { scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', plate: 'rgb(184, 179, 164)', seam: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px', segShadow: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px', btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px' },
	night: { scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', actEdge: 'rgb(255, 90, 31)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', hairline: 'rgba(236, 234, 228, 0.09)', plate: 'rgb(58, 57, 51)', seam: 'rgb(10, 10, 9)', inEdge: 'rgba(236, 234, 228, 0.16)', cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px', segShadow: 'rgb(58, 57, 51) 2px 2px 0px 0px', btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px' }
} as const;
const styles = (page: Page, map: Record<string, [string, string[]]>) => page.evaluate((map) => {
	const read = (sel: string, props: string[]) => { const el = document.querySelector(sel); if (!el) return null; const css = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, css.getPropertyValue(p)])); };
	return Object.fromEntries(Object.entries(map).map(([key, [sel, props]]) => [key, read(sel, props)]));
}, map);
const visibleHistory = (page: Page) => page.locator('.chat-window .message').evaluateAll((els) => els.filter((el) => ((el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false)).length);
async function setupChat(page: Page, direct = false) {
	await page.evaluate(async (direct) => {
		const m = '/src/lib/stores/modules.svelte.ts', s = '/src/lib/stores/settings.svelte.ts', e = '/src/lib/engine/events.ts', d = '/src/lib/data/events/index.ts';
		const { modulesStore } = await import(/* @vite-ignore */ m), { settingsStore } = await import(/* @vite-ignore */ s);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only', ...(direct ? { baseUrl: `${window.location.origin}/probe/v1` } : {}) });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' }); await modulesStore.setModuleEnabled('consciousness', true);
		const { eventsApi } = await import(/* @vite-ignore */ e), { allEvents } = await import(/* @vite-ignore */ d);
		await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
	}, direct);
}

test('V32-10 Overlay quick chat, wake and camera match the V3.2 design in Day/Night', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 }); await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.addInitScript(() => { Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => Object.assign(new EventTarget(), { released: false, async release(this: EventTarget & { released: boolean }) { this.released = true; this.dispatchEvent(new Event('release')); } }) } }); });
	await openApp(page, { keepScreenAwake: true }); await page.goto('/overlay'); await waitForHydration(page);
	const wake = page.locator('.overlay-wake-status .wake-indicator'); await expect(wake).toBeVisible();
	const wakeBox = (await wake.boundingBox())!; expect([wakeBox.x, wakeBox.y]).toEqual([16, 46]);
	const chatButton = page.getByRole('button', { name: 'Open chat', exact: true }); await chatButton.click();
	const pop = page.locator('.quick-chat-popover'); await expect(pop).toBeVisible(); await expect(pop.getByText('Say something to Modora.', { exact: true })).toBeVisible();
	expect(await styles(page, { empty: ['.quick-chat-empty', ['font-size', 'padding', 'text-align', 'color']] })).toEqual({ empty: { 'font-size': '12px', padding: '6px 0px', 'text-align': 'center', color: themes.day.ink3 } });
	await page.evaluate(async () => { const c = '/src/lib/stores/chat.svelte.ts'; const { chatStore } = await import(/* @vite-ignore */ c); chatStore.addMessage('user', 'Hola Modora'); chatStore.addMessage('assistant', 'Respuesta breve'); });
	await expect(pop.locator('.quick-chat-message')).toHaveCount(2);
	const close = pop.getByRole('button', { name: 'Collapse quick chat', exact: true }); await expect(close).toHaveCount(1);
	const popGeo = await styles(page, {
		head: ['.quick-chat-head', ['padding', 'border-bottom', 'font-family', 'font-size', 'letter-spacing', 'text-transform', 'align-items', 'justify-content', 'gap']],
		close: ['.quick-chat-close', ['width', 'height', 'border-top', 'background-color', 'box-shadow', 'color']], msgs: ['.quick-chat-messages', ['display', 'flex-direction', 'gap', 'padding', 'max-height', 'overflow-y']],
		whoMe: ['.quick-chat-message.me .quick-chat-who', ['font-family', 'font-size', 'letter-spacing', 'text-transform']], me: ['.quick-chat-message.me .quick-chat-bub', ['font-family', 'font-size', 'line-height', 'font-weight', 'padding', 'margin-right', 'margin-bottom']],
		bot: ['.quick-chat-message.bot .quick-chat-bub', ['font-size', 'line-height', 'padding', 'border-top-left-radius']], form: ['.quick-chat-form', ['display', 'gap', 'padding', 'border-top']],
		send: ['.send-btn', ['width', 'height', 'box-shadow']], wake: ['.overlay-wake-status .wake-indicator', ['font-family', 'font-size', 'letter-spacing', 'text-transform', 'padding', 'box-shadow']]
	});
	expect(popGeo.head).toMatchObject({ padding: '8px 10px', 'border-bottom': `1px solid ${themes.day.hairline}`, 'font-size': '10px', 'text-transform': 'uppercase', 'align-items': 'center', 'justify-content': 'space-between', gap: '8px' });
	expect((popGeo.head as Record<string, string>)['font-family']).toContain('JetBrains Mono'); expect(parseFloat((popGeo.head as Record<string, string>)['letter-spacing'])).toBeCloseTo(1.4, 1);
	expect(popGeo.close).toEqual({ width: '34px', height: '34px', 'border-top': `1px solid ${themes.day.inEdge}`, 'background-color': 'rgba(0, 0, 0, 0)', 'box-shadow': 'none', color: themes.day.ink3 });
	expect(popGeo.msgs).toEqual({ display: 'flex', 'flex-direction': 'column', gap: '12px', padding: '12px', 'max-height': '240px', 'overflow-y': 'auto' });
	expect(popGeo.whoMe).toMatchObject({ 'font-size': '9.5px', 'text-transform': 'uppercase' }); expect((popGeo.whoMe as Record<string, string>)['font-family']).toContain('JetBrains Mono'); expect(parseFloat((popGeo.whoMe as Record<string, string>)['letter-spacing'])).toBeCloseTo(1.33, 1);
	expect(popGeo.me).toMatchObject({ 'font-size': '13.5px', 'line-height': '20.25px', 'font-weight': '700', padding: '10px 14px', 'margin-right': '3px', 'margin-bottom': '3px' }); expect((popGeo.me as Record<string, string>)['font-family']).toContain('Rubik');
	expect(popGeo.bot).toMatchObject({ 'font-size': '13.5px', 'line-height': '20.25px', padding: '10px 20px 10px 14px', 'border-top-left-radius': '0px' });
	expect(popGeo.form).toEqual({ display: 'flex', gap: '8px', padding: '8px', 'border-top': `1px solid ${themes.day.hairline}` });
	expect(popGeo.send).toEqual({ width: '34px', height: '34px', 'box-shadow': themes.day.segShadow });
	expect(popGeo.wake).toMatchObject({ 'font-size': '9.5px', 'text-transform': 'uppercase', padding: '5px 8px', 'box-shadow': themes.day.segShadow }); expect((popGeo.wake as Record<string, string>)['font-family']).toContain('JetBrains Mono'); expect(parseFloat((popGeo.wake as Record<string, string>)['letter-spacing'])).toBeCloseTo(0.95, 1);
	const botGeo = await styles(page, { wrap: ['.quick-chat-message.bot .quick-chat-bub-wrap', ['position', 'isolation', 'margin-right', 'margin-bottom']], clip: ['.quick-chat-message.bot .quick-chat-bub', ['clip-path']] });
	expect(botGeo.wrap).toEqual({ position: 'relative', isolation: 'isolate', 'margin-right': '3px', 'margin-bottom': '3px' }); expect((botGeo.clip as Record<string, string>)['clip-path']).toMatch(/^polygon/);
	await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('background-color', themes.day.signal); await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('border-top', `1px solid ${themes.day.ink}`);
	await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('box-shadow', themes.day.btnShadow); await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('color', themes.day.onSignal);
	await expect(pop.locator('.quick-chat-message.bot .quick-chat-bub')).toHaveCSS('border-top', `1px solid ${themes.day.ink2}`); await expect(pop.locator('.quick-chat-message.bot .quick-chat-bub')).toHaveCSS('background-color', themes.day.l2);
	expect(await pop.locator('.quick-chat-message.bot .quick-chat-bub-wrap').evaluate((el) => ({ before: getComputedStyle(el, '::before').backgroundColor, after: getComputedStyle(el, '::after').backgroundColor }))).toEqual({ before: themes.day.seam, after: themes.day.plate });
	await close.click(); await expect(pop).toHaveCount(0); await expect(chatButton).toBeFocused(); await chatButton.click(); await expect(pop).toBeVisible();
	const camera = page.getByRole('button', { name: 'Camera settings', exact: true }); await camera.focus(); await camera.press('Enter');
	const panel = page.getByRole('dialog', { name: 'Camera settings' }); await expect(panel).toBeVisible();
	const anchor = page.locator('.overlay-camera-anchor'); const anchorBox = (await anchor.boundingBox())!;
	expect([anchorBox.x, anchorBox.y, Math.round(anchorBox.width)]).toEqual([928, 14, 296]);
	expect(await anchor.evaluate((el) => { const css = getComputedStyle(el); return { position: css.position, top: css.top, right: css.right, zIndex: css.zIndex, overflow: css.overflow }; })).toEqual({ position: 'fixed', top: '14px', right: '56px', zIndex: '62', overflow: 'auto' });
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await expect(pop).toHaveCSS('background-color', spec.l2); await expect(pop).toHaveCSS('border-top', `1px solid ${spec.inEdge}`); await expect(pop).toHaveCSS('box-shadow', spec.cardShadow); await expect(pop).toHaveCSS('border-radius', '0px');
		await expect(pop.locator('.quick-chat-head')).toHaveCSS('color', spec.ink2); await expect(pop.locator('.quick-chat-head')).toHaveCSS('border-bottom-color', spec.hairline); await expect(pop.locator('.quick-chat-close')).toHaveCSS('color', spec.ink3);
		await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('background-color', spec.signal); await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('color', spec.onSignal); await expect(pop.locator('.quick-chat-message.me .quick-chat-bub')).toHaveCSS('box-shadow', spec.btnShadow);
		await expect(pop.locator('.quick-chat-message.bot .quick-chat-bub')).toHaveCSS('background-color', spec.l2); await expect(pop.locator('.quick-chat-message.bot .quick-chat-bub')).toHaveCSS('color', spec.ink); await expect(pop.locator('.quick-chat-message.bot .quick-chat-bub')).toHaveCSS('border-top-color', spec.ink2);
		await expect(wake).toHaveCSS('background-color', spec.l2); await expect(wake).toHaveCSS('color', spec.signalText); await expect(wake).toHaveCSS('border-top', `1px solid ${spec.actEdge}`); await expect(wake).toHaveCSS('box-shadow', spec.segShadow);
		await expect(panel).toHaveCSS('width', '296px'); await expect(panel).toHaveCSS('background-color', spec.l2); await expect(panel).toHaveCSS('border-top', `1px solid ${spec.edge}`); await expect(panel).toHaveCSS('border-top-left-radius', '0px'); await expect(panel).toHaveCSS('box-shadow', spec.cardShadow); await expect(panel).toHaveCSS('backdrop-filter', 'none');
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-10-overlay-${name}.png`, animations: 'disabled' });
	}
});

test('V32-10 Companion full avatar shows the latest-response bubble in Day/Night, Immersive hides it and both keep history docked', async ({ page }) => {
	test.setTimeout(180_000);
	const layouts = [['immersive', { chatDisplayMode: 'bubble' }], ['full', { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' }]] as const;
	for (const [name, display] of layouts) {
		await page.setViewportSize({ width: 1280, height: 800 }); await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await openApp(page, display); await setupChat(page);
		if (name === 'full') await page.evaluate(({ event, reference }) => { window.dispatchEvent(new CustomEvent(event, { detail: reference })); }, { event: AVATAR_REFERENCE_EVENT, reference: AVATAR_REFERENCE_1280 });
		await page.evaluate(async () => { const c = '/src/lib/stores/chat.svelte.ts'; const { chatStore } = await import(/* @vite-ignore */ c); chatStore.addMessage('user', 'Older history'); chatStore.addMessage('assistant', 'Older reply'); });
		expect(await visibleHistory(page)).toBe(0);
		const containers = page.locator('.speech-bubble-container');
		const latest = containers.last();
		if (name === 'immersive') {
			await expect(containers).toHaveCount(0);
		} else {
			// T6b/L2: full avatar shows the last two stored messages, Modora on the left.
			await expect(containers).toHaveCount(1); await expect(latest.locator('.message')).toHaveText('Older reply');
			await expect(page.locator('.full-avatar-user-message')).toContainText('Older history');
			const olderBox = (await latest.boundingBox())!; expect(Math.abs(olderBox.x + olderBox.width - AVATAR_MODORA_RIGHT_1280)).toBeLessThanOrEqual(1.5);
		}
		const reply = `Fresh ${name} reply`; await page.route('**/api/chat', (route) => route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` }));
		const input = page.getByRole('textbox', { name: 'Message', exact: true }); await input.fill('Latest question'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.locator('.chat-window .message.assistant').last()).toContainText(reply, { timeout: 30_000 });
		await expect(input).not.toHaveAttribute('readonly', '', { timeout: 30_000 });
		expect(await visibleHistory(page)).toBe(0);
		if (name === 'immersive') {
			await expect(page.getByText('Older reply', { exact: true })).toBeHidden();
			// T6a: Immersive hides Modora and user message boxes but keeps the reply in history.
			await expect(containers).toHaveCount(0); await expect(page.locator('.speech-bubble')).toHaveCount(0);
			await expect(page.locator('.chat-window .message')).toHaveCount(4);
			await expect(page.locator('.chat-window .message.assistant').last()).toContainText(reply);
			await expect(input).toBeVisible();
		} else {
			// Part 7 keeps the previous reply as the top row and the fresh reply below.
			await expect(containers).toHaveCount(2);
			await expect(containers.first().locator('.message')).toHaveText('Older reply');
			await expect(await page.locator('.full-avatar-stack').textContent()).not.toContain('Older history');
			await expect(latest).toBeVisible({ timeout: 30_000 }); await expect(latest.locator('.message')).toHaveText(reply, { timeout: 30_000 });
			const box = (await latest.boundingBox())!; expect(Math.abs(box.x + box.width - AVATAR_MODORA_RIGHT_1280)).toBeLessThanOrEqual(1.5); expect(box.x + box.width / 2).toBeLessThan(640); expect(box.y + box.height).toBeGreaterThanOrEqual(800 * 0.3 - 1); expect(box.y + box.height).toBeLessThanOrEqual(800 * 0.55 + 1);
			const geo = await styles(page, { container: ['.full-avatar-stack', ['position', 'bottom', 'z-index']], bubble: ['.speech-bubble', ['padding', 'border-top', 'border-top-left-radius', 'box-shadow', 'font-size', 'line-height', 'text-align', 'cursor']], label: ['.speech-bubble-container > span:first-child', ['position', 'top', 'left', 'font-family', 'font-size', 'letter-spacing', 'text-transform']] });
			expect(geo.container).toMatchObject({ position: 'absolute', 'z-index': '10' });
			expect(parseFloat((geo.container as Record<string, string>).bottom)).toBeCloseTo(800 - 800 * 0.55, 0);
			const cap = await latest.evaluate((el) => { const probe = el.cloneNode(true) as HTMLElement; probe.querySelector('.message')!.textContent = 'Long '.repeat(200); probe.style.visibility = 'hidden'; el.parentElement!.append(probe); const width = probe.getBoundingClientRect().width; probe.remove(); return width; });
			expect(Math.abs(cap - Math.min(440, AVATAR_MODORA_RIGHT_1280 - AVATAR_SIDE_MARGIN_1280))).toBeLessThanOrEqual(1);
			expect(geo.bubble).toMatchObject({ padding: '12px', 'border-top-left-radius': '0px', 'font-size': '13.5px', 'line-height': '20.25px', 'text-align': 'center', cursor: 'pointer' });
			expect(geo.label).toMatchObject({ position: 'absolute', top: '-10.5px', left: '0px', 'font-size': '9.5px', 'text-transform': 'uppercase' }); expect((geo.label as Record<string, string>)['font-family']).toContain('JetBrains Mono'); expect(parseFloat((geo.label as Record<string, string>)['letter-spacing'])).toBeCloseTo(1.33, 1);
			const labelBox = (await latest.locator(':scope > span:first-child').boundingBox())!;
			const bubbleBox = (await latest.locator('.speech-bubble').boundingBox())!;
			expect(labelBox.y + labelBox.height).toBeLessThanOrEqual(bubbleBox.y + 0.5);
			expect(await latest.evaluate((el) => ({ tail: getComputedStyle(el, '::after').content, label: el.querySelector(':scope > span')?.textContent }))).toEqual({ tail: 'none', label: 'Modora' });
			expect(await latest.locator('.z-bubble-seam, .z-bubble-plate, .z-flap').evaluateAll((els) => els.map((el) => getComputedStyle(el).display))).toEqual(['none', 'none', 'none']);
			for (const [theme, spec] of Object.entries(themes)) {
				await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(theme === 'night' ? /dark/ : /^(?!.*dark)/);
				await expect(latest.locator('.message')).toHaveCSS('color', spec.ink); await expect(latest.locator(':scope > span:first-child')).toHaveCSS('color', spec.ink3);
				const colors = await styles(page, { bubble: ['.speech-bubble', ['background-color', 'color', 'border-top', 'box-shadow']], label: ['.speech-bubble-container > span:first-child', ['color']], text: ['.speech-bubble-container .message', ['color', 'font-size', 'line-height', 'font-family']] });
				expect(colors.bubble).toEqual({ 'background-color': spec.l2, color: spec.ink, 'border-top': `1px solid ${spec.ink2}`, 'box-shadow': spec.cardShadow }); expect(colors.label).toEqual({ color: spec.ink3 });
				expect(colors.text).toMatchObject({ color: spec.ink, 'font-size': '13.5px', 'line-height': '20.25px' }); expect((colors.text as Record<string, string>)['font-family']).toContain('Rubik');
				expect(await latest.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('none');
				if (captureDir) await page.screenshot({ path: `${captureDir}/v32-10-${name}-bubble-${theme}.png`, animations: 'disabled' });
			}
		}
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
		await page.evaluate(async () => { const d = '/src/lib/stores/display.svelte.ts'; const { displayStore } = await import(/* @vite-ignore */ d); displayStore.setChatDisplayMode('sidebar'); displayStore.setChatWindowSplit('50-50'); });
		await expect(latest).toHaveCount(0); await expect.poll(async () => visibleHistory(page)).toBe(4); await expect(page.getByRole('region', { name: 'Chat window' }).getByText('Older reply', { exact: true })).toBeVisible();
	}
});

async function stubPreserveHost(page: Page) {
	await page.addInitScript(() => {
		let mode = 'hide-when-present', owner: string | null = 'local.bubble-control', revision = 1; const callbacks = new Map<number, (event: unknown) => void>(); let next = 0, listener: number | undefined;
		(window as unknown as { preserveHost: unknown }).preserveHost = { get listening() { return listener !== undefined; }, set(nextMode: string, nextOwner: string | null, rev: number) { mode = nextMode; owner = nextOwner; revision = rev; }, emit(rev: number) { callbacks.get(listener!)?.({ event: 'mod-host-revision', id: 1, payload: { revision: rev } }); } };
		Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { metadata: { currentWindow: { label: 'main' } }, transformCallback(cb: (event: unknown) => void) { callbacks.set(++next, cb); return next; }, async invoke(command: string, args?: Record<string, unknown>) { if (command === 'mod_host_projection') return { revision, bubble: { owner, mode } }; if (command === 'plugin:event|listen') { if (args?.event === 'mod-host-revision') listener = Number(args.handler); return 1; } if (command === 'plugin:event|unlisten') return 1; if (command.startsWith('plugin:window|')) return null; return undefined; } }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
	});
}

test('V32-10 PRESERVE Mod Host projections, real Overlay roundtrip and docked history', async ({ page, context }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 }); await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await stubPreserveHost(page);
	await page.route('**/probe/v1/chat/completions', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta: { content: 'Preserve reply' } }] })}\n\ndata: [DONE]\n\n` }));
	await openApp(page, { chatDisplayMode: 'bubble' }); await page.waitForFunction(() => (window as unknown as { preserveHost: { listening: boolean } }).preserveHost.listening); await setupChat(page, true);
	await page.evaluate(() => { (window as unknown as { isTauri: boolean }).isTauri = false; });
	const input = page.getByRole('textbox', { name: 'Message', exact: true }); await input.fill('Preserve question'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(input).toHaveAttribute('readonly', ''); await expect(input).not.toHaveAttribute('readonly', '', { timeout: 30_000 }); await page.evaluate(() => { (window as unknown as { isTauri: boolean }).isTauri = true; });
	const latest = page.locator('.speech-bubble-container'); await expect(latest).toHaveCount(0);
	// T6a: Immersive hides every message box, even under a Mod Host observe projection.
	const immersiveSuppressed = await latest.count();
	await expect(page.locator('.chat-window .message.assistant').last()).toContainText('Preserve reply');
	await page.evaluate(() => { const host = (window as unknown as { preserveHost: { set: (m: string, o: string | null, r: number) => void; emit: (r: number) => void } }).preserveHost; host.set('observe', 'local.bubble-control', 2); host.emit(2); });
	await expect(latest).toHaveCount(0); const immersiveObserved = await latest.count();
	// Full avatar keeps the preserve-host bubble projection behavior.
	await page.evaluate(async () => { const d = '/src/lib/stores/display.svelte.ts'; const { displayStore } = await import(/* @vite-ignore */ d); displayStore.setChatDisplayMode('sidebar'); displayStore.setChatWindowSplit('full'); });
	await expect(latest.locator('.message')).toHaveText('Preserve reply'); const fullObserved = await latest.locator('.message').count();
	await page.evaluate(() => { const host = (window as unknown as { preserveHost: { set: (m: string, o: string | null, r: number) => void; emit: (r: number) => void } }).preserveHost; host.set('hide-when-present', 'local.bubble-control', 3); host.emit(3); });
	await expect(latest).toHaveCount(0); const fullSuppressed = await latest.count();
	await page.evaluate(async () => { const d = '/src/lib/stores/display.svelte.ts', c = '/src/lib/stores/chat.svelte.ts'; const { displayStore } = await import(/* @vite-ignore */ d), { chatStore } = await import(/* @vite-ignore */ c); displayStore.setChatWindowSplit('50-50'); displayStore.setChatDisplayMode('sidebar'); chatStore.addMessage('user', 'Docked one'); chatStore.addMessage('assistant', 'Docked two'); });
	await expect(page.locator('.chat-window .message')).toHaveCount(4); const dock50 = await page.locator('.chat-window .message').allTextContents();
	await page.evaluate(async () => { const d = '/src/lib/stores/display.svelte.ts'; const { displayStore } = await import(/* @vite-ignore */ d); displayStore.setChatWindowSplit('70-30'); }); const dock70 = await page.locator('.chat-window .message').allTextContents(); expect(dock70).toEqual(dock50);
	const dockedVisible = await visibleHistory(page);
	const overlay = await context.newPage(); await overlay.setViewportSize({ width: 1280, height: 800 }); await overlay.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await overlay.addInitScript(() => { (globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true; }); await overlay.route('**/api/chat', (route) => route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Preserve reply')}\n` }));
	await overlay.goto('/overlay'); await waitForHydration(overlay, false); await setupChat(overlay); await overlay.getByRole('button', { name: 'Open chat', exact: true }).click();
	const quickInput = overlay.getByRole('textbox', { name: 'Message', exact: true }); await quickInput.fill('Overlay preserve'); await quickInput.press('Enter');
	await expect(overlay.locator('.speech-bubble-container.docked .message')).toHaveText('Preserve reply'); await overlay.getByRole('button', { name: 'Open chat', exact: true }).click();
	const pop = overlay.locator('.quick-chat-popover'); await expect(pop.getByText('Overlay preserve', { exact: true })).toBeVisible(); await expect(pop.getByText('Preserve reply', { exact: true })).toBeVisible();
	const snapshot = { immersiveSuppressed, immersiveObserved, fullSuppressed, fullObserved, dockedVisible, dockedEqual: dock70.length === dock50.length, overlayTexts: { user: await pop.getByText('Overlay preserve', { exact: true }).textContent(), reply: await pop.getByText('Preserve reply', { exact: true }).textContent(), draft: await quickInput.inputValue() } };
	expect(snapshot).toEqual({ immersiveSuppressed: 0, immersiveObserved: 0, fullSuppressed: 0, fullObserved: 1, dockedVisible: 4, dockedEqual: true, overlayTexts: { user: 'Overlay preserve', reply: 'Preserve reply', draft: '' } });
	console.log(`V32-10 PRESERVE ${JSON.stringify(snapshot)}`);
});
