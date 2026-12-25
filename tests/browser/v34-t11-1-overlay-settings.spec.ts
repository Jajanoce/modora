import { test, expect, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const themes = {
	day: {
		scheme: 'light',
		dark: false,
		edge: 'rgb(22, 22, 21)',
		paper: 'rgb(255, 255, 255)'
	},
	night: {
		scheme: 'dark',
		dark: true,
		edge: 'rgb(60, 59, 54)',
		paper: 'rgb(42, 42, 39)'
	}
} as const;

type Edges = { widths: string[]; colors: string[] };

const edgesOf = (locator: Locator): Promise<Edges> =>
	locator.evaluate((el) => {
		const style = getComputedStyle(el);
		return {
			widths: [
				style.borderTopWidth,
				style.borderRightWidth,
				style.borderBottomWidth,
				style.borderLeftWidth
			],
			colors: [
				style.borderTopColor,
				style.borderRightColor,
				style.borderBottomColor,
				style.borderLeftColor
			]
		};
	});

for (const [name, t] of Object.entries(themes)) {
	test(`V34-T11.1 Display Overlay card uses V3.4 1px tokens and both switches default off (${name})`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'sidebar' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		const sections = page.locator('.display-page > .settings-section');
		await expect(sections).toHaveCount(5);
		const section = sections.filter({
			has: page.getByRole('heading', { name: 'Overlay', exact: true })
		});
		await expect(section).toHaveCount(1);
		await expect(section.locator('header p')).toHaveText(
			'Control the floating overlay window.'
		);
		const card = section.locator(':scope > .settings-group');
		await expect(card).toHaveCount(1);
		expect(await edgesOf(card)).toEqual({
			widths: ['1px', '1px', '1px', '1px'],
			colors: [t.edge, t.edge, t.edge, t.edge]
		});
		await expect(card).toHaveCSS('background-color', t.paper);

		const rows = card.locator('.setting-row');
		await expect(rows).toHaveCount(2);
		for (const [i, [label, desc]] of [
			['Auto-hide controls', 'Hide the overlay controls while the overlay window does not have focus.'],
			['Disable background blur', 'Turn off the background blur behind the overlay window.']
		].entries()) {
			const row = rows.nth(i);
			await expect(row.locator('.setting-label')).toHaveText(label);
			await expect(row.locator('.setting-desc')).toHaveText(desc);
			const toggle = row.getByRole('switch', { name: label, exact: true });
			await expect(toggle).toBeVisible();
			await expect(toggle).not.toBeChecked();
			await expect(row.locator('.toggle-state')).toHaveText('OFF');
		}
	});
}

test('V34-T11.1 Overlay settings persist and sync live with the overlay window', async ({
	page,
	context
}) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar' });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const overlay = await context.newPage();
	await overlay.goto('/overlay');
	await waitForHydration(overlay);

	const autoHide = page.getByRole('switch', { name: 'Auto-hide controls', exact: true });
	const blur = page.getByRole('switch', { name: 'Disable background blur', exact: true });
	await expect(autoHide).not.toBeChecked();
	await expect(blur).not.toBeChecked();

	const overlayState = () =>
		overlay.evaluate(async () => {
			const path = '/src/lib/stores/display.svelte.ts';
			const { displayStore } = await import(/* @vite-ignore */ path);
			return {
				autoHideControls: displayStore.autoHideControls,
				disableBackgroundBlur: displayStore.disableBackgroundBlur
			};
		});

	await autoHide.click();
	await blur.click();
	await expect(autoHide).toBeChecked();
	await expect(blur).toBeChecked();
	await expect.poll(overlayState).toEqual({
		autoHideControls: true,
		disableBackgroundBlur: true
	});
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!));
	expect(saved).toMatchObject({ autoHideControls: true, disableBackgroundBlur: true });

	await page.reload();
	await waitForHydration(page);
	await expect(page.getByRole('switch', { name: 'Auto-hide controls', exact: true })).toBeChecked();
	await expect(page.getByRole('switch', { name: 'Disable background blur', exact: true })).toBeChecked();
	await page.getByRole('switch', { name: 'Disable background blur', exact: true }).click();
	await expect.poll(overlayState).toEqual({
		autoHideControls: true,
		disableBackgroundBlur: false
	});
	await overlay.close();
});
