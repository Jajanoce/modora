import { test, expect, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_12D_CAPTURES;
const themes = {
	day: {
		scheme: 'light', dark: false, ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)',
		l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)'
	},
	night: {
		scheme: 'dark', dark: true, ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)',
		l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)'
	}
} as const;
const labelStyle = (ink: string): Array<[string, string | RegExp]> => [
	['font-family', /^Rubik/], ['font-size', '13px'], ['font-weight', '600'], ['color', ink], ['letter-spacing', 'normal']
];
async function css(locator: Locator, entries: Array<[string, string | RegExp]>) {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
}
async function pseudoCss(locator: Locator, pseudo: string, properties: string[]) {
	return locator.evaluate((el, { pseudo, properties }) => {
		const style = getComputedStyle(el, pseudo);
		return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
	}, { pseudo, properties });
}

test('V32-12d Display matches V3.2 rows, switches, delay and range in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1300 });
	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const sections = page.locator('.display-page .settings-section');
		await expect(sections).toHaveCount(5);
		const section = (title: string) =>
			sections.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const box = async (title: string) =>
			section(title).evaluate((el) => el.getBoundingClientRect().toJSON());
		const appearance = await box('Appearance');
		const typing = await box('Typing indicator');
		const behavior = await box('Behavior');
		expect(typing.width).toBeCloseTo(behavior.width, 0);
		expect(behavior.left - typing.right).toBeCloseTo(28, 0);
		expect(typing.top).toBeCloseTo(behavior.top, 0);
		expect(appearance.width).toBeGreaterThan(typing.width);

		const themeRow = section('Appearance').locator('.setting-row');
		await expect(themeRow.locator('.setting-label')).toHaveText('Color mode');
		await css(themeRow.locator('.setting-label'), labelStyle(t.ink));
		await css(themeRow.locator('.setting-desc'), [['font-size', '12px'], ['color', t.ink3], ['max-width', '520px']]);
		await expect(themeRow.locator('.setting-desc strong').first()).toHaveCSS('color', t.ink);
		const colorMode = page.getByRole('group', { name: 'Color mode' });
		await css(colorMode, [['gap', '3px'], ['padding', '3px'], ['border-top-color', t.inEdge]]);
		await css(colorMode.getByRole('button', { name: 'System', exact: true }), [['background-color', t.ink], ['color', t.l2], ['border-top-width', '0px']]);

		await expect(section('Chat display').getByRole('button', { name: 'Reset to defaults' }).locator('svg')).toHaveCount(1);
		const chatRows = section('Chat display').locator('.settings-group > .setting-row');
		await expect(chatRows).toHaveCount(3);
		for (let i = 0; i < 3; i++) {
			const row = chatRows.nth(i);
			await css(row.locator('.setting-label'), labelStyle(t.ink));
			await css(row.locator('.setting-desc'), [['font-size', '12px'], ['color', t.ink3]]);
		}
		for (const i of [1, 2]) await css(chatRows.nth(i), [['border-top-style', 'dashed'], ['border-top-color', t.hairline]]);

		const typingRows = section('Typing indicator').locator('.settings-group > .setting-row');
		await expect(typingRows).toHaveCount(2);
		const waitRow = typingRows.nth(0);
		const waitSwitch = waitRow.getByRole('switch', { name: 'Wait tone', exact: true });
		const waitState = waitRow.locator('.toggle-state');
		await expect(waitState).toHaveText('OFF');
		await css(waitState, [['color', t.ink3], ['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['font-weight', '700'], ['letter-spacing', '1.26px']]);
		await css(waitSwitch, [['width', '44px'], ['height', '24px'], ['border-radius', '0px']]);
		expect(await pseudoCss(waitSwitch, '::before', ['height', 'background-color', 'border-top-color'])).toEqual({ height: '24px', 'background-color': t.l3, 'border-top-color': t.inEdge });
		const thumb = waitSwitch.locator('.ui-switch-thumb');
		await css(thumb, [['width', '16px'], ['height', '16px'], ['background-color', t.ink2]]);
		await waitSwitch.click();
		await expect(waitState).toHaveText('ON');
		await expect(waitState).toHaveCSS('color', t.signalText);
		expect(await pseudoCss(waitSwitch, '::before', ['background-color', 'border-top-color'])).toEqual({ 'background-color': t.signal, 'border-top-color': t.actEdge });
		await css(thumb, [['background-color', t.onSignal], ['left', '23px']]);
		await waitSwitch.click();
		await expect(waitState).toHaveText('OFF');

		const delayRow = typingRows.nth(1);
		await css(delayRow, [['border-top-style', 'solid'], ['border-top-color', t.hairline]]);
		const delayInput = delayRow.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' });
		await css(delayInput, [['width', '64px'], ['height', '32px'], ['text-align', 'right'], ['font-family', /JetBrains Mono/], ['font-size', '12px']]);
		const unit = delayRow.locator('.delay-unit');
		await expect(unit).toHaveText('s');
		await css(unit, [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['color', t.ink3]]);
		const delayButtons = delayRow.locator('.delay-ctrl .btn');
		await expect(delayButtons).toHaveCount(2);
		for (const button of await delayButtons.all()) await css(button, [['width', '32px'], ['height', '32px'], ['font-size', '15px']]);

		const behaviorRows = section('Behavior').locator('.settings-group > .setting-row');
		await expect(behaviorRows).toHaveCount(4);
		for (const i of [1, 2, 3]) await css(behaviorRows.nth(i), [['border-top-style', 'solid'], ['border-top-color', t.hairline]]);
		const moodState = behaviorRows.nth(1).locator('.toggle-state');
		await expect(moodState).toHaveText('ON');
		await expect(moodState).toHaveCSS('color', t.signalText);
		const mouthRow = behaviorRows.nth(2);
		await css(mouthRow, [['flex-direction', 'column'], ['align-items', 'flex-start'], ['gap', '10px']]);
		const rangeLine = mouthRow.locator('.range-line');
		await expect(rangeLine).toBeVisible();
		const mouth = rangeLine.getByRole('slider', { name: 'Mouth movement' });
		await css(mouth, [['height', '20px'], ['background-color', 'rgba(0, 0, 0, 0)']]);
		const mouthValue = rangeLine.locator('.slider-val');
		await expect(mouthValue).toHaveText('Default');
		await css(mouthValue, [['min-width', '64px'], ['font-family', /JetBrains Mono/], ['font-size', '11.5px'], ['font-weight', '700'], ['color', t.ink], ['background-color', t.l3], ['border-top-color', t.inEdge]]);
		await expect(behaviorRows.nth(3).locator('.toggle-state')).toHaveText('ON');
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-12d-display-${name}.png`, animations: 'disabled' });
	}
});

test('V32-12d Floating bar section keeps IMMERSIVE ONLY meta and its conditional row', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const mode = page.getByRole('group', { name: 'Chat display mode' });
	await mode.getByRole('button', { name: 'Immersive', exact: true }).click();
	const floating = page.locator('.display-page .settings-section').filter({ has: page.getByRole('heading', { name: 'Floating bar', exact: true }) });
	await expect(floating).toBeVisible();
	const meta = floating.locator('.section-meta');
	await expect(meta).toHaveText('IMMERSIVE ONLY');
	await css(meta, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['letter-spacing', '1.33px'], ['color', 'rgb(127, 123, 114)'], ['text-transform', 'uppercase']]);
	await expect(floating.getByRole('group', { name: 'Floating bar alignment' })).toBeVisible();
	await mode.getByRole('button', { name: 'Chat window', exact: true }).click();
	await expect(floating).toHaveCount(0);
});

test('V32-12d PRESERVE Color mode, Companion Theme and Display controls across reload', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', textRevealSpeed: 'normal' });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const colorMode = page.getByRole('group', { name: 'Color mode' });
	await expect(colorMode.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await colorMode.getByRole('button', { name: 'Dark', exact: true }).click();
	await expect(page.locator('html')).toHaveClass(/dark/);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('dark');
	await colorMode.getByRole('button', { name: 'Light', exact: true }).click();
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('light');
	await colorMode.getByRole('button', { name: 'System', exact: true }).click();
	await page.emulateMedia({ colorScheme: 'dark' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	await page.reload();
	await waitForHydration(page);
	await expect(colorMode.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('html')).toHaveClass(/dark/);

	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await waitForHydration(page);
	const controls = page.getByRole('button', { name: 'Controls', exact: true });
	const openTheme = async (name: string) => {
		await controls.click();
		const button = page.getByRole('button', { name, exact: true });
		await expect(button).toBeVisible();
		return button;
	};
	await (await openTheme('Theme: System')).click();
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('light');
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await (await openTheme('Theme: Light')).click();
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('dark');
	await expect(page.locator('html')).toHaveClass(/dark/);
	await (await openTheme('Theme: Dark')).click();
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('system');
	await page.emulateMedia({ colorScheme: 'light' });
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await page.emulateMedia({ colorScheme: 'dark' });
	await expect(page.locator('html')).toHaveClass(/dark/);

	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const chatMode = page.getByRole('group', { name: 'Chat display mode' });
	const dock = page.getByRole('group', { name: 'Chat window dock side' });
	const reveal = page.getByRole('group', { name: 'Text reveal speed' });
	const waitTone = page.getByRole('switch', { name: 'Wait tone', exact: true });
	const delay = page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' });
	await expect(chatMode.getByRole('button', { name: 'Chat window', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(reveal.getByRole('button', { name: 'Normal', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await chatMode.getByRole('button', { name: 'Immersive', exact: true }).click();
	await expect(dock).toBeVisible();
	await dock.getByRole('button', { name: 'Left', exact: true }).click();
	await reveal.getByRole('button', { name: 'Fast', exact: true }).click();
	const alignment = page.getByRole('group', { name: 'Floating bar alignment' });
	await expect(alignment).toBeVisible();
	await alignment.getByRole('button', { name: 'Left', exact: true }).click();
	await waitTone.focus();
	for (const checked of [true, false, true]) {
		await page.keyboard.press('Space');
		await expect(waitTone).toBeChecked({ checked });
	}
	await page.getByRole('button', { name: 'Increase typing delay' }).click();
	await expect(delay).toHaveValue('0.1');
	await page.getByRole('button', { name: 'Decrease typing delay' }).click();
	await expect(delay).toHaveValue('0.0');
	await delay.fill('0.2');
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('modora-display') ?? '{}').typingIndicatorDelayMs)).toBe(200);
	const mood = page.getByRole('switch', { name: 'Mood expressions', exact: true });
	await mood.focus();
	await page.keyboard.press('Space');
	await expect(mood).not.toBeChecked();
	const moments = page.getByRole('switch', { name: 'Personalized moments', exact: true });
	await moments.focus();
	await page.keyboard.press('Space');
	await expect(moments).not.toBeChecked();
	const mouth = page.getByRole('slider', { name: 'Mouth movement' });
	await mouth.focus();
	await mouth.press('ArrowLeft');
	await mouth.press('ArrowLeft');
	await expect(mouth).toHaveAttribute('aria-valuetext', '0.90x');
	await page.getByRole('button', { name: 'Reset to defaults' }).click();
	const expectPreserved = async () => {
		await expect(chatMode.getByRole('button', { name: 'Chat window', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(dock.getByRole('button', { name: 'Right', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(reveal.getByRole('button', { name: 'Normal', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(waitTone).toBeChecked();
		await expect(delay).toHaveValue('0.2');
		await expect(mood).not.toBeChecked();
		await expect(moments).not.toBeChecked();
		await expect(mouth).toHaveAttribute('aria-valuetext', '0.90x');
	};
	await expectPreserved();
	await page.reload();
	await waitForHydration(page);
	await expectPreserved();
	await expect(page.locator('html')).toHaveClass(/dark/);
	const stored = await page.evaluate(() => ({
		colorMode: localStorage.getItem('colorMode'),
		dark: document.documentElement.classList.contains('dark'),
		display: JSON.parse(localStorage.getItem('modora-display') ?? '{}')
	}));
	const snapshot = {
		colorMode: stored.colorMode, dark: stored.dark, display: stored.display,
		controls: {
			mode: await chatMode.locator('button[aria-pressed="true"]').innerText(),
			dock: await dock.locator('button[aria-pressed="true"]').innerText(),
			reveal: await reveal.locator('button[aria-pressed="true"]').innerText(),
			waitTone: await waitTone.isChecked(), delay: await delay.inputValue(),
			mood: await mood.isChecked(), moments: await moments.isChecked(),
			mouth: await mouth.getAttribute('aria-valuetext')
		}
	};
	const preservePath = process.env.MODORA_V32_12D_PRESERVE;
	if (preservePath) writeFileSync(preservePath, `${JSON.stringify(snapshot, null, 2)}\n`);
});
