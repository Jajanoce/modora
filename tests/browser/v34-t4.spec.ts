import { mkdirSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = 'test-results/v34-t4/captures';
const routes = [
	'persona',
	'display',
	'animations',
	'llm',
	'tts',
	'stt',
	'mcp',
	'memory',
	'data',
	'mods',
	'developer'
] as const;

const themes = {
	day: { scheme: 'light', dark: false },
	night: { scheme: 'dark', dark: true }
} as const;

const captures = new Set(['persona', 'display', 'memory', 'data']);

const capture = async (page: Page, name: string) => {
	mkdirSync(captureDir, { recursive: true });
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
	await page.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
};

async function borderAudit(page: Page) {
	return page.evaluate(() => {
		const layout = document.querySelector<HTMLElement>('.settings-layout');
		if (!layout) throw new Error('Missing .settings-layout');
		const content = layout.querySelector<HTMLElement>('.settings-content') ?? layout;
		const visible = (el: Element) => {
			const rect = el.getBoundingClientRect();
			const style = getComputedStyle(el);
			return (
				rect.width > 0 &&
				rect.height > 0 &&
				style.display !== 'none' &&
				style.visibility !== 'hidden'
			);
		};
		const identify = (el: Element) => {
			const cls =
				typeof el.className === 'string'
					? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
					: '';
			return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
		};
		const widths = (el: Element) => {
			const style = getComputedStyle(el);
			return [
				style.borderTopWidth,
				style.borderRightWidth,
				style.borderBottomWidth,
				style.borderLeftWidth
			];
		};

		const boxes = [
			...content.querySelectorAll<HTMLElement>(
				'.settings-group, .flat-card, .advanced-card, .memory-graph.graph-card, .inspector-card, .model-card, .llm-advanced-params'
			)
		]
			.filter(visible)
			.map((el) => ({ element: identify(el), widths: widths(el) }));

		const controls = [
			...content.querySelectorAll<HTMLElement>(
				'.btn, .z-btn, .ui-select-trigger, .dropdown-trigger, .model-dropdown-trigger, .settings-field, input[type="text"], input[type="number"], input[type="password"], input[type="search"], input[type="checkbox"]:not(.settings-toggle), input[type="radio"], select, textarea'
			)
		]
			.filter(visible)
			.map((el) => ({ element: identify(el), widths: widths(el) }));

		const offenders: string[] = [];
		const sides = [
			['top', 'borderTop'],
			['right', 'borderRight'],
			['bottom', 'borderBottom'],
			['left', 'borderLeft']
		] as const;
		for (const el of layout.querySelectorAll<HTMLElement>('*')) {
			if (!visible(el) || el.matches('.omnivoice-spinner, .loading-spinner')) continue;
			const style = getComputedStyle(el);
			for (const [side, property] of sides) {
				const width = parseFloat(style[`${property}Width`]);
				const borderStyle = style[`${property}Style`];
				if (width !== 2) continue;
				if (borderStyle === 'none' || borderStyle === 'hidden' || borderStyle === 'dotted') continue;
				// The active-tab underline is a selection indicator, not a box or button border.
				if (side === 'bottom' && el.matches('[role="tab"], .ui-tab, .memory-tab')) continue;
				offenders.push(`${identify(el)} ${side}: ${style[property]}`);
			}
		}

		return {
			token: getComputedStyle(layout).getPropertyValue('--z-stroke-width').trim(),
			boxes,
			controls,
			offenders
		};
	});
}

for (const [name, theme] of Object.entries(themes)) {
	test(`V34-T4 S7 S10 every Settings route uses 1px box, field and button borders (${name})`, async ({
		page
	}) => {
		test.setTimeout(180_000);
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await openApp(page);

		for (const route of routes) {
			await page.goto(`/app/settings/${route}`);
			await waitForHydration(page);
			await expect(page.locator('.settings-content > *')).toHaveCount(1);
			await expect(page.locator('html')).toHaveClass(theme.dark ? /dark/ : /^(?!.*dark)/);

			const audit = await borderAudit(page);
			expect(audit.token, `${route} token`).toBe('1px');
			expect(audit.boxes.length + audit.controls.length, `${route} has a checked surface`).toBeGreaterThan(0);
			expect(audit.boxes.filter(({ widths }) => widths.some((width) => width !== '1px')), `${route} box borders`).toEqual([]);
			expect(
				audit.controls.filter(({ widths }) => widths.some((width) => width !== '1px')),
				`${route} field and button borders`
			).toEqual([]);
			expect(audit.offenders, `${route} remaining 2px borders`).toEqual([]);

			if (captures.has(route)) await capture(page, `v34-t4-${name}-${route}`);

			if (route === 'developer') {
				await page.getByRole('button', { name: 'Material debug', exact: true }).click();
				const menu = page.getByRole('listbox');
				await expect(menu).toBeVisible();
				await expect(menu).toHaveCSS('border-top-width', '1px');
				await page.keyboard.press('Escape');
				await expect(menu).toHaveCount(0);
			}
		}
	});

	test(`V34-T4 S7 non-Settings overlay controls keep 2px borders (${name})`, async ({ page }) => {
		await page.addInitScript(() => {
			(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		});
		await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await page.goto('/overlay');
		await waitForHydration(page);
		const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
		await expect(camera).toBeVisible();
		await expect(camera).toHaveCSS('border-top-width', '2px');
		await expect(page.locator('.overlay-frame')).toHaveCSS('border-top-width', '2px');
	});
}
