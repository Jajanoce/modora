import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';
const captureDir = process.env.MODORA_V32_22B_CAPTURES;
const themes = {
	day: { scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px', actShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px' },
	night: { scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px', actShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px' }
} as const;
type Theme = (typeof themes)['day'] | (typeof themes)['night'];
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	await page.mouse.move(0, 0); await page.evaluate(() => document.fonts.ready.then(() => undefined));
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true }); await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
async function openOnboarding(page: Page) {
	await page.setViewportSize({ width: 1280, height: 900 }); await openApp(page, {}, false);
	const dialog = page.getByRole('dialog', { name: 'Set up your companion', exact: true });
	await expect(dialog).toBeVisible(); return dialog;
}
async function goTo(page: Page, dialog: Locator, step: 'Character' | 'Mode') {
	await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Choose your avatar', exact: true })).toBeFocused();
	await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Name your companion', exact: true })).toBeFocused();
	if (step === 'Mode') await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	await page.mouse.move(0, 0);
}
async function expectActionsButtons(dialog: Locator, t: Theme, secondary: boolean) {
	const actions = dialog.locator('.ob-actions');
	await css(actions, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
	await css(actions.locator('.right'), [['display', 'flex'], ['gap', '10px'], ['padding-right', '3px'], ['padding-bottom', '3px']]);
	const next = dialog.getByRole('button', { name: 'Next', exact: true });
	await css(next, [['height', '36px'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['box-shadow', t.shadow], ['color', t.onSignal]]);
	if (secondary) await css(dialog.getByRole('button', { name: 'Back', exact: true }), [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['color', t.ink]]);
}
for (const [name, t] of Object.entries(themes)) {
	test(`V32-22b Welcome matches V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const hero = dialog.locator('.welcome-step .ob-hero');
		await css(dialog.locator('.welcome-step'), [['padding', '0px'], ['gap', '18px'], ['align-items', 'stretch']]);
		await css(hero, [['display', 'flex'], ['flex-direction', 'column'], ['align-items', 'center'], ['justify-content', 'center'], ['text-align', 'center'], ['gap', '18px'], ['padding', '28px 28px 26px'], ['min-height', '0px'], ['background-color', t.l1], ['background-size', '32px 32px, 32px 32px'], ['background-image', /linear-gradient/], ['border-top-color', t.hairline]]);
		await expect(hero.locator(t.dark ? '.logo-night' : '.logo-day')).toBeVisible(); await expect(hero.locator('img:visible')).toHaveCount(1);
		await expect(hero.locator('.logo-day')).toHaveCount(1); await expect(hero.locator('.logo-night')).toHaveCount(1);
		await css(hero.locator(t.dark ? '.logo-night' : '.logo-day'), [['display', 'block'], ['width', '340px'], ['max-width', '100%']]);
		await expect(hero.locator('.brand')).toHaveCount(0); await expect(hero).not.toContainText('MODORA');
		await css(hero.getByRole('heading', { level: 3, name: 'A few gentle steps to bring your companion to life.', exact: true }), [['font-size', '20px'], ['font-weight', '700'], ['line-height', '26px'], ['letter-spacing', '-0.2px'], ['margin', '0px'], ['max-width', '420px']]);
		await expect(hero.locator('.ob-hero-copy p')).toHaveCount(0); await expect(hero).not.toContainText('Name her');
		const actions = dialog.locator('.welcome-step .ob-actions');
		await css(actions, [['display', 'flex'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
		await css(actions.locator('.right'), [['padding-right', '3px'], ['padding-bottom', '3px']]);
		const start = dialog.getByRole('button', { name: 'Get started', exact: true });
		await expect(start).toHaveAccessibleName('Get started'); await expect(start.locator('svg')).toHaveCount(1);
		await css(start, [['height', '42px'], ['padding', '0px 14px'], ['font-size', '12.5px'], ['font-weight', '700'], ['background-color', t.signal], ['color', t.onSignal], ['border-top-color', t.actEdge], ['box-shadow', t.shadow], ['min-width', '160px']]);
		const actionsBox = (await actions.boundingBox())!, startBox = (await start.boundingBox())!;
		expect(startBox.width).toBeCloseTo(actionsBox.width - 6, 0);
		await capture(page, `v32-22b-welcome-${name}`);
	});
	test(`V32-22b Mode matches V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await goTo(page, dialog, 'Mode');
		await expect(dialog.getByRole('heading', { name: 'Choose your mode', exact: true })).toBeFocused();
		const step = dialog.locator('.mode-step'); await css(step, [['padding', '0px'], ['gap', '14px']]);
		await css(step.locator('.ob-title'), [['font-size', '21px'], ['font-weight', '700'], ['line-height', '25.2px'], ['letter-spacing', '-0.21px'], ['color', t.ink]]);
		await expect(step.locator('.ob-lead')).toHaveText('You can change this anytime in settings.');
		const cards = step.locator('.ob-mode-cards'); await css(cards, [['display', 'grid'], ['gap', '12px'], ['padding-right', '3px'], ['padding-bottom', '3px']]);
		const boxes = await cards.locator('.ob-mode').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(boxes).toHaveLength(2); expect(boxes[0].top).toBeCloseTo(boxes[1].top); expect(boxes[1].left).toBeGreaterThan(boxes[0].right);
		const dating = dialog.getByRole('button', { name: /^Dating sim A relationship that grows over time/ });
		const companion = dialog.getByRole('button', { name: /^Companion A friendly assistant/ });
		await expect(dating).toHaveAttribute('aria-pressed', 'true'); await expect(companion).toHaveAttribute('aria-pressed', 'false');
		await expect(dating).toHaveClass(/\bob-mode\b/); await expect(dating).toHaveClass(/\bactive\b/);
		await css(dating, [['display', 'flex'], ['flex-direction', 'column'], ['gap', '7px'], ['text-align', 'left'], ['padding', '14px'], ['background-color', t.l3], ['border-top-color', t.actEdge], ['box-shadow', t.actShadow], ['color', t.ink]]);
		await css(companion, [['border-top-color', t.edge], ['box-shadow', t.shadow]]);
		await css(dating.locator('.om-top'), [['display', 'flex'], ['justify-content', 'space-between'], ['gap', '8px'], ['font-size', '13.5px'], ['font-weight', '700']]);
		await css(dating.locator('.om-desc'), [['font-size', '12px'], ['color', t.ink3], ['line-height', '17.4px']]);
		await css(dating.locator('.om-check'), [['width', '16px'], ['height', '16px'], ['border-top-color', t.actEdge], ['background-color', t.signal], ['color', t.onSignal]]);
		await expect(dating.locator('.om-check svg')).toBeVisible(); await expect(companion.locator('.om-check svg')).toBeHidden();
		await expectActionsButtons(dialog, t, true);
		await capture(page, `v32-22b-mode-${name}`);
	});
	test(`V32-22b Character matches V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await goTo(page, dialog, 'Character');
		const step = dialog.locator('.character-step'); await css(step, [['padding', '0px'], ['gap', '14px']]);
		await css(step.getByRole('heading', { name: 'Name your companion', exact: true }), [['font-size', '21px'], ['font-weight', '700'], ['line-height', '25.2px'], ['letter-spacing', '-0.21px'], ['color', t.ink]]);
		await expect(step.locator('.ob-lead')).toHaveText('Give your AI companion a name and a personality.');
		const label = step.locator('label[for="name"]'); await expect(label).toHaveText('Name');
		await css(label, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		const nameInput = dialog.getByRole('textbox', { name: 'Name', exact: true }); await expect(nameInput).toHaveValue('Modora');
		await css(nameInput, [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['padding', '0px 11px'], ['font-size', '13px'], ['color', t.ink]]);
		const details = step.locator('details.adv-details'); await css(details, [['border-top-color', t.hairline], ['background-color', t.l1], ['padding', '0px 12px']]);
		const summary = details.locator('summary'); await expect(summary).toHaveText('Personalize their personality');
		await css(summary, [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink2], ['padding', '10px 0px']]);
		await expect(step.locator('textarea')).not.toBeVisible();
		await expect(step.locator('.field-hint')).toHaveText('This shapes how your companion talks and behaves.');
		await expectActionsButtons(dialog, t, true); await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
		await capture(page, `v32-22b-character-${name}`);
		await summary.click();
		const personality = dialog.getByRole('textbox', { name: 'Core personality', exact: true }); await expect(personality).toBeVisible();
		await css(personality, [['min-height', '110px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['padding', '10px 11px'], ['font-size', '13px'], ['line-height', '19.5px'], ['color', t.ink]]);
	});
}
test('V32-22b navigation, mode selection, Character inputs, names, focus and dots', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const dialog = await openOnboarding(page);
	const kicker = dialog.locator('.ob-kicker'); const dots = dialog.locator(':scope > .ob-head .ob-dots');
	const heading = (name: string) => dialog.getByRole('heading', { name, exact: true });
	const button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: typeof name === 'string' });
	await button('Get started').click(); await button('Next').click();
	await expect(kicker).toHaveText('Setup wizard · Character'); await expect(dots).toHaveAttribute('aria-label', 'Setup step 3 of 7');
	await expect(dots.locator('i.done')).toHaveCount(2); await expect(dots.locator('i.on')).toHaveCount(1);
	await expect(heading('Name your companion')).toBeFocused();
	const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
	await name.fill(''); await expect(button('Next')).toBeDisabled(); await name.fill('Mika'); await expect(button('Next')).toBeEnabled();
	await name.press('Tab');
	const summary = dialog.getByText('Personalize their personality', { exact: true }); await expect(summary).toBeFocused();
	await summary.click(); await dialog.getByRole('textbox', { name: 'Core personality', exact: true }).fill('A kind, curious companion.');
	await button('Next').click(); await expect(kicker).toHaveText('Setup wizard · Mode');
	await expect(dots).toHaveAttribute('aria-label', 'Setup step 4 of 7'); await expect(heading('Choose your mode')).toBeFocused();
	const dating = dialog.getByRole('button', { name: /^Dating sim A relationship that grows over time/ });
	const companion = dialog.getByRole('button', { name: /^Companion A friendly assistant/ });
	await expect(dating).toHaveAttribute('aria-pressed', 'true'); await expect(companion).toHaveAttribute('aria-pressed', 'false');
	await companion.click(); await expect(companion).toHaveAttribute('aria-pressed', 'true'); await expect(companion).toHaveClass(/active/);
	await expect(dating).toHaveAttribute('aria-pressed', 'false'); await expect(dating).not.toHaveClass(/active/);
	await button('Back').click(); await expect(name).toHaveValue('Mika');
	await expect(dialog.locator('#personality')).toHaveValue('A kind, curious companion.');
	await button('Next').click(); await expect(companion).toHaveAttribute('aria-pressed', 'true');
	await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } }); await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
	await button('Close setup').click(); await expect(dialog).toHaveCount(0);
});
