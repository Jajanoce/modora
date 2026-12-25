import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration, snap } from './helpers';

const captureDir = process.env.MODORA_V32_3_CAPTURES;

// The saved character record, read straight from IndexedDB. Reloading before a
// write lands races the next page's read, so tests wait on this first.
function savedCharacter(page: Page) {
	return page.evaluate(
		() =>
			new Promise<Record<string, unknown> | undefined>((resolve) => {
				const open = indexedDB.open('modora-db');
				open.onsuccess = () => {
					const read = open.result.transaction('characterStates').objectStore('characterStates').getAll();
					read.onsuccess = () => {
						open.result.close();
						resolve(read.result[0]);
					};
				};
			})
	);
}

// The persisted active VRM model, read straight from localforage's store.
// A selection write lands asynchronously; reloading earlier can read the previous id.
function persistedActiveModel(page: Page) {
	return page.evaluate(
		() =>
			new Promise<string | null>((resolve) => {
				try {
					const open = indexedDB.open('modora-vrm');
					open.onerror = () => resolve(null);
					open.onsuccess = () => {
						try {
							const db = open.result;
							const read = db.transaction('models', 'readonly').objectStore('models').get('active-model-id');
							read.onsuccess = () => { db.close(); resolve(typeof read.result === 'string' ? read.result : null); };
							read.onerror = () => { db.close(); resolve(null); };
						} catch {
							resolve(null);
						}
					};
				} catch {
					resolve(null);
				}
			})
	);
}

// Settings → Character captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9P_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

// Sections reached with Tab from an already focused control, in keyboard order.
async function tabSections(page: Page, initial: string, expected: number) {
	const seen = [initial];
	for (let step = 0; step < 60 && seen.length < expected; step++) {
		await page.keyboard.press('Tab');
		const title = await page.evaluate(() => {
			const active = document.activeElement;
			const section = active?.closest('.settings-section');
			return section?.querySelector('h3')?.textContent?.trim() ?? null;
		});
		if (title && !seen.includes(title)) seen.push(title);
	}
	return seen;
}

// Effective CSS counter value for every .settings-section in DOM order, applying
// the same reset, increment and set order Chromium computes for counter().
async function sectionCounters(page: Page, selector: string) {
	return page.locator(selector).evaluateAll((sections) => {
		const parse = (value: string, fallback?: number) => {
			const match = value.match(/(?:^|\s)settings-card(?:\s+(-?\d+))?(?=\s|$)/);
			if (!match) return fallback;
			return match[1] ? Number(match[1]) : 0;
		};
		const first = sections[0];
		let current = 0;
		for (let node = first?.parentElement ?? null; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			const reset = parse(style.counterReset);
			if (reset !== undefined) {
				current = reset;
				break;
			}
		}
		return sections.map((section) => {
			const style = getComputedStyle(section);
			const reset = parse(style.counterReset);
			if (reset !== undefined) current = reset;
			current += parse(style.counterIncrement, 0)!;
			const set = parse(style.counterSet);
			if (set !== undefined) current = set;
			return [section.querySelector('h3')?.textContent?.trim() ?? '', current] as const;
		});
	});
}

test('the popover and Character settings share live stats and Profile saves edits', async ({ page }) => {
	await openApp(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		characterStore.setAppMode('dating_sim');
		Object.assign(characterStore.state, { energy: 72, trust: 48, affection: 650 });
	});
	await page.getByRole('button', { name: 'Companion stats', exact: true }).click();
	const popup = page.getByRole('dialog', { name: 'Companion stats' });
	const before = await popup.locator('.companion-state-summary').textContent();
	await popup.getByRole('link', { name: 'Character settings' }).click();
	await expect(page).toHaveURL(/persona\?view=state$/);
	await expect(page.getByRole('tab', { name: 'State & activity' })).toHaveAttribute('aria-selected', 'true');
	expect(await page.locator('.companion-state-summary').textContent()).toBe(before);
	await snap(page, 'character-state.png');
	await page.getByRole('tab', { name: 'Profile', exact: true }).click();
	await page.getByRole('textbox', { name: 'Character name', exact: true }).fill('Aki');
	await page.getByRole('textbox', { name: 'Core personality', exact: true }).fill('Patient, curious, and direct.');
	await page.getByRole('textbox', { name: 'Core personality', exact: true }).press('Tab');
	await expect.poll(async () => (await savedCharacter(page))?.systemPrompt).toBe('Patient, curious, and direct.');
	await expect.poll(async () => (await savedCharacter(page))?.name).toBe('Aki');
	await page.reload();
	await waitForHydration(page);
	await expect(page.getByRole('textbox', { name: 'Character name', exact: true })).toHaveValue('Aki');
	await expect(page.getByRole('textbox', { name: 'Core personality', exact: true })).toHaveValue('Patient, curious, and direct.');
	await snap(page, 'character-profile.png');
	const modes = page.getByRole('group', { name: 'App mode' });
	await modes.getByRole('button', { name: 'Companion', exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Change companion mode?' });
	await expect(confirm).toBeVisible();
	await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
	if (captureDir) {
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await page.screenshot({ path: `${captureDir}/v32-3-persona-mode-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${captureDir}/v32-3-persona-mode-night.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	}
	await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(modes.getByRole('button', { name: 'Dating sim', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await modes.getByRole('button', { name: 'Companion', exact: true }).click();
	await confirm.getByRole('button', { name: 'Change mode', exact: true }).click();
	await page.getByRole('tab', { name: 'State & activity' }).click();
	await expect(page.getByRole('region', { name: 'Relationship stats' })).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Character stats' })).toBeVisible();
});

test('a custom system prompt saves, reaches the model, and resets after confirming', async ({ page }) => {
	await openApp(page);
	const prompts: string[] = [];
	await page.route('**/api/chat', async (route) => {
		prompts.push(route.request().postDataJSON().systemPrompt);
		const reply = 'Hi!\n```json\n{"mood_change":{"emotion":"happy","intensity_delta":0}}\n```';
		await route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(reply)}\n` });
	});
	await page.evaluate(async () => {
		const load = (path: string) => import(/* @vite-ignore */ path);
		const { characterStore } = await load('/src/lib/stores/character.svelte.ts');
		const { settingsStore } = await load('/src/lib/stores/settings.svelte.ts');
		const { modulesStore } = await load('/src/lib/stores/modules.svelte.ts');
		const { eventsApi } = await load('/src/lib/engine/events.ts');
		const { allEvents } = await load('/src/lib/data/events/index.ts');
		characterStore.setAppMode('dating_sim');
		characterStore.updatePersona({ name: 'Aki' });
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
		await eventsApi.recordCompletedEvent(allEvents.find((e: { id: string }) => e.id === 'first_conversation'));
	});
	await expect.poll(async () => (await savedCharacter(page))?.name).toBe('Aki');
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	await expect(page.getByRole('textbox', { name: 'Character name', exact: true })).toHaveValue('Aki');
	const field = page.getByRole('textbox', { name: 'System prompt', exact: true });
	await expect(field).toHaveAttribute('placeholder', /^You are roleplaying as \{\{char\}\}/);
	await page.getByRole('button', { name: 'Start from default', exact: true }).click();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue(/^You are roleplaying as \{\{char\}\}/);
	await field.fill('You are {{char}}, a sardonic bard.');
	await field.press('Tab');
	await expect.poll(async () => (await savedCharacter(page))?.customSystemPrompt).toBe('You are {{char}}, a sardonic bard.');
	await page.reload();
	await waitForHydration(page);
	await expect(field).toHaveValue('You are {{char}}, a sardonic bard.');

	await page.goto('/app');
	await waitForHydration(page);
	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect.poll(() => prompts.length).toBe(1);
	expect(prompts[0]).toContain('<system>\nYou are Aki, a sardonic bard.');
	expect(prompts[0]).not.toContain('roleplaying as');
	expect(prompts[0]).toContain('"mood_change"');

	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Reset to default', exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Reset system prompt?' });
	await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
	if (captureDir) {
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await page.screenshot({ path: `${captureDir}/v32-3-persona-reset-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${captureDir}/v32-3-persona-reset-night.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	}
	await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(field).toHaveValue('You are {{char}}, a sardonic bard.');
	await expect(page.getByRole('button', { name: 'Reset to default', exact: true })).toBeFocused();
	await page.getByRole('button', { name: 'Reset to default', exact: true }).click();
	await confirm.getByRole('button', { name: 'Reset', exact: true }).click();
	await expect(field).toHaveValue('');
	await expect(field).toBeFocused();
	await expect(page.getByRole('button', { name: 'Start from default', exact: true })).toBeVisible();
	await expect.poll(async () => (await savedCharacter(page))?.customSystemPrompt).toBe('');
	await page.reload();
	await waitForHydration(page);
	await expect(field).toHaveValue('');
});

for (const theme of ['light', 'dark'] as const) {
	test(`T9p Character profile composes the real numbered sections in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page);
		await page.goto('/app/settings/persona');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'Character', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p')).toHaveText('Who your companion is, how it looks and how it behaves.');
		const frame = page.locator('.character-screen');
		await expect(frame).toHaveCSS('max-width', '1040px');
		const grid = frame.locator('.profile-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator('.settings-section');
		await expect(sections).toHaveCount(5);
		const section = (title: string) =>
			sections.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const box = async (title: string) =>
			section(title).evaluate(el => el.getBoundingClientRect().toJSON());
		const counters = Object.fromEntries(await sectionCounters(page, '.profile-sections .settings-section'));
		expect(counters).toEqual({
			Identity: 1,
			Appearance: 2,
			Personality: 3,
			'System prompt': 4,
			Experience: 5
		});
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		for (const title of ['Identity', 'Appearance', 'Personality', 'System prompt', 'Experience']) {
			const current = section(title);
			const heading = current.getByRole('heading', { name: title, exact: true });
			const card = current.locator(':scope > .settings-group');
			await expect(card).toHaveCount(1);
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			const index = await heading.evaluate(el => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color];
			});
			expect.soft(index).toEqual(['counter(settings-card, decimal-leading-zero) / ""', dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)']);
			expect.soft(await current.evaluate(el => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			expect.soft((await current.locator('header').boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
			await expect(current).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(card).toHaveCSS('background-color', paper);
		}
		const identity = await box('Identity');
		const appearance = await box('Appearance');
		const personality = await box('Personality');
		const prompt = await box('System prompt');
		const experience = await box('Experience');
		expect.soft(identity.left).toBe(appearance.left);
		expect.soft(experience.left).toBe(identity.left);
		expect.soft(personality.left).toBe(prompt.left);
		expect.soft(personality.left - identity.right).toBeCloseTo(28, 0);
		expect.soft(personality.top).toBeCloseTo(identity.top, 0);
		expect.soft(appearance.top - identity.bottom).toBeCloseTo(30, 0);
		expect.soft(experience.top - appearance.bottom).toBeCloseTo(30, 0);
		expect.soft(prompt.top - personality.bottom).toBeCloseTo(30, 0);
		expect.soft(appearance.top).toBeLessThan(personality.bottom);
		await expect(section('Appearance').locator('header')).toContainText('3 MODELS');
		await capture(page, `character-profile-${theme}`);

		await page.setViewportSize({ width: 1000, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const narrow = [
			await box('Identity'),
			await box('Appearance'),
			await box('Personality'),
			await box('System prompt'),
			await box('Experience')
		];
		for (let i = 0; i < narrow.length; i++) {
			expect.soft(narrow[i].left).toBe(narrow[0].left);
			if (i > 0) {
				expect.soft(narrow[i].top).toBeGreaterThan(narrow[i - 1].top);
				expect.soft(narrow[i].top - narrow[i - 1].bottom).toBeCloseTo(30, 0);
			}
		}
		await capture(page, `character-profile-narrow-${theme}`);
	});
}

test('T13 Character profile columns keep state, focus and controls across resize', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const name = page.getByRole('textbox', { name: 'Character name', exact: true });
	await name.fill('Aki');
	await name.focus();
	await expect(name).toBeFocused();
	for (const width of [390, 1440]) {
		await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
		await expect(name).toBeFocused();
		await expect(name).toHaveValue('Aki');
		await expect(page.locator('.profile-sections .settings-section')).toHaveCount(5);
		await expect(page.locator('#character-name')).toHaveCount(1);
		await expect(page.getByRole('textbox', { name: 'Core personality', exact: true })).toHaveCount(1);
		await expect(page.getByRole('button', { name: 'Add Custom', exact: true })).toHaveCount(1);
	}
	await expect(page.locator('.profile-sections .settings-section h3')).toHaveText([
		'Identity',
		'Appearance',
		'Personality',
		'System prompt',
		'Experience'
	]);
	await page.setViewportSize({ width: 390, height: 844 });
	await name.focus();
	expect(await tabSections(page, 'Identity', 5)).toEqual([
		'Identity',
		'Appearance',
		'Personality',
		'System prompt',
		'Experience'
	]);
});

test('T9p Character controls use the V3 field, gallery and segmented recipes', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const identity = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Identity', exact: true }) });
	const identityCard = identity.locator(':scope > .settings-group');
	const label = identityCard.locator('label[for="character-name"]');
	await expect(label).toHaveCSS('text-transform', 'uppercase');
	await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
	const input = page.getByRole('textbox', { name: 'Character name', exact: true });
	expect((await label.boundingBox())!.y).toBeLessThan((await input.boundingBox())!.y);
	await expect(identityCard.locator('.field-hint')).toHaveText("What you'll call your companion.");

	const appearance = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Appearance', exact: true }) });
	const gallery = appearance.locator('.gallery-grid');
	await expect(gallery.locator('.model-card')).toHaveCount(4);
	await expect(gallery.getByRole('button', { name: 'Add Custom', exact: true })).toHaveCount(1);
	const active = gallery.locator('.model-card[aria-pressed="true"]');
	await expect(active).toHaveCSS('border-top-color', 'rgb(22, 22, 21)');
	await expect(active).toHaveCSS('box-shadow', / 2px 2px 0px 0px, .* 3px 3px 0px 0px/);
	await expect(active.locator('.model-preview')).toHaveCSS('background-color', 'rgb(237, 235, 229)');

	const personality = page.getByRole('textbox', { name: 'Core personality', exact: true });
	await personality.blur();
	const personalityCard = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Personality', exact: true }) }).locator(':scope > .settings-group');
	await expect(personalityCard.locator('.field-hint')).toContainText('Changes save when you leave the field.');

	const modes = page.getByRole('group', { name: 'App mode' });
	await expect(modes).toHaveCSS('padding', '3px');
	await expect(modes).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	const selected = modes.getByRole('button', { pressed: true });
	await expect(selected).toHaveCSS('background-color', 'rgb(22, 22, 21)');
	await expect(selected).toHaveCSS('color', 'rgb(255, 255, 255)');
	await expect(selected).toHaveCSS('font-weight', '700');

	// Keyboard entry into the upload dialog keeps the trigger focus contract.
	const addCustom = page.getByRole('button', { name: 'Add Custom', exact: true });
	await addCustom.focus();
	await expect(addCustom).toBeFocused();
	await page.keyboard.press('Enter');
	const upload = page.getByRole('dialog', { name: 'Upload Custom Model' });
	await expect(upload).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(upload).toHaveCount(0);
	await expect(addCustom).toBeFocused();

	// Night palette: L3 segmented track with the ink active segment and signal-edged active card.
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(modes).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await expect(modes).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.16)');
	await expect(selected).toHaveCSS('background-color', 'rgb(236, 234, 228)');
	await expect(selected).toHaveCSS('color', 'rgb(42, 42, 39)');
	await expect(active).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
	await expect(active).toHaveCSS('box-shadow', /rgb\(58, 57, 51\) 2px 2px 0px 0px, rgb\(10, 10, 9\) 3px 3px 0px 0px/);
	await expect(active.locator('.model-preview')).toHaveCSS('background-color', 'rgb(31, 31, 29)');
});

test('T9p Character state tab keeps the real sections in V3 columns and preserves tabs', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	await page.goto('/app/settings/persona?view=state');
	await waitForHydration(page);
	await expect(page.getByRole('tab', { name: 'State & activity' })).toHaveAttribute('aria-selected', 'true');
	const grid = page.locator('.state-panel.settings-columns');
	await expect(grid).toBeVisible();
	const sections = grid.locator(':scope > .settings-section');
	await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		characterStore.setAppMode('companion');
	});
	await expect(sections).toHaveCount(1);
	await expect(sections.nth(0).getByRole('heading', { name: 'Companion state', exact: true })).toBeVisible();
	await expect(sections.nth(0).locator(':scope > .settings-group .field-hint')).toContainText("The same live view you'll find beside the chat input.");
	await expect(sections.nth(0).locator(':scope > .settings-group')).toContainText('Right now');
	const single = await sections.nth(0).boundingBox();
	const frame = await grid.boundingBox();
	expect(single!.width).toBeGreaterThan(frame!.width - 1);
	await capture(page, 'character-state-companion');
	await page.emulateMedia({ colorScheme: 'dark' });
	await capture(page, 'character-state-companion-dark');
	await page.emulateMedia({ colorScheme: 'light' });

	// Record a completed event before leaving companion mode so the real Achievements list renders.
	await page.evaluate(async () => {
		const load = (path: string) => import(/* @vite-ignore */ path);
		const { eventsApi } = await load('/src/lib/engine/events.ts');
		const { allEvents } = await load('/src/lib/data/events/index.ts');
		await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
	});
	await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		characterStore.setAppMode('dating_sim');
	});
	await expect(sections).toHaveCount(2);
	await expect(sections.nth(1).getByRole('heading', { name: 'Achievements', exact: true })).toBeVisible();
	const row = sections.nth(1).locator('li').first();
	await expect(row).toBeVisible();
	await expect(row.locator('.ach-main strong')).toHaveCSS('font-family', /^Rubik/);
	await expect(row.locator('.ach-main strong')).toHaveCSS('font-size', '13px');
	await expect(row.locator('.ach-main span')).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(row.locator('.ach-main span')).toHaveCSS('font-size', '9.5px');
	await expect(row.locator('.ach-main span')).toHaveCSS('text-transform', 'uppercase');
	await expect(row.locator('time')).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(row.locator('time')).toHaveCSS('font-size', '10px');
	await expect(row.locator('time')).toHaveCSS('color', 'rgb(127, 123, 114)');
	const boxes = await sections.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
	expect.soft(boxes[1].left - boxes[0].right).toBe(28);
	await capture(page, 'character-state-dating-sim');
	await page.emulateMedia({ colorScheme: 'dark' });
	await capture(page, 'character-state-dating-sim-dark');

	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(async () => new Set(await sections.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
	await page.getByRole('tab', { name: 'Profile', exact: true }).click();
	await expect(page).toHaveURL(/persona\?view=profile$/);
	await expect(page.getByRole('tab', { name: 'Profile', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('heading', { name: 'Identity', exact: true })).toBeVisible();
});

test('T9p Character preserves the edit guard, blur saves, avatar selection and field Escape', async ({ page }) => {
	await openApp(page);
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const name = page.getByRole('textbox', { name: 'Character name', exact: true });
	await name.fill('Aki');
	await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		await characterStore.loadState();
	});
	await expect(name).toHaveValue('Aki');
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(/\/app\/settings\/persona$/);
	await expect(name).toHaveValue('Aki');
	await name.press('Tab');
	await expect.poll(async () => (await savedCharacter(page))?.name).toBe('Aki');

	const modes = page.getByRole('group', { name: 'App mode' });
	const pressed = modes.getByRole('button', { pressed: true });
	const other = (await pressed.innerText()).trim() === 'Companion' ? 'Dating sim' : 'Companion';
	await modes.getByRole('button', { name: other, exact: true }).click();
	const confirm = page.getByRole('dialog', { name: 'Change companion mode?' });
	await expect(confirm).toBeVisible();
	const viewport = page.viewportSize()!;
	const dialogBox = (await confirm.boundingBox())!;
	expect(dialogBox.x).toBeGreaterThan(0);
	expect(dialogBox.x + dialogBox.width).toBeLessThan(viewport.width);
	const backdrop = (await page.locator('.modal-scrim').boundingBox())!;
	expect([backdrop.x, backdrop.y, backdrop.width, backdrop.height]).toEqual([0, 0, viewport.width, viewport.height]);
	await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(confirm).toHaveCount(0);

	const gallery = page.locator('.gallery-grid');
	const first = gallery.locator('.model-card[aria-pressed="true"]');
	await expect(first).toContainText('Tsuki');
	await gallery.getByRole('button', { name: /Yuki/ }).click();
	await expect(gallery.locator('.model-card[aria-pressed="true"]')).toContainText('Yuki');
	await expect(gallery.getByRole('button', { name: /Tsuki/ })).toHaveAttribute('aria-pressed', 'false');
	await expect.poll(() => persistedActiveModel(page)).toBe('default-vita');
	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('.gallery-grid .model-card[aria-pressed="true"]')).toContainText('Yuki');
});
