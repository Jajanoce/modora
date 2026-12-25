import { test, expect } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_12A_CAPTURES;

const themes = {
	day: {
		scheme: 'light',
		dark: false,
		ink: 'rgb(22, 22, 21)',
		ink3: 'rgb(127, 123, 114)',
		signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(192, 58, 7)',
		hairline: 'rgba(22, 22, 21, 0.16)',
		inEdge: 'rgb(22, 22, 21)',
		l3: 'rgb(243, 242, 238)',
		l4: 'rgb(228, 225, 216)',
		shSeg: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px'
	},
	night: {
		scheme: 'dark',
		dark: true,
		ink: 'rgb(236, 234, 228)',
		ink3: 'rgb(124, 121, 111)',
		signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(255, 122, 71)',
		hairline: 'rgba(236, 234, 228, 0.09)',
		inEdge: 'rgba(236, 234, 228, 0.16)',
		l3: 'rgb(53, 53, 48)',
		l4: 'rgb(69, 68, 63)',
		shSeg: 'rgb(58, 57, 51) 2px 2px 0px 0px, rgb(10, 10, 9) 3px 3px 0px 0px'
	}
} as const;

test('V32-12a Character Profile uses underline tabs, equal columns, a two-column VRM gallery and mono prompt', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/persona');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		const tabs = page.getByRole('tablist', { name: 'Character views' });
		const active = tabs.getByRole('tab', { name: 'Profile', exact: true });
		const inactive = tabs.getByRole('tab', { name: 'State & activity' });
		await expect(tabs).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(tabs).toHaveCSS('padding', '0px');
		await expect(tabs).toHaveCSS('border-bottom-width', '1px');
		await expect(tabs).toHaveCSS('border-bottom-color', t.hairline);
		await expect(active).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(active).toHaveCSS('color', t.ink);
		await expect(active).toHaveCSS('font-weight', '700');
		await expect(active).toHaveCSS('padding', '10px 16px');
		await expect(active).toHaveCSS('border-bottom-width', '2px');
		await expect(active).toHaveCSS('border-bottom-color', t.signal);
		await expect(inactive).toHaveCSS('color', t.ink3);
		await expect(inactive).toHaveCSS('font-weight', '500');

		const sections = page.locator('.profile-sections .settings-section');
		await expect(sections).toHaveCount(5);
		const box = async (title: string) =>
			page.locator('.profile-sections .settings-section').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).evaluate((el) => el.getBoundingClientRect().toJSON());
		const identity = await box('Identity');
		const personality = await box('Personality');
		expect(identity.width).toBeCloseTo(personality.width, 0);
		expect(personality.left - identity.right).toBeCloseTo(28, 0);

		const cards = page.locator('.gallery-grid .model-card');
		await expect(cards).toHaveCount(4);
		const cardBoxes = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(cardBoxes[1].top).toBeCloseTo(cardBoxes[0].top, 0);
		expect(cardBoxes[1].left - cardBoxes[0].right).toBeCloseTo(12, 0);
		expect(cardBoxes[2].left).toBeCloseTo(cardBoxes[0].left, 0);
		expect(cardBoxes[2].top).toBeGreaterThan(cardBoxes[0].bottom);
		await expect(cards.nth(0)).toContainText('Tsuki');
		await expect(cards.nth(3)).not.toContainText('VRM');
		for (const i of [0, 1, 2]) {
			const kind = cards.nth(i).locator('.model-name small');
			await expect(kind).toHaveText('VRM');
			await expect(kind).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(kind).toHaveCSS('font-size', '9.5px');
			await expect(kind).toHaveCSS('letter-spacing', '0.95px');
			await expect(kind).toHaveCSS('color', t.ink3);
		}

		const prompt = page.getByRole('textbox', { name: 'System prompt', exact: true });
		await expect(prompt).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(prompt).toHaveCSS('font-size', '12px');
		await expect(prompt).toHaveCSS('line-height', /^18\.6px$/);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-12a-profile-${name}.png`, animations: 'disabled' });
	}
});

test('V32-12a Character State shows LIVE/EARNED meta with V3.2 state cards and real values Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openApp(page);
	await page.evaluate(async () => {
		const load = (path: string) => import(/* @vite-ignore */ path);
		const { characterStore } = await load('/src/lib/stores/character.svelte.ts');
		const { eventsApi } = await load('/src/lib/engine/events.ts');
		const { allEvents } = await load('/src/lib/data/events/index.ts');
		characterStore.setAppMode('dating_sim');
		Object.assign(characterStore.state, {
			energy: 72, trust: 48, affection: 650, intimacy: 32, comfort: 81, respect: 90,
			daysKnown: 23, totalInteractions: 1234, currentStreak: 4, longestStreak: 9
		});
		await eventsApi.recordCompletedEvent(allEvents.find((event: { id: string }) => event.id === 'first_conversation'));
	});
	await page.goto('/app/settings/persona?view=state');
	await waitForHydration(page);

	const sections = page.locator('.state-panel > .settings-section');
	await expect(sections).toHaveCount(2);
	const stateSection = sections.nth(0);
	const achSection = sections.nth(1);
	await expect(stateSection.locator('header .section-meta')).toHaveText('LIVE');
	await expect(achSection.locator('header .section-meta')).toHaveText('1 EARNED');
	const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
	expect(boxes[0].width).toBeCloseTo(boxes[1].width, 0);
	expect(boxes[1].left - boxes[0].right).toBeCloseTo(28, 0);

	const character = page.getByRole('region', { name: 'Character stats' });
	const energy = character.locator('.metric').filter({ has: page.getByText('Energy', { exact: true }) });
	await expect(energy.locator('dd')).toHaveText('72%');
	const affection = page.getByRole('region', { name: 'Relationship stats' })
		.locator('.metric').filter({ has: page.getByText('Affection', { exact: true }) });
	await expect(affection.locator('dd')).toHaveText('65%');
	const activity = page.getByRole('region', { name: 'Activity stats' });
	await expect(activity.locator('.activity > div')).toHaveCount(4);
	await expect(activity).toContainText('1,234');
	const achRow = achSection.locator('li').first();
	await expect(achRow.locator('.ach-main span')).toHaveText('Milestone');

	for (const [name, t] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const meta = stateSection.locator('header .section-meta');
		await expect(meta).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(meta).toHaveCSS('font-size', '9.5px');
		await expect(meta).toHaveCSS('font-weight', '700');
		await expect(meta).toHaveCSS('letter-spacing', '1.33px');
		await expect(meta).toHaveCSS('color', t.ink3);
		const card = stateSection.locator(':scope > .settings-group');
		await expect(card.locator(':scope > .field-hint')).toHaveCSS('color', t.ink3);
		await expect(card.locator('h4').first()).toHaveCSS('color', t.ink);
		await expect(card.locator('h4').first()).toHaveCSS('font-size', '13px');
		await expect(card.locator('h4').first()).toHaveCSS('font-weight', '600');
		const mood = card.locator('.mood-summary');
		await expect(mood).toHaveCSS('align-items', 'flex-start');
		await expect(mood).toHaveCSS('gap', '10px');
		const icon = card.locator('.mood-symbol');
		await expect(icon).toHaveCSS('width', '30px');
		await expect(icon).toHaveCSS('height', '30px');
		await expect(icon).toHaveCSS('background-color', t.l3);
		await expect(icon).toHaveCSS('border-top-width', '1px');
		await expect(icon).toHaveCSS('border-top-color', t.inEdge);
		await expect(icon).toHaveCSS('color', t.signalText);
		await expect(energy).toHaveCSS('grid-template-columns', /^96px .+ 44px$/);
		await expect(energy).toHaveCSS('gap', '10px');
		await expect(energy).toHaveCSS('font-size', '12px');
		await expect(energy).toHaveCSS('padding-top', '0px');
		await expect(energy.locator('dd')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(energy.locator('dd')).toHaveCSS('font-size', '11px');
		const track = energy.locator('.track');
		await expect(track).toHaveCSS('height', '4px');
		await expect(track).toHaveCSS('background-color', t.l4);
		await expect(track).toHaveCSS('border-radius', '0px');
		await expect(track.locator('span')).toHaveCSS('background-color', t.signal);
		const stage = page.getByRole('region', { name: 'Relationship stats' }).locator('.stage-name');
		await expect(stage).toHaveCSS('color', t.signalText);
		await expect(stage).toHaveCSS('border-top-color', t.signal);
		await expect(stage).toHaveCSS('background-color', t.l3);
		await expect(stage).toHaveCSS('font-size', '9.5px');
		await expect(stage).toHaveCSS('text-transform', 'uppercase');
		const tile = activity.locator('.activity > div').first();
		await expect(tile).toHaveCSS('background-color', t.l3);
		await expect(tile).toHaveCSS('padding', '10px 12px');
		await expect(tile).toHaveCSS('border-top-width', '1px');
		await expect(tile).toHaveCSS('border-top-color', t.inEdge);
		await expect(tile).toHaveCSS('box-shadow', t.shSeg);
		await expect(tile.locator('dt')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(tile.locator('dt')).toHaveCSS('font-size', '9.5px');
		await expect(tile.locator('dt')).toHaveCSS('text-transform', 'uppercase');
		await expect(tile.locator('dt')).toHaveCSS('color', t.ink3);
		await expect(tile.locator('dd')).toHaveCSS('font-size', '13px');
		await expect(tile.locator('dd')).toHaveCSS('font-weight', '600');
		await expect(tile.locator('dd')).toHaveCSS('color', t.ink);
		const achIcon = achRow.locator('.ach-ico');
		await expect(achIcon).toHaveCSS('width', '26px');
		await expect(achIcon).toHaveCSS('height', '26px');
		await expect(achIcon).toHaveCSS('background-color', t.l3);
		await expect(achIcon).toHaveCSS('border-top-width', '1px');
		await expect(achIcon).toHaveCSS('border-top-color', t.inEdge);
		await expect(achIcon).toHaveCSS('color', t.signalText);
		await expect(achRow.locator('strong')).toHaveCSS('font-weight', '600');
		await expect(achRow.locator('strong')).toHaveCSS('font-size', '13px');
		await expect(achRow.locator('.ach-main span')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(achRow.locator('.ach-main span')).toHaveCSS('font-size', '9.5px');
		await expect(achRow.locator('.ach-main span')).toHaveCSS('text-transform', 'uppercase');
		await expect(achRow.locator('.ach-main span')).toHaveCSS('color', t.ink3);
		await expect(achRow.locator('time')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(achRow.locator('time')).toHaveCSS('font-size', '10px');
		await expect(achRow.locator('time')).toHaveCSS('color', t.ink3);
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-12a-state-${name}.png`, animations: 'disabled' });
	}
});
