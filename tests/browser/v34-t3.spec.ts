import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = 'test-results/v34-t3/captures';
const themes = {
	day: { scheme: 'light', dark: false, canvas: 'rgb(243, 242, 238)' },
	night: { scheme: 'dark', dark: true, canvas: 'rgb(26, 26, 24)' }
} as const;

const capture = async (page: Page, name: string) => {
	mkdirSync(captureDir, { recursive: true });
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
	await page.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
};

async function textContrast(locator: Locator) {
	await expect(locator).toBeVisible();
	return locator.evaluate((el) => {
		const rect = el.getBoundingClientRect();
		const parse = (value: string) => {
			const match = value.match(/rgba?\(([^)]+)\)/);
			if (!match) return null;
			const parts = match[1].split(/[,\s/]+/).map(Number);
			return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
		};
		const luminance = ([r, g, b]: number[]) => {
			const channels = [r, g, b].map((v) => {
				const s = v / 255;
				return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
		};
		const fg = parse(getComputedStyle(el).color)!;
		let node: Element | null = el;
		let bg = parse(getComputedStyle(document.body).backgroundColor)!;
		while (node) {
			const candidate = parse(getComputedStyle(node).backgroundColor);
			if (candidate && candidate[3] > 0.95) {
				bg = candidate;
				break;
			}
			node = node.parentElement;
		}
		const a = luminance(fg);
		const b = luminance(bg);
		return {
			ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
			width: rect.width,
			height: rect.height,
			color: getComputedStyle(el).color,
			bg: `rgb(${bg.slice(0, 3).join(', ')})`
		};
	});
}

async function opaqueFullscreenOverlays(page: Page) {
	return page.evaluate(() => {
		const root = document.querySelector<HTMLElement>('.memory-page');
		const found: string[] = [];
		for (const el of document.querySelectorAll<HTMLElement>('body *')) {
			if (el.closest('.memory-page')) continue;
			if (root && el.contains(root)) continue;
			const style = getComputedStyle(el);
			if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)
				continue;
			if (style.position !== 'fixed' && style.position !== 'absolute') continue;
			const rect = el.getBoundingClientRect();
			if (rect.width < innerWidth - 1 || rect.height < innerHeight - 1) continue;
			const match = style.backgroundColor.match(/rgba?\(([^)]+)\)/);
			if (!match) continue;
			const parts = match[1].split(/[,\s/]+/).map(Number);
			const alpha = parts.length > 3 ? parts[3] : 1;
			if (alpha === 0) continue;
			found.push(
				`${el.tagName}.${typeof el.className === 'string' ? el.className : ''} ${style.backgroundColor} z=${style.zIndex}`
			);
		}
		return found;
	});
}

async function expectVisibleMemory(
	page: Page,
	theme: (typeof themes)[keyof typeof themes],
	sectionHeading: string,
	contentText: string
) {
	await expect(page.locator('html')).toHaveClass(theme.dark ? /dark/ : /^(?!.*dark)/);
	await expect(page.locator('.settings-layout')).toHaveCSS('background-color', theme.canvas);
	const heading = page.locator('.memory-page .page-header h2');
	await expect(heading).toHaveText('Memory');
	const headingStyle = await textContrast(heading);
	expect(headingStyle.width, 'heading width').toBeGreaterThan(0);
	expect(headingStyle.height, 'heading height').toBeGreaterThan(0);
	expect(headingStyle.ratio, 'heading contrast').toBeGreaterThanOrEqual(4.5);

	const section = page.getByRole('heading', { name: sectionHeading, exact: true });
	const sectionStyle = await textContrast(section);
	expect(sectionStyle.width, `${sectionHeading} width`).toBeGreaterThan(0);
	expect(sectionStyle.height, `${sectionHeading} height`).toBeGreaterThan(0);
	expect(sectionStyle.ratio, `${sectionHeading} contrast`).toBeGreaterThanOrEqual(4.5);
	await expect(page.getByText(contentText, { exact: true }).first()).toBeVisible();

	const activeTab = page.locator('.memory-tab[data-state="active"]');
	const tabStyle = await textContrast(activeTab);
	expect(tabStyle.ratio, 'active tab contrast').toBeGreaterThanOrEqual(4.5);
	expect(await opaqueFullscreenOverlays(page), 'no opaque overlay covers Memory').toEqual([]);
	await expect(page.getByRole('dialog', { name: 'Memory graph', exact: true })).toHaveCount(0);
}

for (const [name, theme] of Object.entries(themes)) {
	test(`V34-T3 S9 S10 Memory renders visible content in ${name} from every entry and tab`, async ({
		page
	}) => {
		test.setTimeout(120_000);
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'error' && !message.text().includes('Failed to load resource'))
				consoleErrors.push(message.text());
		});
		page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await openApp(page);

		// Direct /app/settings/memory route without query (default Graph).
		await page.goto('/app/settings/memory');
		await waitForHydration(page);
		await capture(page, `v34-t3-${name}-graph`);
		await expectVisibleMemory(page, theme, 'Memory graph', 'No connected memories yet');

		// Each Memory tab through its public tab control.
		await page.getByRole('tab', { name: 'Facts', exact: true }).click();
		await expect(page).toHaveURL(/view=facts/);
		await capture(page, `v34-t3-${name}-facts`);
		await expectVisibleMemory(page, theme, 'Remembered facts', 'No facts saved yet');

		await page.getByRole('tab', { name: 'Sessions', exact: true }).click();
		await expect(page).toHaveURL(/view=sessions/);
		await capture(page, `v34-t3-${name}-sessions`);
		await expectVisibleMemory(page, theme, 'Current session', 'No saved turns in the current session');

		await page.getByRole('tab', { name: 'Settings', exact: true }).click();
		await expect(page).toHaveURL(/view=settings/);
		await capture(page, `v34-t3-${name}-settings`);
		await expectVisibleMemory(page, theme, 'Memory storage', 'Advanced');

		// Settings rail navigation.
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await page.getByRole('link', { name: 'Memory', exact: true }).click();
		await page.waitForURL(/\/app\/settings\/memory$/);
		await waitForHydration(page);
		await capture(page, `v34-t3-${name}-nav`);
		await expectVisibleMemory(page, theme, 'Memory graph', 'No connected memories yet');

		// Companion toolbar shortcut entry.
		await page.goto('/app');
		await waitForHydration(page);
		await page.getByRole('button', { name: 'Open memory graph' }).click();
		await page.waitForURL(/\/app\/settings\/memory\?view=graph$/);
		await waitForHydration(page);
		await capture(page, `v34-t3-${name}-app-entry`);
		await expectVisibleMemory(page, theme, 'Memory graph', 'No connected memories yet');

		// Narrow viewport also paints the page.
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/app/settings/memory');
		await waitForHydration(page);
		await capture(page, `v34-t3-${name}-graph-390`);
		await expectVisibleMemory(page, theme, 'Memory graph', 'No connected memories yet');

		expect(consoleErrors, 'console errors').toEqual([]);
		expect(pageErrors, 'page errors').toEqual([]);
	});
}

test('V34-T3 PRESERVE expanded Memory graph still opens its opaque layer and closes', async ({
	page
}) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/memory');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Expand graph', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Memory graph', exact: true });
	await expect(dialog).toBeVisible();
	const layer = page.locator('.modal-layer.expanded-memory-graph');
	await expect(layer).toHaveCount(1);
	await expect(layer).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(dialog.locator('.graph-container')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
});
