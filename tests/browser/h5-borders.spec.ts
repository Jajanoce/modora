import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const themes = {
	light: {
		scheme: 'light' as const,
		zInk: 'rgb(22, 22, 21)',
		inEdge: 'rgb(22, 22, 21)',
		btnEdge: 'rgb(22, 22, 21)',
		actEdge: 'rgb(22, 22, 21)',
		signal: 'rgb(255, 90, 31)',
		shBtn: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		shSeg: 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px'
	},
	dark: {
		scheme: 'dark' as const,
		zInk: 'rgb(207, 203, 194)',
		inEdge: 'rgba(236, 234, 228, 0.16)',
		btnEdge: 'rgb(60, 59, 54)',
		actEdge: 'rgb(255, 90, 31)',
		signal: 'rgb(255, 90, 31)',
		shBtn: 'rgb(58, 57, 51) 3px 3px 0px 0px',
		shSeg: 'rgb(58, 57, 51) 2px 2px 0px 0px'
	}
};

async function paint(page: Page, declaration: string) {
	return page.evaluate((css) => {
		const probe = document.createElement('div');
		probe.style.cssText = css;
		document.body.append(probe);
		const style = getComputedStyle(probe);
		const value = {
			borderTopWidth: style.borderTopWidth,
			borderTopStyle: style.borderTopStyle,
			borderTopColor: style.borderTopColor,
			background: style.backgroundColor,
			boxShadow: style.boxShadow
		};
		probe.remove();
		return value;
	}, declaration);
}

async function stubMods(page: Page) {
	await page.addInitScript(() => {
		const mods = [{
			id: 'local.custom-ui', version: '2.1.0', active: true, kind: 'screens', uiEntry: 'ui/index.html',
			capabilities: ['ui.screens'], settings: {}, disabled: null,
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' }
		}];
		Object.assign(window, {
			isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback: () => 1,
				async invoke(command: string) {
					if (command === 'plugin:event|listen') return 1;
					if (command === 'mod_host_list') return { revision: 4, mods: structuredClone(mods) };
					return undefined;
				}
			}
		});
	});
}

async function borderOf(locator: Locator) {
	return locator.evaluate((el) => {
		const style = getComputedStyle(el);
		return { width: style.borderTopWidth, style: style.borderTopStyle, color: style.borderTopColor };
	});
}

async function trackOf(locator: Locator) {
	return locator.evaluate((el) => {
		const style = getComputedStyle(el, '::before');
		return {
			width: style.borderTopWidth,
			style: style.borderTopStyle,
			color: style.borderTopColor,
			background: style.backgroundColor
		};
	});
}

for (const [mode, theme] of Object.entries(themes)) {
	test(`H5 borders and shadows stay visible and drop hard ink (${mode})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await stubMods(page);
		await openApp(page);
		await expect(page.locator('html')).toHaveClass(mode === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);

		const btnShadow = await paint(page, 'box-shadow: var(--sh-btn)');
		const segShadow = await paint(page, 'box-shadow: var(--sh-seg)');
		expect(btnShadow.boxShadow).toBe(theme.shBtn);
		expect(segShadow.boxShadow).toBe(theme.shSeg);
		expect(btnShadow.boxShadow).not.toContain('inset');
		expect(segShadow.boxShadow).not.toContain('inset');
		if (mode === 'dark') {
			expect(btnShadow.boxShadow).not.toContain('4px 4px');
			expect(segShadow.boxShadow).not.toContain('3px 3px');
		}

		await page.goto('/app/settings/memory');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible();
		for (const name of ['Expand graph', 'About you', 'Relationship', 'Shared', 'Reset view']) {
			const button = page.getByRole('button', { name, exact: true });
			await expect(button).toHaveCSS('border-top-width', '1px');
			await expect(button).toHaveCSS('border-top-style', 'solid');
			await expect(button).toHaveCSS('border-top-color', theme.btnEdge);
			if (mode === 'dark') expect((await borderOf(button)).color).not.toBe(theme.zInk);
		}
		await page.evaluate(() => {
			document.body.insertAdjacentHTML('beforeend', '<button class="btn btn-secondary h5-secondary" type="button">Secondary</button>');
		});
		const secondary = page.locator('.h5-secondary');
		await expect(secondary).toHaveCSS('border-top-width', '1px');
		await expect(secondary).toHaveCSS('border-top-style', 'solid');
		await expect(secondary).toHaveCSS('border-top-color', theme.btnEdge);

		await page.goto('/app/settings/llm');
		await waitForHydration(page);
		const sw = page.getByRole('switch', { name: 'Chat (LLM)', exact: true });
		await expect(sw).toBeVisible();
		if (await sw.getAttribute('data-state') === 'checked') await sw.click();
		await expect(sw).toHaveAttribute('data-state', 'unchecked');
		const unchecked = await trackOf(sw);
		expect(unchecked).toMatchObject({ width: '1px', style: 'solid', color: theme.inEdge });
		if (mode === 'dark') expect(unchecked.color).not.toBe(theme.zInk);
		const thumb = sw.locator('.ui-switch-thumb');
		await expect(thumb).toHaveCSS('border-top-width', '0px');
		await expect(thumb).toHaveCSS('border-right-width', '0px');
		await expect(thumb).toHaveCSS('border-bottom-width', '0px');
		await expect(thumb).toHaveCSS('border-left-width', '0px');
		await sw.click();
		await expect(sw).toHaveAttribute('data-state', 'checked');
		const checked = await trackOf(sw);
		expect(checked).toMatchObject({ width: '1px', style: 'solid', color: theme.actEdge, background: theme.signal });
		if (mode === 'dark') expect(checked.color).not.toBe(theme.zInk);
		await expect(thumb).toHaveCSS('border-top-width', '0px');

		await page.evaluate(() => {
			const host = document.querySelector('.llm-page');
			host?.insertAdjacentHTML('beforeend', `
				<div class="h5-families">
					<input class="z-field__input" aria-label="H5 field" />
					<span class="z-num">1</span>
					<button class="z-chip" type="button">chip</button>
					<div class="z-card"></div>
					<div class="llm-advanced-params"></div>
					<button class="ui-select-trigger" data-state="open" hidden type="button"></button>
					<div class="ui-select-content"></div>
					<div class="z-settings-developer"><section class="section"><h3>Badge</h3></section></div>
				</div>
			`);
		});
		const families = page.locator('.h5-families');
		const field = families.locator('.z-field__input');
		const num = families.locator('.z-num');
		const chip = families.locator('.z-chip');
		const card = families.locator('.z-card');
		const advanced = families.locator('.llm-advanced-params');
		const popup = families.locator('.ui-select-content');
		const badge = families.locator('h3');
		for (const control of [field, num, chip, advanced]) {
			await expect(control).toHaveCSS('border-top-width', '1px');
			await expect(control).toHaveCSS('border-top-style', 'solid');
			await expect(control).toHaveCSS('border-top-color', theme.inEdge);
			if (mode === 'dark') expect((await borderOf(control)).color).not.toBe(theme.zInk);
		}
		await expect(card).toHaveCSS('border-top-style', 'solid');
		await expect(card).toHaveCSS('border-top-color', theme.btnEdge);
		if (mode === 'dark') expect((await borderOf(card)).color).not.toBe(theme.zInk);
		await expect(popup).toHaveCSS('border-top-width', '1px');
		await expect(popup).toHaveCSS('border-top-color', theme.inEdge);
		if (mode === 'dark') expect((await borderOf(popup)).color).not.toBe(theme.zInk);
		const badgeBorder = await badge.evaluate((el) => {
			const style = getComputedStyle(el, '::before');
			return { width: style.borderTopWidth, style: style.borderTopStyle, color: style.borderTopColor };
		});
		expect(badgeBorder).toMatchObject({ width: '1px', style: 'solid', color: theme.inEdge });
		if (mode === 'dark') expect(badgeBorder.color).not.toBe(theme.zInk);
		expect(theme.inEdge).not.toBe('rgba(0, 0, 0, 0)');
		expect(theme.btnEdge).not.toBe('rgba(0, 0, 0, 0)');

		await page.goto('/app/settings/developer');
		await waitForHydration(page);
		await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
		await page.getByRole('link', { name: 'Mods', exact: true }).click();
		await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible();
		const modId = page.getByRole('textbox', { name: 'Uninstalled mod ID' });
		await expect(modId).toHaveCSS('border-top-width', '1px');
		await expect(modId).toHaveCSS('border-top-style', 'solid');
		await expect(modId).toHaveCSS('border-top-color', theme.inEdge);
		if (mode === 'dark') expect((await borderOf(modId)).color).not.toBe(theme.zInk);
	});
}
