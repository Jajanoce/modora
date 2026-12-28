import { test, expect, type Locator, type Page } from '@playwright/test';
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

async function paint(page: Page, declaration: string) {
	return page.evaluate((css) => {
		const probe = document.createElement('div');
		probe.style.cssText = css;
		document.body.append(probe);
		const style = getComputedStyle(probe);
		const value = { background: style.backgroundColor, border: style.borderTopColor };
		probe.remove();
		return value;
	}, declaration);
}

async function centerHitsControl(control: Locator) {
	await control.hover();
	const box = await control.boundingBox();
	expect(box, 'control has no box').not.toBeNull();
	const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
	const detail = await control.evaluate((el, point) => {
		const hit = document.elementFromPoint(point.x, point.y);
		return {
			ok: !!hit && (hit === el || el.contains(hit)),
			hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 80)}` : 'null',
			point
		};
	}, point);
	expect(detail, JSON.stringify(detail)).toMatchObject({ ok: true });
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

async function openMods(page: Page) {
	await stubMods(page);
	await openApp(page);
	await page.goto('/app/settings/developer');
	await waitForHydration(page);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Import package', exact: true })).toBeEnabled();
}

test('H4 purge-danger hover keeps the error fill', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openMods(page);
	await page.getByRole('textbox', { name: 'Uninstalled mod ID' }).fill('local.removed');
	await page.getByRole('button', { name: 'Review data purge', exact: true }).click();
	const purge = page.getByRole('button', { name: 'Permanently purge data', exact: true });
	await expect(purge).toBeEnabled();
	const errorFill = (await paint(page, 'background: var(--color-error-fill)')).background;
	await purge.hover();
	await expect(purge).toHaveCSS('background-color', errorFill);
});

test('H4 Mods .z-btn hover keeps the softened border contrast', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openMods(page);
	const button = page.getByRole('button', { name: 'Import package', exact: true });
	const edge = await tokens(page);
	const hoverEdge = (await paint(page, 'border-top: 1px solid var(--btn-hover-edge)')).border;
	expect(hoverEdge).not.toBe(edge.btnEdge);
	await button.hover();
	await expect(button).toHaveCSS('border-top-color', hoverEdge);
});

test('H4 companion stats close hover does not gain a visible border', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openApp(page);
	await page.getByRole('button', { name: 'Companion stats', exact: true }).click();
	const close = page.getByRole('button', { name: 'Close companion stats', exact: true });
	await expect(close).toBeVisible();
	await close.hover();
	await expect(close).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
});

test('H4 Import package, Open Screen and Reset to default are the hit target and act', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await openMods(page);
	const importPackage = page.getByRole('button', { name: 'Import package', exact: true });
	await centerHitsControl(importPackage);
	await importPackage.click();
	await expect(page.getByRole('region', { name: 'Import local package', exact: true })).toBeVisible();

	const openScreen = page.getByRole('link', { name: 'Open Screen →', exact: true });
	await centerHitsControl(openScreen);
	await openScreen.click();
	await expect(page).toHaveURL(/\/app\/settings\/mods\/local\.custom-ui$/);

	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const prompt = page.getByRole('textbox', { name: 'System prompt', exact: true });
	await prompt.fill('custom framing');
	const reset = page.getByRole('button', { name: 'Reset to default', exact: true });
	await expect(reset).toBeVisible();
	await centerHitsControl(reset);
	await reset.click();
	const dialog = page.getByRole('dialog', { name: 'Reset system prompt?' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(prompt).toHaveValue('');
	await expect(page.getByRole('button', { name: 'Start from default', exact: true })).toBeVisible();
});
