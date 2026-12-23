import { test, expect, type Locator } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { openApp, waitForHydration, selectOption } from './helpers';

const captureDir = process.env.MODORA_V32_12D_ANIM_STT_CAPTURES;
const preserveDir = process.env.MODORA_V32_12D_ANIM_STT_PRESERVE;
const themes = {
	day: {
		scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)',
		ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)',
		hairline: 'rgba(22, 22, 21, 0.16)', focus: 'rgb(22, 22, 21)', errorText: 'rgb(193, 0, 7)'
	},
	night: {
		scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)',
		ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', inEdge: 'rgba(236, 234, 228, 0.16)',
		hairline: 'rgba(236, 234, 228, 0.09)', focus: 'rgb(255, 110, 56)', errorText: 'rgb(255, 119, 122)'
	}
} as const;

async function css(locator: Locator, entries: Array<[string, string | RegExp]>) {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
}
async function pseudoCss(locator: Locator, pseudo: string, properties: string[]) {
	return locator.evaluate((el, { pseudo, properties }) => {
		const style = getComputedStyle(el, pseudo);
		return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
	}, { pseudo, properties });
}
const section = (scope: Locator, title: string) =>
	scope.locator('.settings-section').filter({ has: scope.page().getByRole('heading', { name: title, exact: true }) });
const writePreserve = (file: string, value: unknown) => {
	if (preserveDir) writeFileSync(`${preserveDir}/${file}`, `${JSON.stringify(value, null, 2)}\n`);
};
const storedSettings = (page: import('@playwright/test').Page) =>
	page.evaluate(() => JSON.parse(localStorage.getItem('modora-settings') ?? '{}'));

test('V32-12d Animations matches V3.2 preview strip, typography and controls in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1800 });
	await openApp(page);
	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/animations');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const frame = page.locator('.animations-page');
		await expect(frame.locator('.page-header h2')).toHaveText('Animations');
		await expect(frame.locator('.page-header p').first()).toHaveText('Choose what the character does when nothing is happening.');
		const strip = frame.locator(':scope > .info-strip');
		await expect(strip).toBeVisible();
		await expect(strip.locator('.tag')).toHaveText('Preview');
		await expect(strip.getByText('Play switches back to your companion to show the motion.')).toBeVisible();
		await css(strip, [['background-color', t.l1], ['border-left-width', '3px'], ['border-left-color', t.signal], ['border-top-width', '1px'], ['border-top-color', t.hairline], ['padding', '11px 16px'], ['font-size', '12.5px'], ['color', t.ink2]]);
		await css(strip.locator('.tag'), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.signalText], ['text-transform', 'uppercase']]);
		const [headerBox, stripBox, gridBox] = await page.evaluate(() => [
			'.animations-page > .page-header', '.animations-page > .info-strip', '.animations-page > .animation-sections'
		].map((selector) => document.querySelector(selector)!.getBoundingClientRect().toJSON()));
		expect(headerBox.bottom).toBeLessThanOrEqual(stripBox.top + 1);
		expect(stripBox.bottom).toBeLessThanOrEqual(gridBox.top + 1);

		const sections = frame.locator('.animation-sections > .settings-section');
		await expect(sections).toHaveCount(3);
		const base = sections.nth(0);
		const baseCard = base.locator(':scope > .settings-group');
		const label = baseCard.locator('.field-label').first();
		await expect(label).toHaveText('Idle pool');
		await css(label, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		await css(baseCard.locator('.field-hint').first(), [['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		const checks = baseCard.locator('.check-grid .sq-check');
		await expect(checks).toHaveCount(5);
		await expect(checks.locator('input:checked')).toHaveCount(5);
		const boxes = checks.locator('.box');
		await css(boxes.first(), [['width', '18px'], ['height', '18px'], ['background-color', t.signal], ['border-top-color', t.actEdge]]);
		await checks.first().locator('input').focus();
		await css(boxes.first(), [['outline', `${t.focus} solid 3px`], ['outline-offset', '2px']]);
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

		const meta = sections.nth(1).locator(':scope > header .section-meta');
		await expect(meta).toHaveText('0 FILES');
		await css(meta, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const upload = sections.nth(1).getByRole('button', { name: 'Upload', exact: true });
		await css(upload, [['height', '28px'], ['font-size', '11.5px']]);

		const builtins = sections.nth(2);
		const rows = builtins.locator('.anim-row');
		await expect(rows).toHaveCount(7);
		const first = rows.first();
		await expect(first.locator('.anim-main')).toHaveCSS('flex-direction', 'row');
		await css(first.locator('.anim-title'), [['font-family', /^Rubik/], ['font-size', '13px'], ['font-weight', '600'], ['color', t.ink]]);
		await css(first.locator('.duration'), [['font-family', /JetBrains Mono/], ['font-size', '11.5px'], ['color', t.ink3]]);
		await css(first.locator('.anim-hint'), [['font-size', '12px'], ['color', t.ink3]]);
		const rowSwitch = first.getByRole('switch');
		const toggleState = first.locator('.anim-toggle-state');
		await expect(toggleState).toHaveText('ON');
		await expect(toggleState).toHaveAttribute('aria-hidden', 'true');
		await expect(rowSwitch).toHaveAttribute('aria-label', 'Companion can use Show Full Body');
		await css(toggleState, [['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['font-weight', '700'], ['letter-spacing', '1.26px'], ['color', t.signalText], ['min-width', '24px'], ['text-align', 'right']]);
		await css(rowSwitch, [['width', '44px'], ['height', '24px'], ['padding', '0px']]);
		expect(await pseudoCss(rowSwitch, '::before', ['height', 'background-color', 'border-top-color']))
			.toEqual({ height: '24px', 'background-color': t.signal, 'border-top-color': t.actEdge });
		const thumb = rowSwitch.locator('.ui-switch-thumb');
		await css(thumb, [['width', '16px'], ['height', '16px'], ['background-color', t.onSignal], ['left', '23px']]);
		await rowSwitch.click();
		await expect(rowSwitch).toHaveAttribute('aria-checked', 'false');
		await expect(toggleState).toHaveText('OFF');
		await css(toggleState, [['color', t.ink3]]);
		expect(await pseudoCss(rowSwitch, '::before', ['background-color', 'border-top-color']))
			.toEqual({ 'background-color': t.l3, 'border-top-color': t.inEdge });
		await css(thumb, [['background-color', t.ink2], ['left', '3px']]);
		await rowSwitch.click();
		await expect(rowSwitch).toHaveAttribute('aria-checked', 'true');
		await expect(toggleState).toHaveText('ON');

		const empty = sections.nth(1).locator('.empty');
		await expect(empty).toBeVisible();
		await css(empty, [['border-top-style', 'dashed']]);
		await css(empty.locator('b'), [['color', t.ink]]);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-12d-anim-${name}.png`, animations: 'disabled' });

		for (let i = 0; i < 5; i += 1) await checks.nth(i).click();
		const guard = baseCard.getByRole('status');
		await expect(guard).toHaveText('Keep at least one idle motion.');
		await css(guard, [['font-size', '12px'], ['color', t.errorText]]);
		for (const i of [0, 1, 2, 3]) await checks.nth(i).click();
		await expect(guard).toHaveCount(0);
	}
});

test('V32-12d Animations custom row uses V3.2 field typography', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1200 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	await page.locator('input[type="file"][accept=".vrma"]').setInputFiles({
		name: 'Parity sway.vrma', mimeType: 'application/octet-stream',
		buffer: readFileSync('static/animations/VRMA_02.vrma')
	});
	const row = page.locator('.anim-row').filter({ has: page.getByRole('button', { name: 'Delete Parity sway', exact: true }) });
	await expect(row).toHaveCount(1);
	const name = row.getByRole('textbox', { name: 'Animation name' });
	await expect(name).toHaveValue('Parity sway');
	await css(name, [['font-family', /^Rubik/], ['font-size', '13px'], ['font-weight', '600'], ['height', '32px'], ['max-width', '240px'], ['padding-left', '11px']]);
	const description = row.getByRole('textbox', { name: 'Description of Parity sway' });
	await css(description, [['font-family', /^Rubik/], ['font-size', '13px'], ['font-weight', '400'], ['line-height', '19.5px'], ['min-height', '58px'], ['padding', '10px 11px']]);
});

test('V32-12d STT matches V3.2 equal columns, mono fields and short timeout in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/stt');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const frame = page.locator('.stt-page');
		await expect(frame.locator('.page-header h2')).toHaveText('Voice Input');
		await expect(frame.locator('.page-header p').first()).toHaveText('Speech-to-text: how Tsuki hears you.');
		const sections = frame.locator('.stt-sections > .settings-section');
		await expect(sections).toHaveCount(2);
		const [cloud, local] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(local.left - cloud.right).toBeCloseTo(28, 0);
		expect(local.top).toBeCloseTo(cloud.top, 0);
		expect(Math.abs(local.width - cloud.width)).toBeLessThan(1);
		await expect(sections.nth(0).locator(':scope > header p')).toHaveCount(0);
		const cloudCard = sections.nth(0).locator(':scope > .settings-group');
		const cloudHints = cloudCard.locator(':scope > .ai-fields > .field-hint');
		await expect(cloudHints.first()).toHaveText("A local server is used first, then Groq, then OpenAI, then the browser's built-in recognition. Required on desktop, which has no built-in recognition.");
		await expect(cloudHints.last()).toHaveText('Keys save on this device as you type. Leave a field empty to disable that provider.');
		await css(cloudHints.first(), [['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		await css(cloudHints.last(), [['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		const labels = cloudCard.locator('.settings-label');
		await expect(labels).toHaveText(['Groq API key', 'OpenAI API key (Whisper)']);
		await css(labels.first(), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const groq = page.locator('#stt-groq-key');
		await css(groq, [['height', '36px'], ['padding', '0px 11px'], ['font-family', /JetBrains Mono/], ['font-size', '12px'], ['background-color', t.l3], ['border-top-width', '2px']]);
		await css(sections.nth(0), [['background-color', 'rgba(0, 0, 0, 0)']]);
		await expect(cloudCard).toHaveCSS('background-color', t.l2);
		const localCard = sections.nth(1).locator(':scope > .settings-group');
		const localDescription = localCard.locator(':scope > .ai-fields > .field-hint').first();
		await expect(localDescription).toHaveText('Speaches, faster-whisper-server, whisper.cpp, or any OpenAI-compatible transcription endpoint.');
		await css(localDescription, [['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		const timeout = page.locator('#stt-local-timeout');
		await css(timeout, [['height', '36px'], ['max-width', '120px'], ['font-size', '12px']]);
		const localHint = localCard.locator(':scope > .ai-fields .hint');
		await css(localHint, [['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-12d-stt-${name}.png`, animations: 'disabled' });
	}
});

test('V32-12d PRESERVE Animations idle pool, thinking, upload, row edits and reload', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1200 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	const baseCard = section(page.locator('.animations-page'), 'Base behavior').locator(':scope > .settings-group');
	const checks = baseCard.locator('.check-grid .sq-check');
	await expect(checks).toHaveCount(5);
	await expect(checks.locator('input:checked')).toHaveCount(5);
	await checks.nth(0).click();
	await expect(checks.locator('input:checked')).toHaveCount(4);
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('modora-animations') ?? '{}')?.base?.idlePool))
		.toEqual(['idle_2', 'idle_3', 'idle_4', 'idle_5']);
	for (let i = 1; i < 5; i += 1) await checks.nth(i).click();
	await expect(baseCard.getByRole('status')).toHaveText('Keep at least one idle motion.');
	await expect(checks.locator('input:checked')).toHaveCount(1);
	await expect(checks.nth(4).locator('input')).toBeChecked();
	await checks.nth(0).click();
	await expect(baseCard.getByRole('status')).toHaveCount(0);
	await expect(checks.locator('input:checked')).toHaveCount(2);
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('modora-animations') ?? '{}')?.base?.idlePool))
		.toEqual(['idle_5', 'idle_1']);

	const thinking = page.getByRole('button', { name: 'Thinking animation' });
	await selectOption(page, thinking, 'idle_1');
	await expect(thinking).toHaveText('Idle 1');
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('modora-animations') ?? '{}')?.base?.thinkingId))
		.toBe('idle_1');

	const input = page.locator('input[type="file"][accept=".vrma"]');
	await input.setInputFiles({ name: 'broken.vrma', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) });
	await expect(page.getByRole('alert')).toHaveText('That file is empty.');
	await input.setInputFiles({
		name: 'Test sway.vrma', mimeType: 'application/octet-stream',
		buffer: readFileSync('static/animations/VRMA_02.vrma')
	});
	const row = page.locator('.anim-row').filter({ has: page.getByRole('button', { name: 'Delete Test sway', exact: true }) });
	await expect(row).toHaveCount(1);
	await expect(section(page.locator('.animations-page'), 'Your animations').locator(':scope > header .section-meta')).toHaveText('1 FILE');
	const name = row.getByRole('textbox', { name: 'Animation name' });
	await name.fill('Renamed sway');
	await name.press('Tab');
	const renamed = page.locator('.anim-row').filter({ has: page.getByRole('button', { name: 'Delete Renamed sway', exact: true }) });
	await expect(renamed).toHaveCount(1);
	const description = renamed.getByRole('textbox', { name: 'Description of Renamed sway' });
	await description.fill('Waves hello');
	await description.press('Tab');
	const companion = renamed.getByRole('switch', { name: 'Companion can use Renamed sway' });
	await expect(companion).toHaveAttribute('aria-checked', 'false');
	await companion.click();
	await expect(companion).toHaveAttribute('aria-checked', 'true');
	await expect.poll(() => page.evaluate(() => {
		const custom = JSON.parse(localStorage.getItem('modora-animations') ?? '{}')?.custom?.[0];
		return custom && { name: custom.name, description: custom.description, llmEnabled: custom.llmEnabled };
	})).toEqual({ name: 'Renamed sway', description: 'Waves hello', llmEnabled: true });

	await page.reload();
	await waitForHydration(page);
	await expect(thinking).toHaveText('Idle 1');
	await expect(checks.locator('input:checked')).toHaveCount(2);
	await expect(checks.nth(0).locator('input')).toBeChecked();
	await expect(checks.nth(4).locator('input')).toBeChecked();
	await expect(renamed).toHaveCount(1);
	await expect(renamed.getByRole('textbox', { name: 'Animation name' })).toHaveValue('Renamed sway');
	await expect(renamed.getByRole('textbox', { name: 'Description of Renamed sway' })).toHaveValue('Waves hello');
	await expect(renamed.getByRole('switch', { name: 'Companion can use Renamed sway' })).toHaveAttribute('aria-checked', 'true');
	const stored = await page.evaluate(() => {
		const data = JSON.parse(localStorage.getItem('modora-animations') ?? '{}');
		return {
			base: data.base,
			overrides: data.overrides,
			custom: (data.custom ?? []).map((entry: Record<string, unknown>) => ({
				name: entry.name, description: entry.description, llmEnabled: entry.llmEnabled, durationSec: entry.durationSec
			}))
		};
	});
	writePreserve('animations.json', {
		stored,
		dom: {
			idle: await checks.locator('.ck-t').evaluateAll((els) => els.map((el) => el.textContent)),
			checked: await checks.evaluateAll((labels) => labels.map((label) => (label.querySelector('input') as HTMLInputElement).checked)),
			thinking: await thinking.innerText(),
			name: await renamed.getByRole('textbox', { name: 'Animation name' }).inputValue(),
			description: await renamed.getByRole('textbox', { name: 'Description of Renamed sway' }).inputValue(),
			companion: await renamed.getByRole('switch', { name: 'Companion can use Renamed sway' }).getAttribute('aria-checked')
		}
	});
});

test('V32-12d PRESERVE STT cloud keys, local fields, timeout clamping and reload', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/stt');
	await waitForHydration(page);
	const groq = page.locator('#stt-groq-key');
	const openai = page.locator('#stt-openai-key');
	const url = page.locator('#stt-local-url');
	const model = page.locator('#stt-local-model');
	const timeout = page.locator('#stt-local-timeout');
	await groq.fill('gsk_parity_key');
	await openai.fill('sk-parity-key');
	await url.fill('  http://localhost:9000/v1/  ');
	await model.fill(' Systran/faster-whisper-large-v3 ');
	await timeout.fill('2');
	expect((await storedSettings(page)).providerConfigs?.['local-stt']?.timeoutMs ?? null).toBe(null);
	await timeout.press('Tab');
	await expect(timeout).toHaveValue('5');
	await timeout.fill('45');
	await timeout.press('Tab');
	await expect(timeout).toHaveValue('45');
	const saved = await storedSettings(page);
	expect(saved.providerConfigs).toMatchObject({
		'groq-stt': { apiKey: 'gsk_parity_key' },
		'openai-stt': { apiKey: 'sk-parity-key' },
		'local-stt': {
			baseUrl: 'http://localhost:9000/v1/',
			modelId: 'Systran/faster-whisper-large-v3',
			timeoutMs: 45000
		}
	});
	expect(saved.addedProviders).toMatchObject({ 'groq-stt': true, 'openai-stt': true, 'local-stt': true });
	await groq.fill('');
	let cleared = await storedSettings(page);
	expect(cleared.addedProviders?.['groq-stt']).toBeUndefined();
	expect(cleared.providerConfigs?.['groq-stt']?.apiKey ?? '').toBe('');
	await groq.fill('gsk_parity_key');
	await url.fill('   ');
	expect((await storedSettings(page)).addedProviders?.['local-stt']).toBeUndefined();
	await url.fill('http://localhost:9000/v1/');
	await expect.poll(async () => (await storedSettings(page)).addedProviders?.['local-stt']).toBe(true);
	await model.fill(' Systran/faster-whisper-large-v3 ');
	await timeout.fill('45');
	await timeout.press('Tab');
	await expect(timeout).toHaveValue('45');

	await page.reload();
	await waitForHydration(page);
	await expect(page.getByRole('heading', { name: 'Voice Input', exact: true })).toBeVisible();
	await expect(groq).toHaveValue('gsk_parity_key');
	await expect(openai).toHaveValue('sk-parity-key');
	await expect(url).toHaveValue('http://localhost:9000/v1/');
	await expect(model).toHaveValue('Systran/faster-whisper-large-v3');
	await expect(timeout).toHaveValue('45');
	const reloaded = await storedSettings(page);
	writePreserve('stt.json', {
		stored: {
			providerConfigs: reloaded.providerConfigs,
			addedProviders: reloaded.addedProviders
		},
		dom: {
			groq: await groq.inputValue(),
			openai: await openai.inputValue(),
			url: await url.inputValue(),
			model: await model.inputValue(),
			timeout: await timeout.inputValue()
		}
	});
});
