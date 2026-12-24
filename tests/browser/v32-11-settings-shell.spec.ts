import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_11_CAPTURES;

const styles = (page: Page, map: Record<string, [string, string[]]>) =>
	page.evaluate((map) => {
		const out: Record<string, Record<string, string> | null> = {};
		for (const [key, [selector, properties]] of Object.entries(map)) {
			const el = document.querySelector(selector);
			if (!el) {
				out[key] = null;
				continue;
			}
			const css = getComputedStyle(el);
			out[key] = Object.fromEntries(properties.map((property) => [property, css.getPropertyValue(property)]));
		}
		return out;
	}, map);

const themes = {
	day: {
		scheme: 'light',
		dark: false,
		l0: 'rgb(243, 242, 238)',
		l1: 'rgb(237, 235, 229)',
		l2: 'rgb(255, 255, 255)',
		l3: 'rgb(243, 242, 238)',
		ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)',
		ink3: 'rgb(127, 123, 114)',
		inEdge: 'rgb(22, 22, 21)',
		btnEdge: 'rgb(22, 22, 21)',
		hairline: 'rgba(22, 22, 21, 0.16)',
		signal: 'rgb(255, 90, 31)',
		onSignal: 'rgb(22, 22, 21)',
		actEdge: 'rgb(22, 22, 21)',
		focus: 'rgb(22, 22, 21)',
		shBtn: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		shAct: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark',
		dark: true,
		l0: 'rgb(26, 26, 24)',
		l1: 'rgb(31, 31, 29)',
		l2: 'rgb(42, 42, 39)',
		l3: 'rgb(53, 53, 48)',
		ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)',
		ink3: 'rgb(124, 121, 111)',
		inEdge: 'rgba(236, 234, 228, 0.16)',
		btnEdge: 'rgb(60, 59, 54)',
		hairline: 'rgba(236, 234, 228, 0.09)',
		signal: 'rgb(255, 90, 31)',
		onSignal: 'rgb(17, 17, 16)',
		actEdge: 'rgb(255, 90, 31)',
		focus: 'rgb(255, 110, 56)',
		shBtn: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px',
		shAct: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	}
} as const;

test('V32-11 Settings shell matches V3.2 chrome and omits the Day/Night toggle in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	for (const [key, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme, reducedMotion: 'reduce' });
		if (key === 'day') {
			await page.goto('/app/settings/display');
			await waitForHydration(page);
		}
		await expect(page.locator('html')).toHaveClass(spec.dark ? /dark/ : /^(?!.*dark)/);
		const header = page.locator('.settings-topbar');
		await expect(page.locator('[title*="Day / Night"], #settingsThemeBtn')).toHaveCount(0);
		await expect(header.getByRole('button')).toHaveCount(0);
		await expect(page.locator('.rail-tools button, .sidebar button')).toHaveCount(0);
		await expect(page.locator('.rail-tag')).toHaveText('SEÑAL / V3');
		await expect(page.locator('.settings-location')).toHaveText('Settings / Display');

		const s = await styles(page, {
			sidebar: ['.sidebar', ['width', 'background-color', 'border-right-width', 'border-right-color', 'overflow', 'user-select']],
			railTop: ['.rail-top', ['height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-bottom-width', 'border-bottom-color', 'display', 'align-items', 'justify-content']],
			back: ['.back-button', ['height', 'min-height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'border-top-width', 'border-top-color', 'background-color', 'color', 'font-size', 'font-weight', 'box-shadow']],
			search: ['.settings-search', ['margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-width', 'border-top-color', 'background-color', 'font-size']],
			input: ['.settings-search input', ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'font-family', 'font-size', 'font-weight', 'color']],
			kbd: ['.settings-search kbd', ['margin-right', 'padding-top', 'padding-left', 'border-top-width', 'border-top-color', 'background-color', 'color', 'font-size']],
			heading: ['.rail-heading', ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'color', 'font-family', 'font-size', 'letter-spacing', 'text-transform']],
			nav: ['.nav', ['gap']],
			idle: ['.nav-item:not([aria-current])', ['min-height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'font-size', 'font-weight', 'color', 'background-color']],
			idleNum: ['.nav-item:not([aria-current]) .z-num', ['color', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'width']],
			active: ['.nav-item[aria-current="page"]', ['min-height', 'padding-top', 'padding-left', 'gap', 'background-color', 'color', 'font-weight', 'border-top-width', 'border-top-color', 'box-shadow']],
			activeNum: ['.nav-item[aria-current="page"] .z-num', ['color', 'font-weight']],
			footer: ['.rail-footer', ['padding-top', 'padding-left', 'align-items', 'color', 'font-family', 'font-size', 'font-weight', 'letter-spacing']],
			topbar: ['.settings-topbar', ['height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'display', 'align-items', 'justify-content', 'gap', 'position', 'top', 'z-index', 'background-color', 'border-bottom-width', 'border-bottom-color']],
			location: ['.settings-location', ['display', 'align-items', 'gap', 'color', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform']],
			locationStrong: ['.settings-location strong', ['color', 'font-weight']],
			tools: ['.rail-tools', ['display', 'align-items', 'gap']],
			tag: ['.rail-tag', ['color', 'font-family', 'font-size', 'letter-spacing', 'border-top-width', 'border-top-color', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'white-space']]
		});

		expect(s.sidebar).toEqual({ width: '236px', 'background-color': spec.l1, 'border-right-width': '1px', 'border-right-color': spec.hairline, overflow: 'hidden', 'user-select': 'none' });
		expect(s.railTop).toEqual({ height: '68px', 'padding-top': '0px', 'padding-right': '22px', 'padding-bottom': '0px', 'padding-left': '14px', 'border-bottom-width': '1px', 'border-bottom-color': spec.hairline, display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' });
		expect(s.back).toEqual({ height: '36px', 'min-height': '34px', 'padding-top': '0px', 'padding-right': '12px', 'padding-bottom': '0px', 'padding-left': '12px', gap: '12px', 'border-top-width': '1px', 'border-top-color': spec.btnEdge, 'background-color': spec.l2, color: spec.ink2, 'font-size': '12px', 'font-weight': '400', 'box-shadow': spec.shBtn });
		expect(s.search).toEqual({ 'margin-top': '14px', 'margin-right': '16px', 'margin-bottom': '4px', 'margin-left': '16px', 'padding-top': '0px', 'padding-right': '0px', 'padding-bottom': '0px', 'padding-left': '0px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'background-color': spec.l2, 'font-size': '12.5px' });
		expect(s.input).toMatchObject({ 'padding-top': '8px', 'padding-right': '10px', 'padding-bottom': '8px', 'padding-left': '10px', 'font-size': '12.5px', 'font-weight': '400', color: spec.ink });
		expect(s.input!['font-family']).toContain('Rubik');
		expect(s.kbd).toEqual({ 'margin-right': '8px', 'padding-top': '3px', 'padding-left': '6px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'background-color': spec.l3, color: spec.ink2, 'font-size': '10px' });
		expect(s.heading).toMatchObject({ 'padding-top': '14px', 'padding-right': '18px', 'padding-bottom': '8px', 'padding-left': '18px', color: spec.ink3, 'font-size': '10px', 'text-transform': 'uppercase' });
		expect(s.heading!['font-family']).toContain('JetBrains Mono');
		expect(parseFloat(s.heading!['letter-spacing'])).toBeCloseTo(1.6, 2);
		expect(s.nav).toEqual({ gap: '8px' });
		expect(s.idle).toEqual({ 'min-height': '38px', 'padding-top': '9px', 'padding-right': '12px', 'padding-bottom': '9px', 'padding-left': '12px', gap: '12px', 'font-size': '13px', 'font-weight': '500', color: spec.ink2, 'background-color': 'rgba(0, 0, 0, 0)' });
		expect(s.idleNum).toMatchObject({ color: spec.ink3, 'font-size': '10px', 'font-weight': '500', width: '16px' });
		expect(s.idleNum!['font-family']).toContain('JetBrains Mono');
		expect(parseFloat(s.idleNum!['letter-spacing'])).toBeCloseTo(0.6, 2);
		expect(s.active).toEqual({ 'min-height': '38px', 'padding-top': '9px', 'padding-left': '12px', gap: '12px', 'background-color': spec.signal, color: spec.onSignal, 'font-weight': '700', 'border-top-width': '1px', 'border-top-color': spec.actEdge, 'box-shadow': spec.shAct });
		expect(s.activeNum).toEqual({ color: spec.onSignal, 'font-weight': '700' });
		expect(s.footer).toMatchObject({ 'padding-top': '16px', 'padding-left': '18px', 'align-items': 'flex-end', color: spec.ink3, 'font-size': '9.5px', 'font-weight': '400' });
		expect(s.footer!['font-family']).toContain('JetBrains Mono');
		expect(parseFloat(s.footer!['letter-spacing'])).toBeCloseTo(1.33, 2);
		expect(s.topbar).toEqual({ height: '68px', 'padding-top': '0px', 'padding-right': '36px', 'padding-bottom': '0px', 'padding-left': '36px', display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '16px', position: 'sticky', top: '0px', 'z-index': '6', 'background-color': spec.l0, 'border-bottom-width': '1px', 'border-bottom-color': spec.hairline });
		expect(s.location).toMatchObject({ display: 'flex', 'align-items': 'center', gap: '8px', color: spec.ink3, 'font-size': '10.5px', 'font-weight': '400', 'text-transform': 'uppercase' });
		expect(s.location!['font-family']).toContain('JetBrains Mono');
		expect(parseFloat(s.location!['letter-spacing'])).toBeCloseTo(1.68, 2);
		expect(s.locationStrong).toEqual({ color: spec.ink, 'font-weight': '700' });
		expect(s.tools).toEqual({ display: 'flex', 'align-items': 'center', gap: '10px' });
		expect(s.tag).toMatchObject({ color: spec.ink3, 'font-size': '9.5px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'padding-top': '5px', 'padding-right': '8px', 'padding-bottom': '5px', 'padding-left': '8px', 'white-space': 'nowrap' });
		expect(s.tag!['font-family']).toContain('JetBrains Mono');
		expect(parseFloat(s.tag!['letter-spacing'])).toBeCloseTo(1.14, 2);
		const placeholder = await page.locator('.settings-search input').evaluate((el) => getComputedStyle(el, '::placeholder').color);
		expect(placeholder).toBe(spec.ink3);

		if (captureDir) {
			await page.screenshot({ animations: 'disabled', path: `${captureDir}/v32-11-settings-shell-${key}.png` });
		}

		const search = page.getByRole('textbox', { name: 'Search settings' });
		await search.fill('no-such-setting');
		const empty = page.locator('.search-empty');
		await expect(empty).toHaveText('No matching settings');
		expect(await styles(page, { empty: ['.search-empty', ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'color', 'font-size']] })).toEqual({
			empty: { 'padding-top': '8px', 'padding-right': '14px', 'padding-bottom': '8px', 'padding-left': '14px', color: spec.ink3, 'font-size': '12px' }
		});
		await search.fill('');
		await search.focus();
		expect(await styles(page, { search: ['.settings-search', ['border-top-color', 'outline', 'outline-offset']] })).toEqual({
			search: { 'border-top-color': spec.signal, outline: `${spec.focus} solid 3px`, 'outline-offset': '3px' }
		});
		await search.blur();
	}
});

test('V32-11 D5 Settings shell has no Day/Night control and System follows the OS across reload and navigation', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const colorMode = page.getByRole('group', { name: 'Color mode' });
	const shell = page.locator('.settings-layout');
	await expect(colorMode.getByRole('button')).toHaveText(['System', 'Light', 'Dark']);
	await expect(page.locator('.settings-topbar button, .sidebar button, [title*="Day / Night"], #settingsThemeBtn')).toHaveCount(0);

	await colorMode.getByRole('button', { name: 'Dark', exact: true }).click();
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(shell).toHaveCSS('background-color', themes.night.l0);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('dark');
	await page.reload();
	await waitForHydration(page);
	await expect(colorMode.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(shell).toHaveCSS('background-color', themes.night.l0);

	await colorMode.getByRole('button', { name: 'System', exact: true }).click();
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await expect(shell).toHaveCSS('background-color', themes.day.l0);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('system');

	await page.emulateMedia({ colorScheme: 'dark' });
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(shell).toHaveCSS('background-color', themes.night.l0);
	await expect(page.locator('.sidebar')).toHaveCSS('background-color', themes.night.l1);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('system');
	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(shell).toHaveCSS('background-color', themes.night.l0);
	await expect(colorMode.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');

	const rail = page.getByRole('navigation', { name: 'Settings' });
	await rail.getByRole('link', { name: 'Animations', exact: true }).click();
	await expect(page).toHaveURL(/\/settings\/animations$/);
	await expect(page.locator('.settings-location')).toHaveText('Settings / Animations');
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(shell).toHaveCSS('background-color', themes.night.l0);
	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('html')).toHaveClass(/dark/);
	expect(await page.evaluate(() => localStorage.getItem('colorMode'))).toBe('system');

	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(/\/app$/);
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	const companionTheme = await page.getByRole('button', { name: 'Theme: System', exact: true }).isVisible();
	expect(companionTheme).toBe(true);
	await page.keyboard.press('Escape');
	await page.emulateMedia({ colorScheme: 'light' });
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	await expect(colorMode.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(shell).toHaveCSS('background-color', themes.day.l0);
	const preserved = await page.evaluate(() => ({
		mode: localStorage.getItem('colorMode'),
		dark: document.documentElement.classList.contains('dark')
	}));
	console.log('V32-11 D5', JSON.stringify({ ...preserved, companionTheme }));
});

test('V32-11 PRESERVE Settings navigation, search, keyboard and conditional rows', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ status: 404 }));
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const rail = page.getByRole('navigation', { name: 'Settings' });
	const search = page.getByRole('textbox', { name: 'Search settings' });
	await expect(rail.getByRole('link')).toHaveCount(9);
	await expect(rail.locator('.z-num')).toHaveText(['01', '02', '03', '04', '05', '06', '08', '09', '10']);
	await page.keyboard.press('/');
	await expect(search).toBeFocused();
	await search.fill('voice');
	await expect(rail.getByRole('link')).toHaveCount(1);
	await expect(rail.locator('.z-num')).toHaveText(['05']);
	await expect(rail.getByRole('link', { name: 'TTS', exact: true })).toBeVisible();
	await search.fill('not-a-setting');
	await expect(page.locator('.search-empty')).toHaveText('No matching settings');
	await search.press('Escape');
	await expect(search).toHaveValue('');
	await expect(page).toHaveURL(/\/settings\/display$/);
	await expect(rail.getByRole('link')).toHaveCount(9);
	await search.focus();
	await page.keyboard.press('Tab');
	await expect(rail.getByRole('link', { name: 'Character', exact: true })).toBeFocused();
	await rail.getByRole('link', { name: 'Developer', exact: true }).click();
	await expect(page.locator('.settings-location')).toHaveText('Settings / Developer');
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	const mods = rail.getByRole('link', { name: 'Mods', exact: true });
	await expect(mods.locator('.z-num')).toHaveText('11');
	await expect(rail.locator('.z-num')).toHaveText(['01', '02', '03', '04', '05', '06', '08', '09', '10', '11']);
	await mods.click();
	await expect(page).toHaveURL(/\/settings\/mods$/);
	await expect(mods).toHaveAttribute('aria-current', 'page');
	const breadcrumb = page.locator('.settings-location');
	await expect(breadcrumb).toHaveText('Settings / Mods');
	console.log('V32-11 PRESERVE', JSON.stringify({
		links: await rail.getByRole('link').count(),
		numbers: await rail.locator('.z-num').allTextContents(),
		path: new URL(page.url()).pathname,
		breadcrumb: await breadcrumb.textContent()
	}));
});
