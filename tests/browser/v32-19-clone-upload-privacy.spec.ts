import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_19_CAPTURES;
const themes = {
	day: {
		scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', btnEdge: 'rgb(22, 22, 21)',
		inEdge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink3: 'rgb(127, 123, 114)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(192, 58, 7)', signalHi: 'rgb(255, 110, 56)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)',
		error: 'rgb(193, 0, 7)', focus: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)',
		cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', btnEdge: 'rgb(60, 59, 54)',
		inEdge: 'rgba(236, 234, 228, 0.16)', ink: 'rgb(236, 234, 228)', ink3: 'rgb(124, 121, 111)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(255, 122, 71)', signalHi: 'rgb(255, 110, 56)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)',
		error: 'rgb(255, 119, 122)', focus: 'rgb(255, 110, 56)', hairline: 'rgba(236, 234, 228, 0.09)',
		cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	}
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};

async function openClone(page: Page) {
	await page.route('http://localhost:8881/**', (route) =>
		route.fulfill({
			headers: { 'access-control-allow-origin': '*' },
			json: { status: 'ok', clones: [{ id: 'clone:sample', name: 'Sample voice' }] }
		})
	);
	await openApp(page);
	await waitForHydration(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'omnivoice', activeVoiceId: 'clone:sample', activeLanguage: 'en'
		});
		await modulesStore.setModuleEnabled('speech', true);
	});
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Clone New', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Clone New Voice', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-19a CloneVoiceModal matches V3.2 #modal-clone (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const dialog = await openClone(page);
		await expect(dialog).toHaveClass(/\bmodal\b/); await expect(dialog).toHaveClass(/\bmd\b/);
		await expect(dialog).toHaveClass(/\bclone-modal\b/); await expect(dialog).not.toHaveClass(/\bui-dialog\b/);
		await expect(page.locator('.modal-layer .modal-scrim')).toHaveCount(1);
		await css(dialog, [['width', '560px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.cardShadow]]);
		await css(dialog.locator('.modal-head'), [['padding', '16px 18px 14px'], ['border-bottom-color', t.hairline]]);
		await expect(dialog.locator('.modal-kicker')).toHaveText('OmniVoice');
		await css(dialog.locator('.modal-kicker'), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['color', t.signalText]]);
		await css(dialog.locator('.modal-kicker .sq'), [['background-color', t.signal]]);
		await expect(dialog.locator('.modal-title')).toHaveText('Clone New Voice');
		await css(dialog.locator('.modal-title'), [['font-size', '19px'], ['font-weight', '700'], ['color', t.ink]]);
		const close = dialog.getByRole('button', { name: 'Close', exact: true });
		await css(close, [['width', '28px'], ['background-color', t.l2], ['border-top-color', t.btnEdge]]);
		await css(dialog.locator('.modal-body'), [['padding', '18px'], ['gap', '16px']]);
		const groups = dialog.locator('.field-group');
		await expect(groups).toHaveCount(3);
		await css(groups.first(), [['display', 'flex'], ['flex-direction', 'column'], ['gap', '7px']]);
		const labels = dialog.locator('.field-label');
		await expect(labels).toHaveText(['Reference Audio (3–10s)', 'Voice Name', 'Reference Text']);
		await css(labels.first(), [['display', 'block'], ['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink3]]);
		await css(dialog.locator('.input-row'), [['display', 'flex'], ['align-items', 'center'], ['gap', '8px']]);
		const file = dialog.locator('label.btn-secondary[for="clone-audio"]');
		await expect(file).toContainText('Choose file...');
		await css(file, [['height', '36px'], ['padding', '0px 11px'], ['font-size', '11.5px'], ['background-color', t.l3], ['border-top-color', t.btnEdge], ['color', t.ink], ['box-shadow', t.btnShadow]]);
		await expect(file.locator('svg')).toHaveCount(1); await css(file.locator('svg'), [['width', '14px'], ['height', '14px']]);
		await expect(dialog.locator('#clone-audio')).toHaveAttribute('accept', 'audio/*'); await expect(dialog.locator('#clone-audio')).toBeHidden();
		const hints = dialog.locator('.field-hint');
		await expect(hints.first()).toHaveText('No file selected');
		await css(hints.first(), [['font-size', '12px'], ['color', t.ink3], ['line-height', '17.4px'], ['margin', '0px']]);
		const nameInput = dialog.locator('#clone-name');
		await expect(nameInput).toHaveAttribute('placeholder', 'e.g. my_voice');
		await css(nameInput, [['height', '36px'], ['padding', '0px 11px'], ['font-size', '13px'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['color', t.ink]]);
		await nameInput.focus();
		await css(nameInput, [['border-top-color', t.signal], ['outline-color', t.focus]]);
		const text = dialog.locator('#clone-text');
		await expect(text).toHaveAttribute('placeholder', 'Write the sentence you have recorded in the audio file');
		await css(text, [['padding', '10px 11px'], ['font-size', '13px'], ['line-height', '19.5px'], ['min-height', '110px'], ['resize', 'vertical'], ['background-color', t.l3], ['border-top-color', t.inEdge], ['color', t.ink]]);
		await expect(hints).toHaveCount(1);
		await expect(dialog.locator('.modal-body > .field-hint')).toHaveCount(0);
		await expect(dialog.getByText('The voice is cloned locally by your OmniVoice proxy. Nothing leaves this machine.')).toHaveCount(0);
		await expect(dialog.locator('.error-text')).toHaveCount(0);
		await css(dialog.locator('.modal-foot'), [['border-top-color', t.hairline]]);
		const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
		const submit = dialog.getByRole('button', { name: 'Clone Voice', exact: true });
		await css(cancel, [['height', '36px'], ['padding', '0px 14px'], ['font-size', '12.5px'], ['font-weight', '600'], ['background-color', t.l3], ['border-top-color', t.btnEdge], ['color', t.ink], ['box-shadow', t.btnShadow]]);
		await css(submit, [['height', '36px'], ['padding', '0px 14px'], ['font-size', '12.5px'], ['font-weight', '700'], ['background-color', t.signal], ['border-top-color', t.actEdge], ['color', t.onSignal], ['box-shadow', t.btnShadow]]);
		await submit.hover(); await css(submit, [['background-color', t.signalHi]]);
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-19a-clone-${name}`);
		await submit.click();
		const error = dialog.getByRole('alert');
		await expect(error).toHaveText('Please provide a voice name, reference audio, and reference text.');
		await expect(error).toHaveAttribute('role', 'alert');
		await css(error, [['font-size', '12px'], ['color', t.error], ['margin', '0px']]);
		await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
	});
}

test('V32-19a PRESERVE clone close, focus, validation, error, progress and success handlers', async ({ page }) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	let posts = 0;
	let mode: 'error' | 'success' = 'error';
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const bodies: string[] = [];
	await page.route('http://localhost:8881/**', async (route) => {
		const request = route.request(); const url = new URL(request.url());
		const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (url.pathname === '/v1/voices/clone' && request.method() === 'POST') {
			posts++; bodies.push(request.postData() ?? '');
			if (mode === 'error') return route.fulfill({ status: 400, headers, json: { detail: 'Clone rejected by proxy' } });
			await gate;
			return route.fulfill({ status: 200, headers, json: { status: 'ok' } });
		}
		return route.fulfill({ headers, json: { status: 'ok', clones: [{ id: 'clone:sample', name: 'Sample voice' }] } });
	});
	await openApp(page); await waitForHydration(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'omnivoice', activeVoiceId: 'clone:sample', activeLanguage: 'en'
		});
		await modulesStore.setModuleEnabled('speech', true);
	});
	await page.goto('/app/settings/tts'); await waitForHydration(page);
	const trigger = page.getByRole('button', { name: 'Clone New', exact: true });
	const open = async () => {
		await trigger.click();
		const dialog = page.getByRole('dialog', { name: 'Clone New Voice', exact: true });
		await expect(dialog).toBeVisible();
		return dialog;
	};
	let dialog = await open();
	await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	for (let i = 0; i < 5; i++) {
		await page.keyboard.press('Tab');
		await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	}
	await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeVisible();
	dialog = await open();
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(dialog).toHaveCount(0);
	dialog = await open();
	await page.locator('.modal-scrim, .ui-dialog-backdrop').click({ position: { x: 4, y: 4 } });
	await expect(dialog).toHaveCount(0);
	dialog = await open();
	await dialog.getByRole('button', { name: 'Clone Voice', exact: true }).click();
	await expect(dialog.locator('.omnivoice-modal-error, .error-text')).toHaveText('Please provide a voice name, reference audio, and reference text.');
	expect(posts).toBe(0);
	await dialog.locator('#clone-name').fill('test_clone');
	await dialog.locator('#clone-text').fill('Hello from the clone.');
	await dialog.locator('#clone-audio').setInputFiles({ name: 'ref.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF-test-audio') });
	await dialog.getByRole('button', { name: 'Clone Voice', exact: true }).click();
	await expect(dialog.locator('.omnivoice-modal-error, .error-text')).toHaveText('Clone rejected by proxy');
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Clone Voice', exact: true })).toBeEnabled();
	expect(posts).toBe(1);
	expect(bodies[0]).toContain('test_clone'); expect(bodies[0]).toContain('Hello from the clone.'); expect(bodies[0]).toContain('ref.wav');
	mode = 'success';
	await dialog.getByRole('button', { name: 'Clone Voice', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Cloning...', exact: true })).toBeDisabled();
	release();
	await expect(dialog).toHaveCount(0);
	await expect.poll(() => posts).toBe(2);
	expect(await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		return modulesStore.getModuleSettings('speech').activeVoiceId;
	})).toBe('clone:test_clone');
});
