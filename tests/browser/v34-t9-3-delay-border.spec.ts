import { test, expect, type Locator } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const themes = {
	day: {
		scheme: 'light',
		dark: false,
		controlBorder: 'rgb(22, 22, 21)',
		buttonBorder: 'rgb(22, 22, 21)',
		buttonShadow:
			'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark',
		dark: true,
		controlBorder: 'rgba(236, 234, 228, 0.16)',
		buttonBorder: 'rgba(236, 234, 228, 0.16)',
		buttonShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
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
	test(`V34-T9.3 Delay borders use the Display control edge in Night and stay unchanged in Day (${name})`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, { typingIndicatorDelayMs: 0 });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		const row = page.locator('.setting-row.delay-row');
		const minus = row.getByRole('button', { name: 'Decrease typing delay', exact: true });
		const plus = row.getByRole('button', { name: 'Increase typing delay', exact: true });
		const input = row.getByRole('spinbutton', {
			name: 'Typing indicator delay in seconds',
			exact: true
		});
		const segmented = page.getByRole('group', { name: 'Chat display mode', exact: true });

		// The other Display controls define the Night edge color for fields and toggles.
		for (const [label, control] of [
			['delay spinbutton input', input],
			['segmented control', segmented]
		] as const) {
			const edges = await edgesOf(control);
			expect(edges.widths, `${label} (${name}) border widths`).toEqual([
				'1px',
				'1px',
				'1px',
				'1px'
			]);
			expect(edges.colors, `${label} (${name}) border colors`).toEqual([
				t.controlBorder,
				t.controlBorder,
				t.controlBorder,
				t.controlBorder
			]);
		}

		// Delay minus and plus: width and relief stay untouched in both themes.
		for (const [label, button] of [
			['Decrease', minus],
			['Increase', plus]
		] as const) {
			const edges = await edgesOf(button);
			expect(edges.widths, `${label} (${name}) border widths unchanged`).toEqual([
				'1px',
				'1px',
				'1px',
				'1px'
			]);
			expect(edges.colors, `${label} (${name}) border colors`).toEqual([
				t.buttonBorder,
				t.buttonBorder,
				t.buttonBorder,
				t.buttonBorder
			]);
			expect(edges.shadow, `${label} (${name}) box shadow unchanged`).toBe(t.buttonShadow);
		}

		// Minus starts disabled at 0.0 and becomes enabled after +; the edge holds in both states.
		await expect(input).toHaveValue('0.0');
		await expect(minus).toBeDisabled();
		await plus.click();
		await expect(input).toHaveValue('0.1');
		await expect(minus).toBeEnabled();
		await expect(minus).toHaveCSS('border-top-color', t.buttonBorder);
		await expect(plus).toHaveCSS('border-top-color', t.buttonBorder);
	});
}
