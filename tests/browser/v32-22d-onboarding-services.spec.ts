import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp } from './helpers';

const captureDir = 'test-results/v32-22d/captures';
const themes = {
	day: {
		scheme: 'light', dark: false, l3: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)',
		ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)',
		onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', ok: 'rgb(10, 143, 91)',
		okBg: 'rgb(227, 243, 235)', okText: 'rgb(6, 104, 74)',
		seg: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px',
		btn: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark', dark: true, l3: 'rgb(53, 53, 48)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)',
		ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', signal: 'rgb(255, 90, 31)',
		onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', ok: 'rgb(52, 211, 153)',
		okBg: 'rgba(52, 211, 153, 0.12)', okText: 'rgb(52, 211, 153)',
		seg: 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px',
		btn: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	}
} as const;
type Theme = (typeof themes)['day'] | (typeof themes)['night'];
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
async function openOnboarding(page: Page) {
	await page.setViewportSize({ width: 1280, height: 900 });
	await openApp(page, {}, false);
	const dialog = page.getByRole('dialog', { name: 'Set up your companion', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}
async function goToStage(page: Page, dialog: Locator, stage: 'chat' | 'voice') {
	await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
	for (let i = 0; i < 3; i++) await dialog.getByRole('button', { name: 'Next', exact: true }).click();
	if (stage === 'voice') await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
}
async function expectChrome(dialog: Locator, t: Theme) {
	const step = dialog.locator('.services-step');
	await css(step, [['padding', '0px'], ['gap', '14px'], ['align-items', 'stretch']]);
	await css(step.locator('.ob-title'), [['font-size', '21px'], ['font-weight', '700'], ['line-height', '25.2px'], ['letter-spacing', '-0.21px'], ['color', t.ink]]);
	await css(step.locator('.ob-lead'), [['margin', '0px'], ['font-size', '13px'], ['line-height', '20.15px'], ['color', t.ink2]]);
	const card = step.locator('.ob-service');
	await css(card, [['padding', '12px 14px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['box-shadow', t.seg], ['display', 'flex'], ['flex-direction', 'column']]);
	const head = card.locator('.os-head');
	await css(head, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
	await css(head.locator('.os-title'), [['font-size', '13px'], ['font-weight', '600'], ['color', t.ink], ['display', 'flex'], ['align-items', 'center'], ['gap', '8px']]);
	await expect(head.locator('.os-title svg')).toHaveCount(1);
	const actions = step.locator('.ob-actions');
	await css(actions, [['display', 'flex'], ['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
	await css(actions.locator('.right'), [['display', 'flex'], ['gap', '10px'], ['padding-right', '3px'], ['padding-bottom', '3px']]);
	const back = dialog.getByRole('button', { name: 'Back', exact: true });
	const next = dialog.getByRole('button', { name: 'Next', exact: true });
	await css(back, [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.edge], ['color', t.ink], ['box-shadow', t.btn]]);
	await css(next, [['height', '36px'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['color', t.onSignal], ['box-shadow', t.btn]]);
	const later = dialog.getByRole('button', { name: 'Set up later', exact: true });
	await css(later, [['height', '34px'], ['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-color', 'rgba(0, 0, 0, 0)'], ['color', t.ink2], ['font-size', '12.5px']]);
	expect((await later.boundingBox())!.width).toBeCloseTo((await card.boundingBox())!.width, 0);
	const privacy = step.locator('.ob-privacy');
	await expect(privacy).toHaveText('Provider keys save on this device. Requests go to the provider you choose.');
	await css(privacy, [['margin', '0px'], ['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3], ['text-align', 'center']]);
	return { step, card, head };
}
async function expectLocalNote(card: Locator, t: Theme, text: string) {
	const note = card.locator('.ob-service-note');
	await expect(note).toHaveText(text);
	await css(note, [['display', 'flex'], ['align-items', 'center'], ['gap', '8px'], ['padding', '9px 11px'], ['background-color', t.okBg], ['border-top-color', t.ok], ['color', t.okText], ['font-size', '12px'], ['line-height', '17.4px']]);
	await expect(note.locator('svg')).toHaveCount(1);
}
for (const [name, t] of Object.entries(themes)) {
	test(`V32-22d chat stage matches V3.2 (${name})`, async ({ page }) => {
		await page.route('**/api/tags', (route) => route.fulfill({ json: { models: [{ name: 'llama3' }] } }));
		await page.route('**/api/show', (route) => route.fulfill({ json: {} }));
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		await goToStage(page, dialog, 'chat');
		await expect(dialog.getByRole('heading', { name: 'Connect a chat model', exact: true })).toBeFocused();
		await expect(dialog.locator('.ob-lead')).toHaveText('Choose the service that powers your conversations. You can connect it later in Settings.');
		const card = dialog.locator('.ob-service');
		await expect(card.locator('.field-label').first()).toHaveText('Provider');
		await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
		await css(card.locator('.dropdown-trigger'), [['height', '36px'], ['min-height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['color', t.ink], ['font-size', '13px']]);
		await card.locator('.dropdown-trigger').click();
		await page.getByRole('menuitem', { name: /^Ollama/ }).click();
		await expectLocalNote(card, t, 'Local provider, no API key needed');
		await expect(card.locator('.field-label')).toContainText(['Provider', 'Base URL', 'Model']);
		const baseUrl = card.getByLabel('Base URL');
		await css(baseUrl, [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['padding', '0px 11px'], ['color', t.ink], ['font-family', /JetBrains Mono/], ['font-size', '12px']]);
		await expect(baseUrl).toHaveValue('');
		await expect(baseUrl).toHaveAttribute('placeholder', 'http://localhost:11434');
		const help = card.locator('.provider-help');
		await expect(help).toHaveText('Having trouble? See the README for local LLM setup.');
		await expect(help.locator('a')).toHaveText('README');
		await css(help, [['margin', '0px'], ['font-size', '12px'], ['color', t.ink3]]);
		await css(card.locator('.model-dropdown-trigger'), [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['color', t.ink]]);
		await expect(card.locator('.model-dropdown-trigger')).toContainText('llama3');
		await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
		const { head } = await expectChrome(dialog, t);
		await expect(head.locator('.os-title')).toHaveText('Chat provider');
		await expect(card.locator('.field-hint')).toHaveCount(0);
		await capture(page, `v32-22d-chat-${name}`);
	});
	test(`V32-22d voice stage matches V3.2 (${name})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openOnboarding(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		await goToStage(page, dialog, 'voice');
		await expect(dialog.getByRole('heading', { name: 'Want to hear them?', exact: true })).toBeFocused();
		await expect(dialog.locator('.ob-lead')).toHaveText('Add spoken replies, or keep things quiet for now.');
		const { card, head } = await expectChrome(dialog, t);
		await expect(head.locator('.os-title')).toHaveText('Spoken replies');
		const toggle = dialog.getByRole('switch', { name: 'Spoken replies', exact: true });
		await expect(toggle).not.toBeChecked();
		await css(toggle, [['width', '44px'], ['height', '24px'], ['padding', '3px'], ['background-color', t.l3], ['border-top-color', t.inEdge]]);
		const hint = card.locator('.field-hint');
		await expect(hint).toHaveText('Enable to add voice to your companion');
		await css(hint, [['margin', '0px'], ['font-size', '12px'], ['color', t.ink3]]);
		await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
		await toggle.check();
		await expect(toggle).toBeChecked();
		await css(toggle, [['background-color', t.signal], ['border-top-color', t.actEdge], ['box-shadow', t.btn]]);
		await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
		await css(card.locator('.dropdown-trigger'), [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['color', t.ink]]);
		await card.locator('.dropdown-trigger').click();
		await page.getByRole('menuitem', { name: /^Local TTS/ }).click();
		await expectLocalNote(card, t, 'Local provider - no API key needed');
		await expect(card.locator('.field-label')).toContainText(['Provider', 'Model/voice name', 'Base URL']);
		await css(card.getByLabel('Model/voice name'), [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['font-family', /JetBrains Mono/], ['font-size', '12px']]);
		await css(card.getByLabel('Base URL'), [['height', '36px'], ['background-color', t.l3], ['border-top-color', t.inEdge]]);
		await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
		await capture(page, `v32-22d-voice-${name}`);
	});
}
test('V32-22d Services validation, toggle, Back, Set up later, focus and D2', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const dialog = await openOnboarding(page);
	await goToStage(page, dialog, 'chat');
	await expect(dialog.getByRole('heading', { name: 'Connect a chat model', exact: true })).toBeFocused();
	await expect(dialog.locator('.ob-kicker')).toHaveText('Setup wizard · Chat');
	await expect(dialog.getByRole('status', { name: 'Setup step 5 of 7', exact: true })).toBeVisible();
	const next = dialog.getByRole('button', { name: 'Next', exact: true });
	await expect(next).toBeDisabled();
	await expect(dialog.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Set up later', exact: true })).toBeVisible();
	await expect(dialog.getByText('Provider keys save on this device. Requests go to the provider you choose.', { exact: true })).toBeVisible();
	const advanced = dialog.getByText('Advanced options', { exact: true });
	await advanced.click();
	const scaling = dialog.getByRole('switch', { name: 'Context window scaling' });
	await expect(scaling).toBeVisible();
	await scaling.check();
	await expect(dialog.getByRole('slider', { name: 'Context window size' })).toBeVisible();
	await scaling.uncheck();
	await advanced.click();
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Want to hear them?', exact: true })).toBeFocused();
	await expect(dialog.locator('.ob-kicker')).toHaveText('Setup wizard · Voice');
	await expect(dialog.getByRole('status', { name: 'Setup step 6 of 7', exact: true })).toBeVisible();
	const toggle = dialog.getByRole('switch', { name: 'Spoken replies', exact: true });
	await expect(toggle).not.toBeChecked();
	await expect(dialog.locator('.ob-service .field-hint')).toHaveText('Enable to add voice to your companion');
	await expect(next).toBeEnabled();
	await toggle.check();
	await expect(dialog.locator('.ob-service .field-label').first()).toHaveText('Provider');
	await expect(next).toBeDisabled();
	await dialog.locator('.dropdown-trigger').click();
	await page.getByRole('menuitem', { name: /^Local TTS/ }).click();
	await expect(dialog.locator('.ob-service-note')).toHaveText('Local provider - no API key needed');
	await expect(next).toBeEnabled();
	await page.locator('.modal-scrim').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Connect a chat model', exact: true })).toBeFocused();
	await expect(dialog.locator('.ob-kicker')).toHaveText('Setup wizard · Chat');
	await expect(next).toBeDisabled();
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Want to hear them?', exact: true })).toBeFocused();
	await expect(toggle).toBeChecked();
	await expect(dialog.locator('.ob-service-note')).toBeVisible();
	await expect(next).toBeEnabled();
	await dialog.getByRole('button', { name: 'Set up later', exact: true }).click();
	await expect(dialog.getByRole('heading', { name: 'Meet Modora', exact: true })).toBeFocused();
	await expect(dialog.locator('.ob-kicker')).toHaveText('Setup wizard · Complete');
});
