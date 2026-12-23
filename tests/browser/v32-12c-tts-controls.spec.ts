import { test, expect, type Page, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_12C_CAPTURES;
const PROXY_ORIGIN = 'http://localhost:8881';
const PROXY_BASE_URL = `${PROXY_ORIGIN}/v1/`;
const VOICES_PATH = '/v1/voices';
const CLONES = [{ id: 'clone:sample', name: 'Sample voice' }];
const SETTING_KEYS = [
	'activeProvider', 'activeModel', 'activeVoiceId', 'activeLanguage', 'enableAltLanguage', 'enableToolCalling', 'altLanguage', 'altVoiceId',
	'speed', 'numStep', 'positionTemperature', 'classTemperature', 'altSpeed', 'altNumStep', 'altPositionTemperature', 'altClassTemperature'
];
const themes = {
	day: { scheme: 'light', dark: false, l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', signal: 'rgb(255, 90, 31)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', shSeg: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px' },
	night: { scheme: 'dark', dark: true, l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', signal: 'rgb(255, 90, 31)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', inEdge: 'rgba(236, 234, 228, 0.16)', shSeg: 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px' }
} as const;

async function prepareOmniVoice(page: Page) {
	await page.route(`${PROXY_ORIGIN}/**`, (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const headers = { 'access-control-allow-origin': '*' };
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (url.pathname === '/health') return route.fulfill({ headers, json: { status: 'ok' } });
		if (url.pathname === VOICES_PATH) return route.fulfill({ headers, json: { clones: CLONES } });
		return route.fulfill({ headers, json: { status: 'ok' } });
	});
	await openApp(page);
	await waitForHydration(page);
	await page.evaluate(async ({ baseUrl }) => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'), activeProvider: 'omnivoice', activeVoiceId: 'alloy',
			activeLanguage: 'en', speed: 1, numStep: 32, positionTemperature: 1, classTemperature: 0.2,
			enableAltLanguage: true, altLanguage: 'ja', altVoiceId: 'nova', altSpeed: 1.2, altNumStep: 24
		});
		await modulesStore.setModuleEnabled('speech', true);
		settingsStore.setProviderConfig('omnivoice', { baseUrl });
	}, { baseUrl: PROXY_BASE_URL });
}

async function openTts(page: Page) {
	const clonesReady = page.waitForResponse((response) => response.url() === `${PROXY_ORIGIN}${VOICES_PATH}`);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	await clonesReady;
}

const sectionByHeading = (page: Page, title: string) =>
	page.locator('.tts-sections > .settings-section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const primarySection = (page: Page) => sectionByHeading(page, 'Primary voice');
const altSection = (page: Page) => sectionByHeading(page, 'Alternative voice');
const readout = (page: Page, id: string) => page.locator(`label[for="${id}"]`).locator('xpath=..').locator('span').first();
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};

async function preserveState(page: Page) {
	return page.evaluate(async (keys) => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const pick = (source: Record<string, unknown>) => Object.fromEntries(keys.map((key) => [key, source[key] ?? null]));
		const stored = JSON.parse(localStorage.getItem('modora-module-speech') ?? '{}')?.settings ?? {};
		const label = (text: string) => Array.from(document.querySelectorAll('label')).find((el) => el.textContent?.includes(text));
		const checkbox = (text: string) => label(text)?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ?? null;
		const radio = (name: string) => document.querySelector<HTMLInputElement>(`input[type="radio"][name="${name}"]:checked`)?.value ?? null;
		const slider = (id: string) => {
			const input = document.querySelector<HTMLInputElement>(`#${id}`);
			return { value: input?.value ?? null, text: document.querySelector(`label[for="${id}"]`)?.parentElement?.querySelector('span')?.textContent ?? null, progress: input?.style.getPropertyValue('--settings-slider-progress') ?? null };
		};
		const speed = slider('omnivoice-speed'), altSpeed = slider('omnivoice-alt-speed');
		return {
			settings: pick(modulesStore.getModuleSettings('speech') as Record<string, unknown>), persisted: pick(stored),
			providerBaseUrl: JSON.parse(localStorage.getItem('modora-settings') ?? '{}')?.providerConfigs?.omnivoice?.baseUrl ?? null,
			dom: {
				proxy: document.querySelector<HTMLInputElement>('#omnivoice-base-url')?.value ?? null,
				modePrimary: radio('ov-mode'), modeAlt: radio('ov-alt-mode'),
				altEnabled: checkbox('Speak foreign words with a second voice'), forceLanguage: checkbox('Force language per segment'),
				altFields: document.querySelector('#omnivoice-alt-language') !== null,
				speed: speed.value, speedText: speed.text, speedProgress: speed.progress,
				altSpeed: altSpeed.value, altSpeedText: altSpeed.text, altSpeedProgress: altSpeed.progress
			}
		};
	}, [...SETTING_KEYS]);
}

test('V32-12c TTS mode radios, checkboxes and sliders match V3.2 in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1400 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepareOmniVoice(page);
	await openTts(page);
	await expect(page.locator('.omnivoice-proxy-status')).toContainText('Connected');
	const primary = primarySection(page);
	const alt = altSection(page);
	const primaryModes = primary.getByRole('radiogroup', { name: 'Voice mode' });
	await expect(primaryModes).toBeVisible();
	await expect(alt.getByRole('radiogroup', { name: 'Alternative voice mode' })).toBeVisible();
	const synthetic = primaryModes.getByRole('radio', { name: 'Synthetic', exact: true });
	const cloned = primaryModes.getByRole('radio', { name: 'Cloned', exact: true });
	await expect(primaryModes.locator('.ov-mode-radio.on')).toHaveCount(1);
	await expect(synthetic).toBeChecked();
	await expect(cloned).not.toBeChecked();
	await css(synthetic, [['position', 'absolute'], ['opacity', '0']]);
	const altCheck = alt.locator('.sq-check').filter({ hasText: 'Speak foreign words with a second voice' });
	const forceCheck = alt.locator('.sq-check').filter({ hasText: 'Force language per segment' });
	await expect(altCheck.locator('input[type="checkbox"]')).toBeChecked();
	await expect(forceCheck.locator('input[type="checkbox"]')).toBeChecked();
	await css(altCheck.locator('input[type="checkbox"]'), [['position', 'absolute'], ['opacity', '0']]);
	await expect(alt).toContainText('Alternate Synthesis Parameters');
	const primaryBoxes = await primary.locator('.sliders-grid .slider-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
	const altBoxes = await alt.locator('.sliders-grid .slider-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
	expect(primaryBoxes.length).toBeGreaterThan(1);
	expect(Math.abs(primaryBoxes[0].top - primaryBoxes[1].top)).toBeLessThan(1);
	expect(primaryBoxes[1].left).toBeGreaterThan(primaryBoxes[0].right);
	expect(primaryBoxes[2].top).toBeGreaterThan(primaryBoxes[0].top);
	expect(Math.abs(primaryBoxes[2].left - primaryBoxes[0].left)).toBeLessThan(1);
	expect(altBoxes.length).toBe(primaryBoxes.length);
	expect(new Set(altBoxes.map((box) => Math.round(box.left))).size).toBe(1);
	for (let i = 1; i < altBoxes.length; i += 1) expect(altBoxes[i].top).toBeGreaterThan(altBoxes[i - 1].top);
	const speedItem = primary.locator('.slider-item').filter({ has: page.locator('label[for="omnivoice-speed"]') });
	const measuredRange = await speedItem.locator('input[type="range"]').evaluate((el: HTMLInputElement) => {
		const style = getComputedStyle(el);
		return {
			min: Number(el.min), max: Number(el.max), value: Number(el.value),
			ticks: Array.from(el.parentElement!.querySelectorAll('.slider-ticks span')).map((span) => span.textContent),
			height: style.height, background: style.backgroundColor, cursor: style.cursor,
			progress: el.style.getPropertyValue('--settings-slider-progress')
		};
	});
	expect(measuredRange.max).toBeGreaterThan(measuredRange.min);
	expect(measuredRange.ticks).toEqual([String(measuredRange.min), String((measuredRange.min + measuredRange.max) / 2), String(measuredRange.max)]);
	expect(Number(measuredRange.progress.replace('%', ''))).toBeCloseTo(((measuredRange.value - measuredRange.min) / (measuredRange.max - measuredRange.min)) * 100, 4);
	expect([measuredRange.height, measuredRange.background, measuredRange.cursor]).toEqual(['20px', 'rgba(0, 0, 0, 0)', 'pointer']);

	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const checks: Array<[Locator, Array<[string, string | RegExp]>]> = [
			[primaryModes, [['background-color', t.l3], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['padding', '3px'], ['gap', '3px']]],
			[primaryModes.locator('.ov-mode-radio.on'), [['background-color', t.ink], ['color', t.l2], ['font-weight', '700'], ['height', '30px'], ['padding-left', '11px'], ['font-size', '12.5px'], ['box-shadow', t.shSeg]]],
			[primaryModes.locator('.ov-mode-radio:not(.on)'), [['color', t.ink2], ['background-color', 'rgba(0, 0, 0, 0)']]],
			[altCheck.locator('.box'), [['width', '18px'], ['height', '18px'], ['background-color', t.signal], ['border-top-color', t.actEdge]]],
			[altCheck.locator('.ck-t'), [['color', t.ink]]],
			[speedItem, [['display', 'flex'], ['flex-direction', 'column'], ['row-gap', '9px']]],
			[speedItem.locator('.slider-top'), [['justify-content', 'space-between']]],
			[speedItem.locator('.slider-name'), [['font-size', '13px'], ['font-weight', '600'], ['color', t.ink]]],
			[speedItem.locator('.slider-val'), [['font-family', /JetBrains Mono/], ['font-size', '11.5px'], ['color', t.ink], ['background-color', t.l3], ['border-top-color', t.inEdge], ['min-width', '42px']]],
			[speedItem.locator('.slider-ticks'), [['display', 'flex'], ['justify-content', 'space-between'], ['font-family', /JetBrains Mono/], ['font-size', '9px'], ['color', t.ink3]]]
		];
		for (const [locator, entries] of checks) await css(locator, entries);
		const tick = await altCheck.locator('.box').evaluate((el) => {
			const style = getComputedStyle(el, '::after');
			return { right: style.borderRightColor, bottom: style.borderBottomColor, width: style.width, height: style.height };
		});
		expect(tick).toEqual({ right: t.onSignal, bottom: t.onSignal, width: '5px', height: '10px' });
		await forceCheck.click();
		await page.mouse.move(0, 0);
		await css(forceCheck.locator('.box'), [['background-color', t.l3], ['border-top-color', t.inEdge]]);
		await css(forceCheck.locator('.ck-t'), [['color', t.ink2]]);
		await forceCheck.click();
		await expect(forceCheck.locator('input[type="checkbox"]')).toBeChecked();
		const measured = await page.evaluate(() => {
			const styleOf = (selector: string) => {
				const el = document.querySelector(selector);
				return el ? { background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color, border: getComputedStyle(el).borderTopColor, shadow: getComputedStyle(el).boxShadow } : null;
			};
			const input = document.querySelector('#omnivoice-speed') as HTMLInputElement;
			return { mode: styleOf('.ov-mode-radio.on'), checkbox: styleOf('.sq-check input:checked + .box'), value: document.querySelector('#omnivoice-speed')?.parentElement?.querySelector('.slider-val')?.textContent ?? null, ticks: input.parentElement?.querySelectorAll('.slider-ticks span').length ?? null, progress: input.style.getPropertyValue('--settings-slider-progress') };
		});
		console.log(`V32-12C VISUAL ${name} ${JSON.stringify(measured)}`);
		if (captureDir) await page.screenshot({ animations: 'disabled', path: `${captureDir}/v32-12c-tts-controls-${name}.png` });
	}
});

test('V32-12c PRESERVE keyboard semantics, persisted settings, provider switch and reload', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1400 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepareOmniVoice(page);
	await openTts(page);
	const initial = await preserveState(page);
	expect(initial.dom.proxy).toBe(PROXY_BASE_URL);
	expect(initial.settings.enableAltLanguage).toBe(true);
	const altCheck = page.getByRole('checkbox', { name: 'Speak foreign words with a second voice', exact: true });
	await altCheck.focus();
	await expect(altCheck).toBeFocused();
	await page.keyboard.press('Space');
	await expect(altCheck).not.toBeChecked();
	await expect(page.locator('#omnivoice-alt-language')).toHaveCount(0);
	await page.keyboard.press('Space');
	await expect(altCheck).toBeChecked();
	await expect(page.locator('#omnivoice-alt-language')).toBeVisible();
	const force = page.getByRole('checkbox', { name: 'Force language per segment', exact: true });
	await force.focus();
	await page.keyboard.press('Space');
	await expect(force).not.toBeChecked();
	expect((await preserveState(page)).settings.enableToolCalling).toBe(false);
	await page.keyboard.press('Space');
	await expect(force).toBeChecked();
	const afterCheckboxes = await preserveState(page);
	const primary = primarySection(page);
	const synthetic = primary.getByRole('radio', { name: 'Synthetic', exact: true });
	const cloned = primary.getByRole('radio', { name: 'Cloned', exact: true });
	await synthetic.focus();
	await expect(synthetic).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(cloned).toBeChecked();
	await expect.poll(async () => (await preserveState(page)).settings.activeVoiceId).toBe(CLONES[0].id);
	const afterModeCloned = await preserveState(page);
	await cloned.focus();
	await page.keyboard.press('ArrowLeft');
	await expect(synthetic).toBeChecked();
	await expect.poll(async () => (await preserveState(page)).settings.activeVoiceId).toBe('alloy');
	const afterModeBack = await preserveState(page);
	const speed = page.locator('#omnivoice-speed');
	await speed.focus();
	await expect(speed).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(speed).toHaveValue('1.1');
	await expect(readout(page, 'omnivoice-speed')).toHaveText('1.1');
	const altSpeed = page.locator('#omnivoice-alt-speed');
	await altSpeed.focus();
	await page.keyboard.press('ArrowRight');
	await expect(altSpeed).toHaveValue('1.3');
	await expect(readout(page, 'omnivoice-alt-speed')).toHaveText('1.3');
	const afterKnobs = await preserveState(page);
	const speech = sectionByHeading(page, 'Speech (TTS)');
	await speech.locator('.dropdown-trigger').click();
	await page.getByRole('menuitem', { name: /^Local TTS/ }).click();
	await expect(page.locator('#tts-local-voice')).toBeVisible();
	await expect(page.locator('#omnivoice-speed')).toHaveCount(0);
	const afterLocal = await preserveState(page);
	await page.locator('.content .dropdown-trigger').click();
	await page.getByRole('menuitem', { name: /^OmniVoice/ }).click();
	await expect(page.locator('#omnivoice-base-url')).toHaveValue(PROXY_BASE_URL);
	await expect(page.locator('#omnivoice-speed')).toHaveValue('1.1');
	const afterProviderSwitchBack = await preserveState(page);
	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('#omnivoice-base-url')).toHaveValue(PROXY_BASE_URL);
	await expect(page.locator('#omnivoice-speed')).toHaveValue('1.1');
	await expect(readout(page, 'omnivoice-speed')).toHaveText('1.1');
	await expect(page.locator('#omnivoice-alt-speed')).toHaveValue('1.3');
	await expect(readout(page, 'omnivoice-alt-speed')).toHaveText('1.3');
	const afterReload = await preserveState(page);
	expect(afterReload.settings.speed).toBe(1.1);
	expect(afterReload.persisted.speed).toBe(1.1);
	expect(afterReload.settings.altSpeed).toBe(1.3);
	expect(afterReload.persisted.altSpeed).toBe(1.3);
	expect(afterReload.dom.altEnabled).toBe(true);
	expect(afterReload.dom.forceLanguage).toBe(true);
	expect(afterReload.dom.modePrimary).toBe('synth');
	expect(afterReload.dom.modeAlt).toBe('synth');
	console.log(`V32-12C PRESERVE ${JSON.stringify({ initial, afterCheckboxes, afterModeCloned, afterModeBack, afterKnobs, afterLocal, afterProviderSwitchBack, afterReload })}`);
});
