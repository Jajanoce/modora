import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = 'test-results/v34-t1/captures';
const themes = {
	day: {
		scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)',
		l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)', ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)',
		inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)',
		btnShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		cardShadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	},
	night: {
		scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)',
		l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)', ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)',
		inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)', signal: 'rgb(255, 90, 31)',
		signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)',
		btnShadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px',
		cardShadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	}
} as const;
type Theme = (typeof themes)['day'] | (typeof themes)['night'];

const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const settle = (page: Page) =>
	page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const capturePage = async (page: Page, name: string) => {
	mkdirSync(captureDir, { recursive: true });
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await page.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
};
const captureElement = async (locator: Locator, name: string) => {
	mkdirSync(captureDir, { recursive: true });
	await locator.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
};

for (const [name, t] of Object.entries(themes)) {
	test(`V34-T1 S1-S4 S10 onboarding 544px, Welcome banner, Avatar 2 columns and D2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, {}, false);
		const dialog = page.getByRole('dialog', { name: 'Set up your companion', exact: true });
		await expect(dialog).toBeVisible();
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		// S1 + S10: Setup Wizard width and the Day/Night palette.
		await css(dialog, [
			['width', '544px'], ['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.cardShadow]
		]);
		expect(Math.round((await dialog.boundingBox())!.width)).toBe(544);
		const body = dialog.locator(':scope > .ob-body');
		await css(body, [['padding', '20px 22px 22px'], ['gap', '18px']]);

		// S2: joined banner, centered at the top, natural aspect, sentence below, no MODORA label.
		const welcome = dialog.locator('.welcome-step');
		await css(welcome, [['gap', '18px']]);
		const hero = welcome.locator('.ob-hero');
		await css(hero, [
			['display', 'flex'], ['flex-direction', 'column'], ['align-items', 'center'], ['justify-content', 'center'],
			['text-align', 'center'], ['gap', '18px'], ['padding', '28px 28px 26px'], ['min-height', '0px'],
			['background-color', t.l1], ['border-top-color', t.hairline]
		]);
		await expect(hero.locator('img:visible')).toHaveCount(1);
		const banner = hero.locator(t.dark ? '.logo-night' : '.logo-day');
		await expect(banner).toBeVisible();
		await expect(banner).toHaveAttribute('src', t.dark ? '/brand-assets/logo-dark.svg' : '/brand-assets/logo.svg');
		await expect(hero.locator(t.dark ? '.logo-day' : '.logo-night')).toBeHidden();
		await css(banner, [['display', 'block'], ['width', '340px'], ['max-width', '100%']]);
		const bannerGeometry = await hero.evaluate((el) => {
			const imgs = Array.from(el.querySelectorAll<HTMLImageElement>('.ob-banner'));
			const img = imgs.find((node) => getComputedStyle(node).display !== 'none')!;
			const heading = el.querySelector('h3')!;
			const heroBox = el.getBoundingClientRect();
			const imgBox = img.getBoundingClientRect();
			const headingBox = heading.getBoundingClientRect();
			return {
				naturalRatio: img.naturalWidth / img.naturalHeight,
				renderedRatio: imgBox.width / imgBox.height,
				width: imgBox.width,
				centeredDelta: Math.abs((imgBox.left + imgBox.right) / 2 - (heroBox.left + heroBox.right) / 2),
				topGap: imgBox.top - heroBox.top,
				headingGap: headingBox.top - imgBox.bottom
			};
		});
		expect(bannerGeometry.naturalRatio).toBeGreaterThan(0);
		expect(bannerGeometry.width).toBeCloseTo(340, 0);
		expect(bannerGeometry.renderedRatio).toBeCloseTo(bannerGeometry.naturalRatio, 2);
		expect(bannerGeometry.centeredDelta).toBeLessThan(1);
		expect(bannerGeometry.topGap).toBeCloseTo(29, 0);
		expect(bannerGeometry.headingGap).toBeCloseTo(18, 0);
		await expect(welcome.locator('.brand')).toHaveCount(0);
		await expect(welcome).not.toContainText('MODORA');
		await expect(welcome).not.toContainText('Name her');
		await expect(welcome.locator('.ob-hero-copy p')).toHaveCount(0);
		const phrase = hero.getByRole('heading', { level: 3, name: 'A few gentle steps to bring your companion to life.', exact: true });
		await expect(phrase).toBeVisible();
		await css(phrase, [
			['font-size', '20px'], ['font-weight', '700'], ['line-height', '26px'], ['letter-spacing', '-0.2px'],
			['margin', '0px'], ['max-width', '420px'], ['text-align', 'center']
		]);

		// S2: full-width Get started button.
		const actions = welcome.locator('.ob-actions');
		await css(actions, [['display', 'flex'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
		const right = actions.locator('.right');
		const start = dialog.getByRole('button', { name: 'Get started', exact: true });
		await expect(start).toHaveAccessibleName('Get started');
		await expect(start.locator('svg')).toHaveCount(1);
		await css(start, [
			['height', '42px'], ['padding', '0px 14px'], ['font-size', '12.5px'], ['font-weight', '700'],
			['background-color', t.signal], ['color', t.onSignal], ['border-top-color', t.actEdge], ['box-shadow', t.btnShadow]
		]);
		const buttonGeometry = await actions.evaluate((el) => {
			const right = el.querySelector<HTMLElement>('.right')!;
			const button = right.querySelector<HTMLElement>('button')!;
			const rightStyle = getComputedStyle(right);
			const rightBox = right.getBoundingClientRect();
			const buttonBox = button.getBoundingClientRect();
			return {
				rightWidth: rightBox.width, buttonWidth: buttonBox.width, buttonHeight: buttonBox.height,
				rightPadLeft: parseFloat(rightStyle.paddingLeft), rightPadRight: parseFloat(rightStyle.paddingRight),
				rightPadBottom: parseFloat(rightStyle.paddingBottom), actionsWidth: el.getBoundingClientRect().width
			};
		});
		expect(buttonGeometry.rightWidth).toBeCloseTo(buttonGeometry.actionsWidth, 0);
		expect(buttonGeometry.buttonWidth).toBeCloseTo(buttonGeometry.rightWidth - buttonGeometry.rightPadLeft - buttonGeometry.rightPadRight, 0);
		expect(buttonGeometry.buttonHeight).toBeCloseTo(42, 0);
		expect(buttonGeometry.rightPadLeft).toBeCloseTo(3, 0);
		expect(buttonGeometry.rightPadRight).toBeCloseTo(3, 0);
		expect(buttonGeometry.rightPadBottom).toBeCloseTo(3, 0);
		await capturePage(page, `v34-t1-welcome-${name}`);

		// S3: Avatar 2-column grid, Upload VRM matching the avatar card size.
		await start.click();
		await expect(dialog.getByRole('heading', { name: 'Choose your avatar', exact: true })).toBeFocused();
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await settle(page);
		const avatar = dialog.locator('.avatar-step');
		const grid = avatar.locator('.sel-cards');
		const cards = grid.locator('.sel-card');
		await expect(cards).toHaveCount(4);
		const avatarLayout = await avatar.evaluate((el) => {
			const grid = el.querySelector<HTMLElement>('.sel-cards')!;
			const boxes = Array.from(grid.querySelectorAll<HTMLElement>('.sel-card')).map((card) => card.getBoundingClientRect().toJSON());
			return { columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, boxes };
		});
		const boxes = avatarLayout.boxes;
		expect(avatarLayout.columns).toBe(2);
		expect(boxes[0].top).toBeCloseTo(boxes[1].top, 0);
		expect(boxes[1].left).toBeGreaterThan(boxes[0].right);
		expect(boxes[2].top).toBeGreaterThan(boxes[0].bottom);
		expect(boxes[2].left).toBeCloseTo(boxes[0].left, 0);
		expect(boxes[3].top).toBeCloseTo(boxes[2].top, 0);
		expect(boxes[3].left).toBeGreaterThan(boxes[2].right);
		expect(boxes[3].width).toBeCloseTo(boxes[2].width, 0);
		expect(boxes[3].height).toBeCloseTo(boxes[2].height, 0);
		const add = avatar.getByRole('button', { name: 'Upload VRM', exact: true });
		await expect(add).toHaveClass(/\bsel-card\b/);
		await expect(add).toHaveClass(/\badd\b/);
		await css(add.locator('.thumb'), [['height', '92px'], ['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-style', 'dashed'], ['border-top-color', t.inEdge]]);
		await css(cards.nth(0), [['background-color', t.l3], ['color', t.ink]]);
		await capturePage(page, `v34-t1-avatar-${name}`);

		// S4 (D2): scrim and Escape do not close; only the X closes.
		const scrim = page.locator('.modal-scrim');
		await expect(scrim).toHaveCount(1);
		await scrim.click({ position: { x: 4, y: 4 } });
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
		const close = dialog.locator(':scope > .ob-head').getByRole('button', { name: 'Close setup', exact: true });
		await expect(close).toBeVisible();
		await close.click();
		await expect(dialog).toHaveCount(0);
	});

	test(`V34-T1 S5 S10 delay control keeps shadow and offsets only minus 12px (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, { typingIndicatorDelayMs: 0 });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const row = page.locator('.setting-row.delay-row');
		await expect(row).toBeVisible();
		const minus = row.getByRole('button', { name: 'Decrease typing delay', exact: true });
		const plus = row.getByRole('button', { name: 'Increase typing delay', exact: true });
		const input = row.getByRole('spinbutton', { name: 'Typing indicator delay in seconds', exact: true });
		await expect(input).toHaveValue('0.0');
		await expect(minus).toBeDisabled();
		await css(row.locator('.setting-label'), [['color', t.ink]]);
		await css(input, [['background-color', t.l3], ['color', t.ink]]);
		await css(minus, [['margin-right', '12px'], ['opacity', '1'], ['box-shadow', t.btnShadow]]);
		await css(plus, [['box-shadow', t.btnShadow]]);
		const geometry = await row.evaluate((el) => {
			const minus = el.querySelector<HTMLElement>('button[aria-label="Decrease typing delay"]')!;
			const input = el.querySelector<HTMLElement>('.delay-input')!;
			const unit = el.querySelector<HTMLElement>('.delay-unit')!;
			const plus = el.querySelector<HTMLElement>('button[aria-label="Increase typing delay"]')!;
			const ctrl = el.querySelector<HTMLElement>('.delay-ctrl')!;
			const mb = minus.getBoundingClientRect();
			const ib = input.getBoundingClientRect();
			const ub = unit.getBoundingClientRect();
			const pb = plus.getBoundingClientRect();
			return {
				minusMarginRight: parseFloat(getComputedStyle(minus).marginRight),
				ctrlMarginRight: parseFloat(getComputedStyle(ctrl).marginRight),
				inputGap: ib.left - mb.right,
				unitGap: ub.left - ib.right,
				plusGap: pb.left - ub.right,
				plusRight: pb.right,
				ctrlRight: ctrl.getBoundingClientRect().right
			};
		});
		expect(geometry.minusMarginRight).toBe(12);
		expect(geometry.ctrlMarginRight).toBe(0);
		expect(geometry.inputGap).toBeCloseTo(18, 0);
		expect(geometry.unitGap).toBeCloseTo(6, 0);
		expect(geometry.plusGap).toBeCloseTo(6, 0);
		expect(geometry.plusRight).toBeCloseTo(geometry.ctrlRight, 0);
		await captureElement(row, `v34-t1-delay-${name}`);

		await plus.click();
		await expect(input).toHaveValue('0.1');
		await expect(minus).toBeEnabled();
		await css(minus, [['opacity', '1'], ['box-shadow', t.btnShadow]]);
	});

	test(`V34-T1 S6 S10 photo mode 372px, spacing, original border and shadow (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
		await page.getByRole('button', { name: 'Open photo mode', exact: true }).click();
		const panel = page.getByRole('region', { name: 'Photo mode', exact: true });
		await expect(panel).toBeVisible();
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		await settle(page);
		const box = (await panel.boundingBox())!;
		expect(Math.round(box.x)).toBe(14);
		expect(Math.round(box.y)).toBe(14);
		expect(Math.round(box.width)).toBe(372);
		await css(panel, [
			['width', '372px'], ['background-color', t.l2], ['border-top-width', '1px'],
			['border-top-color', t.edge], ['box-shadow', t.cardShadow], ['backdrop-filter', 'none']
		]);
		const content = panel.locator('.tab-content');
		await css(content, [['padding', '14px'], ['gap', '14px'], ['overflow-y', 'auto']]);
		await panel.getByRole('tab', { name: 'Pose', exact: true }).click();
		await css(panel.locator('.chip-wrap'), [['gap', '10px']]);
		await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
		await css(panel.locator('.group').first(), [['gap', '9px']]);
		await css(panel.locator('.swatches'), [['gap', '6px']]);
		const captureRow = panel.locator('.capture-row');
		await css(captureRow, [
			['padding', '12px 14px 14px'], ['gap', '10px'], ['border-top-width', '1px'], ['border-top-color', t.hairline]
		]);
		await panel.getByRole('tab', { name: 'Camera', exact: true }).click();
		await capturePage(page, `v34-t1-photo-${name}`);
	});
}
