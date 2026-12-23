import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration, selectOption } from './helpers';

const captureDir = process.env.MODORA_V32_16_CAPTURES;
const themes = {
	day: { scheme: 'light', dark: false, l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', onSignal: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', focus: 'rgb(22, 22, 21)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', dark: true, l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)', signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', onSignal: 'rgb(17, 17, 16)', actEdge: 'rgb(255, 90, 31)', focus: 'rgb(255, 110, 56)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;

const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const prepare = (page: Page) => page.addInitScript(() => Object.assign(globalThis, { __modoraE2eNoAvatar: true }));
async function openDeveloper(page: Page) {
	await page.goto('/app/settings/developer');
	await waitForHydration(page);
}
const tempState = (page: Page) => page.evaluate(async () => {
	const path = '/src/lib/stores/vrm-gallery.svelte.ts';
	const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
	return { active: vrmGalleryStore.tempModelActive, loading: vrmGalleryStore.tempModelLoading, id: vrmGalleryStore.activeModelId, url: vrmGalleryStore.modelUrl };
});
const currentAnimation = (page: Page) => page.evaluate(async () => {
	const path = '/src/lib/stores/vrm.svelte.ts';
	return (await import(/* @vite-ignore */ path)).vrmStore.currentAnimation;
});

for (const [name, t] of Object.entries(themes)) {
	test(`V32-16 Developer header, .dev-split, VRM preview, Mods, temporary VRM and Animation match V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1400 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await prepare(page);
		await openDeveloper(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);

		const header = page.locator('.developer-settings > .page-header');
		await css(header.getByRole('heading', { name: 'Developer Tools', exact: true }), [['font-family', /^Rubik/], ['font-size', '30px'], ['font-weight', '700'], ['color', t.ink]]);
		await css(header.getByText('Test and debug VRM facial expressions and animations.', { exact: true }), [['font-size', '13.5px'], ['color', t.ink2], ['margin-top', '8px'], ['margin-bottom', '26px']]);

		const split = page.locator('.dev-split');
		await css(split, [['display', 'grid'], ['gap', '28px'], ['align-items', 'start']]);
		const left = page.locator('.dev-left');
		const controls = page.locator('.controls-panel');
		const [leftBox, rightBox] = await Promise.all([left.boundingBox(), controls.boundingBox()]);
		expect(leftBox!.y).toBeCloseTo(rightBox!.y, 0);
		expect(rightBox!.x - (leftBox!.x + leftBox!.width)).toBeCloseTo(28, 0);
		expect(leftBox!.width / (leftBox!.width + rightBox!.width)).toBeCloseTo(0.45, 2);
		await css(left, [['position', 'sticky'], ['align-self', 'start']]);

		const preview = left.locator('.section-block');
		const previewHead = preview.locator(':scope > .section-header-outside');
		await expect(previewHead.locator('.section-index')).toHaveText('▸');
		await expect(previewHead.locator('.section-meta')).toHaveText('Tsuki');
		const previewLabel = previewHead.getByRole('heading', { name: 'VRM PREVIEW', exact: true });
		await css(previewHead, [['display', 'flex'], ['min-height', '28px'], ['margin-bottom', '12px'], ['padding-right', '5px']]);
		await css(previewHead.locator('.section-index'), [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['font-weight', '700'], ['color', t.signalText]]);
		await css(previewLabel, [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['font-weight', '700'], ['letter-spacing', '1.68px'], ['text-transform', 'uppercase'], ['color', t.ink]]);
		await css(previewHead.locator('.section-meta'), [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['font-weight', '700'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const previewCard = preview.locator(':scope > .flat-card');
		await css(previewCard, [['background-color', t.l2], ['border-top-width', '1px'], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding', '18px'], ['gap', '16px'], ['margin-right', '5px'], ['margin-bottom', '5px']]);
		const viewport = previewCard.locator('.vrm-viewport');
		await css(viewport, [['height', '430px'], ['background-color', t.l1], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['background-size', '32px 32px, 32px 32px'], ['background-image', /linear-gradient/], ['overflow', 'hidden']]);
		await expect(viewport.locator('.vrm-scene')).toHaveCount(1);
		const badge = viewport.locator('.vrm-badge');
		await expect(badge).toHaveText('Idle');
		await css(badge, [['position', 'absolute'], ['left', '10px'], ['top', '10px'], ['padding', '5px 9px'], ['background-color', t.signal], ['color', t.onSignal], ['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['text-transform', 'uppercase']]);
		const reset = previewCard.getByRole('button', { name: 'Reset', exact: true });
		await expect(reset.locator('svg')).toHaveCount(1);
		await css(reset, [['border-top-width', '2px'], ['border-top-style', 'solid'], ['border-radius', '0px'], ['font-weight', '700']]);

		const blocks = controls.locator(':scope > .section-block');
		await expect(blocks).toHaveCount(3);
		const mods = blocks.filter({ has: page.getByRole('heading', { name: 'MODS', exact: true }) });
		await expect(mods.locator('.section-index')).toHaveText('01');
		const modsCard = mods.locator(':scope > .flat-card');
		await css(modsCard, [['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding', '18px'], ['gap', '16px']]);
		const admin = page.getByRole('checkbox', { name: 'Enable Mods administration' });
		await expect(admin).not.toBeChecked();
		const check = mods.locator('.sq-check');
		await css(check, [['display', 'flex'], ['gap', '9px'], ['font-size', '13px'], ['color', t.ink2]]);
		const box = check.locator('.box');
		await css(box, [['width', '18px'], ['height', '18px'], ['background-color', t.l3], ['border-top-width', '1px'], ['border-top-color', t.ink]]);
		await css(modsCard.locator('.field-hint'), [['margin', '0px'], ['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		await admin.check();
		await css(box, [['background-color', t.signal], ['border-top-color', t.actEdge]]);
		expect(await box.evaluate((el) => {
			const style = getComputedStyle(el, '::after');
			return { right: style.borderRightColor, bottom: style.borderBottomColor, width: style.width, height: style.height };
		})).toEqual({ right: t.onSignal, bottom: t.onSignal, width: '5px', height: '10px' });
		await admin.uncheck();
		await page.mouse.move(0, 0);
		await css(box, [['background-color', t.l3]]);

		const temp = blocks.filter({ has: page.getByRole('heading', { name: 'TEMPORARY VRM MODEL', exact: true }) });
		await expect(temp.locator('.section-index')).toHaveText('02');
		await expect(temp.locator('.field-hint').first()).toContainText('not saved');
		const upload = temp.locator('label.btn-primary');
		await expect(upload).toContainText('Upload VRM');
		await css(upload, [['background-color', t.signal], ['color', t.onSignal], ['border-top-width', '2px'], ['border-radius', '0px'], ['font-weight', '700']]);
		await temp.locator('input[type="file"]').setInputFiles({ name: 'custom_avatar.vrm', mimeType: 'model/vrm', buffer: Buffer.from('temp') });
		await page.evaluate(async () => {
			const path = '/src/lib/stores/vrm.svelte.ts';
			const { vrmStore } = await import(/* @vite-ignore */ path);
			vrmStore.setLoading(false);
		});
		const activeInfo = temp.locator('.temp-model-info');
		await expect(activeInfo.locator('.temp-model-name')).toHaveText('custom_avatar.vrm');
		await css(activeInfo, [['display', 'flex'], ['justify-content', 'space-between'], ['gap', '10px'], ['flex-wrap', 'wrap']]);
		await expect(activeInfo.getByRole('button', { name: 'Restore Original', exact: true })).toBeEnabled();
		await expect(temp.locator('.field-hint').last()).toHaveText('Temporary model preview. Not saved to your characters.');
		await css(temp.locator('.flat-card'), [['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.shadow]]);
		await activeInfo.getByRole('button', { name: 'Restore Original', exact: true }).click();
		await expect(temp.locator('input[type="file"]')).toHaveCount(1);

		const anim = blocks.filter({ has: page.getByRole('heading', { name: 'ANIMATION', exact: true }) });
		await expect(anim.locator('.section-index')).toHaveText('03');
		const animSelect = anim.getByRole('button', { name: 'Animation', exact: true });
		await expect(animSelect).toBeVisible();
		await css(anim.locator('.field-label'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		await css(animSelect, [['border-top-width', '2px'], ['border-top-color', t.inEdge], ['border-radius', '0px'], ['background-color', t.l3], ['color', t.ink]]);
		await css(anim.locator(':scope > .flat-card'), [['background-color', t.l2], ['border-top-color', t.edge], ['box-shadow', t.shadow]]);

		for (const heading of ['Material Debug', 'Quick Tests', 'Event System', 'Storage']) {
			await expect(controls.getByRole('heading', { name: heading, exact: true })).toBeVisible();
		}
		await expect(controls.getByRole('heading', { name: /^Available Expressions \(\d+\)$/ })).toBeVisible();
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-16-developer-${name}`);

		await page.setViewportSize({ width: 1000, height: 1200 });
		const [narrowLeft, narrowRight] = await Promise.all([left.boundingBox(), controls.boundingBox()]);
		expect(narrowRight!.y - (narrowLeft!.y + narrowLeft!.height)).toBeCloseTo(28, 0);
		await css(left, [['position', 'static']]);
	});
}

test('V32-16 PRESERVE Mods administration, temporary VRM, animation and developer tools', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1400 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepare(page);
	await openDeveloper(page);

	const rail = page.getByRole('navigation', { name: 'Settings' });
	await expect(rail.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);
	const admin = page.getByRole('checkbox', { name: 'Enable Mods administration' });
	await admin.check();
	await expect(rail.getByRole('link', { name: 'Mods', exact: true })).toBeVisible();
	await rail.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/mods$/);
	await expect(page.getByText('Mods administration is available only in the main desktop window.')).toBeVisible();
	await openDeveloper(page);
	await expect(page.getByRole('checkbox', { name: 'Enable Mods administration' })).toBeChecked();
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).uncheck();
	await expect(rail.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);

	await expect(page.getByText(/loaded in memory only/)).toBeVisible();
	const fileInput = page.locator('input[type="file"][accept=".vrm,.VRM"]');
	await fileInput.setInputFiles({ name: 'custom_avatar.vrm', mimeType: 'model/vrm', buffer: Buffer.from('temp-vrm') });
	await expect.poll(async () => (await tempState(page)).active).toBe(true);
	await expect(page.locator('.temp-model-name')).toHaveText('custom_avatar.vrm');
	const restore = page.getByRole('button', { name: 'Restore Original', exact: true });
	await expect(restore).toBeDisabled();
	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		vrmStore.setLoading(false);
	});
	await expect(restore).toBeEnabled();
	await restore.click();
	await expect.poll(async () => await tempState(page)).toMatchObject({ active: false, loading: false, id: 'default-sample-b', url: '/models/AvatarSample_B.vrm' });
	await expect(page.locator('.temp-model-name')).toHaveCount(0);
	await expect(page.locator('input[type="file"][accept=".vrm,.VRM"]')).toHaveCount(1);

	await page.locator('input[type="file"][accept=".vrm,.VRM"]').setInputFiles({ name: 'broken.vrm', mimeType: 'model/vrm', buffer: Buffer.from('broken') });
	await expect.poll(async () => (await tempState(page)).active).toBe(true);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		vrmStore.setError('Failed to load VRM model');
	});
	await expect.poll(async () => (await tempState(page)).active).toBe(false);
	await expect(page.getByRole('button', { name: 'Restore Original', exact: true })).toHaveCount(0);

	const anim = page.getByRole('button', { name: 'Animation', exact: true });
	await selectOption(page, anim, '/animations/VRMA_02.vrma');
	await expect.poll(() => currentAnimation(page)).toBe('/animations/VRMA_02.vrma');
	await selectOption(page, anim, 'none');
	await expect.poll(() => currentAnimation(page)).toBeNull();

	const material = page.getByRole('button', { name: 'Material debug', exact: true });
	await selectOption(page, material, 'normal');
	await expect(material).toContainText('Normals');
	const quick = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Quick Tests', exact: true }) });
	await expect(quick.locator('button')).toHaveCount(6);
	await expect(quick.getByRole('button', { name: 'Test Blink', exact: true })).toBeDisabled();
	await expect(quick.getByRole('button', { name: 'Reset All', exact: true })).toBeEnabled();
	const events = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Event System', exact: true }) });
	await expect(events.locator('button')).toHaveCount(4);
	await expect(events.locator('button svg')).toHaveCount(4);
	const storage = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Storage', exact: true }) });
	await expect(storage.getByRole('button', { name: 'Clear VRM Storage', exact: true })).toBeEnabled();
	await expect(storage.getByRole('button', { name: 'Reset Character Data', exact: true })).toBeEnabled();

	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		vrmStore.setVrm({ expressionManager: { expressions: [{ expressionName: 'happy' }, { expressionName: 'neutral' }], setValue() {} } } as never);
	});
	await expect(page.getByRole('heading', { name: 'Available Expressions (2)', exact: true })).toBeVisible();
	const happy = page.getByRole('slider', { name: 'happy', exact: true });
	await happy.evaluate((el) => {
		const input = el as HTMLInputElement;
		input.value = '0.5';
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await expect(page.locator('.slider-row').filter({ has: happy }).locator('.value')).toHaveText('0.50');
	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		vrmStore.setVrm(null);
	});
	await events.getByRole('button', { name: 'Test Milestone', exact: true }).click();
	await expect(page).toHaveURL(/\/app$/);
});
