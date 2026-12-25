import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

type ElementMetrics = {
	widths: [string, string, string, string];
	colors: [string, string, string, string];
	boxShadow: string;
	backgroundColor: string;
};

async function openOverlay(page: Page, colorMode: 'light' | 'dark') {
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
					if (command === 'set_overlay_opaque') return true;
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
}

async function readMetrics(page: Page, selector: string): Promise<ElementMetrics> {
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
			] as [string, string, string, string],
			boxShadow: css.boxShadow,
			backgroundColor: css.backgroundColor
		};
	});
}

async function measureOverlay(page: Page) {
	await page.mouse.move(0, 0);
	const railButtons = await page.locator('.rail-btn').evaluateAll((els) =>
		els.map((el) => {
			const css = getComputedStyle(el);
			return {
				label: el.getAttribute('aria-label'),
				widths: [
					css.borderTopWidth,
					css.borderRightWidth,
					css.borderBottomWidth,
					css.borderLeftWidth
				],
				colors: [
					css.borderTopColor,
					css.borderRightColor,
					css.borderBottomColor,
					css.borderLeftColor
				]
			};
		})
	);
	const base = {
		resizeTab: await readMetrics(page, '.resize-tab'),
		railButton: await readMetrics(page, '.overlay-rail .rail-toggle'),
		railButtons,
		dockFace: await readMetrics(page, '.chat-controls-face'),
		dockPlate: await page.locator('.chat-controls').evaluate((el) => {
			const css = getComputedStyle(el, '::after');
			return { background: css.backgroundColor, boxShadow: css.boxShadow, transform: css.transform, opacity: css.opacity };
		}),
		companionStats: await readMetrics(page, '.companion-stats-trigger'),
		floatingMic: await readMetrics(page, '.floating-mic-btn'),
		floatingChat: await readMetrics(page, '.floating-chat-icon')
	};

	const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
	await camera.focus();
	await camera.press('Enter');
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toBeVisible();
	const cameraPanel = await readMetrics(page, '.camera-panel');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Camera settings' })).toHaveCount(0);

	await page.locator('.chat-controls .floating-chat-icon').click();
	await expect(page.locator('.quick-chat-popover')).toBeVisible();
	const quickChatPopover = await readMetrics(page, '.quick-chat-popover');
	await page.keyboard.press('Escape');
	await expect(page.locator('.quick-chat-popover')).toHaveCount(0);

	return { ...base, cameraPanel, quickChatPopover };
}

test('V34-T9-4 overlay Night buttons match the dock control border color with 1px borders', async ({
	page
}) => {
	test.setTimeout(90_000);
	await openOverlay(page, 'dark');
	await expect(page.locator('html')).toHaveClass(/dark/);

	const metrics = await measureOverlay(page);
	console.log(`V34-T9-4 MEASURE night ${JSON.stringify(metrics)}`);

	// The dock controls' Night border is --in-edge, shared by the mic, chat and stats buttons.
	expect(metrics.floatingMic.colors).toEqual([
		'rgba(236, 234, 228, 0.16)',
		'rgba(236, 234, 228, 0.16)',
		'rgba(236, 234, 228, 0.16)',
		'rgba(236, 234, 228, 0.16)'
	]);
	expect(metrics.floatingChat.colors).toEqual(metrics.floatingMic.colors);
	expect(metrics.companionStats.colors).toEqual(metrics.floatingMic.colors);
	const dockColor = metrics.floatingMic.colors[0];

	// .resize-tab and every .rail-btn take the dock control border color in Night.
	expect(metrics.resizeTab.colors).toEqual([dockColor, dockColor, dockColor, dockColor]);
	expect(metrics.railButton.colors).toEqual([dockColor, dockColor, dockColor, dockColor]);
	expect(metrics.railButtons.length).toBe(6);
	for (const button of metrics.railButtons) {
		expect(button.colors, `${button.label} border colors`).toEqual([
			dockColor,
			dockColor,
			dockColor,
			dockColor
		]);
	}

	// Border widths match the dock controls: 1px on the resize tab and rail buttons.
	expect(metrics.resizeTab.widths).toEqual(['1px', '1px', '1px', '1px']);
	expect(metrics.railButton.widths).toEqual(['1px', '1px', '1px', '1px']);
	for (const button of metrics.railButtons) {
		expect(button.widths, `${button.label} border widths`).toEqual([
			'1px',
			'1px',
			'1px',
			'1px'
		]);
	}
	expect(metrics.dockFace.widths).toEqual(['1px', '1px', '1px', '1px']);
	expect(metrics.dockPlate).toEqual({
		background: 'rgb(58, 57, 51)',
		boxShadow: 'rgb(10, 10, 9) 1px 1px 0px 0px',
		transform: 'matrix(1, 0, 0, 1, 5, 5)',
		opacity: '1'
	});
	await expect(page.locator('.overlay-frame')).toHaveCount(0);
});

test('V34-T9-4 PRESERVE overlay Day button borders keep their Day computed styles and widths', async ({
	page
}) => {
	test.setTimeout(90_000);
	await openOverlay(page, 'light');
	await expect(page.locator('html')).not.toHaveClass(/dark/);

	const dayInk = 'rgb(22, 22, 21)';
	const metrics = await measureOverlay(page);
	console.log(`V34-T9-4 MEASURE day ${JSON.stringify(metrics)}`);

	expect(metrics.resizeTab).toEqual({
		widths: ['1px', '1px', '1px', '1px'],
		colors: [dayInk, dayInk, dayInk, dayInk],
		boxShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		backgroundColor: 'rgb(255, 255, 255)'
	});
	expect(metrics.railButton).toEqual({
		widths: ['1px', '1px', '1px', '1px'],
		colors: [dayInk, dayInk, dayInk, dayInk],
		boxShadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px',
		backgroundColor: 'rgb(255, 255, 255)'
	});
	for (const button of metrics.railButtons) {
		expect(button.colors, `${button.label} Day border colors`).toEqual([
			dayInk,
			dayInk,
			dayInk,
			dayInk
		]);
		expect(button.widths, `${button.label} Day border widths`).toEqual([
			'1px',
			'1px',
			'1px',
			'1px'
		]);
	}
	expect(metrics.dockFace).toEqual({
		widths: ['1px', '1px', '1px', '1px'],
		colors: [dayInk, dayInk, dayInk, dayInk],
		boxShadow: 'rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		backgroundColor: 'rgb(255, 255, 255)'
	});
	expect(metrics.dockPlate).toEqual({
		background: 'rgb(184, 179, 164)',
		boxShadow: 'rgb(22, 22, 21) 1px 1px 0px 0px',
		transform: 'matrix(1, 0, 0, 1, 5, 5)',
		opacity: '1'
	});
	await expect(page.locator('.overlay-frame')).toHaveCount(0);
	expect(metrics.companionStats.colors).toEqual([dayInk, dayInk, dayInk, dayInk]);
	expect(metrics.companionStats.widths).toEqual(['1px', '1px', '1px', '1px']);
	expect(metrics.floatingMic).toEqual({
		widths: ['1px', '1px', '1px', '1px'],
		colors: [dayInk, dayInk, dayInk, dayInk],
		boxShadow: 'none',
		backgroundColor: 'rgb(243, 242, 238)'
	});
	expect(metrics.floatingChat.colors).toEqual([dayInk, dayInk, dayInk, dayInk]);
	expect(metrics.floatingChat.widths).toEqual(['1px', '1px', '1px', '1px']);
});

test('V34-T9-4 PRESERVE overlay Night rail hover and armed quit keep their border colors', async ({
	page
}) => {
	test.setTimeout(90_000);
	await openOverlay(page, 'dark');
	await expect(page.locator('html')).toHaveClass(/dark/);

	const camera = page.getByRole('button', { name: 'Camera settings', exact: true });
	await camera.hover();
	await expect(camera).toHaveCSS('border-top-color', 'rgb(255, 90, 31)');
	await expect(camera).toHaveCSS('border-right-color', 'rgb(255, 90, 31)');
	await expect(camera).toHaveCSS('border-bottom-color', 'rgb(255, 90, 31)');
	await expect(camera).toHaveCSS('border-left-color', 'rgb(255, 90, 31)');
	await page.mouse.move(640, 400);

	const danger = await page
		.getByRole('button', { name: 'Quit Modora', exact: true })
		.evaluate((el) => {
			el.classList.add('rail-btn-danger');
			const css = getComputedStyle(el);
			return {
				color: css.color,
				borderTopColor: css.borderTopColor,
				borderRightColor: css.borderRightColor,
				borderBottomColor: css.borderBottomColor,
				borderLeftColor: css.borderLeftColor
			};
		});
	expect(danger).toEqual({
		color: 'rgb(255, 119, 122)',
		borderTopColor: 'rgb(255, 119, 122)',
		borderRightColor: 'rgb(255, 119, 122)',
		borderBottomColor: 'rgb(255, 119, 122)',
		borderLeftColor: 'rgb(255, 119, 122)'
	});
});
