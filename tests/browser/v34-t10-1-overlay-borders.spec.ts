import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

type ThemeMode = 'light' | 'dark';

type BorderMetrics = {
	widths: [string, string, string, string];
	colors: [string, string, string, string];
};

const DAY_INK = 'rgb(22, 22, 21)';
const NIGHT_IN_EDGE = 'rgba(236, 234, 228, 0.16)';
const SIGNAL = 'rgb(255, 90, 31)';

async function openOverlay(page: Page, colorMode: ThemeMode) {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.addInitScript((mode) => {
		localStorage.setItem('colorMode', mode);
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	}, colorMode);
	await page.addInitScript(() => {
		Object.assign(window, {
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'overlay' } },
				transformCallback: () => 1,
				async invoke(command: string) {
					if (command === 'mod_host_projection') {
						return { revision: 1, bubble: { owner: null, mode: 'observe' } };
					}
					if (command === 'plugin:window|get_all_windows') return ['main', 'overlay'];
					if (command === 'plugin:window|outer_position') return { x: 0, y: 0 };
					if (command === 'plugin:window|scale_factor') return 1;
					if (command.startsWith('plugin:event|')) return 1;
					if (command.startsWith('plugin:global-shortcut|')) return true;
					return null;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	});
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await expect(page.locator('html')).toHaveClass(colorMode === 'dark' ? /dark/ : /^(?!.*dark)/);
}

async function readBorderMetrics(page: Page, selector: string): Promise<BorderMetrics> {
	return page.locator(selector).first().evaluate((el) => {
		const css = getComputedStyle(el);
		return {
			widths: [
				css.borderTopWidth,
				css.borderRightWidth,
				css.borderBottomWidth,
				css.borderLeftWidth
			] as [string, string, string, string],
			colors: [
				css.borderTopColor,
				css.borderRightColor,
				css.borderBottomColor,
				css.borderLeftColor
			] as [string, string, string, string]
		};
	});
}

async function readRailButtonMetrics(page: Page): Promise<
	Array<{ label: string | null } & BorderMetrics>
> {
	return page.locator('.rail-btn').evaluateAll((els) =>
		els.map((el) => {
			const css = getComputedStyle(el);
			return {
				label: el.getAttribute('aria-label'),
				widths: [
					css.borderTopWidth,
					css.borderRightWidth,
					css.borderBottomWidth,
					css.borderLeftWidth
				] as [string, string, string, string],
				colors: [
					css.borderTopColor,
					css.borderRightColor,
					css.borderBottomColor,
					css.borderLeftColor
				] as [string, string, string, string]
			};
		})
	);
}

async function openQuickChat(page: Page) {
	await page.locator('.chat-controls .floating-chat-icon').click();
	const popover = page.locator('.quick-chat-popover');
	await expect(popover).toBeVisible();
	return popover;
}

test('V34-T10-1 overlay resize tab, rail buttons and frame use 1px borders in Day and Night', async ({
	page
}) => {
	test.setTimeout(90_000);
	for (const mode of ['light', 'dark'] as const) {
		await openOverlay(page, mode);
		const resizeTab = await readBorderMetrics(page, '.resize-tab');
		const overlayFrame = await readBorderMetrics(page, '.overlay-frame');
		const railButtons = await readRailButtonMetrics(page);

		expect(resizeTab.widths, `${mode} .resize-tab widths`).toEqual([
			'1px',
			'1px',
			'1px',
			'1px'
		]);
		expect(overlayFrame.widths, `${mode} .overlay-frame widths`).toEqual([
			'1px',
			'1px',
			'1px',
			'1px'
		]);
		expect(railButtons.length, `${mode} rail button count`).toBe(6);
		for (const button of railButtons) {
			expect(button.widths, `${mode} ${button.label} widths`).toEqual([
				'1px',
				'1px',
				'1px',
				'1px'
			]);
		}
	}
});

test('V34-T10-1 Night overlay frame and quick chat popover use the --in-edge border color', async ({
	page
}) => {
	test.setTimeout(90_000);
	await openOverlay(page, 'dark');

	const overlayFrame = await readBorderMetrics(page, '.overlay-frame');
	expect(overlayFrame.colors).toEqual([
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE
	]);

	const dockControl = await readBorderMetrics(page, '.floating-mic-btn');
	expect(dockControl.colors).toEqual(overlayFrame.colors);

	const popover = await openQuickChat(page);
	const popoverMetrics = await readBorderMetrics(page, '.quick-chat-popover');
	expect(popoverMetrics.colors).toEqual([
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE,
		NIGHT_IN_EDGE
	]);
	expect(popoverMetrics.widths).toEqual(['1px', '1px', '1px', '1px']);
	await expect(popover).toHaveCSS('border-top-color', NIGHT_IN_EDGE);
});

test('V34-T10-1 PRESERVE Day colors and hover/danger border states', async ({ page }) => {
	test.setTimeout(90_000);

	await openOverlay(page, 'light');
	const dayTargets = [
		await readBorderMetrics(page, '.overlay-frame'),
		await readBorderMetrics(page, '.resize-tab'),
		...(await readRailButtonMetrics(page))
	];
	for (const target of dayTargets) {
		expect(target.colors).toEqual([DAY_INK, DAY_INK, DAY_INK, DAY_INK]);
	}
	const dayPopover = await openQuickChat(page);
	const dayPopoverMetrics = await readBorderMetrics(page, '.quick-chat-popover');
	expect(dayPopoverMetrics.colors).toEqual([DAY_INK, DAY_INK, DAY_INK, DAY_INK]);
	expect(dayPopoverMetrics.widths).toEqual(['1px', '1px', '1px', '1px']);
	await dayPopover.getByRole('button', { name: 'Collapse quick chat', exact: true }).click();
	await expect(dayPopover).toHaveCount(0);

	const dayCamera = page.getByRole('button', { name: 'Camera settings', exact: true });
	await dayCamera.hover();
	await expect(dayCamera).toHaveCSS('border-top-color', SIGNAL);
	await expect(dayCamera).toHaveCSS('border-right-color', SIGNAL);
	await expect(dayCamera).toHaveCSS('border-bottom-color', SIGNAL);
	await expect(dayCamera).toHaveCSS('border-left-color', SIGNAL);
	await page.mouse.move(640, 400);
	await expect(dayCamera).toHaveCSS('border-top-color', DAY_INK);

	for (const mode of ['light', 'dark'] as const) {
		if (mode === 'dark') await openOverlay(page, 'dark');
		const danger = page
			.getByRole('button', { name: 'Quit Modora', exact: true });
		const dangerBorder = await danger.evaluate((el) => {
			el.classList.add('rail-btn-danger');
			const css = getComputedStyle(el);
			return {
				color: css.color,
				colors: [
					css.borderTopColor,
					css.borderRightColor,
					css.borderBottomColor,
					css.borderLeftColor
				],
				widths: [
					css.borderTopWidth,
					css.borderRightWidth,
					css.borderBottomWidth,
					css.borderLeftWidth
				]
			};
		});
		expect(dangerBorder.colors, `${mode} armed quit border color`).toEqual([
			dangerBorder.color,
			dangerBorder.color,
			dangerBorder.color,
			dangerBorder.color
		]);
		expect(dangerBorder.widths, `${mode} armed quit border widths`).toEqual([
			'1px',
			'1px',
			'1px',
			'1px'
		]);
	}
});
