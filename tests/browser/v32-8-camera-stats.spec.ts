import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = process.env.MODORA_V32_8_CAPTURES;
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const themes = {
	day: { scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', hairline: 'rgba(22, 22, 21, 0.16)', plate: 'rgb(184, 179, 164)' },
	night: { scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', actEdge: 'rgb(255, 90, 31)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', hairline: 'rgba(236, 234, 228, 0.09)', plate: 'rgb(58, 57, 51)' }
} as const;

async function openCamera(page: Page) {
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const panel = page.getByRole('dialog', { name: 'Camera settings' });
	await expect(panel).toBeVisible();
	return panel;
}

async function seedCharacter(page: Page) {
	await page.evaluate(async (p) => {
		const { characterStore } = await import(/* @vite-ignore */ p);
		characterStore.setAppMode('dating_sim');
		Object.assign(characterStore.state, { name: 'Hana', energy: 72, affection: 650, trust: 48, intimacy: 32, comfort: 81, respect: 90, daysKnown: 23, totalInteractions: 1234, currentStreak: 4, longestStreak: 9 });
	}, '/src/lib/stores/character.svelte.ts');
}

const styles = (page: Page, specs: Record<string, [string, string[]]>) => page.evaluate((specs) => {
	const read = (sel: string, ps: string[]) => Object.fromEntries(ps.map((p) => [p, getComputedStyle(document.querySelector<HTMLElement>(sel)!).getPropertyValue(p)]));
	return Object.fromEntries(Object.entries(specs).map(([key, [sel, ps]]) => [key, read(sel, ps)]));
}, specs);

const METRICS = ['display', 'flex-direction', 'gap', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-width', 'border-top-color', 'border-bottom-width', 'border-bottom-color', 'margin-bottom', 'margin-top', 'align-items', 'justify-content'];
const cameraStyles = async (page: Page): Promise<any> => {
	const rect = await page.locator('.camera-panel').evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; });
	const s = await styles(page, { shell: ['.camera-panel', ['background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'padding-top', 'backdrop-filter', 'box-shadow', 'max-height']], header: ['.camera-panel .panel-header', METRICS], title: ['.camera-panel .panel-title', [...METRICS, 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color', 'gap']], sq: ['.camera-panel .panel-title .sq', ['width', 'height', 'background-color']], close: ['.camera-panel .btn-icon', ['width', 'height', 'background-color', 'border-top-color', 'box-shadow', 'color']], body: ['.camera-panel .panel-body', METRICS], label: ['.camera-panel .control-label', ['font-size', 'font-weight', 'color', 'align-items', 'justify-content']], value: ['.camera-panel .control-value', [...METRICS, 'font-family', 'font-size', 'color', 'background-color', 'border-top-color', 'min-width', 'text-align']], ends: ['.camera-panel .range-ends', ['font-family', 'font-size', 'color', 'letter-spacing']], group: ['.camera-panel .group-label', ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color']], swatch: ['.camera-panel .swatch', [...METRICS, 'width', 'height', 'border-top-width', 'border-top-color', 'background-color', 'border-top-left-radius']], pressed: ['.camera-panel .swatch[aria-pressed="true"]', ['border-top-color', 'box-shadow']], action: ['.camera-panel .swatch-action', ['background-color', 'color']], reset: ['.camera-panel .btn-secondary', [...METRICS, 'height', 'font-size', 'border-top-color', 'background-color', 'box-shadow', 'opacity']], slider: ['.camera-panel input[type="range"]', ['height', 'appearance', 'cursor']] });
	return { rect, ...s };
};
const statsStyles = async (page: Page): Promise<any> => {
	const width = await page.locator('.companion-stats-popover').evaluate((el) => Math.round(el.getBoundingClientRect().width));
	const s = await styles(page, { shell: ['.companion-stats-popover', ['background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'padding-top', 'backdrop-filter', 'box-shadow']], header: ['.companion-stats-popover .stats-header', METRICS], title: ['.companion-stats-popover .stats-header h3', [...METRICS, 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color']], sub: ['.companion-stats-popover .stats-header p', [...METRICS, 'font-family', 'font-size', 'letter-spacing', 'text-transform', 'color']], close: ['.companion-stats-popover .stats-close', [...METRICS, 'width', 'height', 'background-color', 'border-top-color', 'box-shadow', 'color']], body: ['.companion-stats-popover .stats-body', [...METRICS, 'overflow-y']], summary: ['.companion-stats-popover .companion-state-summary', METRICS], section: ['.companion-stats-popover .companion-state-summary section', METRICS], heading: ['.companion-stats-popover .companion-state-summary h4', [...METRICS, 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color']], mood: ['.companion-stats-popover .mood-summary', METRICS], moodSymbol: ['.companion-stats-popover .mood-symbol', [...METRICS, 'width', 'height', 'border-top-width', 'border-top-color', 'background-color', 'border-top-left-radius', 'box-shadow', 'color']], moodName: ['.companion-stats-popover .mood-summary strong', [...METRICS, 'font-family', 'font-size', 'font-weight', 'color']], moodDesc: ['.companion-stats-popover .mood-summary p', [...METRICS, 'font-size', 'color']], stage: ['.companion-stats-popover .stage-name', [...METRICS, 'font-family', 'font-size', 'letter-spacing', 'text-transform', 'color', 'background-color', 'border-top-color', 'box-shadow']], activity: ['.companion-stats-popover .activity', [...METRICS, 'grid-template-columns']], tile: ['.companion-stats-popover .activity > div', [...METRICS, 'background-color', 'border-top-width', 'border-top-color', 'box-shadow']], tileKey: ['.companion-stats-popover .activity dt', [...METRICS, 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color']], tileVal: ['.companion-stats-popover .activity dd', [...METRICS, 'font-family', 'font-size', 'font-weight', 'color']], footer: ['.companion-stats-popover footer', METRICS], link: ['.companion-stats-popover footer a', [...METRICS, 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color', 'gap']] });
	return { width, ...s };
};
const fonts = (values: string[], family: string) => expect.soft(values.every((v) => v.includes(family)), family).toBe(true);

test('V32-8 Camera and Stats match the V3.2 chrome in Day/Night', async ({ page }) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });
	await seedCharacter(page);
	await (await openCamera(page)).getByRole('button', { name: 'White', exact: true }).click();
	await page.keyboard.press('Escape');
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await seedCharacter(page);
		await openCamera(page);
		await settle(page);
		const s = await cameraStyles(page);
		expect.soft(s).toMatchObject({
			rect: [50, 54, 300],
			shell: { 'background-color': spec.l2, 'border-top-width': '1px', 'border-top-color': spec.edge, 'border-top-left-radius': '0px', 'padding-top': '0px', 'backdrop-filter': 'none', 'max-height': '720px' },
			header: { 'padding-top': '11px', 'padding-right': '12px', 'padding-bottom': '10px', 'padding-left': '14px', 'border-bottom-width': '1px', 'border-bottom-color': spec.hairline, 'justify-content': 'space-between', 'align-items': 'center' },
			title: { 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase', color: spec.ink, gap: '8px' },
			sq: { width: '7px', height: '7px', 'background-color': spec.signal },
			close: { width: '34px', height: '34px', 'background-color': 'rgba(0, 0, 0, 0)', 'border-top-color': 'rgba(0, 0, 0, 0)', 'box-shadow': 'none', color: spec.ink3 },
			body: { 'padding-top': '12px', 'padding-right': '14px', 'padding-bottom': '14px', 'padding-left': '14px', gap: '13px', display: 'flex', 'flex-direction': 'column' },
			label: { 'font-size': '13px', 'font-weight': '600', color: spec.ink, 'align-items': 'center', 'justify-content': 'space-between' },
			value: { 'font-size': '10.5px', color: spec.ink, 'background-color': spec.l3, 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'padding-top': '1px', 'padding-left': '6px', 'min-width': '52px', 'text-align': 'right' },
			ends: { 'font-size': '9px', color: spec.ink3 }, group: { 'font-size': '10px', 'font-weight': '700', 'text-transform': 'uppercase', color: spec.ink3 },
			swatch: { width: '32px', height: '32px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'background-color': spec.l3, 'border-top-left-radius': '0px' },
			pressed: { 'border-top-color': spec.actEdge }, action: { 'background-color': spec.l2, color: spec.ink2 },
			reset: { height: '30px', 'padding-left': '10px', 'font-size': '11.5px', 'border-top-color': spec.edge, 'background-color': spec.l3, 'box-shadow': 'none', opacity: '0.45' },
			slider: { height: '20px', appearance: 'none', cursor: 'pointer' }
		});
		expect.soft(s.shell['box-shadow']).toContain(`${spec.plate} 5px 5px`);
		expect.soft(s.pressed['box-shadow']).toContain(`${spec.plate} 2px 2px`);
		fonts([s.title['font-family'], s.value['font-family'], s.ends['font-family'], s.group['font-family']], 'JetBrains Mono');
		expect.soft([parseFloat(s.title['letter-spacing']), parseFloat(s.group['letter-spacing'])]).toEqual([1.4, 1.4]);
		expect.soft(parseFloat(s.ends['letter-spacing'])).toBeCloseTo(0.36, 2);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-8-camera-${name}.png`, animations: 'disabled' });
		await page.keyboard.press('Escape');
		await settle(page);
		await page.getByRole('button', { name: 'Companion stats', exact: true }).click();
		const stats = page.getByRole('dialog', { name: 'Companion stats' });
		await expect(stats).toBeVisible();
		await settle(page);
		const st = await statsStyles(page);
		expect.soft(st).toMatchObject({
			width: 344,
			shell: { 'background-color': spec.l2, 'border-top-width': '1px', 'border-top-color': spec.edge, 'border-top-left-radius': '0px', 'padding-top': '0px', 'backdrop-filter': 'none' },
			header: { 'padding-top': '14px', 'padding-right': '14px', 'padding-bottom': '10px', 'padding-left': '14px', 'border-bottom-width': '1px', 'border-bottom-color': spec.hairline, 'align-items': 'flex-start', 'justify-content': 'space-between' },
			title: { 'font-size': '16px', 'font-weight': '700', 'text-transform': 'none', color: spec.ink },
			sub: { 'font-size': '9.5px', 'text-transform': 'uppercase', color: spec.ink3, 'margin-top': '3px' },
			close: { width: '34px', height: '34px', 'background-color': 'rgba(0, 0, 0, 0)', 'border-top-color': 'rgba(0, 0, 0, 0)', 'box-shadow': 'none', color: spec.ink3 },
			body: { 'padding-top': '12px', 'padding-right': '14px', 'padding-bottom': '14px', 'padding-left': '14px', 'overflow-y': 'auto' },
			summary: { display: 'flex', 'flex-direction': 'column', gap: '14px' }, section: { 'padding-top': '0px', 'border-top-width': '0px' },
			heading: { 'font-size': '10px', 'font-weight': '700', color: spec.ink3, 'margin-bottom': '8px' },
			mood: { 'align-items': 'flex-start', gap: '10px', 'margin-bottom': '10px' },
			moodSymbol: { width: '30px', height: '30px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'background-color': spec.l3, 'border-top-left-radius': '0px', 'box-shadow': 'none', color: spec.signalText },
			moodName: { 'font-size': '13px', 'font-weight': '600', color: spec.ink }, moodDesc: { 'font-size': '12px', color: spec.ink3, 'margin-top': '1px' },
			stage: { 'font-size': '9.5px', color: spec.signalText, 'background-color': spec.l3, 'border-top-color': spec.signal, 'box-shadow': 'none' },
			activity: { display: 'grid', gap: '8px', 'margin-top': '0px' },
			tile: { 'background-color': spec.l3, 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'padding-top': '10px', 'padding-left': '12px', gap: '3px' },
			tileKey: { 'font-size': '9.5px', 'font-weight': '700', color: spec.ink3 },
			tileVal: { 'font-size': '13px', 'font-weight': '600', color: spec.ink, 'margin-top': '0px' },
			footer: { 'padding-top': '10px', 'padding-right': '14px', 'padding-bottom': '13px', 'padding-left': '14px', 'border-top-width': '1px', 'border-top-color': spec.hairline, 'justify-content': 'flex-end', display: 'flex' },
			link: { 'font-size': '10.5px', 'font-weight': '700', 'text-transform': 'uppercase', color: spec.signalText, gap: '6px', 'padding-left': '0px' }
		});
		expect.soft(st.shell['box-shadow']).toContain(`${spec.plate} 5px 5px`);
		expect.soft(st.tile['box-shadow']).toContain(`${spec.plate} 2px 2px`);
		fonts([st.title['font-family'], st.moodName['font-family'], st.tileVal['font-family']], 'Rubik');
		fonts([st.sub['font-family'], st.heading['font-family'], st.stage['font-family'], st.tileKey['font-family'], st.link['font-family']], 'JetBrains Mono');
		expect.soft(parseFloat(st.title['letter-spacing'])).toBeCloseTo(-0.16, 2);
		expect.soft([parseFloat(st.sub['letter-spacing']), parseFloat(st.heading['letter-spacing']), parseFloat(st.link['letter-spacing'])]).toEqual([1.33, 1.4, 0.84]);
		expect.soft(st.activity['grid-template-columns'].split(' ')).toHaveLength(2);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-8-stats-${name}.png`, animations: 'disabled' });
		await page.keyboard.press('Escape');
		await expect(stats).toBeHidden();
		await settle(page);
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openCamera(page);
	await settle(page);
	expect.soft(await page.evaluate(() => { const r = document.querySelector('.camera-panel')!.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; })).toEqual([8, 50, 286]);
});

test('V32-8 preserves camera controls, stats data/order/focus and persona settings', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	const controls = page.getByRole('button', { name: 'Controls', exact: true }); await controls.click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const camera = page.getByRole('dialog', { name: 'Camera settings' });
	await expect(camera).toBeFocused();
	const reset = camera.getByRole('button', { name: 'Reset camera', exact: true }), zoom = camera.getByRole('slider', { name: /Zoom/ });
	const initial = { focused: await camera.evaluate((el) => el === document.activeElement), zoom: await zoom.inputValue(), resetDisabled: await reset.isDisabled(), value: await camera.locator('.control-value').first().textContent() };
	await zoom.focus(); await zoom.press('ArrowRight');
	await expect(zoom).toHaveValue('1.05');
	const changed = { zoom: await zoom.inputValue(), resetDisabled: await reset.isDisabled(), value: await camera.locator('.control-value').first().textContent(), saved: await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!).camera.zoom) };
	await reset.click(); await expect(zoom).toHaveValue('1');
	const white = camera.getByRole('button', { name: 'White', exact: true }); await white.click(); await expect(white).toHaveAttribute('aria-pressed', 'true');
	await expect(camera.getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'false');
	const bg = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!).sceneBackground);
	await camera.getByRole('button', { name: 'Default', exact: true }).click();
	await expect(camera.getByRole('button', { name: 'Default', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Escape'); await expect(camera).toHaveCount(0); await expect(controls).toBeFocused();
	await controls.click(); await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	await camera.getByRole('button', { name: 'Close camera settings', exact: true }).click();
	await expect(camera).toHaveCount(0); await expect(controls).toBeFocused();
	await page.mouse.click(600, 500); await seedCharacter(page);
	const state = () => page.evaluate(async (p) => JSON.stringify((await import(/* @vite-ignore */ p)).characterStore.state), '/src/lib/stores/character.svelte.ts');
	const beforeState = await state(), trigger = page.getByRole('button', { name: 'Companion stats', exact: true });
	await trigger.click();
	const stats = page.getByRole('dialog', { name: 'Companion stats' });
	await expect(stats).toBeVisible(); await expect(stats).toBeFocused();
	const metrics = await stats.locator('.metric').evaluateAll((rows) => rows.map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent, row.querySelectorAll('.z-meter-cell').length, getComputedStyle(row.querySelector('.track')!).display]));
	const sections = await stats.locator('.companion-state-summary section').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
	const activity = await stats.locator('.activity > div').evaluateAll((rows) => rows.map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]));
	const stage = await stats.locator('.stage-name').textContent();
	await page.keyboard.press('Escape'); await expect(stats).toBeHidden(); await expect(trigger).toBeFocused();
	await trigger.click(); await page.locator('.stage-container canvas').first().click({ position: { x: 5, y: 80 } }); await expect(stats).toBeHidden();
	const stateEqual = (await state()) === beforeState;
	await page.evaluate(async (p) => (await import(/* @vite-ignore */ p)).characterStore.setAppMode('companion'), '/src/lib/stores/character.svelte.ts');
	await trigger.click();
	await expect(stats.getByRole('region', { name: 'Relationship stats' })).toHaveCount(0);
	await expect(stats.getByRole('region', { name: 'Character stats' })).toBeVisible();
	await expect(stats.getByRole('region', { name: 'Activity stats' })).toBeVisible();
	await stats.getByRole('link', { name: 'Character settings' }).click();
	await expect(page).toHaveURL(/persona\?view=state$/);
	const personaEnergy = page.getByRole('region', { name: 'Character stats' }).locator('.metric').filter({ has: page.getByText('Energy', { exact: true }) });
	await expect(personaEnergy.locator('dd')).toHaveText('72%');
	await expect(personaEnergy.locator('.track')).toHaveCSS('height', '4px');
	await expect(personaEnergy.locator('.z-meter-cell:visible')).toHaveCount(0);
	console.log(`V32-8 PRESERVE ${JSON.stringify({ initial, changed, bg, metrics, sections, activity, stage, stateEqual })}`);
});
