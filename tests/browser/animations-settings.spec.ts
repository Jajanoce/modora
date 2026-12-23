import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// Settings → Animations captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9Q_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

for (const theme of ['light', 'dark'] as const) {
	test(`T9q Animations composes the real numbered sections in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page);
		await page.goto('/app/settings/animations');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'Animations', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p').first()).toHaveText('Choose what the character does when nothing is happening.');
		const frame = page.locator('.animations-page');
		await expect(frame).toHaveCSS('max-width', '1040px');
		const grid = frame.locator('.animation-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(3);
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		for (const [i, title] of ['Base behavior', 'Your animations', 'Built-in emotes'].entries()) {
			const section = sections.nth(i);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(card).toHaveCount(1);
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			const index = await heading.evaluate((el) => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color];
			});
			expect.soft(index).toEqual(['counter(settings-card, decimal-leading-zero) / ""', dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)']);
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			const header = (await section.locator(':scope > header').boundingBox())!;
			const cardBox = (await card.boundingBox())!;
			expect.soft(header.y).toBeLessThan(cardBox.y);
			await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(card).toHaveCSS('background-color', paper);
		}
		const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		const [base, yours, builtins] = boxes;
		expect.soft(yours.left - base.right).toBe(28);
		expect.soft(yours.top).toBe(base.top);
		expect.soft(builtins.left).toBe(base.left);
		expect.soft(builtins.top).toBeGreaterThan(base.bottom);
		expect(Math.round(builtins.width)).toBe(Math.round(yours.right - base.left));
		// Header actions sit outside the flat card, aligned to its right edge.
		const upload = sections.nth(1).getByRole('button', { name: 'Upload', exact: true });
		const uploadBox = (await upload.boundingBox())!;
		const yourCard = (await sections.nth(1).locator(':scope > .settings-group').boundingBox())!;
		expect.soft(uploadBox.y + uploadBox.height).toBeLessThanOrEqual(yourCard.y);
		expect.soft(Math.abs(uploadBox.x + uploadBox.width - (yourCard.x + yourCard.width))).toBeLessThanOrEqual(1);
		await expect(sections.nth(1).locator(':scope > header')).toContainText('0 FILES');
		await expect(sections.nth(2).locator(':scope > header')).toContainText('7 CLIPS');
		await capture(page, `animations-${theme}`);

		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const narrow = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(narrow[1].top).toBeGreaterThan(narrow[0].top);
		expect(narrow[2].top).toBeGreaterThan(narrow[1].top);
		await capture(page, `animations-narrow-${theme}`);
	});
}

test('T9q Animations controls use the V3 check grid, field labels and list rows', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	const base = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Base behavior', exact: true }) });
	const baseCard = base.locator(':scope > .settings-group');
	const fieldLabel = baseCard.locator('.field-label').first();
	await expect(fieldLabel).toHaveText('Idle pool');
	await expect(fieldLabel).toHaveCSS('text-transform', 'uppercase');
	await expect(fieldLabel).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(fieldLabel).toHaveCSS('font-size', '10px');
	await expect(fieldLabel).toHaveCSS('color', 'rgb(127, 123, 114)');
	const checkGrid = baseCard.locator('.check-grid');
	const columns = await checkGrid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
	expect(columns).toBe(3);
	const checks = checkGrid.locator('.sq-check');
	await expect(checks).toHaveCount(5);
	const boxes = checks.locator('.box');
	await expect(boxes).toHaveCount(5);
	for (const i of [0, 1, 4]) {
		await expect(boxes.nth(i)).toHaveCSS('width', '18px');
		await expect(boxes.nth(i)).toHaveCSS('height', '18px');
		await expect(boxes.nth(i)).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(boxes.nth(i)).toHaveCSS('border-top-color', 'rgb(22, 22, 21)');
	}
	// Unchecking one keeps the other four and paints the empty square with the L3 track.
	await checks.first().click();
	await page.mouse.move(0, 0);
	await expect(boxes.first()).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(boxes.nth(1)).toHaveCSS('background-color', 'rgb(255, 90, 31)');
	const divider = baseCard.locator('.card-divider');
	await expect(divider).toHaveCSS('border-top-width', '1px');
	await expect(divider).toHaveCSS('border-top-color', 'rgba(22, 22, 21, 0.16)');
	await expect(base.getByRole('button', { name: 'Thinking animation' })).toHaveCSS('border-radius', '0px');

	const builtins = page.locator('.settings-section').filter({ has: page.getByRole('heading', { name: 'Built-in emotes', exact: true }) });
	const rows = builtins.locator('.anim-row');
	await expect(rows).toHaveCount(7);
	await expect(rows.first()).toHaveCSS('padding-top', '0px');
	await expect(rows.nth(1)).toHaveCSS('border-top-width', '1px');
	await expect(rows.nth(1)).toHaveCSS('border-top-style', 'solid');
	await expect(rows.nth(1)).toHaveCSS('border-top-color', 'rgba(22, 22, 21, 0.16)');
	const title = rows.first().locator('.anim-title');
	await expect(title).toHaveText('Show Full Body');
	await expect(title).toHaveCSS('font-family', /^Rubik/);
	await expect(title).toHaveCSS('font-size', '13px');
	await expect(title).toHaveCSS('color', 'rgb(22, 22, 21)');
	const meta = rows.first().locator('.duration');
	await expect(meta).toHaveText('vrma_01');
	await expect(meta).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(meta).toHaveCSS('font-size', '11.5px');
	await expect(meta).toHaveCSS('color', 'rgb(127, 123, 114)');
	await expect(rows.first().getByRole('button', { name: 'Play Show Full Body' })).toHaveCSS('border-radius', '0px');
	const hint = rows.first().locator('.anim-hint');
	await expect(hint).toHaveText('Companion can use');
	await expect(hint).toHaveCSS('font-size', '12px');
	await expect(hint).toHaveCSS('color', 'rgb(127, 123, 114)');
	const empty = page.locator('.empty');
	await expect(empty).toBeVisible();
	await expect(empty).toHaveCSS('border-top-style', 'dashed');
	await expect(empty).toContainText('No custom animations');

	// Night palette: the empty square uses the dark L3 track and in-edge border.
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(boxes.first()).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await checks.nth(1).click();
	await page.mouse.move(0, 0);
	await expect(boxes.nth(1)).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await expect(boxes.nth(1)).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.16)');
	await expect(boxes.nth(1).locator('xpath=../span[2]')).toHaveCSS('color', 'rgb(168, 165, 155)');
	await expect(boxes.nth(2).locator('xpath=../span[2]')).toHaveCSS('color', 'rgb(236, 234, 228)');
	await expect(rows.first().locator('.anim-title')).toHaveCSS('color', 'rgb(236, 234, 228)');
});

test('T9q Animations preserves preview playback and upload', async ({ page }) => {
	await openApp(page);
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Play Greeting', exact: true }).click();
	await expect(page).toHaveURL(/\/app$/);
	await expect.poll(() => page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		return (await import(/* @vite-ignore */ path)).vrmStore.currentAnimation;
	})).toBe('/animations/VRMA_02.vrma');

	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	const input = page.locator('input[type="file"][accept=".vrma"]');
	await expect(input).toHaveCount(1);
	await input.setInputFiles({ name: 'broken.vrma', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) });
	await expect(page.getByRole('alert')).toHaveText('That file is empty.');
	await expect(page.getByRole('button', { name: 'Upload', exact: true })).toBeEnabled();
	await expect(page.locator('.anim-row')).toHaveCount(7);
});

test('T9q custom animation deletion asks for confirmation and keeps the row on cancel', async ({ page }) => {
	const captureDir = process.env.MODORA_V32_3_CAPTURES;
	await openApp(page); await page.goto('/app/settings/animations'); await waitForHydration(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/animation-library.svelte.ts'; const { animationLibraryStore } = await import(/* @vite-ignore */ path);
		await animationLibraryStore.ready;
		const buffer = await (await fetch('/animations/VRMA_02.vrma')).arrayBuffer();
		await animationLibraryStore.addFromFile(new File([buffer], 'Test sway.vrma', { type: 'application/octet-stream' }));
	});
	const row = page.locator('.anim-row').filter({ has: page.getByRole('button', { name: 'Delete Test sway', exact: true }) });
	await expect(row).toHaveCount(1);
	const trigger = row.getByRole('button', { name: 'Delete Test sway', exact: true });
	await trigger.click();
	const dialog = page.getByRole('dialog', { name: 'Delete "Test sway"?' });
	await expect(dialog).toBeVisible(); await expect(dialog).toContainText("This can't be undone.");
	await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
	if (captureDir) {
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' }); await page.screenshot({ path: `${captureDir}/v32-3-animation-delete-day.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); await expect(page.locator('html')).toHaveClass(/dark/);
		await page.screenshot({ path: `${captureDir}/v32-3-animation-delete-night.png`, animations: 'disabled' });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	}
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(trigger).toBeFocused(); await expect(row).toHaveCount(1);
	await trigger.click(); await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(row).toHaveCount(0); await expect(page.locator('.anim-row')).toHaveCount(7);
});
