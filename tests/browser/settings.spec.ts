import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration, selectOption, snap } from './helpers';

async function speechSettings(page: Page) {
	return page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		return (await import(/* @vite-ignore */ path)).modulesStore.getModuleSettings('speech');
	});
}

async function prepareOmniVoice(page: Page) {
	await page.route('http://localhost:8881/**', (route) =>
		route.fulfill({
			json: { status: 'ok', clones: [{ id: 'clone:sample', name: 'Sample voice' }] }
		})
	);
	await openApp(page);
	await waitForHydration(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'omnivoice',
			activeVoiceId: 'alloy',
			activeLanguage: 'en',
			speed: 1,
			numStep: 32,
			positionTemperature: 1,
			classTemperature: 0.2,
			enableAltLanguage: true,
			altLanguage: 'ja',
			altVoiceId: 'nova',
			altSpeed: 1.2,
			altNumStep: 24
		});
		await modulesStore.setModuleEnabled('speech', true);
	});
}

test('settings uses Rubik and can load every branded font weight locally', async ({ page }) => {
	await page.goto('/app/settings/display');
	await expect(page.getByRole('heading', { name: 'Display', exact: true })).toHaveCSS(
		'font-family', /^(?:"Rubik"|Rubik),/
	);
	const faces = await page.evaluate(async () => {
		const weights = [
			['Rubik', [400, 500, 600, 700]],
			['JetBrains Mono', [500, 600, 700, 800]]
		] as const;
		return Promise.all(weights.flatMap(([family, values]) => values.map(async (weight) => {
			const faces = await document.fonts.load(`${weight} 16px "${family}"`, '¿Café? TÚ · Łódź');
			return faces.length > 0 && faces.every((face) => face.status === 'loaded');
		})));
	});
	expect(faces).toEqual(Array(8).fill(true));
});

test('T9b settings rail keeps its numbering, focus, and companion link', async ({ page }) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await openApp(page);
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const rail = page.getByRole('navigation', { name: 'Settings' });
	const links = rail.getByRole('link');
	const numbers = rail.locator('.z-num');
	const display = rail.getByRole('link', { name: 'Display', exact: true });
	const search = page.getByRole('textbox', { name: 'Search settings' });
	const back = page.getByRole('link', { name: 'Back', exact: true });
	await expect(links).toHaveCount(10);
	await expect.soft(numbers).toHaveText(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
	await expect(rail.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);
	await page.keyboard.press('/');
	await expect(search).toBeFocused();
	await search.fill('voice');
	await expect(numbers).toHaveText(['05']);
	await search.press('Escape');
	await expect(page).toHaveURL(/\/settings\/display$/);
	await expect(display).toHaveAttribute('aria-current', 'page');

	const themes = page.getByRole('group', { name: 'Color mode' });
	for (const [label, mode, side, ink, shadow, onSignal, focus] of [
		['Light', 'day', '237, 235, 229', '22, 22, 21', '22, 22, 21', '22, 22, 21', '22, 22, 21'],
		['Dark', 'night', '31, 31, 29', '255, 90, 31', '10, 10, 9', '17, 17, 16', '255, 110, 56']
	]) {
		await themes.getByRole('button', { name: label, exact: true }).click();
		const sidebar = page.locator('.sidebar');
		await expect.soft(sidebar).toHaveCSS('width', '236px');
		await expect(sidebar).toHaveCSS('background-color', `rgb(${side})`);
		await expect.soft(sidebar).toHaveCSS('border-right-width', '1px');
		await expect.soft(sidebar.getByRole('link', { name: 'Back', exact: true })).toHaveText('←Backesc');
		await expect.soft(back.locator('kbd')).toHaveText('esc');
		await expect.soft(sidebar.locator('.settings-search kbd')).toHaveText('/');
		await expect.soft(sidebar.locator('.rail-heading')).toHaveText('Settings');
		await expect.soft(sidebar.locator('.rail-footer')).toHaveText('C · SEÑAL / V3');
		await expect.soft(sidebar.locator('.rail-glyph span')).toHaveCount(9);
		const box = (await back.boundingBox())!;
		const railBox = (await sidebar.boundingBox())!;
		const searchBox = (await search.boundingBox())!;
		expect.soft(box.x - railBox.x).toBeLessThan(24);
		expect.soft(box.width).toBeGreaterThan(190);
		expect.soft(box.y + box.height).toBeLessThan(searchBox.y);
		const tones = sidebar.locator('.settings-tones--sidebar');
		await expect(tones).toHaveAttribute('width', '236');
		await expect(tones).toHaveCSS('bottom', '0px');
		await expect(tones).toHaveCSS('left', '0px');
		await expect(display).toHaveCSS('min-height', '38px');
		await expect(tones.locator('circle[fill="none"]')).toHaveCount(3);
		await expect(display).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(display).toHaveCSS('color', `rgb(${onSignal})`);
		await expect.soft(display).toHaveCSS('border-top', `1px solid rgb(${ink})`);
		await expect(display).toHaveCSS('box-shadow', mode === 'day'
			? 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
			: 'rgb(58, 57, 51) 3px 3px 0px 0px');
		await expect(display).toHaveCSS('font-weight', '700');
		await expect(display).toHaveCSS('white-space', 'nowrap');
		await expect.soft(page.getByRole('heading', { name: 'Display', exact: true })).toHaveCSS('font-size', '30px');
		await expect(page.getByText('Theme, chat presentation and small behaviors.')).toBeVisible();
		await expect(back).toHaveClass(/z-btn--small/);
		if (process.env.MODORA_SETTINGS_CAPTURES) {
			await page.screenshot({ animations: 'disabled', path: `${process.env.MODORA_SETTINGS_CAPTURES}/settings-display-${mode}.png` });
		}
		await page.keyboard.press('/');
		for (const link of await links.all()) {
			await page.keyboard.press('Tab');
			await expect(link).toBeFocused();
			if ((await link.getAttribute('aria-current')) === 'page') break;
		}
		await expect(display).toBeFocused();
		await expect(display).toHaveCSS('outline', `rgb(${focus}) solid 3px`);
		await expect(display).toHaveCSS('outline-offset', '3px');
		await page.keyboard.press('/');
		await search.fill('voice');
		await expect(numbers).toHaveText(['05']);
		if (process.env.MODORA_SETTINGS_CAPTURES) {
			await page.screenshot({ animations: 'disabled', path: `${process.env.MODORA_SETTINGS_CAPTURES}/settings-filtered-${mode}.png` });
		}
		await page.keyboard.press('Shift+Tab');
		await expect.soft(back).toBeFocused();
		await expect.soft(back).toHaveCSS('outline', `rgb(${focus}) solid 3px`);
		if (process.env.MODORA_SETTINGS_CAPTURES) {
			await page.screenshot({ animations: 'disabled', path: `${process.env.MODORA_SETTINGS_CAPTURES}/settings-back-focused-${mode}.png` });
		}
		await search.press('Escape');
	}

	await rail.getByRole('link', { name: 'Developer', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	const mods = rail.getByRole('link', { name: 'Mods', exact: true });
	await expect(mods.locator('.z-num')).toHaveText('11');
	await expect(numbers).toHaveText(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11']);
	await mods.click();
	await expect(mods).toHaveAttribute('aria-current', 'page');
	await expect.soft(page.getByRole('heading', { name: 'Mods', exact: true })).toHaveCSS('font-size', '30px');
	await expect(page.getByText('Manage local mod packages and inspect their provenance.')).toBeVisible();
	const captureDir = process.env.MODORA_SETTINGS_CAPTURES;
	if (captureDir) {
		await page.screenshot({ animations: 'disabled', path: `${captureDir}/settings-mods-night.png` });
		await display.click();
		await themes.getByRole('button', { name: 'Light', exact: true }).click();
		await mods.click();
		await expect(mods).toHaveAttribute('aria-current', 'page');
		await page.screenshot({ animations: 'disabled', path: `${captureDir}/settings-mods-day.png` });
		await display.click();
		await themes.getByRole('button', { name: 'Dark', exact: true }).click();
		await mods.click();
		await expect(mods).toHaveAttribute('aria-current', 'page');
	}
	const breadcrumb = page.locator('.settings-location');
	for (const link of await links.all()) {
		const label = await link.getAttribute('aria-label');
		await link.click();
		await expect(breadcrumb).toHaveText(`Settings / ${label}`);
	}
	await page.keyboard.press('/');
	await page.keyboard.press('Shift+Tab');
	await expect.soft(back).toBeFocused();
	await expect(back).toHaveCSS('outline', 'rgb(255, 110, 56) solid 3px');
	await expect(back).toHaveCSS('outline-offset', '3px');
	await back.press('Enter');
	await expect(page).toHaveURL(/\/app$/);
});

test('T9b ordinals leave a gap for the gated MCP section', async ({ page }) => {
	await page.route('**/api/mcp/tools', route => route.fulfill({ status: 404 }));
	await page.goto('/app/settings/mcp');
	await expect(page.getByText('MCP disabled on this server', { exact: true })).toBeVisible();
	const rail = page.getByRole('navigation', { name: 'Settings' });
	await expect(rail.getByRole('link', { name: 'MCP', exact: true })).toHaveCount(0);
	await expect(rail.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);
	await expect(rail.locator('.z-num')).toHaveText(['01', '02', '03', '04', '05', '06', '08', '09', '10']);
});

test('T9b Escape dismisses the Settings dialog before navigating', async ({ page }) => {
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const upload = page.getByRole('button', { name: 'Add Custom', exact: true });
	await upload.click();
	const dialog = page.getByRole('dialog', { name: 'Upload Custom Model' });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(upload).toBeFocused();
	await expect(page).toHaveURL(/\/settings\/persona$/);
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(/\/app$/);
});

test('Settings rail stacks and keeps the active link usable on narrow screens', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const heading = page.getByRole('heading', { name: 'Display', exact: true });
	const rail = page.getByRole('navigation', { name: 'Settings' });
	const active = rail.getByRole('link', { name: 'Display', exact: true });
	await expect(rail).toHaveCSS('flex-direction', 'row');
	await expect(active).toHaveAttribute('aria-current', 'page');
	await expect(active).toBeInViewport();
	await expect(active).toHaveCSS('min-height', '44px');
	const box = (await rail.boundingBox())!;
	expect(box.y + box.height).toBeLessThanOrEqual((await heading.boundingBox())!.y);
});

test('T9c Settings frame applies to all eleven route roots', async ({ page }) => {
	await openApp(page);
	for (const route of ['persona', 'display', 'animations', 'llm', 'tts', 'stt', 'mcp', 'memory', 'data', 'mods', 'developer']) {
		await page.goto(`/app/settings/${route}`);
		await waitForHydration(page);
		const scroller = page.locator('.settings-content');
		const root = scroller.locator(':scope > *');
		await expect(root).toHaveCount(1);
		for (const [width, padding] of [[1440, '30px 36px 56px'], [390, '16px 16px 24px']] as const) {
			await page.setViewportSize({ width, height: 844 });
			await expect.soft(scroller, `${route} at ${width}px`).toHaveCSS('overflow-y', 'auto', { timeout: 1000 });
			const bounds = await scroller.boundingBox();
			expect.soft(bounds!.x + bounds!.width, `${route} at ${width}px scroller right edge`).toBeCloseTo(width, 0);
			await expect.soft(root, `${route} at ${width}px`).toHaveCSS('overflow-y', 'visible', { timeout: 1000 });
			await expect.soft(root, `${route} at ${width}px`).toHaveCSS('padding', padding, { timeout: 1000 });
			await expect.soft(root, `${route} at ${width}px`).toHaveCSS('max-width', route === 'memory' || route === 'data' ? '1200px' : '1040px', { timeout: 1000 });
		}
	}
});

for (const theme of ['light', 'dark'] as const) {
	test(`T9c Settings motifs are painted and inert in ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		// Well inside the innermost circle, between the navigation and the footer.
		const png = await page.screenshot({ clip: { x: 16, y: 950, width: 1, height: 1 }, scale: 'css' });
		const pixel = await page.evaluate(async base64 => {
			const img = new Image();
			img.src = `data:image/png;base64,${base64}`;
			await img.decode();
			const ctx = document.createElement('canvas').getContext('2d')!;
			ctx.drawImage(img, 0, 0);
			return Array.from(ctx.getImageData(0, 0, 1, 1).data);
		}, png.toString('base64'));
		expect(pixel).toEqual(theme === 'dark' ? [56, 55, 49, 255] : [218, 213, 197, 255]);

		const motifs = page.locator('svg.settings-tones');
		for (const width of [1440, 1000, 390]) {
			await page.setViewportSize({ width, height: 844 });
			await expect(motifs).toHaveCount(2);
			for (const svg of await motifs.all()) {
				await expect(svg).toHaveAttribute('aria-hidden', 'true');
				await expect(svg).toHaveCSS('z-index', '-1');
				const hits = await svg.evaluate(el => {
					const box = el.getBoundingClientRect();
					const parent = el.parentElement!.getBoundingClientRect();
					const left = Math.max(0, box.left, parent.left), right = Math.min(innerWidth, box.right, parent.right);
					const top = Math.max(0, box.top, parent.top), bottom = Math.min(innerHeight, box.bottom, parent.bottom);
					if (right <= left || bottom <= top) throw new Error('SVG has no visible sampling area');
					return Array.from({ length: 25 }, (_, i) => {
						const x = left + (i % 5 + .5) * (right - left) / 5;
						const y = top + (Math.floor(i / 5) + .5) * (bottom - top) / 5;
						return document.elementFromPoint(x, y)?.closest('svg.settings-tones') != null;
					});
				});
				expect(hits, `${width}px`).toEqual(Array(25).fill(false));
				await expect(svg).toHaveCSS('pointer-events', 'none');
			}
		}
	});

	test(`T9c Settings frame, sections and tonal motifs in ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		const dark = theme === 'dark';
		const frame = page.locator('.display-page');
		const sections = frame.locator('.settings-section');
		await expect(sections).toHaveCount(5);
		const sectionByTitle = (title: string) =>
			sections.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const boxOf = async (title: string) =>
			sectionByTitle(title).evaluate(el => el.getBoundingClientRect().toJSON());
		await expect.soft(frame).toHaveCSS('overflow-y', 'visible', { timeout: 1000 });
		await expect.soft(page.locator('.settings-content')).toHaveCSS('overflow-y', 'auto', { timeout: 1000 });
		await expect.soft(frame).toHaveCSS('max-width', '1040px', { timeout: 1000 });
		await expect.soft(frame).toHaveCSS('padding', '30px 36px 56px', { timeout: 1000 });
		await expect.soft(frame).toHaveCSS('gap', '30px 28px', { timeout: 1000 });
		const appearance = await boxOf('Appearance');
		const chat = await boxOf('Chat display');
		const typing = await boxOf('Typing indicator');
		const behavior = await boxOf('Behavior');
		expect.soft(appearance.width).toBe(chat.width);
		expect.soft(typing.top).toBe(behavior.top);
		expect.soft(behavior.left - typing.right).toBe(28);
		expect.soft(typing.width).toBeCloseTo((appearance.width - 28) * .5, 0);
		for (const title of ['Appearance', 'Chat display', 'Typing indicator', 'Behavior']) {
			const section = sectionByTitle(title);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect.soft(heading).toHaveCSS('text-transform', 'uppercase', { timeout: 1000 });
			await expect.soft(heading).toHaveCSS('font-family', /JetBrains Mono/, { timeout: 1000 });
			await expect.soft(heading).toHaveCSS('font-size', '12px', { timeout: 1000 });
			await expect.soft(heading).toHaveCSS('letter-spacing', '1.68px', { timeout: 1000 });
			await expect.soft(heading).toHaveCSS('gap', '9px', { timeout: 1000 });
			await expect.soft(card).toHaveCSS('padding', '18px', { timeout: 1000 });
			const index = await heading.evaluate(el => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color, style.fontSize, style.letterSpacing];
			});
			expect.soft(index).toEqual(['counter(settings-card, decimal-leading-zero) / ""', dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)', '11px', '0.88px']);
			await expect(card).toHaveCount(1);
			await expect.soft(card).toHaveCSS('background-color', dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)', { timeout: 1000 });
			expect.soft((await section.locator('header').boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
			await expect.soft(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 1000 });
		}
		const reset = sectionByTitle('Chat display').getByRole('button', { name: 'Reset to defaults' });
		await expect(sectionByTitle('Chat display').locator('header').getByRole('button', { name: 'Reset to defaults' })).toBeVisible();
		await reset.click({ trial: true });

		const back = page.getByRole('link', { name: 'Back', exact: true });
		await expect.soft(back).toHaveCSS('border-top', `1px solid ${dark ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)'}`, { timeout: 1000 });
		await expect.soft(page.locator('.nav-item[aria-current]')).toHaveCSS('border-top-color', dark ? 'rgb(255, 90, 31)' : 'rgb(22, 22, 21)', { timeout: 1000 });
		const railHeading = page.locator('.rail-heading');
		await expect.soft(railHeading).toHaveCSS('color', dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)', { timeout: 1000 });
		expect.soft(await railHeading.evaluate(el => getComputedStyle(el).fontWeight)).toBe(await railHeading.evaluate(el => getComputedStyle(el.parentElement!).fontWeight));

		for (const [surface, width, height, cx, cy, fills, rings, arc, opacity, rect] of [
			['sidebar', 236, 300, 0, 300, [262, 196, 134, 76], [196, 134, 76], 'M 0 118 A 182 182 0 0 1 128 300', '.55', [124, 296, 8, 4]],
			['canvas', 780, 780, 740, 740, [600, 470, 350, 235, 125], [600, 470, 350, 235], 'M 715 451 A 290 290 0 0 0 451 715', '.6', [447, 711, 8, 8]]
		] as const) {
			const svg = page.locator(`svg.settings-tones--${surface}`);
			await expect.soft(svg).toHaveAttribute('viewBox', `0 0 ${width} ${height}`, { timeout: 1000 });
			if (!(await svg.count())) continue;
			await expect(svg).toHaveAttribute('aria-hidden', 'true');
			await expect(svg).toHaveCSS('pointer-events', 'none');
			await expect(svg).toHaveCSS('bottom', '0px');
			await expect(svg).toHaveCSS(surface === 'sidebar' ? 'left' : 'right', '0px');
			const circles = await svg.locator('circle').evaluateAll(els => els.map(el =>
				['cx', 'cy', 'r'].map(key => Number(el.getAttribute(key)))));
			expect(circles).toEqual([...fills, ...rings].map(r => [cx, cy, r]));
			const tones = await svg.locator('circle').evaluateAll((els, count) => {
				const ctx = document.createElement('canvas').getContext('2d')!;
				return els.slice(0, count).map(el => { ctx.fillStyle = getComputedStyle(el).fill; return ctx.fillStyle; });
			}, fills.length);
			expect(tones).toEqual(surface === 'sidebar'
				? (dark ? ['#252421', '#2a2a26', '#30302b', '#383731'] : ['#e9e6de', '#e5e1d7', '#e0dccf', '#dad5c5'])
				: (dark ? ['#20201d', '#262622', '#2d2d28', '#36352f', '#403e37'] : ['#eeece6', '#e9e6dd', '#e3e0d4', '#dcd7c8', '#d4cebb']));
			await expect(svg.locator('circle').last()).toHaveCSS('stroke', dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(22, 22, 21, 0.06)');
			const path = svg.locator('path');
			await expect(path).toHaveAttribute('d', arc);
			await expect(path).toHaveAttribute('stroke-opacity', opacity);
			await expect(path).toHaveCSS('stroke', 'rgb(255, 90, 31)');
			await expect(path).toHaveCSS('stroke-width', '1.5px');
			expect(await svg.locator('rect').evaluate(el => ['x', 'y', 'width', 'height'].map(key => Number(el.getAttribute(key))))).toEqual(rect);
		}

		const capture = async (name: string) => {
			const dir = process.env.MODORA_SETTINGS_CAPTURES;
			if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${theme}-settings-${name}.png` });
		};
		await capture('display');
		await page.setViewportSize({ width: 390, height: 844 });
		const narrowTyping = await boxOf('Typing indicator');
		const narrowBehavior = await boxOf('Behavior');
		expect(narrowTyping.left).toBe(narrowBehavior.left);
		expect(narrowTyping.bottom).toBeLessThan(narrowBehavior.top);
		expect(narrowBehavior.top - narrowTyping.bottom).toBeCloseTo(30, 0);
		await capture('display-narrow');
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.getByRole('link', { name: 'Animations', exact: true }).click();
		await expect(page.getByRole('heading', { name: 'Your animations' })).toBeVisible();
		await capture('animations');
		if (process.env.MODORA_SETTINGS_CAPTURES) {
			await page.getByRole('link', { name: 'Developer', exact: true }).click();
			await expect(page.getByRole('heading', { name: 'Developer Tools' })).toBeVisible();
			await capture('developer');
			await page.setViewportSize({ width: 390, height: 844 });
			await capture('developer-narrow');
		}
	});
}

// Composite computed colors over their actual solid backgrounds before WCAG luminance.
async function contrast(target: Locator, property: 'color' | 'borderTopColor' | 'outlineColor', outside = false) {
	return target.evaluate((el, { property, outside }) => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 1;
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		const layers: string[] = [];
		const paint = (color: string) => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
		let opaque = false;
		for (let node: Element | null = el; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			const name = `${node.tagName}.${node.className}`;
			if (style.opacity !== '1') throw new Error(`Contrast cannot model opacity on ${name}: ${style.opacity}`);
			// An opaque layer hides deeper backgrounds, but not ancestor group opacity.
			if (opaque || (outside && node === el)) continue;
			if (style.backgroundImage !== 'none') throw new Error(`Contrast cannot model background-image on ${name}`);
			layers.unshift(style.backgroundColor);
			ctx.clearRect(0, 0, 1, 1);
			paint(style.backgroundColor);
			opaque = ctx.getImageData(0, 0, 1, 1).data[3] === 255;
		}
		const luminance = () => {
			const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(value => {
				const channel = value / 255;
				return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		paint('white');
		layers.forEach(paint);
		const background = luminance();
		paint(getComputedStyle(el)[property]);
		const foreground = luminance();
		return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
	}, { property, outside });
}

async function tabTo(page: Page, control: Locator) {
	await expect(control).toBeVisible();
	// Only keyboard navigation may reach the target; focus() would bypass the tab order.
	for (let step = 0; step < 40; step++) {
		await page.keyboard.press('Tab');
		if (await control.evaluate(el => el.matches(':focus-visible'))) return;
	}
	throw new Error(`Not reachable with :focus-visible within 40 Tabs: ${control}`);
}

async function openMcpForm(page: Page) {
	await page.route('**/api/mcp/tools', route => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
}

test('T8b Settings detail controls retain the signal accent', async ({ page }) => {
	await openMcpForm(page);
	const radio = page.getByRole('radio', { name: 'stdio', exact: true });
	// --accent normally aliases --color-signal at the root; distinguish the local declaration.
	await radio.evaluate((el: HTMLElement) => el.style.setProperty('--color-signal', 'rgb(11, 22, 33)'));
	await expect.soft(radio).toHaveCSS('accent-color', 'rgb(11, 22, 33)', { timeout: 1000 });
	await page.goto('/app/settings/developer');
	const admin = page.getByRole('checkbox', { name: 'Enable Mods administration' });
	await admin.evaluate((el: HTMLElement) => el.style.setProperty('--color-signal', 'rgb(11, 22, 33)'));
	await expect(admin).toHaveCSS('accent-color', 'rgb(11, 22, 33)', { timeout: 1000 });
});

test('T8b Settings checkboxes and radios use native borders in forced colors', async ({ page }) => {
	await openMcpForm(page);
	for (const control of [page.getByRole('radio', { name: 'stdio' }), page.getByRole('checkbox', { name: /Inject text tool results/ })]) {
		await page.emulateMedia({ forcedColors: 'active' });
		await expect(control).toHaveCSS('appearance', 'auto');
		const nativeBorder = await control.evaluate((el: HTMLInputElement) => {
			// Distinguish the native border from an author border of the same default width.
			el.style.setProperty('--z-stroke-width', '6px');
			const reference = document.createElement('input');
			reference.type = el.type;
			reference.style.setProperty('all', 'revert', 'important');
			el.parentElement!.append(reference);
			const border = getComputedStyle(reference).borderTop;
			reference.remove();
			return border;
		});
		await expect.soft(control).toHaveCSS('border-top', nativeBorder, { timeout: 1000 });
		await page.emulateMedia({ forcedColors: 'none' });
		await expect.soft(control).toHaveCSS('border-top-width', '1px', { timeout: 1000 });
	}
});

for (const scheme of ['light', 'dark'] as const) {
	test(`T8b unchecked Settings controls in ${scheme}`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 1050 });
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await openMcpForm(page);
		const verify = async (control: Locator, label: string, selectedRadio?: Locator) => {
			await expect(control).not.toBeChecked();
			await expect(control).toHaveCSS('border-top-style', 'solid');
			const fill = await contrast(control, 'borderTopColor');
			const surrounding = await contrast(control, 'borderTopColor', true);
			console.log(`${scheme} ${label}: ${fill.toFixed(2)}:1 vs fill; ${surrounding.toFixed(2)}:1 vs surroundings`);
			// H5 softens the hard night ink edge to --in-edge. Day stays a solid visible edge.
			if (scheme === 'dark') await expect(control).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.16)');
			else expect.soft(Math.min(fill, surrounding), label).toBeGreaterThanOrEqual(3);
			await tabTo(page, selectedRadio ?? control);
			// Native radio groups have one Tab stop. The arrow key reaches the unchecked choice.
			if (selectedRadio) await page.keyboard.press('ArrowRight');
			await expect(control).toBeFocused();
			expect(await control.evaluate(el => el.matches(':focus-visible'))).toBe(true);
			await expect(control).toHaveCSS('outline-style', 'solid');
			await expect(control).toHaveCSS('outline-width', '3px');
			await expect(control).toHaveCSS('outline-offset', '3px');
			expect(await contrast(control, 'outlineColor', true), `${label} focus contrast`).toBeGreaterThanOrEqual(3);
			if (selectedRadio) {
				await page.keyboard.press('ArrowLeft');
				await expect(selectedRadio).toBeChecked();
			}
		};
		for (const [name, selected] of [['stdio', 'HTTP'], ['Bearer', 'None']]) {
			await verify(page.getByRole('radio', { name, exact: true }), name, page.getByRole('radio', { name: selected, exact: true }));
		}
		const inject = page.getByRole('checkbox', { name: /Inject text tool results/ });
		await verify(inject, 'Inject text tool results');
		if (process.env.VISUAL_REVIEW) {
			await inject.blur();
			await page.locator('.form-card').screenshot({ path: test.info().outputPath(`mcp-controls-${scheme}.png`), animations: 'disabled' });
		}
		await inject.press('Space');
		await expect(inject).toBeChecked();
		await expect(inject).toHaveCSS('background-image', /^url\(/);
		await page.goto('/app/settings/developer');
		await waitForHydration(page);
		const admin = page.getByRole('checkbox', { name: 'Enable Mods administration' });
		const adminBox = page.locator('label.sq-check').filter({ has: admin }).locator('.box');
		await expect(admin).not.toBeChecked();
		await expect.soft(adminBox).toHaveCSS('background-color', scheme === 'dark' ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)');
		await expect(adminBox).toHaveCSS('border-top-style', 'solid');
		const fill = await contrast(adminBox, 'borderTopColor');
		const surrounding = await contrast(adminBox, 'borderTopColor', true);
		console.log(`${scheme} Enable Mods administration: ${fill.toFixed(2)}:1 vs fill; ${surrounding.toFixed(2)}:1 vs surroundings`);
		expect.soft(Math.min(fill, surrounding), 'Enable Mods administration').toBeGreaterThanOrEqual(3);
		await tabTo(page, admin);
		await expect(admin).toBeFocused();
		expect(await admin.evaluate(el => el.matches(':focus-visible'))).toBe(true);
		await expect(adminBox).toHaveCSS('outline-style', 'solid');
		await expect(adminBox).toHaveCSS('outline-width', '3px');
		await expect(adminBox).toHaveCSS('outline-offset', '2px');
		expect(await contrast(adminBox, 'outlineColor', true), 'Enable Mods administration focus contrast').toBeGreaterThanOrEqual(3);
		if (process.env.VISUAL_REVIEW) {
			await admin.blur();
			await page.locator('.section-block').filter({ has: admin }).screenshot({ path: test.info().outputPath(`developer-controls-${scheme}.png`), animations: 'disabled' });
		}
		await admin.press('Space');
		await expect(admin).toBeChecked();
		await expect(adminBox).toHaveCSS('background-color', 'rgb(255, 90, 31)');
		await expect(page.getByRole('link', { name: 'Mods', exact: true })).toBeVisible();
	});
}

test('T8b Companion and overlay composer meet contrast and keyboard focus thresholds', async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	for (const route of ['/app', '/overlay']) {
		await page.goto(route);
		await waitForHydration(page);
		if (route === '/overlay') await page.getByRole('button', { name: 'Open chat', exact: true }).click();
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		const frame = page.locator('.input-wrapper').filter({ has: input });
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
			await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
			await tabTo(page, input);
			await expect(frame).toHaveCSS('outline-style', 'solid');
			await expect(frame).toHaveCSS('outline-width', '3px');
			await expect(frame).toHaveCSS('outline-offset', '3px');
			await expect(input).toHaveCSS('color', scheme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(236, 234, 228)');
			const text = await contrast(input, 'color');
			const border = await contrast(frame, 'borderTopColor');
			console.log(`${route} ${scheme}: composer text ${text.toFixed(2)}:1; frame ${border.toFixed(2)}:1 vs fill`);
			expect.soft(text).toBeGreaterThanOrEqual(4.5);
			expect.soft(border).toBeGreaterThanOrEqual(3);
			if (route === '/overlay') {
				await expect(page.locator('.chat-bar-container')).toHaveCSS('animation-name', 'none');
			}
		}
	}
});

for (const theme of ['light', 'dark']) {
	test(`every settings page fits the viewport in ${theme} mode`, async ({ page }) => {
		test.setTimeout(90_000);
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
		await prepareOmniVoice(page);
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark', reducedMotion: 'reduce' });
		for (const route of [
			'persona',
			'display',
			'animations',
			'llm',
			'tts',
			'stt',
			'mcp',
			'memory',
			'data',
			'developer'
		]) {
			await page.goto(`/app/settings/${route}`);
			await expect(page.locator('.nav-item[aria-current="page"]')).toHaveCount(1);
			await waitForHydration(page);
			if (route === 'tts')
				await expect(
					page.getByRole('heading', { name: 'Primary voice', exact: true })
				).toBeVisible();
			if (route === 'mcp') {
				await page.getByRole('button', { name: 'Add Server', exact: true }).click();
				await page.getByRole('radio', { name: 'Bearer', exact: true }).check();
			}
			await page.evaluate(
				(theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
				theme
			);
			await expect(page.locator('.content')).toBeVisible();
			const headerRoutes = ['persona', 'display', 'animations', 'llm', 'tts', 'stt', 'mcp', 'memory', 'developer'];
			const selectors = ['.nav-item[aria-current="page"] > span:last-child'];
			if (headerRoutes.includes(route)) selectors.push('.page-header h2', '.page-header p');
			for (const selector of selectors) {
				const text = page.locator(selector).first();
				await expect(text).toBeVisible();
				expect.soft(await contrast(text, 'color'), `${route} ${selector}`).toBeGreaterThanOrEqual(4.5);
			}
			const overflow = await page.evaluate(() => {
				const content = document.querySelector('.content')!.getBoundingClientRect();
				return Array.from(
					document.querySelectorAll(
						'.content input, .content select, .content textarea, .content button'
					)
				)
					.filter((el) => {
						const box = el.getBoundingClientRect();
						return (
							box.width > 0 &&
							box.height > 0 &&
							!el.classList.contains('sr-only') &&
							(box.x < content.x - 1 || box.right > content.right + 1)
						);
					})
					.map((el) => el.outerHTML.slice(0, 160));
			});
			expect(overflow, `${route} has clipped controls`).toEqual([]);
			const scrollOverflow = await page
				.locator('.page, .display-page, .character-screen, .dev-split')
				.evaluateAll((elements) =>
					elements.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)
				);
			expect(scrollOverflow, `${route} scrolls horizontally`).toEqual([]);
			await snap(page, `settings-${route}-${theme}.png`);
			if (route === 'developer')
				await page
					.getByRole('button', { name: 'Reset Character Data', exact: true })
					.scrollIntoViewIfNeeded();
		}
	});
}

for (const theme of ['light', 'dark'] as const) {
	test(`LLM, TTS and STT use the service settings recipes in ${theme} mode`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await prepareOmniVoice(page);
		const paper = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(42, 42, 39)';
		const field = theme === 'light' ? 'rgb(243, 242, 238)' : 'rgb(53, 53, 48)';
		const focus = theme === 'light' ? 'rgb(22, 22, 21)' : 'rgb(255, 110, 56)';

		await page.goto('/app/settings/llm');
		await waitForHydration(page);
		await page.getByRole('switch', { name: 'Chat (LLM)', exact: true }).check();
		const provider = page.getByRole('button', { name: 'Select LLM provider...' });
		await provider.click();
		const menu = page.getByRole('menu');
		await expect(menu).toHaveCSS('border-radius', '0px');
		await expect(menu).toHaveCSS('background-color', paper);
		await menu.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
		await expect(page.getByRole('button', { name: 'OpenAI-Compatible', exact: true })).toHaveCSS('background-color', field);
		const cardPlate = theme === 'light' ? 'rgb(184, 179, 164)' : 'rgb(58, 57, 51)';
		const cardShadow = theme === 'light' ? `${cardPlate} 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px` : `${cardPlate} 5px 5px 0px 0px`;
		await expect(page.locator('.settings-section > .settings-group').first()).toHaveCSS('box-shadow', cardShadow);
		const advanced = page.getByText('Advanced Parameters', { exact: true });
		const disclosure = page.locator('details').filter({ has: advanced });
		await expect(disclosure).toHaveCSS('border-radius', '0px');
		await advanced.press('Enter');
		await expect(disclosure.getByRole('slider', { name: /Temperature/ })).toBeVisible();
		await expect(disclosure).toHaveCSS('border-radius', '0px');
		await snap(page, `t7a-llm-${theme}.png`);

		await page.goto('/app/settings/tts');
		await expect(page.getByRole('heading', { name: 'Primary voice', exact: true })).toBeVisible();
		await expect(page.locator('.settings-section').filter({ hasText: 'Primary voice' }).last().locator(':scope > .settings-group')).toHaveCSS('background-color', paper);
		await expect(page.getByRole('radio', { name: 'Cloned', exact: true }).first().locator('..')).toHaveCSS('border-top-width', '1px');
		await expect(page.getByRole('button', { name: 'Regenerate', exact: false }).first()).toHaveCSS('border-radius', '0px');
		await snap(page, `t7a-tts-${theme}.png`);

		await page.goto('/app/settings/stt');
		await waitForHydration(page);
		const timeout = page.getByRole('spinbutton', { name: 'Transcription timeout (seconds)' });
		await expect(timeout).toHaveCSS('background-color', field);
		await expect(timeout).toHaveCSS('border-top-width', '1px');
		await timeout.focus();
		await expect(timeout).toHaveCSS('outline', `${focus} solid 3px`);
		await expect(timeout).toHaveCSS('outline-offset', '3px');
		await timeout.fill('45');
		await timeout.press('Tab');
		await page.reload();
		await waitForHydration(page);
		await expect(timeout).toHaveValue('45');
		await snap(page, `t7a-stt-${theme}.png`);
	});
}

test('OmniVoice fields preserve primary and alternative voice settings through reload', async ({
	page
}) => {
	await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await expect(page.getByRole('heading', { name: 'Primary voice', exact: true })).toBeVisible();
	const before = await speechSettings(page);
	const speed = page.getByRole('slider', { name: 'Speed', exact: true });
	await speed.focus();
	await speed.press('ArrowRight');
	const steps = page.getByRole('slider', { name: 'Num Step', exact: true });
	await steps.focus();
	await steps.press('ArrowRight');
	await selectOption(page, page.locator('#omnivoice-language'), 'de');
	await selectOption(page, page.locator('#omnivoice-voice'), 'ash');
	const changed = await speechSettings(page);
	expect(changed.speed).toBe(1.1);
	expect(changed.numStep).toBe(33);
	expect(changed.activeLanguage).toBe('de');
	expect(changed.activeVoiceId).toBe('ash');
	for (const key of [
		'altLanguage',
		'altVoiceId',
		'altSpeed',
		'altNumStep',
		'positionTemperature',
		'classTemperature'
	])
		expect(changed[key]).toEqual(before[key]);
	await page.reload();
	await expect(speed).toHaveValue('1.1');
	await expect(page.locator('#omnivoice-alt-language')).toHaveAttribute('data-value', 'ja');
	await page.getByRole('checkbox', { name: 'Speak foreign words with a second voice' }).uncheck();
	await expect(page.locator('#omnivoice-alt-language')).toHaveCount(0);
	await page.getByRole('checkbox', { name: 'Speak foreign words with a second voice' }).check();
	await expect(page.locator('#omnivoice-alt-language')).toHaveAttribute('data-value', 'ja');
	await snap(page, 'omnivoice-edited.png');
	await page.getByRole('radio', { name: 'Cloned', exact: true }).first().check();
	await page.getByRole('button', { name: 'Clone New', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	const box = (await dialog.boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Clone New', exact: true })).toBeVisible();
});

test('shared LLM and display controls keep their existing values and callbacks', async ({
	page
}) => {
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	const toggle = page.getByRole('switch', { name: 'Chat (LLM)', exact: true });
	await toggle.click();
	await expect(toggle).toBeChecked();
	await toggle.click();
	await expect(toggle).not.toBeChecked();
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	await page
		.getByRole('group', { name: 'Chat display mode' })
		.getByRole('button', { name: 'Chat window', exact: true })
		.click();
	await expect(page.getByRole('group', { name: 'Chat window layout' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Reset position' })).toHaveCount(0);
	await page
		.getByRole('group', { name: 'Chat window dock side' })
		.getByRole('button', { name: 'Left', exact: true })
		.click();
	await page.getByRole('switch', { name: 'Wait tone', exact: true }).check();
	await page.getByRole('button', { name: 'Increase typing delay' }).click();
	await page.reload();
	await expect(page.getByRole('switch', { name: 'Wait tone', exact: true })).toBeChecked();
	await expect(
		page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })
	).toHaveValue('0.1');
	await page.getByRole('button', { name: 'Reset to defaults' }).click();
	await expect(
		page
			.getByRole('group', { name: 'Chat display mode' })
			.getByRole('button', { name: 'Chat window', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
	await expect(
		page
			.getByRole('group', { name: 'Chat window dock side' })
			.getByRole('button', { name: 'Right', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('switch', { name: 'Wait tone', exact: true })).toBeChecked();
	await expect(
		page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })
	).toHaveValue('0.1');
});

test('the separate vision model keeps its own provider and model next to chat', async ({ page }) => {
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	const chat = page.getByRole('switch', { name: 'Chat (LLM)', exact: true });
	await chat.click();
	await page.getByText('Select LLM provider...').click();
	await page.getByRole('menuitem', { name: /OpenAI$/ }).click();
	const vision = page.getByRole('switch', { name: 'Separate vision model', exact: true });
	await expect(vision).not.toBeChecked();
	await expect(page.getByText(/^Off\. Photos go to your chat model/)).toBeVisible();
	await vision.click();
	await page.getByText('Select vision provider...').click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator('#vision-base-url').fill('http://localhost:9/v1');
	const sees = page.locator('#vision-sees-images');
	await page.locator('#vision-custom-model').fill('some-text-model');
	await expect(sees).not.toBeChecked();
	await expect(page.getByText('Turn this on if the model takes images.')).toBeVisible();
	await page.locator('#vision-custom-model').fill('llava:13b');
	await expect(sees).toBeChecked();
	await expect(page.locator('details.llm-advanced-params')).toHaveCount(0);
	await page.reload();
	await waitForHydration(page);
	await expect(vision).toBeChecked();
	await expect(page.locator('#vision-custom-model')).toHaveValue('llava:13b');
	const saved = await page.evaluate(() => ({
		chat: JSON.parse(localStorage.getItem('modora-module-consciousness') ?? '{}').settings?.activeProvider,
		vision: JSON.parse(localStorage.getItem('modora-module-vision') ?? '{}').settings
	}));
	expect(saved).toEqual({ chat: 'openai', vision: { activeProvider: 'openai-compatible', activeModel: 'llava:13b' } });
});

test('vision follows what the provider reports, and the user can override it', async ({ page }) => {
	await page.route('**/api/providers/models', (route) =>
		route.fulfill({
			json: {
				models: [
					{ id: 'google/gemma-4-e4b', name: 'google/gemma-4-e4b', vision: true },
					{ id: 'plain-text-model', name: 'plain-text-model', vision: false }
				]
			}
		})
	);
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await page.getByRole('switch', { name: 'Chat (LLM)', exact: true }).click();
	await page.getByText('Select LLM provider...').click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator('#llm-base-url').fill('http://localhost:9/v1');
	await page.getByRole('button', { name: 'Refresh models' }).click();
	await page.locator('#llm-custom-model').fill('google/gemma-4-e4b');

	// No name hint covers Gemma 4; the provider's answer does (#265)
	const sees = page.locator('#llm-sees-images');
	await expect(sees).toBeChecked();
	await expect(page.getByText('Reported by OpenAI-Compatible.')).toBeVisible();

	await page.locator('#llm-custom-model').fill('plain-text-model');
	await expect(sees).not.toBeChecked();
	await sees.click();
	await expect(sees).toBeChecked();
	await expect(page.getByText('Set by you.')).toBeVisible();

	await page.goto('/app');
	await waitForHydration(page);
	const attach = page.getByRole('button', { name: 'Attach an image' });
	await expect(attach).toHaveAttribute('title', 'Attach an image');

	// Switching back to the detected answer drops the override
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await sees.click();
	await expect(sees).not.toBeChecked();
	await expect(page.getByText('Reported by OpenAI-Compatible.')).toBeVisible();
	const overrides = await page.evaluate(
		() => JSON.parse(localStorage.getItem('modora-settings') ?? '{}').providerConfigs?.['openai-compatible']?.visionOverrides
	);
	expect(overrides).toEqual({});
	await page.goto('/app');
	await waitForHydration(page);
	await expect(attach).toHaveAttribute('title', 'This model cannot see images');
});

test('the separate vision model gates photos by its own Can see images switch', async ({ page }) => {
	await openApp(page);
	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await page.getByRole('switch', { name: 'Separate vision model', exact: true }).click();
	await page.getByText('Select vision provider...').click();
	await page.getByRole('menuitem', { name: 'OpenAI-Compatible' }).click();
	await page.locator('#vision-base-url').fill('http://localhost:9/v1');
	await page.locator('#vision-custom-model').fill('llava:13b');
	const sees = page.locator('#vision-sees-images');
	await expect(sees).toBeChecked();
	await sees.click();
	await expect(page.getByText('Set by you.')).toBeVisible();

	await page.goto('/app');
	await waitForHydration(page);
	const attach = page.getByRole('button', { name: 'Attach an image' });
	await expect(attach).toHaveAttribute('title', 'This model cannot see images');

	await page.goto('/app/settings/llm');
	await waitForHydration(page);
	await sees.click();
	await page.goto('/app');
	await waitForHydration(page);
	await expect(attach).toHaveAttribute('title', 'Attach an image');
});

test('settings search finds categories and Escape clears it without leaving settings', async ({ page }) => {
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	await page.keyboard.press('/');
	const search = page.getByRole('textbox', { name: 'Search settings' });
	await expect(search).toBeFocused();
	await snap(page, 'settings-search-focused.png');
	await search.fill('voice');
	await expect(page.locator('.nav-item')).toHaveCount(1);
	await expect(page.getByRole('link', { name: 'TTS', exact: true })).toBeVisible();
	await search.fill('no-such-setting');
	await expect(page.locator('.search-empty')).toHaveText('No matching settings');
	await search.press('Escape');
	await expect(search).toHaveValue('');
	await expect(page).toHaveURL(/\/settings\/display$/);
	await expect(page.getByRole('link', { name: 'Display', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('T6c: top controls keep keyboard order and repaint while open', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	const toolbar = page.locator('.top-toolbar');
	const bell = toolbar.getByRole('button', { name: 'Open reminders' });
	const info = toolbar.getByRole('button', { name: 'App info' });
	const controls = toolbar.getByRole('button', { name: 'Controls', exact: true });
	await bell.focus();
	await page.keyboard.press('Enter');
	await expect(toolbar.getByText('Open tasks', { exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(toolbar.getByText('Open tasks', { exact: true })).toBeHidden();
	await expect(bell).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(info).toBeFocused();
	for (const name of ['Open reminders', 'Photoboard', 'Open memory graph', 'Open photo mode']) {
		await page.keyboard.press('Shift+Tab');
		await expect(toolbar.getByRole('button', { name, exact: true })).toBeFocused();
	}
	await controls.focus();
	await expect(controls).toBeFocused();
	await page.keyboard.press('Enter');
	await page.keyboard.press('Tab');
	const settings = toolbar.getByRole('button', { name: 'Settings', exact: true });
	await expect(settings).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(toolbar.getByRole('button', { name: 'Camera settings' })).toBeFocused();
	await page.keyboard.press('Tab');
	const theme = toolbar.getByRole('button', { name: /^Theme:/ });
	await expect(theme).toBeFocused();
	const captureDir = process.env.MODORA_LAYOUT_CAPTURES;
	for (const [index, [label, scheme, paper, border, onSignal, ring]] of [
		['System', 'light', 'rgb(255, 255, 255)', 'rgb(22, 22, 21)', 'rgb(22, 22, 21)', 'rgb(22, 22, 21)'],
		['Light', 'light', 'rgb(255, 255, 255)', 'rgb(22, 22, 21)', 'rgb(22, 22, 21)', 'rgb(22, 22, 21)'],
		['Dark', 'dark', 'rgb(42, 42, 39)', 'rgb(60, 59, 54)', 'rgb(17, 17, 16)', 'rgb(255, 110, 56)']
	].entries()) {
		if (index > 0) {
			await page.keyboard.press('Enter');
			await expect(controls).toHaveAttribute('aria-expanded', 'true');
			for (let tab = 0; tab < 3; tab++) await page.keyboard.press('Tab');
		}
		await expect(theme).toHaveAccessibleName(`Theme: ${label}`);
		await expect(theme).toBeFocused();
		await expect(controls).toHaveAttribute('aria-expanded', 'true');
		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
		for (const control of [bell, info, theme, settings]) {
			await expect.soft.poll(() => control.evaluate(el => {
				const css = getComputedStyle(el);
				return [css.backgroundColor, css.borderTop, css.borderRadius, css.boxShadow];
			})).toEqual([paper, `1px solid ${border}`, '0px', scheme === 'dark' ? 'rgb(58, 57, 51) 2px 2px 0px 0px' : 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px']);
		}
		await expect.soft.poll(() => controls.evaluate(el => {
			const css = getComputedStyle(el);
			return [css.backgroundColor, css.borderTop, css.color, css.boxShadow];
		})).toEqual(['rgb(255, 90, 31)', scheme === 'dark' ? '1px solid rgb(255, 90, 31)' : '1px solid rgb(22, 22, 21)', onSignal, scheme === 'dark' ? 'rgb(58, 57, 51) 2px 2px 0px 0px' : 'rgb(184, 179, 164) 2px 2px 0px 0px, rgb(22, 22, 21) 3px 3px 0px 0px']);
		await expect.soft(theme).toHaveCSS('outline', `${ring} solid 3px`);
		await expect.soft(theme).toHaveCSS('outline-offset', '3px');
		if (captureDir && label !== 'System')
			await page.screenshot({ path: `${captureDir}/companion-${label === 'Light' ? 'day' : 'night'}-theme-open.png`, animations: 'disabled' });
		await page.keyboard.press('Enter');
		await expect(controls).toBeFocused();
		await expect(controls).toHaveAttribute('aria-expanded', 'false');
		await expect(theme).toHaveCount(0);
	}
	await page.keyboard.press('Enter');
	await expect(controls).toHaveAttribute('aria-expanded', 'true');
	await page.keyboard.press('Tab');
	await expect(settings).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(toolbar.getByRole('button', { name: 'Camera settings' })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(theme).toHaveAccessibleName('Theme: System');
	await page.keyboard.press('Escape');
	await expect(theme).toHaveCount(0);
	await expect(controls).toBeFocused();
	await expect(controls).toHaveAttribute('aria-expanded', 'false');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Tab');
	await expect(settings).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/app\/settings(?:\/[^?]*)?$/);
});

test('appearance persists and app tokens follow the selected theme', async ({ page }) => {
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const themes = page.getByRole('group', { name: 'Color mode' });
	for (const [label, canvas, signalText, focus] of [
		['Light', '#f3f2ee', '#c03a07', '#161615'],
		['Dark', '#1a1a18', '#ff7a47', '#ff6e38']
	]) {
		await themes.getByRole('button', { name: label, exact: true }).click();
		await page.reload();
		await waitForHydration(page);
		await expect(themes.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
		const colors = await page.evaluate(() => {
			const style = getComputedStyle(document.documentElement);
			return ['--bg-page', '--accent', '--accent-text', '--color-focus'].map(name =>
				style.getPropertyValue(name).trim().toLowerCase()
			);
		});
		expect(colors).toEqual([canvas, '#ff5a1f', signalText, focus]);
	}
	await page.emulateMedia({ colorScheme: 'light' });
	await themes.getByRole('button', { name: 'System', exact: true }).click();
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await page.emulateMedia({ colorScheme: 'dark' });
	await expect(page.locator('html')).toHaveClass(/dark/);
});


test('open dropdown repaints on a live theme change and keeps keyboard selection and dismissal', async ({ page }) => {
	await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	const language = page.locator('#omnivoice-language');
	for (const theme of ['light', 'dark']) {
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark', reducedMotion: 'reduce' });
		await language.focus();
		await language.press('ArrowDown');
		const popup = page.getByRole('listbox');
		await expect(popup).toBeVisible();
		const box = (await popup.boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
		expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
		const recipe = await popup.evaluate(el => {
			const style = getComputedStyle(el);
			return { radius: style.borderRadius, padding: style.padding };
		});
		expect(recipe.radius).toBe('0px');
		expect(recipe.padding).toBe('4px');
		await expect(popup).toHaveCSS('backdrop-filter', 'none');
		await expect(popup).toHaveCSS('border-top-width', '1px');
		const assertFocusRing = async () => {
			await expect(language).toHaveCSS('outline-style', 'solid');
			await expect(language).toHaveCSS('outline-width', '3px');
			await expect(language).toHaveCSS('outline-offset', '3px');
			await expect(language).toHaveCSS('outline-color', theme === 'dark' ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)');
		};
		await assertFocusRing();
		// Check the paper surface, then change OS theme without reopening the menu.
		const darkSurface = 'rgb(42, 42, 39)';
		await expect(popup).toHaveCSS('background-color', theme === 'dark' ? darkSurface : 'rgb(255, 255, 255)');
		await snap(page, `language-dropdown-${theme}.png`);
		if (theme === 'light') {
			await page.emulateMedia({ colorScheme: 'dark' });
			await expect(popup).toHaveCSS('background-color', darkSurface);
			await page.emulateMedia({ colorScheme: 'light' });
		}
		await page.keyboard.press('Escape');
		await expect(popup).toHaveCount(0);
		await expect(language).toBeFocused();
		await assertFocusRing();
		await expect(page).toHaveURL(/settings\/tts$/);
	}
	await language.press('ArrowDown');
	await page.keyboard.press('Home');
	const firstValue = await page.getByRole('option').first().getAttribute('data-value');
	await page.keyboard.press('Enter');
	await expect(language).toHaveAttribute('data-value', firstValue!);
	expect((await speechSettings(page)).activeLanguage).toBe(firstValue);
	await page.locator('.dropdown-trigger').click();
	await expect(page.getByRole('menu')).toBeVisible();
	await snap(page, 'provider-dropdown-dark.png');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toHaveCount(0);
	await expect(page.locator('.dropdown-trigger')).toBeFocused();
});

for (const theme of ['light', 'dark'] as const) {
	for (const [route, label] of [
		['persona', 'Character'], ['display', 'Display'],
		['animations', 'Animations'], ['memory', 'Memory']
	] as const) {
		test(`T7b ${route} settings recipes in ${theme}`, async ({ page }) => {
			const dark = theme === 'dark';
			const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
			const ink = dark ? 'rgb(207, 203, 194)' : 'rgb(22, 22, 21)';
			const plate = dark ? 'rgb(58, 57, 51)' : 'rgb(184, 179, 164)';
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
			await page.goto(`/app/settings/${route}`);
			await waitForHydration(page);
			await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
			const active = page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: label, exact: true });
			await expect(active).toHaveAttribute('aria-current', 'page');
			await expect(active.locator('.z-num')).toHaveText(/^0[1-9]$/);
			const card = page.locator(route === 'memory' ? '.memory-graph' : '.settings-section > .settings-group').first();
			await expect(card).toHaveCSS('background-color', paper);
			await expect(card).toHaveCSS('border-top', `1px solid ${dark ? 'rgb(60, 59, 54)' : ink}`);
			await expect(card).toHaveCSS('border-radius', '0px');
			await expect(card).toHaveCSS('box-shadow', dark ? `${plate} 5px 5px 0px 0px` : `${plate} 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px`);
			const actionScope = route === 'animations'
				? page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your animations' }) })
				: page;
			const action = actionScope.getByRole('button', { name: ({
				persona: 'Add Custom', display: 'Reset to defaults',
				animations: 'Upload', memory: 'Expand graph'
			})[route], exact: true });
			const btnEdge = dark ? 'rgb(60, 59, 54)' : 'rgb(22, 22, 21)';
			const accent = 'rgb(255, 90, 31)';
			const dangerEdge = dark ? 'rgb(142, 32, 24)' : 'rgb(22, 22, 21)';
			const actionKind = await action.evaluate((el) =>
				el.classList.contains('btn-primary') ? 'primary'
				: el.classList.contains('btn-danger') ? 'danger'
				: el.classList.contains('btn') ? 'neutral' : 'card');
			// Display night keeps its --in-edge override. Add Custom is a card, not a .btn.
			const actionEdge = actionKind === 'primary' ? (dark ? accent : 'rgb(22, 22, 21)')
				: actionKind === 'danger' ? dangerEdge
				: route === 'display' && dark ? 'rgba(236, 234, 228, 0.16)'
				: actionKind === 'card' ? btnEdge
				: btnEdge;
			await expect(action).toHaveCSS('border-top', `1px solid ${actionEdge}`);
			await expect(action).toHaveCSS('border-radius', '0px');
			if (route === 'display') {
				const selected = page.getByRole('group', { name: 'Color mode' }).getByRole('button', { pressed: true });
				await expect(selected).toHaveCSS('background-color', dark ? 'rgb(236, 234, 228)' : 'rgb(22, 22, 21)');
				await expect(selected).toHaveCSS('color', paper);
				await expect(active).toHaveCSS('background-color', 'rgb(255, 90, 31)');
			}
			if (route === 'persona') {
				const avatar = page.locator('.model-card[aria-pressed="true"]');
				await expect(avatar).toHaveCSS('border-radius', '0px');
				await expect(avatar.locator('.model-preview')).toHaveCSS('border-radius', '0px');
			}
			await snap(page, `T7b-${route}-${theme}.png`);

			const control = route === 'persona' ? page.getByRole('textbox', { name: 'Character name' })
				: route === 'display' ? page.getByRole('button', { name: 'Immersive', exact: true })
				: route === 'animations' ? page.getByRole('button', { name: 'Thinking animation' })
				: page.getByRole('tab', { name: 'Graph', exact: true });
			await expect(control).toBeVisible();
			await control.focus();
			await expect(control).toBeFocused();
			await expect(control).toHaveCSS('border-radius', '0px');
			await expect(control).toHaveCSS('outline', `${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`);
			await expect(control).toHaveCSS('outline-offset', '3px');

			if (route === 'animations') {
				const value = await control.getAttribute('data-value');
				await control.press('ArrowDown');
				const menu = page.getByRole('listbox');
				await expect(menu).toHaveCSS('background-color', paper);
				await expect(menu).toHaveCSS('border-top', `1px solid ${dark ? 'rgba(236, 234, 228, 0.16)' : ink}`);
				await expect(menu).toHaveCSS('backdrop-filter', 'none');
				await page.keyboard.press('Escape');
				await expect(menu).toHaveCount(0);
				await expect(control).toBeFocused();
				await expect(control).toHaveAttribute('data-value', value!);
			}
		});
	}
}

test('Animations retains the thinking choice and built-in emote availability after reload', async ({ page }) => {
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	const thinking = page.getByRole('button', { name: 'Thinking animation' });
	await selectOption(page, thinking, 'idle_1');
	await expect(thinking).toHaveText('Idle 1');
	const availability = page.getByRole('switch', { name: /^Companion can use / }).first();
	await expect(availability).toBeVisible();
	const previous = await availability.getAttribute('aria-checked');
	await availability.click();
	const next = previous === 'true' ? 'false' : 'true';
	await expect(availability).toHaveAttribute('aria-checked', next);
	await page.reload();
	await waitForHydration(page);
	await expect(thinking).toHaveText('Idle 1');
	await expect(availability).toHaveAttribute('aria-checked', next);
});

test('Fish Audio setup offers its models and voices without a failed model fetch', async ({
	page
}) => {
	await openApp(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/modules.svelte.ts';
		await (await import(/* @vite-ignore */ path)).modulesStore.setModuleEnabled('speech', true);
	});
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	await page.locator('.content .dropdown-trigger').click();
	await page.getByRole('menuitem', { name: 'Fish Audio', exact: true }).click();

	const key = page.getByLabel('API Key', { exact: true });
	await key.fill('browser-test-only');
	await key.press('Tab');
	// Fish Audio has no model-list endpoint, so the key blur must settle on the
	// registry models rather than an "Unknown provider" error.
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const path = '/src/lib/stores/settings.svelte.ts';
				const { settingsStore } = await import(/* @vite-ignore */ path);
				return settingsStore.getCachedModels('fish-audio')?.map((m: { id: string }) => m.id);
			})
		)
		.toEqual(['s2.1-pro', 's2.1-pro-free', 's2-pro', 's1']);
	await expect(key).not.toHaveClass(/error/);
	await expect(page.locator('.model-dropdown-trigger')).toHaveText('S2.1 Pro');
	await expect(page.getByLabel('Voice ID', { exact: true })).toHaveValue(
		'933563129e564b19a115bedd57b7406a'
	);
	await expect(page.locator('#fish-audio-voices option')).toHaveCount(9);
	expect(await speechSettings(page)).toMatchObject({
		activeProvider: 'fish-audio',
		activeModel: 's2.1-pro',
		activeVoiceId: '933563129e564b19a115bedd57b7406a'
	});
	await snap(page, 'fish-audio-settings.png');
});

for (const theme of ['light', 'dark'] as const) {
	test(`T7c Data previews and cancels sensitive actions in ${theme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/data');
		await waitForHydration(page);
		const file = page.getByLabel('Import save file');
		const importButton = page.getByRole('button', { name: 'Import', exact: true });
		const clear = page.getByRole('button', { name: 'Clear All Data', exact: true });
		const confirm = page.getByRole('button', { name: 'Yes, Delete Everything', exact: true });
		const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
		await expect(importButton).toHaveCount(0);
		await expect(confirm).toHaveCount(0);
		await file.setInputFiles({
			name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}')
		});
		await expect(page.getByText('Invalid save file format')).toBeVisible();
		await expect(importButton).toHaveCount(0);
		const download = page.waitForEvent('download');
		await page.getByRole('button', { name: 'Download Save File' }).click();
		const save = await download;
		expect(save.suggestedFilename()).toMatch(/\.json$/);
		await file.setInputFiles(await save.path());
		await expect(page.getByText('Save File Preview')).toBeVisible();
		await expect(page.getByRole('radio', { name: /Replace/ })).toBeChecked();
		await page.getByRole('radio', { name: /Merge/ }).press('Space');
		await expect(page.getByRole('radio', { name: /Merge/ })).toBeChecked();
		await expect(importButton).toBeEnabled();
		await cancel.press('Enter');
		await expect(importButton).toHaveCount(0);
		await expect(file).toHaveValue('');
		await clear.press('Enter');
		await expect(confirm).toBeVisible();
		await expect(page.getByText(/Are you sure\? Saves, memories/)).toBeVisible();
		await cancel.press('Enter');
		await expect(confirm).toHaveCount(0);
		await expect(clear).toBeVisible();

		const dark = theme === 'dark';
		const card = page.locator('.settings-section > .settings-group').first();
		await expect(card).toHaveCSS('border-top-width', '1px');
		await expect(card).toHaveCSS('border-radius', '0px');
		const [paper, shadow] = await card.evaluate(el => {
			const probe = document.createElement('span');
			el.append(probe);
			try {
				probe.style.backgroundColor = 'var(--z-paper)';
				probe.style.boxShadow = 'var(--sh-card)';
				const css = getComputedStyle(probe);
				return [css.backgroundColor, css.boxShadow];
			} finally {
				probe.remove();
			}
		});
		await expect(card).toHaveCSS('background-color', paper);
		await expect(card).toHaveCSS('box-shadow', shadow);
		const drop = page.locator('.data-management .drop');
		await expect(drop).toHaveCSS('border-top-width', '1px');
		await expect(drop).toHaveCSS('border-top-style', 'dashed');
		const choose = page.getByRole('button', { name: /Choose file/ });
		await choose.focus();
		await expect(choose).toHaveCSS('outline', `${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`);
		await expect(choose).toHaveCSS('outline-offset', '3px');
		await choose.blur();
		await snap(page, `T7c-data-${dark ? 'night' : 'day'}.png`);
	});

	test(`T7c Developer cards and keyboard menu in ${theme}`, async ({ page }) => {
		if (!process.env.VISUAL_REVIEW) {
			await page.addInitScript(() => Object.assign(globalThis, { __modoraE2eNoAvatar: true }));
		}
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/developer');
		await waitForHydration(page);
		const dark = theme === 'dark';
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		const card = page.locator('section.section-block').filter({ has: page.getByRole('heading', { name: 'MODS', exact: true }) }).locator(':scope > .flat-card');
		await expect(card).toHaveCSS('border-top-width', '1px');
		await expect(card).toHaveCSS('border-radius', '0px');
		await expect(card).toHaveCSS('background-color', paper);
		await expect(page.getByRole('button', { name: 'Reset Character Data' })).toHaveCSS('border-top-width', '1px');
		await snap(page, `T7c-developer-${dark ? 'night' : 'day'}.png`);

		const control = page.getByRole('button', { name: 'Material debug' });
		await control.focus();
		await expect(control).toHaveCSS('outline', `${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`);
		await expect(control).toHaveCSS('outline-offset', '3px');
		await control.press('ArrowDown');
		const list = page.getByRole('listbox');
		await expect(list).toHaveCSS('background-color', paper);
		await expect(list).toHaveCSS('border-top-width', '1px');
		await expect(list).toHaveCSS('border-radius', '0px');
		await page.keyboard.press('Escape');
		await expect(list).toHaveCount(0);
		await expect(control).toBeFocused();
	});
}

for (const mode of ['light', 'dark'] as const) {
	test(`T9a ${mode}: V3 surface roles, square geometry and card relief`, async ({ page }) => {
		const dark = mode === 'dark';
		const rgb = (value: string) => `rgb(${value})`;
		await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' });
		await page.goto('/app/settings/display');
		const card = page.locator('.settings-section > .settings-group').first();
		const input = page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' });
		await expect.soft(page.locator('.settings-layout')).toHaveCSS('background-color', rgb(dark ? '26, 26, 24' : '243, 242, 238'));
		await expect.soft(page.locator('.sidebar')).toHaveCSS('background-color', rgb(dark ? '31, 31, 29' : '237, 235, 229'));
		await expect.soft(card).toHaveCSS('background-color', rgb(dark ? '42, 42, 39' : '255, 255, 255'));
		await expect.soft(input).toHaveCSS('background-color', rgb(dark ? '53, 53, 48' : '243, 242, 238'));
		await input.hover();
		await expect.soft(input).toHaveCSS('background-color', rgb(dark ? '69, 68, 63' : '228, 225, 216'));
		for (const control of [card, input, page.getByRole('switch').first()]) {
			await expect.soft(control).toHaveCSS('border-radius', '0px');
		}
		await expect.soft(page.locator('.display-page h2')).toHaveCSS('font-family', /^Rubik/);
		await expect.soft(page.locator('.settings-section > header h3').first()).toHaveCSS('font-family', /^"JetBrains Mono"/);
		const plate = rgb(dark ? '58, 57, 51' : '184, 179, 164');
		await expect.soft(card).toHaveCSS('box-shadow', dark ? `${plate} 5px 5px 0px 0px` : `${plate} 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px`);
		for (const side of ['right', 'bottom']) await expect.soft(card).toHaveCSS(`margin-${side}`, '5px');
	});
}
