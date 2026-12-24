import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_5_CAPTURES;
const capturePrefix = process.env.MODORA_V32_5_PREFIX ?? 'v32-5';

async function configureProvider(page: Page, model = 'gpt-4o-mini') {
	await page.evaluate(async (model) => {
		const m = '/src/lib/stores/modules.svelte.ts', s = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ m), { settingsStore } = await import(/* @vite-ignore */ s);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: model });
		await modulesStore.setModuleEnabled('consciousness', true);
	}, model);
}

async function addMessages(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Hello Modora.'); chatStore.addMessage('assistant', 'Ready when you are.');
	});
}

async function defineContrast(page: Page) {
	await page.evaluate(() => {
		const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		const rgba = (color: string): number[] => {
			const m = color.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/);
			if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, (m[4] ? +m[4] : 1) * 255];
			ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
			return [...ctx.getImageData(0, 0, 1, 1).data];
		};
		const over = (fg: number[], bg: number[]) => { const a = fg[3] / 255; return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)); };
		const blend = (fg: number[], bg: number[], a: number) => over([fg[0], fg[1], fg[2], a * 255], bg);
		const backdrop = (el: Element, includeSelf: boolean) => {
			const layers: number[][] = [];
			for (let n: Element | null = includeSelf ? el : el.parentElement; n; n = n.parentElement) {
				const bg = rgba(getComputedStyle(n).backgroundColor); if (bg[3] > 0) layers.unshift(bg);
			}
			return layers.reduce((rgb, layer) => over(layer, rgb), [255, 255, 255]);
		};
		const opacityOf = (el: Element) => { let v = 1; for (let n: Element | null = el; n; n = n.parentElement) v *= parseFloat(getComputedStyle(n).opacity); return v; };
		const lum = (rgb: number[]) => [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
			const s = rgb[i] / 255, c = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; return sum + w * c;
		}, 0);
		const ratio = (fg: number[], bg: number[]) => { const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
		const effective = (el: Element, color: string, bg: number[]) => { const o = opacityOf(el), c = over(rgba(color), bg); return o === 1 ? c : blend(c, bg, o); };
		const surface = (el: Element) => {
			const outside = backdrop(el, false), bg = over(rgba(getComputedStyle(el).backgroundColor), outside), o = opacityOf(el);
			return { outside, bg: o === 1 ? bg : blend(bg, outside, o) };
		};
		(window as unknown as { __v325Measure: () => unknown }).__v325Measure = () => {
			const panel = document.querySelector<HTMLElement>('.chat-window.docked')!, frame = panel.querySelector<HTMLElement>('.input-wrapper')!;
			const input = frame.querySelector<HTMLTextAreaElement>('textarea')!, send = frame.querySelector<HTMLElement>('.send-btn')!;
			const attach = frame.querySelector<HTMLElement>('.attach-btn')!, voice = frame.querySelector<HTMLElement>('.voice-btn')!, stats = frame.querySelector<HTMLElement>('.companion-stats-trigger')!;
			const fs = surface(frame), fc = getComputedStyle(frame), ic = getComputedStyle(input);
			const button = (el: HTMLElement) => {
				const s = surface(el), css = getComputedStyle(el), o = opacityOf(el), border = rgba(css.borderTopColor);
				const bOut = o === 1 ? over(border, s.outside) : blend(over(border, s.outside), s.outside, o);
				const bIn = o === 1 ? over(border, s.bg) : blend(over(border, s.bg), s.bg, o);
				return { opacity: css.opacity, color: css.color, icon: ratio(effective(el, css.color, s.bg), s.bg),
					borderOutside: ratio(bOut, s.outside), borderInside: ratio(bIn, s.bg) };
			};
			const ss = surface(send), sc = getComputedStyle(send), before = getComputedStyle(send, '::before'), pseudo = before.display !== 'none';
			const paint = over(rgba(pseudo ? before.backgroundColor : sc.backgroundColor), ss.outside), o = opacityOf(send);
			const effPaint = o === 1 ? paint : blend(paint, ss.outside, o), borderWidth = parseFloat(sc.borderTopWidth) || 0;
			const bOut = over(rgba(sc.borderTopColor), ss.outside), bPaint = over(rgba(sc.borderTopColor), effPaint);
			const active = document.activeElement, ac = active && active !== document.body ? getComputedStyle(active) : null;
			const outside = (el: Element, color: string) => ratio(effective(el, color, backdrop(el, false)), backdrop(el, false));
			return {
				frame: { inside: fs.bg, outside: fs.outside, text: ratio(effective(input, ic.color, fs.bg), fs.bg),
					placeholder: ratio(effective(input, getComputedStyle(input, '::placeholder').color, fs.bg), fs.bg),
					borderOutside: ratio(over(rgba(fc.borderTopColor), fs.outside), fs.outside), borderInside: ratio(over(rgba(fc.borderTopColor), fs.bg), fs.bg),
					wrapperOutline: fc.outlineWidth === '0px' ? 0 : outside(frame, fc.outlineColor) },
				attach: button(attach), voice: button(voice), stats: button(stats),
				send: { paintSource: pseudo ? 'pseudo' : 'background', paint: effPaint, icon: ratio(effective(send, sc.color, effPaint), effPaint), borderWidth,
					borderOutside: borderWidth ? ratio(bOut, ss.outside) : ratio(effPaint, ss.outside),
					borderInside: borderWidth ? ratio(bPaint, effPaint) : ratio(effPaint, ss.outside),
					opacity: sc.opacity, disabled: (send as HTMLButtonElement).disabled, background: sc.backgroundColor, boxShadow: sc.boxShadow },
				activeOutline: !ac || ac.outlineWidth === '0px' ? 0 : outside(active!, ac.outlineColor)
			};
		};
	});
}
const measure = (page: Page) => page.evaluate(() => (window as unknown as { __v325Measure: () => any }).__v325Measure());
const soft = (value: number, min: number, label: string) => expect.soft(value, `${label} ${value?.toFixed?.(2) ?? value}:1`).toBeGreaterThanOrEqual(min);

async function samplePixels(page: Page, frame: Locator, send: Locator) {
	const frameBox = (await frame.boundingBox())!, sendBox = (await send.boundingBox())!, shot = await page.screenshot({ clip: frameBox, animations: 'disabled' });
	return page.evaluate(async ({ base64, frameBox, sendBox }) => {
		const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
		const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
		const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
		const pixel = (x: number, y: number) => [...ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3);
		return { frameBg: pixel(5, Math.floor((frameBox.height - 6) / 2)), sendFill: pixel(sendBox.x - frameBox.x + 4, sendBox.y - frameBox.y + 4) };
	}, { base64: shot.toString('base64'), frameBox, sendBox });
}

test('V32-5 docked composer matches the V3.2 recipe, D7 contrast and narrow geometry', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await configureProvider(page); await addMessages(page); await defineContrast(page);
	const panel = page.getByRole('region', { name: 'Chat window' }), frame = panel.locator('.input-wrapper');
	const input = page.getByRole('textbox', { name: 'Message', exact: true }), send = page.getByRole('button', { name: 'Send message', exact: true });
	const attach = page.getByRole('button', { name: 'Attach an image', exact: true }), voice = page.getByRole('button', { name: 'Voice input', exact: true });
	const stats = page.getByRole('button', { name: 'Companion stats', exact: true });
	const themes = {
		day: { scheme: 'light', l1: 'rgb(237, 235, 229)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', edge: 'rgb(168, 45, 4)', buttonEdge: 'rgb(22, 22, 21)', onSignal: 'rgb(22, 22, 21)', sendEdge: 'rgb(22, 22, 21)' },
		night: { scheme: 'dark', l1: 'rgb(31, 31, 29)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', edge: 'rgb(255, 90, 31)', buttonEdge: 'rgb(124, 121, 111)', onSignal: 'rgb(17, 17, 16)', sendEdge: 'rgb(255, 90, 31)' }
	} as const;
	const observations: Record<string, unknown> = {};
	for (const [theme, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(theme === 'night' ? /dark/ : /^(?!.*dark)/);
		await input.fill(''); await expect(attach).toHaveCSS('color', spec.ink2);
		const g = await panel.evaluate((node) => {
			const panel = node as HTMLElement, frame = panel.querySelector<HTMLElement>('.input-wrapper')!;
			const input = frame.querySelector<HTMLTextAreaElement>('textarea')!, stats = frame.querySelector<HTMLElement>('.companion-stats-trigger')!;
			const attach = frame.querySelector<HTMLElement>('.attach-btn')!, voice = frame.querySelector<HTMLElement>('.voice-btn')!, send = frame.querySelector<HTMLElement>('.send-btn')!;
			const read = (el: Element, props: string[]) => Object.fromEntries(props.map((p) => [p, getComputedStyle(el).getPropertyValue(p)]));
			const fb = frame.getBoundingClientRect(), pb = panel.getBoundingClientRect(), inner = panel.querySelector('.messages-inner');
			return {
				innerExists: !!inner, left: fb.left - pb.left, right: pb.right - fb.right,
				header: read(panel.querySelector('.window-header')!, ['padding', 'height']),
				title: read(panel.querySelector('.window-header span')!, ['font-family', 'font-size', 'font-weight', 'color']),
				messages: read(panel.querySelector('.messages')!, ['padding', 'overflow-y', 'scrollbar-gutter']),
				inner: inner ? read(inner, ['max-width', 'gap']) : null, dock: read(panel.querySelector('.input-dock')!, ['padding']),
				frame: read(frame, ['border-top', 'border-radius', 'background-color', 'box-shadow', 'padding', 'gap', 'min-height']),
				input: read(input, ['padding', 'color', 'font-size']),
				stats: read(stats, ['height', 'padding', 'border-top', 'border-radius', 'background-color', 'box-shadow', 'color', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'gap']),
				indicator: read(stats.querySelector('.z-chip__indicator')!, ['width', 'height', 'border-top']), statsIcon: read(stats.querySelector(':scope > svg')!, ['width', 'height']),
				attach: read(attach, ['width', 'height', 'border-top', 'background-color', 'color', 'box-shadow', 'opacity']),
				voice: read(voice, ['width', 'height', 'border-top', 'background-color', 'color', 'box-shadow', 'opacity']),
				send: read(send, ['width', 'height', 'border-top', 'background-color', 'color', 'box-shadow']), sendBefore: getComputedStyle(send, '::before').display
			};
		});
		expect.soft(g.innerExists, 'messages inner wrapper').toBe(true);
		expect.soft(g.header).toEqual({ padding: '14px 18px 0px', height: '56px' });
		expect.soft(g.title).toMatchObject({ 'font-size': '11px', 'font-weight': '400', color: spec.ink2 });
		expect.soft(g.title['font-family']).toContain('JetBrains Mono');
		expect.soft(g.messages).toEqual({ padding: '20px 24px 18px', 'overflow-y': 'auto', 'scrollbar-gutter': 'stable both-edges' });
		if (g.inner) expect.soft(g.inner).toMatchObject({ 'max-width': '740px', gap: '14px' });
		expect.soft(g.dock).toEqual({ padding: '14px 16px 16px' });
		expect.soft(g.frame).toMatchObject({ 'border-top': `1px solid ${spec.edge}`, 'border-radius': '0px', 'background-color': spec.l1, padding: '0px 8px 8px 10px', gap: '6px 8px', 'min-height': '0px' });
		expect.soft(g.frame['box-shadow']).toContain('5px 5px 0px 0px');
		expect.soft(Math.abs(g.left - 24), `left gutter ${g.left}`).toBeLessThanOrEqual(0.5);
		expect.soft(Math.abs(g.right - 24), `right gutter ${g.right}`).toBeLessThanOrEqual(0.5);
		expect.soft(g.input).toMatchObject({ padding: '12px 6px 4px 4px', color: spec.ink, 'font-size': '16px' });
		expect.soft(g.attach).toMatchObject({ width: '28px', height: '28px', 'border-top': `1px solid ${spec.buttonEdge}`, 'background-color': 'rgba(0, 0, 0, 0)', color: spec.ink2, 'box-shadow': 'none', opacity: '1' });
		expect.soft(g.voice).toEqual(g.attach);
		expect.soft(g.stats).toMatchObject({ height: '26px', padding: '0px 8px', 'border-top': `1px solid ${spec.buttonEdge}`, 'border-radius': '0px', 'background-color': 'rgba(0, 0, 0, 0)', 'box-shadow': 'none', color: spec.ink2, 'font-size': '10.5px', 'font-weight': '700', gap: '8px' });
		expect.soft(g.stats['font-family']).toContain('JetBrains Mono');
		expect.soft(parseFloat(g.stats['letter-spacing'])).toBeCloseTo(0.42, 2);
		expect.soft(g.indicator).toEqual({ width: '8px', height: '8px', 'border-top': `1px solid ${spec.ink2}` });
		expect.soft(g.statsIcon).toEqual({ width: '11px', height: '11px' });
		expect.soft(g.send).toMatchObject({ width: '34px', height: '28px', 'border-top': `1px solid ${spec.sendEdge}`, 'background-color': 'rgb(255, 90, 31)', color: spec.onSignal });
		expect.soft(g.send['box-shadow']).toContain('2px 2px 0px 0px');
		expect.soft(g.sendBefore).toBe('none');

		await input.focus(); await page.keyboard.press('Tab'); await expect(stats).toBeFocused(); await expect(stats).toHaveCSS('outline-style', 'solid');
		const focus = await measure(page); observations[`${theme}-stats-focus`] = focus; await input.focus(); const ph = await measure(page);
		observations[`${theme}-placeholder`] = ph;
		soft(ph.frame.placeholder, 4.5, `${theme} placeholder`); soft(ph.frame.text, 4.5, `${theme} typed ink`);
		soft(ph.frame.borderOutside, 3, `${theme} frame boundary outside`); soft(ph.frame.borderInside, 3, `${theme} frame boundary inside`);
		soft(ph.frame.wrapperOutline, 3, `${theme} composer focus`); soft(focus.activeOutline, 3, `${theme} stats focus`);
		for (const name of ['attach', 'voice', 'stats'] as const) {
			soft(ph[name].icon, name === 'stats' ? 4.5 : 3, `${theme} ${name} icon`);
			soft(ph[name].borderOutside, 3, `${theme} ${name} border outside`); soft(ph[name].borderInside, 3, `${theme} ${name} border inside`);
		}
		expect.soft(ph.send.disabled, `${theme} empty send disabled`).toBe(true);
		expect.soft(ph.send.opacity, `${theme} disabled send opacity`).toBe('0.4');

		await input.fill('V32-5 contrast'); const st = await measure(page); observations[`${theme}-send`] = st;
		expect.soft(st.send.disabled, `${theme} enabled send`).toBe(false);
		expect.soft(st.send.paintSource, `${theme} send paint source`).toBe('background');
		soft(st.send.icon, 3, `${theme} send icon on paint`); soft(st.send.borderOutside, 3, `${theme} send boundary outside`);
		const pixels = await samplePixels(page, frame, send);
		expect.soft(pixels.frameBg, `${theme} painted frame pixel`).toEqual(st.frame.inside.map(Math.round));
		expect.soft(pixels.sendFill, `${theme} painted send pixel`).toEqual(st.send.paint.map(Math.round));

		await voice.focus(); await page.keyboard.press('Tab'); await expect(send).toBeFocused(); await expect(send).toHaveCSS('outline-style', 'solid');
		const sf = await measure(page); observations[`${theme}-send-focus`] = sf; soft(sf.activeOutline, 3, `${theme} send focus`);
		await attach.hover(); const ah = await measure(page);
		soft(ah.attach.icon, 3, `${theme} attach hover icon`); soft(ah.attach.borderInside, 3, `${theme} attach hover border`);
		await stats.hover(); const sh = await measure(page);
		soft(sh.stats.icon, 4.5, `${theme} stats hover text`); soft(sh.stats.borderInside, 3, `${theme} stats hover border`);
		await stats.click(); await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeVisible();
		const so = await measure(page); observations[`${theme}-stats-open`] = so;
		soft(so.stats.icon, 4.5, `${theme} stats open text`); soft(so.stats.borderOutside, 3, `${theme} stats open boundary`);
		await page.keyboard.press('Escape'); await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeHidden();
		await page.mouse.move(2, 2); await send.hover(); await expect(send).toHaveCSS('background-color', 'rgb(255, 110, 56)');
		const sendHover = await measure(page); observations[`${theme}-send-hover`] = sendHover;
		soft(sendHover.send.icon, 3, `${theme} send hover icon`); await page.mouse.move(2, 2);

		await input.fill(''); await configureProvider(page, 'gpt-3.5-turbo');
		await expect(attach).toHaveAttribute('title', 'This model cannot see images'); await expect(attach).not.toBeDisabled();
		await expect(attach).toHaveCSS('color', theme === 'day' ? 'rgb(127, 123, 114)' : 'rgb(124, 121, 111)');
		const vo = await measure(page); observations[`${theme}-vision-off`] = vo;
		expect.soft(vo.attach.opacity, `${theme} dimmed enabled attach opacity`).toBe('1');
		soft(vo.attach.icon, 3, `${theme} vision-off icon`); soft(vo.attach.borderOutside, 3, `${theme} vision-off border`);
		await configureProvider(page); await expect(attach).toHaveAttribute('title', 'Attach an image');
		await input.fill('V32-5 docked'); await input.focus(); await page.mouse.move(2, 2);
		if (captureDir) await page.screenshot({ path: `${captureDir}/${capturePrefix}-docked-${theme}.png`, animations: 'disabled' });
	}
	console.log(`V32-5 MEASUREMENTS ${JSON.stringify(observations, null, 2)}`);

	await page.setViewportSize({ width: 390, height: 844 });
	for (const [theme, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		const n = await panel.evaluate((node) => {
			const panel = node as HTMLElement, frame = panel.querySelector<HTMLElement>('.input-wrapper')!, dock = panel.querySelector<HTMLElement>('.input-dock')!;
			const pb = panel.getBoundingClientRect(), fb = frame.getBoundingClientRect();
			return { width: pb.width, bottom: pb.bottom, frameWidth: fb.width, left: fb.left, right: window.innerWidth - fb.right, footerBottom: window.innerHeight - fb.bottom,
				padding: getComputedStyle(dock).padding, hidden: getComputedStyle(panel.querySelector('.messages')!).display === 'none' && getComputedStyle(panel.querySelector('.window-header')!).display === 'none' };
		});
		expect.soft(n.width, 'narrow panel width').toBeCloseTo(390, 1); expect.soft(n.bottom, 'narrow panel bottom').toBeCloseTo(844, 1);
		expect.soft(n.frameWidth, 'narrow composer width').toBeCloseTo(357, 1);
		expect.soft(n.left, 'narrow composer left').toBeCloseTo(16.5, 1); expect.soft(n.right, 'narrow composer right').toBeCloseTo(16.5, 1);
		expect.soft(n.footerBottom, 'narrow composer bottom').toBeCloseTo(15, 1);
		expect.soft(n.padding, 'narrow footer padding').toBe('8px 8px 10px');
		expect.soft(n.hidden, 'narrow docked fallback keeps composer only').toBe(true);
		if (captureDir) await page.screenshot({ path: `${captureDir}/${capturePrefix}-docked-narrow-${theme}.png`, animations: 'disabled' });
	}
});

async function fingerprint(page: Page, rootSel: string) {
	return page.evaluate((rootSel) => {
		const root = document.querySelector<HTMLElement>(rootSel)!;
		const read = (sel: string, props: string[]) => {
			const el = root.querySelector<HTMLElement>(sel); if (!el) return null;
			const css = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, css.getPropertyValue(p)]));
		};
		const before = getComputedStyle(root.querySelector<HTMLElement>('.send-btn')!, '::before');
		return {
			frame: read('.input-wrapper', ['border-top', 'background-color', 'box-shadow', 'padding', 'border-radius']),
			send: read('.send-btn', ['width', 'height', 'border-top', 'background-color', 'color', 'box-shadow']),
			sendBefore: { display: before.display, clip: before.clipPath, background: before.backgroundColor },
			attach: read('.attach-btn', ['width', 'height', 'border-top', 'background-color', 'color', 'box-shadow']),
			stats: read('.companion-stats-trigger', ['height', 'padding', 'border-top', 'background-color', 'color', 'box-shadow'])
		};
	}, rootSel);
}

test('V32-5 preserves real docked actions and other modes', async ({ page }) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await configureProvider(page);
	await page.evaluate(async () => {
		const eventsPath = '/src/lib/engine/events.ts', dataPath = '/src/lib/data/events/index.ts';
		const { eventsApi } = await import(/* @vite-ignore */ eventsPath), { allEvents } = await import(/* @vite-ignore */ dataPath);
		await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
	});
	await page.route('**/api/chat', (route) => route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify('Docked reply ready.')}\n` }));
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.fill('こんにちは'); await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true }); await expect(input).toHaveValue('こんにちは');
	await input.fill('Docked action probe'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(page.locator('.chat-window .message.user').last()).toContainText('Docked action probe');
	await expect(page.locator('.chat-window .message.assistant').last()).toContainText('Docked reply ready.');
	const stats = page.getByRole('button', { name: 'Companion stats', exact: true });
	await stats.click(); await expect(page.getByRole('dialog', { name: 'Companion stats' })).toBeVisible();
	await page.keyboard.press('Escape'); await expect(stats).toBeFocused();

	const fingerprints: Record<string, unknown> = {};
	for (const [name, display] of [['immersive', { chatDisplayMode: 'bubble' }], ['full', { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' }]] as const) {
		await openApp(page, display);
		fingerprints[name] = await fingerprint(page, name === 'immersive' ? '.bottom-chat-bar' : '.layout-full .chat-window');
	}
	for (const name of ['immersive', 'full']) {
		expect(fingerprints[name]).toMatchObject({
			frame: { 'border-top': '1px solid rgb(255, 90, 31)', 'background-color': 'rgb(237, 235, 229)', padding: '0px 8px 8px 10px' },
			send: { width: '34px', height: '28px', 'background-color': 'rgb(255, 90, 31)' }, sendBefore: { display: 'none' }
		});
	}
	await page.goto('/overlay'); await waitForHydration(page);
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
	fingerprints.overlay = await fingerprint(page, '.quick-chat-popover');
	console.log(`V32-5 PRESERVE ${JSON.stringify(fingerprints, null, 2)}`);
});
