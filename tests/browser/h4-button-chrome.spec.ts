import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

async function tokens(page: Page) {
	return page.evaluate(() => {
		const probe = document.createElement('div');
		probe.style.cssText = 'position:absolute;border:1px solid var(--btn-edge);background:var(--control-hover);color:var(--color-signal)';
		const accent = document.createElement('div');
		accent.style.cssText = 'position:absolute;border:1px solid var(--accent)';
		const danger = document.createElement('div');
		danger.style.cssText = 'position:absolute;border:1px solid var(--danger-edge)';
		document.body.append(probe, accent, danger);
		const read = (el: HTMLElement) => getComputedStyle(el);
		const value = {
			btnEdge: read(probe).borderTopColor,
			hover: read(probe).backgroundColor,
			signal: read(probe).color,
			accent: read(accent).borderTopColor,
			danger: read(danger).borderTopColor
		};
		probe.remove();
		accent.remove();
		danger.remove();
		return value;
	});
}

test('H4 Settings neutral .btn is 1px --btn-edge; primary and danger stay; .z-btn hover is a button', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	await expect(page.locator('html')).toHaveClass(/dark/);
	const edge = await tokens(page);

	const neutral = page.getByRole('button', { name: 'Start from default', exact: true });
	await expect(neutral).toBeVisible();
	await expect(neutral).toHaveCSS('border-top-width', '1px');
	await expect(neutral).toHaveCSS('border-right-width', '1px');
	await expect(neutral).toHaveCSS('border-bottom-width', '1px');
	await expect(neutral).toHaveCSS('border-left-width', '1px');
	await expect(neutral).toHaveCSS('border-top-style', 'solid');
	await expect(neutral).toHaveCSS('border-top-color', edge.btnEdge);
	await expect(neutral).toHaveCSS('user-select', 'none');
	expect(await neutral.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-user-select'))).toBe('none');

	await page.getByRole('button', { name: 'Add Custom', exact: true }).click();
	const closeUpload = page.getByRole('button', { name: 'Close model upload', exact: true });
	await expect(closeUpload).toBeVisible();
	await expect(closeUpload).toHaveCSS('border-top-width', '1px');
	await expect(closeUpload).toHaveCSS('border-top-color', edge.btnEdge);
	await closeUpload.click();
	await expect(closeUpload).toBeHidden();

	await page.goto('/app/settings/developer');
	await waitForHydration(page);
	const primary = page.locator('label.btn-primary', { hasText: 'Upload VRM' });
	const danger = page.getByRole('button', { name: 'Reset All', exact: true });
	await expect(primary).toHaveCSS('border-top-width', '1px');
	await expect(primary).toHaveCSS('border-top-color', edge.accent);
	await expect(danger).toHaveCSS('border-top-width', '1px');
	await expect(danger).toHaveCSS('border-top-color', edge.danger);
	expect(edge.danger).not.toBe(edge.btnEdge);

	await page.evaluate(() => {
		document.body.insertAdjacentHTML('beforeend', `
			<div class="h4-fixture" style="position:fixed;top:12px;right:12px;z-index:10000;display:flex;gap:8px">
				<button class="z-btn" type="button">Hover</button>
				<a class="z-btn" href="#h4-link">Link</a>
				<button class="z-btn z-btn--signal" type="button">Signal</button>
				<div class="z-settings-detail"><div class="segmented-control"><button type="button" aria-pressed="true">Selected</button></div></div>
			</div>
		`);
	});
	const hover = page.locator('.h4-fixture > .z-btn').first();
	const link = page.locator('.h4-fixture > a.z-btn');
	const signal = page.locator('.h4-fixture > .z-btn--signal');
	const selected = page.locator('.h4-fixture .segmented-control > button');
	const resting = await hover.evaluate((el) => getComputedStyle(el).backgroundColor);
	await expect(link).toHaveCSS('text-decoration-line', 'none');
	await hover.hover();
	await expect(hover).toHaveCSS('text-decoration-line', 'none');
	await expect(hover).toHaveCSS('background-color', edge.hover);
	expect(edge.hover).not.toBe(resting);
	const restingEdge = await hover.evaluate((el) => {
		el.blur();
		return getComputedStyle(el).borderTopColor;
	});
	expect(restingEdge).not.toBe(edge.btnEdge);
	await link.hover();
	await expect(link).toHaveCSS('text-decoration-line', 'none');
	await expect(hover).toHaveCSS('user-select', 'none');
	expect(await hover.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-user-select'))).toBe('none');
	await signal.hover();
	await expect(signal).toHaveCSS('background-color', edge.signal);
	await expect(signal).toHaveCSS('text-decoration-line', 'none');
	await expect(selected).toHaveCSS('border-top-color', edge.btnEdge);
});
