import { test, expect } from '@playwright/test';
import { openApp, waitForHydration, snap } from './helpers';

test('photo controls share switches and slider fill follows edits and resets', { tag: '@avatar' }, async ({ page }) => {
	// Leave time for scene screenshots on CI's software renderer.
	test.setTimeout(90_000);
	await openApp(page);
	await page.getByRole('button', { name: 'Open photo mode', exact: true }).click();
	const panel = page.getByRole('region', { name: 'Photo mode', exact: true });
	await expect(panel).toBeVisible();
	await panel.getByRole('tab', { name: 'Camera', exact: true }).click();
	const grid = panel.getByRole('switch', { name: 'Thirds grid', exact: true });
	await grid.check();
	await expect(grid).toBeChecked();
	const tracking = panel.getByRole('switch', { name: 'Look at camera', exact: true });
	await tracking.uncheck();
	await expect(tracking).not.toBeChecked();
	const lens = panel.getByRole('slider', { name: 'Field of view', exact: true });
	const initial = await lens.inputValue();
	const initialFill = await lens.evaluate(el => el.style.getPropertyValue('--settings-slider-progress'));
	await lens.focus();
	await lens.press('ArrowRight');
	expect(Number(await lens.inputValue())).toBe(Number(initial) + 1);
	expect(await lens.evaluate(el => el.style.getPropertyValue('--settings-slider-progress'))).not.toBe(initialFill);
	await panel.getByRole('button', { name: 'Reset framing', exact: true }).click();
	await expect(lens).toHaveValue(initial);
	expect(await lens.evaluate(el => el.style.getPropertyValue('--settings-slider-progress'))).toBe(initialFill);
	await snap(page, 'photo-camera-controls.png');
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	const warm = panel.getByRole('button', { name: 'Warm', exact: true });
	await warm.click();
	await expect(warm).toHaveAttribute('aria-pressed', 'true');
	const cool = panel.getByRole('button', { name: 'Cool', exact: true });
	await cool.focus();
	await cool.press('Space');
	await expect(cool).toHaveAttribute('aria-pressed', 'true');
	await expect(warm).toHaveAttribute('aria-pressed', 'false');
	await panel.getByRole('button', { name: 'Polaroid', exact: true }).click();
	await panel.getByRole('tab', { name: 'Camera', exact: true }).click();
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'Cool', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(panel.getByRole('button', { name: 'Polaroid', exact: true })).toHaveAttribute('aria-pressed', 'true');
	const options = panel.locator('.tab-content');
	await expect.poll(() => options.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	const swatch = panel.getByRole('group', { name: 'Background', exact: true }).getByRole('button').first();
	const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
	const size = (await swatch.boundingBox())!;
	expect(Math.round(size.width)).toBe(coarse ? 44 : 34);
	expect(Math.round(size.height)).toBe(coarse ? 44 : 34);
	await snap(page, 'photo-scene-controls.png');
	const vignette = panel.getByRole('switch', { name: 'Vignette', exact: true });
	await vignette.check();
	await expect(vignette).toBeChecked();
	await vignette.uncheck();
	await expect(vignette).not.toBeChecked();
	await panel.getByRole('button', { name: 'Snap', exact: true }).click();
	await expect(panel.getByRole('status')).toHaveText('Photo saved', { timeout: 20_000 });
	await panel.getByRole('button', { name: 'Collapse panel', exact: true }).click();
	const reopen = page.getByRole('button', { name: 'Open photo controls', exact: true });
	await expect(reopen).toBeFocused();
	await reopen.click();
	await expect(panel.getByRole('button', { name: 'Collapse panel', exact: true })).toBeFocused();
	await panel.getByRole('button', { name: 'Exit photo mode', exact: true }).click();
	await expect(panel).toHaveCount(0);
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
});

test('model search keeps text input and Escape returns focus to its trigger', async ({ page }) => {
	await page.route('**/api/providers/models', route => route.fulfill({ json: {
		models: [{ id: 'gpt-4o', name: 'GPT-4o' }, { id: 'gpt-4o-mini', name: 'GPT-4o mini' }]
	} }));
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await page.getByRole('switch', { name: 'Chat (LLM)', exact: true }).check();
	await page.locator('.dropdown-trigger').click();
	await page.getByRole('menuitem', { name: 'OpenAI', exact: true }).click();
	const apiKey = page.getByLabel('API Key', { exact: true });
	await apiKey.fill('test-only-key');
	await apiKey.press('Tab');
	const trigger = page.locator('.model-dropdown-trigger');
	await expect(trigger).toContainText('GPT-4o');
	await expect(trigger).toBeEnabled();
	await trigger.click();
	const search = page.getByRole('textbox', { name: 'Search models', exact: true });
	await search.fill('mini');
	await expect(search).toHaveValue('mini');
	await expect(page.getByRole('menuitem', { name: 'GPT-4o mini', exact: true })).toBeVisible();
	await snap(page, 'model-search.png');
	await search.press('Escape');
	await expect(page.getByRole('menu')).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await expect(page).toHaveURL(/settings\/llm$/);
	await trigger.click();
	await expect(search).toHaveValue('');
	await page.getByRole('menuitem', { name: 'GPT-4o mini', exact: true }).click();
	await expect(trigger).toHaveText('GPT-4o mini');
});

for (const mode of ['light', 'dark'] as const) {
	test(`T9a-fix ${mode}: shared stamp, square corners and button relief`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' });
		await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, route => route.abort());
		await page.addInitScript(() => {
			(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
		});
		// Exercise the shared CSS without Settings' own dialog button rules.
		await page.goto('/overlay');
		await waitForHydration(page);
		await page.addStyleTag({ content: `
			.t9a-fixture { position: fixed; top: 20px; left: 20px; z-index: 10000; }
			.t9a-corner::before { content: ''; border-radius: 50%; }
			html .t9a-fixture .btn-primary:not(:disabled) { box-shadow: none; }
		` });
		await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `
			<div class="t9a-fixture z-character-dialog">
				<button type="button" class="z-stamp" role="switch" aria-checked="false"><span class="z-stamp__shadow"><span class="z-stamp__frame"><span class="z-stamp__face">Stamp</span></span></span></button>
				<button class="z-btn" type="button">Edge</button>
				<div class="z-card"></div>
				<div class="clone-modal ui-dialog z-card"></div>
				<div class="t9a-corner" style="border-radius: 50%"></div>
				<svg width="20" height="20" style="border-radius: 50%"><circle r="10" cx="10" cy="10" style="border-radius: 50%"/></svg>
				<button class="btn">Dialog action</button>
				<button class="btn-primary">Locally styled action</button>
			</div>
		`));
		const fixture = page.locator('.t9a-fixture');
		const plate = mode === 'dark' ? 'rgb(58, 57, 51)' : 'rgb(184, 179, 164)';
		const seam = mode === 'dark' ? 'rgb(10, 10, 9)' : 'rgb(22, 22, 21)';
		await expect.soft(fixture.locator('svg')).toHaveCSS('border-radius', '50%');
		await expect.soft(fixture.locator('circle')).toHaveCSS('border-radius', '50%');
		const corner = fixture.locator('.t9a-corner');
		await expect.soft(corner).toHaveCSS('border-radius', '0px');
		expect.soft(await corner.evaluate(el => getComputedStyle(el, '::before').borderRadius)).toBe('0px');
		const edge = mode === 'dark' ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)';
		const cardShadow = mode === 'dark' ? `${plate} 5px 5px 0px 0px` : `${plate} 5px 5px 0px 0px, ${seam} 6px 6px 0px 0px`;
		const btnEdge = mode === 'dark' ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)';
		const btnShadow = mode === 'dark' ? `${plate} 3px 3px 0px 0px` : `${plate} 3px 3px 0px 0px, ${seam} 4px 4px 0px 0px`;
		const stamp = fixture.locator('.z-stamp');
		await expect.soft(stamp).toHaveCSS('box-shadow', btnShadow);
		await expect.soft(stamp).toHaveCSS('filter', 'none');
		await expect.soft(stamp).toHaveCSS('clip-path', 'none');
		await expect.soft(stamp).toHaveCSS('border-radius', '0px');
		await expect.soft(stamp).toHaveCSS('border-top-width', '1px');
		await expect.soft(stamp).toHaveCSS('border-right-width', '1px');
		await expect.soft(stamp).toHaveCSS('border-bottom-width', '1px');
		await expect.soft(stamp).toHaveCSS('border-left-width', '1px');
		await expect.soft(stamp).toHaveCSS('border-top-style', 'solid');
		await expect.soft(stamp).toHaveCSS('border-top-color', btnEdge);
		await expect.soft(stamp).toHaveCSS('border-right-color', btnEdge);
		await expect.soft(stamp).toHaveCSS('border-bottom-color', btnEdge);
		await expect.soft(stamp).toHaveCSS('border-left-color', btnEdge);
		await expect.soft(fixture.locator('.z-stamp__shadow')).toHaveCSS('filter', 'none');
		await expect.soft(fixture.locator('.z-stamp__frame')).toHaveCSS('clip-path', 'none');
		await expect.soft(fixture.locator('.z-stamp__face')).toHaveCSS('clip-path', 'none');
		const edgeButton = fixture.locator('.z-btn');
		await expect.soft(edgeButton).toHaveCSS('box-shadow', btnShadow);
		await expect.soft(edgeButton).toHaveCSS('border-top', `1px solid ${btnEdge}`);
		await expect.soft(edgeButton).toHaveCSS('border-right-color', btnEdge);
		await expect.soft(edgeButton).toHaveCSS('border-bottom-color', btnEdge);
		await expect.soft(edgeButton).toHaveCSS('border-left-color', btnEdge);
		await edgeButton.focus();
		await expect.soft(edgeButton).toHaveCSS('outline-style', 'solid');
		await expect.soft(edgeButton).toHaveCSS('outline-width', '3px');
		const card = fixture.locator('.z-card:not(.ui-dialog)');
		await expect.soft(card).toHaveCSS('box-shadow', cardShadow);
		await expect.soft(card).toHaveCSS('border-top-color', edge);
		await expect.soft(card).toHaveCSS('margin-right', '5px');
		await expect.soft(card).toHaveCSS('margin-bottom', '5px');
		const cloneCard = fixture.locator('.clone-modal.ui-dialog.z-card');
		await expect.soft(cloneCard).toHaveCSS('box-shadow', cardShadow);
		await expect.soft(cloneCard).toHaveCSS('border-top-color', edge);
		const button = fixture.locator('.btn');
		await expect.soft(button).toHaveCSS('box-shadow', mode === 'dark' ? `${plate} 3px 3px 0px 0px` : `${plate} 3px 3px 0px 0px, ${seam} 4px 4px 0px 0px`);
		await expect.soft(fixture.locator('.btn-primary')).toHaveCSS('box-shadow', 'none');
		// Force the CSS state independently of Overlay onboarding or hit testing.
		const cdp = await page.context().newCDPSession(page);
		try {
			await cdp.send('DOM.enable');
			await cdp.send('CSS.enable');
			const { root } = await cdp.send('DOM.getDocument');
			const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.t9a-fixture .btn' });
			await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
			await expect.soft(button).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 3, 3)');
			await expect.soft(button).toHaveCSS('box-shadow', 'none');
		} finally {
			await cdp.detach();
		}
	});

	test(`T9a ${mode}: button press and selected segment relief`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		const button = page.getByRole('button', { name: 'Increase typing delay' });
		const selected = page.getByRole('button', { name: 'System', exact: true });
		const plate = mode === 'dark' ? 'rgb(58, 57, 51)' : 'rgb(184, 179, 164)';
		const seam = mode === 'dark' ? 'rgb(10, 10, 9)' : 'rgb(22, 22, 21)';
		await expect(selected).toHaveAttribute('aria-pressed', 'true');
		await expect.soft(selected).toHaveCSS('box-shadow', mode === 'dark' ? `${plate} 2px 2px 0px 0px` : `${plate} 2px 2px 0px 0px, ${seam} 3px 3px 0px 0px`);
		await expect.soft(button).toHaveCSS('box-shadow', mode === 'dark' ? `${plate} 3px 3px 0px 0px` : `${plate} 3px 3px 0px 0px, ${seam} 4px 4px 0px 0px`);
		const dir = process.env.MODORA_SETTINGS_CAPTURES;
		const capture = async (state: string, omitBackground = false) => {
			if (dir) await page.screenshot({ path: `${dir}/${mode}-${state}.png`, omitBackground });
		};
		await capture('display-normal');
		await button.hover();
		await capture('display-hover');
		await page.mouse.down();
		try {
			await expect.soft(button).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 3, 3)');
			await expect.soft(button).toHaveCSS('box-shadow', 'none');
			await capture('display-pressed');
		} finally {
			await page.mouse.up();
		}
		await selected.focus();
		await page.keyboard.press('Tab');
		await capture('display-focus');
		if (dir) {
			await page.goto('/app/settings/llm');
			await waitForHydration(page);
			await capture('settings-llm');
			await page.goto('/overlay');
			await waitForHydration(page);
			await capture('overlay', true);
		}
	});
}
