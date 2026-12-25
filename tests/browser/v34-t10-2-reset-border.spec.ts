import { test, expect, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const themes = {
	day: {
		scheme: 'light',
		dark: false,
		border: 'rgb(22, 22, 21)',
		shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		baseBackground: 'rgb(255, 255, 255)',
		hoverBackground: 'rgb(237, 235, 229)',
		color: 'rgb(22, 22, 21)',
		focusColor: 'rgb(22, 22, 21)'
	},
	night: {
		scheme: 'dark',
		dark: true,
		border: 'rgba(236, 234, 228, 0.16)',
		shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px',
		baseBackground: 'rgb(42, 42, 39)',
		hoverBackground: 'rgb(53, 53, 48)',
		color: 'rgb(236, 234, 228)',
		focusColor: 'rgb(255, 110, 56)'
	}
} as const;

type Edges = { widths: string[]; colors: string[]; shadow: string };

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
			],
			shadow: style.boxShadow
		};
	});

for (const [name, t] of Object.entries(themes)) {
	test(`V34-T10.2 Reset to defaults border uses --in-edge in Night and stays unchanged in Day (${name})`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		const section = (title: string) =>
			page
				.locator('.display-page .settings-section')
				.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const reset = section('Chat display')
			.locator('header')
			.getByRole('button', { name: 'Reset to defaults', exact: true });
		await expect(reset).toBeVisible();

		// Night uses the shared control edge; Day, border width and relief are unchanged.
		const edges = await edgesOf(reset);
		expect(edges.widths).toEqual(['1px', '1px', '1px', '1px']);
		expect(edges.colors).toEqual([t.border, t.border, t.border, t.border]);
		expect(edges.shadow).toBe(t.shadow);

		// The existing base surface, text and square corners are untouched.
		await expect(reset).toHaveCSS('background-color', t.baseBackground);
		await expect(reset).toHaveCSS('color', t.color);
		await expect(reset).toHaveCSS('border-radius', '0px');

		// Hover state keeps working and retains the edge.
		await reset.hover();
		await expect(reset).toHaveCSS('background-color', t.hoverBackground);
		await expect(reset).toHaveCSS('color', t.color);
		expect(await edgesOf(reset)).toEqual(edges);

		// Keyboard focus keeps the focus ring and edge.
		await page
			.mouse.move(0, 0);
		await section('Appearance')
			.getByRole('button', { name: 'Dark', exact: true })
			.focus();
		await page.keyboard.press('Tab');
		await expect(reset).toBeFocused();
		await expect(reset).toHaveCSS('outline', `${t.focusColor} solid 3px`);
		await expect(reset).toHaveCSS('outline-offset', '3px');
		expect(await edgesOf(reset)).toEqual(edges);

		// Leaving focus restores the base state.
		await page.keyboard.press('Tab');
		await expect(reset).not.toBeFocused();
		await expect(reset).toHaveCSS('background-color', t.baseBackground);
		expect(await edgesOf(reset)).toEqual(edges);
	});
}
