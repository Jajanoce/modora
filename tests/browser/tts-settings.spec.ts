import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// Settings → TTS captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9S_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

const speechSettings = (page: Page) => page.evaluate(async () => {
	const path = '/src/lib/stores/modules.svelte.ts';
	return (await import(/* @vite-ignore */ path)).modulesStore.getModuleSettings('speech');
});

async function setOmniVoice(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'omnivoice', activeVoiceId: 'alloy', activeLanguage: 'en',
			speed: 1, numStep: 32, positionTemperature: 1, classTemperature: 0.2,
			enableAltLanguage: true, altLanguage: 'ja', altVoiceId: 'nova', altSpeed: 1.2, altNumStep: 24
		});
		await modulesStore.setModuleEnabled('speech', true);
	});
}

async function prepareOmniVoice(page: Page) {
	await page.route('http://localhost:8881/**', (route) =>
		route.fulfill({ json: { status: 'ok', clones: [{ id: 'clone:sample', name: 'Sample voice' }] } })
	);
	await openApp(page);
	await waitForHydration(page);
	await setOmniVoice(page);
}

const outsideContent = (page: Page) => page.evaluate(() => {
	const content = document.querySelector('.content')!.getBoundingClientRect();
	return Array.from(document.querySelectorAll('.content input, .content select, .content textarea, .content button'))
		.filter((el) => {
			const box = el.getBoundingClientRect();
			return box.width > 0 && box.height > 0 && !el.classList.contains('sr-only') && (box.x < content.x - 1 || box.right > content.right + 1);
		})
		.map((el) => el.outerHTML.slice(0, 160));
});

function wav() {
	const rate = 8000;
	const data = Buffer.alloc(800);
	const header = Buffer.alloc(44);
	header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
	header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
	header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]);
}

for (const theme of ['light', 'dark'] as const) {
	test(`T9s TTS composes Speech (TTS) and Primary voice in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await prepareOmniVoice(page);
		await page.goto('/app/settings/tts');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'Text-to-Speech', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p').first()).toHaveText('Configure the voice provider and speech settings.');
		const grid = page.locator('.tts-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(3);
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		for (const [i, title] of ['Speech (TTS)', 'Primary voice', 'Alternative voice'].entries()) {
			const section = sections.nth(i);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(card).toHaveCount(1);
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			expect.soft((await section.locator(':scope > header').boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
			await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(card).toHaveCSS('background-color', paper);
		}
		const [speech, primary, alt] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect.soft(primary.left - speech.right).toBe(28);
		expect.soft(primary.top).toBe(speech.top);
		expect.soft(alt.left).toBe(speech.left);
		expect.soft(alt.width).toBeCloseTo(speech.width, 0);
		expect.soft(alt.top).toBeGreaterThan(speech.bottom);
		await capture(page, `tts-omnivoice-${theme}`);

		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const narrow = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(narrow[1].top).toBeGreaterThan(narrow[0].top);
		expect(narrow[2].top).toBeGreaterThan(narrow[1].top);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `tts-omnivoice-narrow-${theme}`);
	});

	test(`T9s TTS standard provider keeps its Speech fields in the full V3 section (${theme})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page);
		await waitForHydration(page);
		await page.evaluate(async () => {
			const path = '/src/lib/stores/modules.svelte.ts';
			const { modulesStore } = await import(/* @vite-ignore */ path);
			await modulesStore.setModuleSettings('speech', {
				...modulesStore.getModuleSettings('speech'),
				activeProvider: 'local-tts', activeVoiceId: 'af_bella', activeModel: 'kokoro'
			});
			await modulesStore.setModuleEnabled('speech', true);
		});
		await page.goto('/app/settings/tts');
		await waitForHydration(page);
		const grid = page.locator('.tts-sections.settings-columns');
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(1);
		await expect(sections.first()).toHaveAttribute('data-span', 'full');
		await expect(page.locator('#tts-local-voice')).toHaveValue('af_bella');
		await expect(page.locator('#tts-local-model')).toHaveValue('kokoro');
		await expect(page.locator('#tts-base-url')).toBeVisible();
		const gridBox = (await grid.boundingBox())!;
		const sectionBox = (await sections.first().boundingBox())!;
		expect.soft(Math.abs(sectionBox.width - gridBox.width)).toBeLessThan(32);
		await capture(page, `tts-speech-${theme}`);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.locator('#tts-base-url')).toBeVisible();
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `tts-speech-narrow-${theme}`);
	});
}

test('T9s TTS fields use V3 labels, dividers and square controls', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	const speechCard = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Speech (TTS)', exact: true }) }).locator(':scope > .settings-group');
	const labels = speechCard.locator('.settings-label');
	await expect(labels).toHaveCount(1);
	await expect(labels).toHaveText('Provider');
	for (const label of await labels.all()) {
		await expect(label).toHaveCSS('text-transform', 'uppercase');
		await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(label).toHaveCSS('font-size', '10px');
		await expect(label).toHaveCSS('color', 'rgb(127, 123, 114)');
	}
	await expect(speechCard.locator('.card-divider')).toHaveCount(1);
	await expect(page.locator('#omnivoice-base-url')).toHaveCSS('border-radius', '0px');
	await expect(speechCard.locator('.dropdown-trigger').first()).toHaveCSS('border-radius', '0px');
	const primary = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Primary voice', exact: true }) });
	const primaryCard = primary.locator(':scope > .settings-group');
	await expect(primary.locator('header')).toContainText(/SYNTHETIC|CLONED/);
	const proxyLabel = speechCard.locator('label[for="omnivoice-base-url"]');
	await expect(proxyLabel).toHaveText('OmniVoice Proxy');
	await expect(proxyLabel).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(proxyLabel).toHaveCSS('text-transform', 'uppercase');
	await expect(speechCard.locator('.omnivoice-proxy-status')).toBeVisible();
	await expect(primaryCard.locator('label[for="omnivoice-base-url"]')).toHaveCount(0);
	await expect(primaryCard.locator('.omnivoice-proxy-status')).toHaveCount(0);
	await expect(primaryCard.locator('.ov-mode-radios')).toHaveCSS('border-top-width', '1px');
	await expect(primaryCard.locator('.ov-mode-radio.on')).toHaveCSS('border-radius', '0px');
	const sliderLabel = page.locator('label[for="omnivoice-speed"]');
	await expect(sliderLabel).toHaveText('Speed');
	await expect(sliderLabel).toHaveCSS('font-family', /Rubik/);
	await expect(sliderLabel).toHaveCSS('font-weight', '600');
	await expect(primaryCard.locator('.slider-val').first()).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(primaryCard.locator('.card-divider')).toHaveCount(1);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(labels.first()).toHaveCSS('color', 'rgb(124, 121, 111)');
	await expect(primaryCard.locator('.slider-val').first()).toHaveCSS('background-color', 'rgb(53, 53, 48)');
});

test('T9s TTS preserves preview and clone flows', async ({ page }) => {
	let previewBody: Record<string, unknown> | null = null;
	let clonePosts = 0;
	const audio = wav();
	await page.route('http://localhost:8881/**', (route) => {
		const request = route.request();
		const url = request.url();
		const headers = { 'access-control-allow-origin': '*' };
		if (url.endsWith('/audio/speech') && request.method() === 'POST') {
			previewBody = JSON.parse(request.postData() ?? '{}');
			return route.fulfill({ headers, contentType: 'audio/wav', body: audio });
		}
		if (url.endsWith('/voices/clone') && request.method() === 'POST') {
			clonePosts += 1;
			return route.fulfill({ headers, json: { status: 'ok' } });
		}
		return route.fulfill({ headers, json: { status: 'ok', clones: [{ id: 'clone:sample', name: 'Sample voice' }] } });
	});
	await openApp(page);
	await waitForHydration(page);
	await setOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	const primary = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Primary voice', exact: true }) });
	await primary.getByRole('button', { name: 'Test', exact: true }).click();
	await expect.poll(() => previewBody).not.toBeNull();
	expect(previewBody).toMatchObject({
		model: 'omnivoice', language: 'en', voice: 'alloy',
		speed: 1, num_step: 32, position_temperature: 1, class_temperature: 0.2
	});
	await page.getByRole('radio', { name: 'Cloned', exact: true }).first().check();
	await page.getByRole('button', { name: 'Clone New', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	await page.locator('#clone-name').fill('test_clone');
	await page.locator('#clone-text').fill('Hello from the clone.');
	await page.locator('#clone-audio').setInputFiles({ name: 'ref.wav', mimeType: 'audio/wav', buffer: audio });
	await dialog.getByRole('button', { name: 'Clone Voice', exact: true }).click();
	await expect.poll(() => clonePosts).toBe(1);
	await expect(dialog).toHaveCount(0);
	expect(await speechSettings(page)).toMatchObject({ activeVoiceId: 'clone:test_clone' });
});
