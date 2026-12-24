import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// Settings → Voice Input (STT) captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9T_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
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

const storedSettings = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('modora-settings') ?? '{}'));

for (const theme of ['light', 'dark'] as const) {
	test(`T9t Voice Input composes Cloud providers and Local server in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page);
		await page.goto('/app/settings/stt');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'Voice Input', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p').first()).toHaveText('Speech-to-text: how Tsuki hears you.');
		const frame = page.locator('.stt-page');
		await expect(frame).toHaveCSS('max-width', '1040px');
		const grid = frame.locator('.stt-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(2);
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		for (const [i, title] of ['Cloud providers', 'Local server'].entries()) {
			const section = sections.nth(i);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(card).toHaveCount(1);
			await expect.soft(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect.soft(card).toHaveCSS('background-color', paper);
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			const headerBox = (await section.locator(':scope > header').boundingBox())!;
			const cardBox = (await card.boundingBox())!;
			expect.soft(headerBox.y).toBeLessThan(cardBox.y);
		}
		const [cloud, local] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect.soft(local.left - cloud.right).toBe(28);
		expect.soft(local.top).toBe(cloud.top);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `stt-${theme}`);

		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const [cloudNarrow, localNarrow] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(localNarrow.top).toBeGreaterThan(cloudNarrow.top);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `stt-narrow-${theme}`);
	});
}

test('T9t Voice Input fields use V3 labels, dividers and square controls', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/stt');
	await waitForHydration(page);
	const cloudSection = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Cloud providers', exact: true }) });
	const cloudCard = cloudSection.locator(':scope > .settings-group');
	const cloudLabels = cloudCard.locator('.settings-label');
	await expect(cloudLabels).toHaveText(['Groq API key', 'OpenAI API key (Whisper)']);
	for (const label of await cloudLabels.all()) {
		await expect(label).toHaveCSS('text-transform', 'uppercase');
		await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(label).toHaveCSS('font-size', '10px');
		await expect(label).toHaveCSS('color', 'rgb(127, 123, 114)');
	}
	const cloudDivider = cloudCard.locator('.card-divider');
	await expect(cloudDivider).toHaveCount(1);
	await expect(cloudDivider).toHaveCSS('border-top-width', '1px');
	await expect(cloudDivider).toHaveCSS('border-top-color', 'rgba(22, 22, 21, 0.16)');
	const groq = page.locator('#stt-groq-key');
	await expect(groq).toHaveAttribute('type', 'password');
	await expect(groq).toHaveAttribute('placeholder', 'Groq API Key');
	await expect(groq).toHaveAttribute('aria-label', 'Groq API Key');
	await expect(groq).toHaveCSS('border-radius', '0px');
	await expect(groq).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(groq).toHaveCSS('border-top-width', '1px');
	const openai = page.locator('#stt-openai-key');
	await expect(openai).toHaveAttribute('placeholder', 'OpenAI API Key');
	await expect(openai).toHaveCSS('border-radius', '0px');

	const localSection = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Local server', exact: true }) });
	const localCard = localSection.locator(':scope > .settings-group');
	const localLabels = localCard.locator('.settings-label');
	await expect(localLabels).toHaveText(['Server URL', 'Model', 'Transcription timeout (seconds)']);
	for (const label of await localLabels.all()) {
		await expect(label).toHaveCSS('text-transform', 'uppercase');
		await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(label).toHaveCSS('font-size', '10px');
	}
	await expect(localCard.locator('.card-divider')).toHaveCount(0);
	const url = page.locator('#stt-local-url');
	await expect(url).toHaveAttribute('placeholder', 'http://localhost:8000/v1/');
	await expect(url).toHaveAttribute('aria-label', 'http://localhost:8000/v1/');
	await expect(url).toHaveCSS('border-radius', '0px');
	const model = page.locator('#stt-local-model');
	await expect(model).toHaveAttribute('placeholder', 'Model (e.g. Systran/faster-whisper-large-v3)');
	await expect(model).toHaveCSS('border-radius', '0px');
	const timeout = page.locator('#stt-local-timeout');
	await expect(timeout).toHaveAttribute('type', 'number');
	await expect(timeout).toHaveAttribute('min', '5');
	await expect(timeout).toHaveAttribute('max', '600');
	await expect(timeout).toHaveAttribute('step', '5');
	await expect(timeout).toHaveCSS('border-radius', '0px');
	const hint = localCard.locator('.hint');
	await expect(hint).toHaveText('How long to wait for the server to transcribe. Raise this for slow or CPU-only machines.');
	await expect(hint).toHaveCSS('font-size', '12px');
	await expect(hint).toHaveCSS('color', 'rgb(127, 123, 114)');

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(cloudLabels.first()).toHaveCSS('color', 'rgb(124, 121, 111)');
	await expect.soft(cloudDivider).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.09)');
	await expect.soft(groq).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await expect.soft(timeout).toHaveCSS('background-color', 'rgb(53, 53, 48)');
});

test('T9t Voice Input preserves cloud keys, local URL/model/timeout and reload', async ({ page }) => {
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
	await groq.fill('gsk_test_groq_key');
	await openai.fill('sk-test-openai-key');
	await url.fill('http://localhost:9000/v1/');
	await model.fill('Systran/faster-whisper-large-v3');
	// Timeout clamps on change, not per keystroke.
	await timeout.fill('2');
	await expect(timeout).toHaveValue('2');
	await timeout.press('Tab');
	await expect(timeout).toHaveValue('5');
	await timeout.fill('45');
	await timeout.press('Tab');
	await expect(timeout).toHaveValue('45');
	const saved = await storedSettings(page);
	expect(saved.providerConfigs).toMatchObject({
		'groq-stt': { apiKey: 'gsk_test_groq_key' },
		'openai-stt': { apiKey: 'sk-test-openai-key' },
		'local-stt': {
			baseUrl: 'http://localhost:9000/v1/',
			modelId: 'Systran/faster-whisper-large-v3',
			timeoutMs: 45000
		}
	});
	expect(saved.addedProviders).toMatchObject({
		'groq-stt': true,
		'openai-stt': true,
		'local-stt': true
	});

	await page.reload();
	await waitForHydration(page);
	await expect(page.getByRole('heading', { name: 'Voice Input', exact: true })).toBeVisible();
	await expect(groq).toHaveValue('gsk_test_groq_key');
	await expect(openai).toHaveValue('sk-test-openai-key');
	await expect(url).toHaveValue('http://localhost:9000/v1/');
	await expect(model).toHaveValue('Systran/faster-whisper-large-v3');
	await expect(timeout).toHaveValue('45');
});

test('T9t Voice Input preserves provider bookkeeping on clear, trim and change-only timeout', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	await page.goto('/app/settings/stt');
	await waitForHydration(page);
	const stored = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('modora-settings') ?? '{}'));
	const timeout = page.locator('#stt-local-timeout');
	await timeout.fill('2');
	expect((await stored(page)).providerConfigs?.['local-stt']?.timeoutMs ?? null).toBe(null);
	await timeout.press('Tab');
	expect((await stored(page)).providerConfigs['local-stt'].timeoutMs).toBe(5000);
	const groq = page.locator('#stt-groq-key');
	await groq.fill('gsk_probe');
	expect((await stored(page)).addedProviders?.['groq-stt']).toBe(true);
	await groq.fill('');
	const cleared = await stored(page);
	expect(cleared.addedProviders?.['groq-stt']).toBeUndefined();
	expect(cleared.providerConfigs?.['groq-stt']?.apiKey ?? '').toBe('');
	const url = page.locator('#stt-local-url');
	await url.fill('  http://localhost:9000/v1/  ');
	const trimmed = await stored(page);
	expect(trimmed.providerConfigs['local-stt'].baseUrl).toBe('http://localhost:9000/v1/');
	expect(trimmed.addedProviders['local-stt']).toBe(true);
	await url.fill('   ');
	expect((await stored(page)).addedProviders?.['local-stt']).toBeUndefined();
});
