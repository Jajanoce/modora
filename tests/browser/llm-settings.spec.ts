import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// Settings → LLM Model captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9R_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

async function chooseProvider(page: Page, type: 'chat' | 'vision') {
	const vision = type === 'vision';
	const idp = vision ? 'vision' : 'llm';
	await page
		.getByRole('switch', { name: vision ? 'Separate vision model' : 'Chat (LLM)', exact: true })
		.check();
	await page
		.getByRole('button', { name: vision ? 'Select vision provider...' : 'Select LLM provider...' })
		.click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator(`#${idp}-base-url`).fill(`http://localhost:9/${idp}/v1`);
	await page.locator(`#${idp}-custom-model`).fill(vision ? 'llava:13b' : 'gpt-4o-mini');
}

for (const theme of ['light', 'dark'] as const) {
	test(`T9r LLM Model composes the real numbered sections in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page);
		await page.goto('/app/settings/llm');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'LLM Model', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p').first()).toHaveText('Language model used for chat and for vision.');
		const frame = page.locator('.llm-page');
		await expect(frame).toHaveCSS('max-width', '1040px');
		const grid = frame.locator('.llm-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(2);
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		for (const [i, title] of ['Chat (LLM)', 'Vision'].entries()) {
			const section = sections.nth(i);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(card).toHaveCount(1);
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			const index = await heading.evaluate((el) => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color];
			});
			expect.soft(index).toEqual(['counter(settings-card, decimal-leading-zero) / ""', dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)']);
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			const header = (await section.locator(':scope > header').boundingBox())!;
			const cardBox = (await card.boundingBox())!;
			expect.soft(header.y).toBeLessThan(cardBox.y);
			await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(card).toHaveCSS('background-color', paper);
		}
		const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		const [chat, vision] = boxes;
		expect.soft(vision.left - chat.right).toBe(28);
		expect.soft(vision.top).toBe(chat.top);
		await chooseProvider(page, 'chat');
		await chooseProvider(page, 'vision');
		await capture(page, `llm-${theme}`);

		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const narrow = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(narrow[1].top).toBeGreaterThan(narrow[0].top);
		const overflow = await page.evaluate(() => {
			const content = document.querySelector('.content')!.getBoundingClientRect();
			return Array.from(document.querySelectorAll('.content input, .content select, .content textarea, .content button'))
				.filter((el) => {
					const box = el.getBoundingClientRect();
					return box.width > 0 && box.height > 0 && !el.classList.contains('sr-only') && (box.x < content.x - 1 || box.right > content.right + 1);
				})
				.map((el) => el.outerHTML.slice(0, 160));
		});
		expect(overflow).toEqual([]);
		await capture(page, `llm-narrow-${theme}`);
	});
}

test('T9r LLM fields use V3 labels, dividers and square controls', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await chooseProvider(page, 'chat');
	const chat = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Chat (LLM)', exact: true }) });
	const card = chat.locator(':scope > .settings-group');
	const labels = card.locator('.field-label');
	await expect(labels).toHaveText(['Provider', 'API key (optional)', 'Base URL', 'Model']);
	for (const i of [0, 1, 2, 3]) {
		await expect(labels.nth(i)).toHaveCSS('text-transform', 'uppercase');
		await expect(labels.nth(i)).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(labels.nth(i)).toHaveCSS('font-size', '10px');
		await expect(labels.nth(i)).toHaveCSS('color', 'rgb(127, 123, 114)');
	}
	const divider = card.locator('.card-divider');
	await expect(divider).toHaveCount(1);
	await expect(divider).toHaveCSS('border-top-width', '1px');
	await expect(divider).toHaveCSS('border-top-color', 'rgba(22, 22, 21, 0.16)');
	const provider = card.getByRole('button', { name: 'OpenAI-Compatible', exact: true });
	await expect(provider).toHaveCSS('border-radius', '0px');
	await expect(provider).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(page.locator('#llm-base-url')).toHaveCSS('border-radius', '0px');
	await expect(page.locator('#llm-base-url')).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	const details = page.locator('details.llm-advanced-params');
	await expect(details).toHaveCount(1);
	await expect(details).toHaveCSS('border-radius', '0px');
	await expect(details).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(details.locator('summary')).toHaveCSS('font-family', /JetBrains Mono/);
	await details.locator('summary').press('Enter');
	await expect(details.getByRole('slider', { name: /Temperature/ })).toBeVisible();
	await expect(details.locator('.llm-param-label').first()).toHaveCSS('text-transform', 'uppercase');
	await expect(details.locator('.llm-param-value').first()).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(card.locator('.context-size-row')).toBeVisible();
	const vision = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Vision', exact: true }) });
	await chooseProvider(page, 'vision');
	await expect(vision.locator('details.llm-advanced-params')).toHaveCount(0);
	await expect(vision.locator(':scope > .settings-group')).toContainText('Let a different model look at photos for your chat model.');

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(labels.first()).toHaveCSS('color', 'rgb(124, 121, 111)');
	await expect(page.locator('#llm-base-url')).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await expect(details).toHaveCSS('background-color', 'rgb(53, 53, 48)');
});

test('T9r preserves both provider bindings, capability state and local model auto-fetch', async ({ page }) => {
	await page.route('http://localhost:11434/**', (route) => {
		const url = route.request().url();
		const headers = { 'access-control-allow-origin': '*' };
		if (url.endsWith('/api/tags')) return route.fulfill({ headers, json: { models: [{ name: 'llama3.1:8b' }] } });
		if (url.endsWith('/api/show')) return route.fulfill({ headers, json: { capabilities: ['completion', 'vision'] } });
		return route.fulfill({ headers, json: {} });
	});
	await page.route('**/api/providers/models', (route) =>
		route.fulfill({
			json: {
				models: [
					{ id: 'google/gemma-4-e4b', name: 'google/gemma-4-e4b', vision: true },
					{ id: 'plain-text-model', name: 'plain-text-model', vision: false }
				]
			}
		})
	);
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	const chatSection = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Chat (LLM)', exact: true }) });
	const visionSection = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Vision', exact: true }) });
	const chat = page.getByRole('switch', { name: 'Chat (LLM)', exact: true });
	const vision = page.getByRole('switch', { name: 'Separate vision model', exact: true });
	await chat.check();
	await chatSection.getByRole('button', { name: 'Select LLM provider...' }).click();
	await page.getByRole('menuitem', { name: /^Ollama/ }).click();
	await expect(chatSection.locator('.model-dropdown-trigger')).toContainText('llama3.1:8b');

	await chatSection.getByRole('button', { name: /^Ollama/ }).click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator('#llm-base-url').fill('http://localhost:9/v1');
	await chatSection.getByRole('button', { name: 'Refresh models' }).click();
	await page.locator('#llm-custom-model').fill('google/gemma-4-e4b');
	const chatSees = page.locator('#llm-sees-images');
	await expect(chatSees).toBeChecked();
	await expect(page.getByText('Reported by OpenAI-Compatible.')).toBeVisible();
	await page.locator('#llm-custom-model').fill('plain-text-model');
	await expect(chatSees).not.toBeChecked();
	await chatSees.click();
	await expect(page.getByText('Set by you.')).toBeVisible();

	await vision.check();
	await visionSection.getByRole('button', { name: 'Select vision provider...' }).click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator('#vision-base-url').fill('http://localhost:10/v1');
	await page.locator('#vision-custom-model').fill('llava:13b');
	const visionSees = page.locator('#vision-sees-images');
	await expect(visionSees).toBeChecked();

	await page.reload();
	await waitForHydration(page);
	await expect(chat).toBeChecked();
	await expect(vision).toBeChecked();
	await expect(chatSection.getByRole('button', { name: 'OpenAI-Compatible', exact: true })).toBeVisible();
	await expect(page.locator('#llm-custom-model')).toHaveValue('plain-text-model');
	await expect(chatSees).toBeChecked();
	await expect(page.getByText('Set by you.')).toBeVisible();
	await expect(visionSection.getByRole('button', { name: 'OpenAI-Compatible', exact: true })).toBeVisible();
	await expect(page.locator('#vision-custom-model')).toHaveValue('llava:13b');
	await expect(visionSees).toBeChecked();
	const saved = await page.evaluate(() => ({
		chat: JSON.parse(localStorage.getItem('modora-module-consciousness') ?? '{}').settings,
		vision: JSON.parse(localStorage.getItem('modora-module-vision') ?? '{}').settings
	}));
	expect(saved.chat).toMatchObject({ activeProvider: 'openai-compatible', activeModel: 'plain-text-model' });
	expect(saved.vision).toMatchObject({ activeProvider: 'openai-compatible', activeModel: 'llava:13b' });

	// Disabling vision leaves the chat binding untouched.
	await vision.click();
	await expect(vision).not.toBeChecked();
	await expect(chat).toBeChecked();
});
