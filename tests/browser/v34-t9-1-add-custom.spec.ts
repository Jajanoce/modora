import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type Inset = { left: number; top: number; right: number };

async function cardInset(card: ReturnType<Page['locator']>, previewSelector: string): Promise<Inset> {
	const cardBox = await card.boundingBox();
	const previewBox = await card.locator(previewSelector).boundingBox();
	if (!cardBox || !previewBox) throw new Error(`Missing box for ${previewSelector}`);
	return {
		left: Math.round((previewBox.x - cardBox.x) * 100) / 100,
		top: Math.round((previewBox.y - cardBox.y) * 100) / 100,
		right: Math.round((cardBox.x + cardBox.width - (previewBox.x + previewBox.width)) * 100) / 100
	};
}

const themes = {
	day: { scheme: 'light', dark: false },
	night: { scheme: 'dark', dark: true }
} as const;

for (const [name, theme] of Object.entries(themes)) {
	test(`V34-T9-1 Add Custom uses the same inset as avatar thumbnails (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await openApp(page);
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/persona');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(theme.dark ? /dark/ : /^(?!.*dark)/);

		const gallery = page.locator('.gallery-grid');
		await expect(gallery.locator('.model-card')).toHaveCount(4);
		const avatarCards = gallery.locator('.model-card:not(.model-card-add)');
		await expect(avatarCards).toHaveCount(3);

		const insets: Inset[] = [];
		for (const modelName of ['Tsuki', 'Yuki', 'Momo']) {
			const card = avatarCards.filter({ hasText: modelName });
			insets.push(await cardInset(card, '.model-preview'));
		}
		const addCard = gallery.locator('.model-card-add');
		const addInset = await cardInset(addCard, '.add-thumb');

		// Avatar cards have a 1px border and 8px padding: 9px from the card edge.
		const expected = { left: 9, top: 9, right: 9 };
		for (const [index, inset] of insets.entries()) {
			expect(inset, `${name} avatar ${index + 1} inset`).toEqual(expected);
		}
		expect(
			addInset,
			`${name} Add Custom inset ${JSON.stringify(addInset)} vs avatar inset ${JSON.stringify(insets[0])}`
		).toEqual(expected);
	});
}
