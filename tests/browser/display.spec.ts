import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration, snap } from './helpers';

// Effective CSS counter value for every .settings-section in DOM order, applying
// the same reset, increment and set order Chromium computes for counter().
async function sectionCounters(page: Page, selector: string) {
	return page.locator(selector).evaluateAll((sections) => {
		const parse = (value: string, fallback?: number) => {
			const match = value.match(/(?:^|\s)settings-card(?:\s+(-?\d+))?(?=\s|$)/);
			if (!match) return fallback;
			return match[1] ? Number(match[1]) : 0;
		};
		const first = sections[0];
		let current = 0;
		for (let node = first?.parentElement ?? null; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			const reset = parse(style.counterReset);
			if (reset !== undefined) {
				current = reset;
				break;
			}
		}
		return sections.map((section) => {
			const style = getComputedStyle(section);
			const reset = parse(style.counterReset);
			if (reset !== undefined) current = reset;
			current += parse(style.counterIncrement, 0)!;
			const set = parse(style.counterSet);
			if (set !== undefined) current = set;
			return [section.querySelector('h3')?.textContent?.trim() ?? '', current] as const;
		});
	});
}

// Sections reached with Tab from an already focused control, in keyboard order.
async function tabSections(page: Page, initial: string, expected: number) {
	const seen = [initial];
	for (let step = 0; step < 90 && seen.length < expected; step++) {
		await page.keyboard.press('Tab');
		const title = await page.evaluate(() => {
			const active = document.activeElement;
			const section = active?.closest('.settings-section');
			return section?.querySelector('h3')?.textContent?.trim() ?? null;
		});
		if (title && !seen.includes(title)) seen.push(title);
	}
	return seen;
}

for (const side of ['left', 'right']) {
	test(`docked ${side} reserves scene space and photo mode restores the full stage`, async ({
		page
	}) => {
		await openApp(page, {
			chatDisplayMode: 'sidebar',
			sidebarPosition: side
		});
		const panel = page.getByRole('region', { name: 'Chat window' });
		const stage = page.locator('.character-frame');
		const canvas = page.locator('.stage-container canvas').first();
		const box = (await panel.boundingBox())!;
		const scene = (await stage.boundingBox())!;
		await expect(canvas).toBeVisible();
		// The balanced layout draws inside its reserved stage, not behind the chat.
		await expect.poll(async () => (await canvas.boundingBox())?.width).toBe(scene.width);
		expect((await canvas.boundingBox())!.height).toBe(scene.height);
		if (side === 'left') expect(box.x + box.width).toBeLessThanOrEqual(scene.x + 1);
		else expect(scene.x + scene.width).toBeLessThanOrEqual(box.x + 1);
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
		await snap(page, `docked-${side}.png`);
		await page.evaluate(async () => {
			const path = '/src/lib/stores/photomode.svelte.ts';
			const { photomodeStore } = await import(/* @vite-ignore */ path);
			photomodeStore.enter();
		});
		await expect(panel).not.toBeVisible();
		expect((await stage.boundingBox())!.width).toBe(page.viewportSize()!.width);
	});
}

test('camera pan persists and reset clears only the main profile', async ({ page }) => {
	await openApp(page, { camera: { panX: 0.25 }, overlayCamera: { panX: -0.5 } });
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const pan = page.getByRole('slider', { name: /Horizontal pan/ });
	await expect(pan).toHaveValue('0.25');
	await pan.focus();
	for (let i = 0; i < 5; i++) await pan.press('ArrowRight');
	await page.reload();
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	await expect(pan).toHaveValue('0.5');
	await page.getByRole('button', { name: 'Reset camera', exact: true }).click();
	await expect(pan).toHaveValue('0');
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!));
	expect(saved.overlayCamera.panX).toBe(-0.5);
});

test('overlay keeps its own camera controls and compact chat when the main layout is docked', async ({
	page
}) => {
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		camera: { panX: 0.25 },
		overlayCamera: { panX: -0.5 }
	});
	await page.goto('/overlay');
	await waitForHydration(page);
	await page.locator('.overlay-container').hover();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const pan = page.getByRole('slider', { name: /Horizontal pan/ });
	await expect(pan).toHaveValue('-0.5');
	await pan.focus();
	await pan.press('ArrowRight');
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!));
	expect(saved.overlayCamera.panX).toBe(-0.45);
	expect(saved.camera.panX).toBe(0.25);
	await expect(page.locator('.chat-window.docked')).toHaveCount(0);
});

test('pan shifts the loaded avatar inside the reserved scene', { tag: '@avatar' }, async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	await expect
		.poll(
			() =>
				page.evaluate(async () => {
					const path = '/src/lib/stores/vrm.svelte.ts';
					const { vrmStore } = await import(/* @vite-ignore */ path);
					return !!vrmStore.vrm && !vrmStore.isLoading && !!vrmStore.headScreenPosition;
				}),
			{ timeout: 20_000 }
		)
		.toBe(true);
	const headX = () =>
		page.evaluate(async () => {
			const path = '/src/lib/stores/vrm.svelte.ts';
			return (await import(/* @vite-ignore */ path)).vrmStore.headScreenPosition.x;
		});
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Camera settings', exact: true }).click();
	const pan = page.getByRole('slider', { name: /Horizontal pan/ });
	await pan.focus();
	const before = await headX();
	for (let i = 0; i < 5; i++) await pan.press('ArrowRight');
	await expect(pan).toHaveValue('0.25');
	await expect.poll(headX).toBeLessThan(before - 3);
	await snap(page, 'docked-avatar-pan.png');
});

for (const layout of [undefined, 'floating']) {
	test(`${layout ?? 'default'} layout docks the input above a reduced visual viewport`, async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openApp(page, { chatDisplayMode: 'sidebar', chatWindowLayout: layout });
		const savedGeometry = await page.evaluate(() => localStorage.getItem('modora-chat-panel'));
		await page.evaluate(() => {
			Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 420 });
			window.visualViewport!.dispatchEvent(new Event('resize'));
		});
		const input = page.getByRole('textbox', { name: 'Message', exact: true });
		await expect
			.poll(async () => {
				const box = (await input.boundingBox())!;
				return box.y + box.height;
			})
			.toBeLessThanOrEqual(420);
		// Narrow layouts deliberately show the composer without the chat history.
		await expect(page.getByRole('region', { name: 'Chat window' }).locator('.messages')).toBeHidden();
		const send = (await page
			.getByRole('button', { name: 'Send message', exact: true })
			.boundingBox())!;
		expect(send.y + send.height).toBeLessThanOrEqual(420);
		expect(await page.evaluate(() => localStorage.getItem('modora-chat-panel'))).toBe(
			savedGeometry
		);
	});
}

test('old floating preferences cannot restore dragging or resizing', async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar', chatWindowLayout: 'floating' });
	await page.evaluate(() =>
		localStorage.setItem('modora-chat-panel', JSON.stringify({ x: -900, y: -900, w: 20, h: 20 }))
	);
	await page.reload();
	await waitForHydration(page);
	const panel = page.getByRole('region', { name: 'Chat window' });
	await expect(panel).toBeVisible();
	await expect(page.locator('.resize-handle')).toHaveCount(0);
	await panel.evaluate(async (element) => {
		await Promise.all(
			element.getAnimations().map((animation) => animation.finished.catch(() => {}))
		);
	});
	const before = (await panel.boundingBox())!;
	expect(before.x).toBeGreaterThanOrEqual(0);
	expect(before.y).toBeGreaterThanOrEqual(0);
	const header = await page.locator('.window-header').boundingBox();
	await page.mouse.move(header!.x + header!.width / 2, header!.y + 5);
	await page.mouse.down();
	await page.mouse.move(50, 80, { steps: 5 });
	await page.mouse.up();
	expect(await panel.boundingBox()).toEqual(before);
	expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe('');
	await page.evaluate(() => window.getSelection()?.removeAllRanges());
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Can you help me plan the afternoon?');
		chatStore.addMessage('assistant', 'Sure. What do you want to make time for?');
	});
	await expect(page.getByRole('button', { name: 'Copy message' })).toHaveCount(2);
	await snap(page, 'native-docked-chat.png');
});

test('only settings switch between the persistent window and immersive bar', async ({ page }) => {
	await openApp(page, { chatDisplayMode: 'sidebar' });
	const panel = page.getByRole('region', { name: 'Chat window' });
	await expect(panel).toBeVisible();
	await expect(page.getByRole('button', { name: 'Close chat', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Chat history', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /Dock on/ })).toHaveCount(0);
	await expect(panel.locator('.window-header').getByRole('button')).toHaveCount(0);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatStore.addMessage('user', 'A message to clear');
	});
	const clear = page.getByRole('button', { name: 'Clear chat history', exact: true });
	await expect(clear).toBeEnabled();
	await clear.click();
	const confirm = page.getByRole('dialog', { name: 'Delete all messages?' });
	await expect(confirm).toBeVisible();
	await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(panel.locator('.message.user .bubble')).toHaveText('A message to clear');
	await expect(panel.locator('.message.user')).toContainText('You');
	await clear.click();
	await confirm.getByRole('button', { name: 'Clear chat', exact: true }).click();
	await expect(panel.locator('.message')).toHaveCount(0);
	await expect(panel).toBeVisible();
	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep my draft');
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Display', exact: true }).click();
	const modes = page.getByRole('group', { name: 'Chat display mode' });
	await expect(modes.getByRole('button')).toHaveCount(2);
	await modes.getByRole('button', { name: 'Immersive', exact: true }).click();
	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(panel).not.toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
		'Keep my draft'
	);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Display', exact: true }).click();
	await modes.getByRole('button', { name: 'Chat window', exact: true }).click();
	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(panel).toBeVisible();
	const input = panel.getByRole('textbox', { name: 'Message', exact: true });
	await expect(input).toHaveValue('Keep my draft');
	await input.press('End');
	await input.press('Shift+Enter');
	await input.pressSequentially('Second line');
	await expect(input).toHaveValue('Keep my draft\nSecond line');
	await expect(input).toHaveAttribute('wrap', 'soft');
});

for (const theme of ['light', 'dark'] as const) {
	test(`T9e Display V3 sections, rows and segmented controls in ${theme}`, async ({ page }) => {
		const dark = theme === 'dark';
		const rgb = (value: string) => `rgb(${value})`;
		const ink = rgb(dark ? '236, 234, 228' : '22, 22, 21');
		const l2 = rgb(dark ? '42, 42, 39' : '255, 255, 255');
		const l3 = rgb(dark ? '53, 53, 48' : '243, 242, 238');
		const ink2 = rgb(dark ? '168, 165, 155' : '85, 82, 75');
		const ink3 = rgb(dark ? '124, 121, 111' : '127, 123, 114');
		const inEdge = dark ? 'rgba(236, 234, 228, 0.16)' : 'rgb(22, 22, 21)';
		const hairline = dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)';
		const plate = rgb(dark ? '58, 57, 51' : '184, 179, 164');
		const seam = rgb(dark ? '10, 10, 9' : '22, 22, 21');
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);

		const frame = page.locator('.display-page');
		const sections = frame.locator('.settings-section');
		await expect(sections).toHaveCount(5);
		const sectionByTitle = (title: string) =>
			sections.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		for (const title of ['Appearance', 'Chat display', 'Typing indicator', 'Behavior', 'Overlay']) {
			const section = sectionByTitle(title);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(heading).toBeVisible();
			await expect(card).toHaveCount(1);
			expect((await heading.boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
			await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}

		// 01 APPEARANCE
		const themeRow = sectionByTitle('Appearance').locator('.setting-row');
		await expect(themeRow.locator('.setting-label')).toHaveText('Color mode');
		await expect(themeRow.locator('.setting-desc')).toHaveText(
			'Changes the whole app. System follows your operating system; try Light to see the Day palette.'
		);
		await expect(themeRow.locator('.setting-desc strong').first()).toHaveCSS('color', ink);
		await expect(page.getByRole('group', { name: 'Color mode' }).locator('svg')).toHaveCount(0);

		for (const item of [
			{ name: 'Color mode', options: ['System', 'Light', 'Dark'], active: 'System' },
			{ name: 'Chat display mode', options: ['Immersive', 'Chat window'], active: 'Chat window' },
			{ name: 'Chat window dock side', options: ['Left', 'Right'], active: 'Right' },
			{ name: 'Text reveal speed', options: ['Off', 'Slow', 'Normal', 'Fast'], active: 'Normal' }
		]) {
			const group = page.getByRole('group', { name: item.name });
			await expect(group.getByRole('button')).toHaveText(item.options);
			await expect(group).toHaveCSS('background-color', l3);
			await expect(group).toHaveCSS('border-top', `1px solid ${inEdge}`);
			await expect(group).toHaveCSS('padding', '3px');
			await expect(group).toHaveCSS('gap', '3px');
			const selected = group.getByRole('button', { name: item.active, exact: true });
			await expect(selected).toHaveAttribute('aria-pressed', 'true');
			await expect(selected).toHaveCSS('background-color', ink);
			await expect(selected).toHaveCSS('color', l2);
			await expect(selected).toHaveCSS('font-weight', '700');
			await expect(selected).toHaveCSS('border-top-width', '0px');
			await expect(selected).toHaveCSS('box-shadow', dark ? `${plate} 2px 2px 0px 0px` : `${plate} 2px 2px 0px 0px, ${seam} 3px 3px 0px 0px`);
			const idle = group.getByRole('button', { name: item.options.find((o) => o !== item.active)!, exact: true });
			await expect(idle).toHaveCSS('color', ink2);
			await expect(idle).toHaveCSS('font-weight', '500');
		}

		// 02 CHAT DISPLAY
		const chatSection = sectionByTitle('Chat display');
		const chatCard = chatSection.locator(':scope > .settings-group');
		const reset = chatSection.getByRole('button', { name: 'Reset to defaults' });
		await expect(chatCard.getByRole('button', { name: 'Reset to defaults' })).toHaveCount(0);
		const resetBox = (await reset.boundingBox())!;
		const cardBox = (await chatCard.boundingBox())!;
		const headerBox = (await chatSection.locator(':scope > header').boundingBox())!;
		expect(resetBox.y + resetBox.height).toBeLessThanOrEqual(cardBox.y);
		expect(Math.abs(resetBox.x + resetBox.width - (cardBox.x + cardBox.width))).toBeLessThanOrEqual(1);
		expect(resetBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);
		const rows = chatCard.locator('.setting-row');
		await expect(rows).toHaveCount(3);
		for (const [i, [label, desc]] of [
			['Conversation layout', 'Show replies beside your companion or in a docked chat window.'],
			['Dock side', 'Dock beside the avatar on wide screens, or below it on small screens.'],
			['Text reveal', 'How quickly replies appear. Off shows the full response immediately.']
		].entries()) {
			const row = rows.nth(i);
			await expect(row.locator('.setting-label')).toHaveText(label);
			await expect(row.locator('.setting-desc')).toHaveText(desc);
			await expect(row.locator('.setting-label')).toHaveCSS('font-family', /^Rubik/);
			await expect(row.locator('.setting-label')).toHaveCSS('font-size', '13px');
			await expect(row.locator('.setting-label')).toHaveCSS('font-weight', '600');
			await expect(row.locator('.setting-label')).toHaveCSS('color', ink);
			await expect(row.locator('.setting-label')).toHaveCSS('letter-spacing', 'normal');
			await expect(row.locator('.setting-desc')).toHaveCSS('font-size', '12px');
			await expect(row.locator('.setting-desc')).toHaveCSS('color', ink3);
			await expect(row.locator('.setting-desc')).toHaveCSS('max-width', '520px');
		}
		await expect(rows.nth(0)).toHaveCSS('padding-top', '2px');
		await expect(rows.nth(1)).toHaveCSS('padding', '16px 0px');
		await expect(rows.nth(2)).toHaveCSS('padding-bottom', '2px');
		for (const row of [rows.nth(1), rows.nth(2)]) {
			await expect(row).toHaveCSS('border-top-style', 'dashed');
			await expect(row).toHaveCSS('border-top-width', '1px');
			await expect(row).toHaveCSS('border-top-color', hairline);
		}

		// 03 TYPING INDICATOR and 04 BEHAVIOR keep every real extra.
		const typingSection = sectionByTitle('Typing indicator');
		const behaviorSection = sectionByTitle('Behavior');
		await expect(typingSection.getByRole('switch', { name: 'Wait tone', exact: true })).toBeVisible();
		await expect(typingSection.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toBeVisible();
		await expect(behaviorSection.getByRole('switch', { name: 'Keep screen awake' })).toBeVisible();
		await expect(behaviorSection.getByRole('switch', { name: 'Mood expressions', exact: true })).toBeVisible();
		await expect(behaviorSection.getByRole('slider', { name: 'Mouth movement' })).toBeVisible();
		await expect(behaviorSection.getByRole('switch', { name: 'Personalized moments', exact: true })).toBeVisible();
		for (const section of [typingSection, behaviorSection]) {
			const separator = section.locator('.settings-group > .setting-row:not(:first-child)').first();
			await expect(separator).toHaveCSS('border-top-style', 'solid');
			await expect(separator).toHaveCSS('border-top-color', hairline);
		}

		const dir = process.env.MODORA_SETTINGS_CAPTURES;
		if (dir) {
			await page.screenshot({ animations: 'disabled', path: `${dir}/${theme}-display.png` });
			await page.locator('.display-page .segmented-control button[aria-pressed="true"]').first().focus();
			await page.screenshot({ animations: 'disabled', path: `${dir}/${theme}-display-segmented-focus.png` });
			await page.setViewportSize({ width: 390, height: 844 });
			await page.screenshot({ animations: 'disabled', path: `${dir}/${theme}-display-narrow.png` });
		}
	});
}

test('T9e Display selections and real extras persist across reload', async ({ page }) => {
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		textRevealSpeed: 'normal',
		waitToneEnabled: true,
		typingIndicatorDelayMs: 200
	});
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const mode = page.getByRole('group', { name: 'Chat display mode' });
	const dock = page.getByRole('group', { name: 'Chat window dock side' });
	const reveal = page.getByRole('group', { name: 'Text reveal speed' });
	await expect(mode.getByRole('button', { name: 'Chat window', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(dock.getByRole('button', { name: 'Right', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(reveal.getByRole('button', { name: 'Normal', exact: true })).toHaveAttribute('aria-pressed', 'true');

	await mode.getByRole('button', { name: 'Immersive', exact: true }).click();
	// Dock side follows S10 even in Immersive, and the real alignment moves to its own section.
	await expect(dock).toBeVisible();
	await dock.getByRole('button', { name: 'Left', exact: true }).click();
	await reveal.getByRole('button', { name: 'Fast', exact: true }).click();
	const sections = page.locator('.display-page .settings-section');
	await expect(sections).toHaveCount(6);
	await expect(
		sections
			.filter({ has: page.getByRole('heading', { name: 'Floating bar', exact: true }) })
			.getByRole('heading', { name: 'Floating bar', exact: true })
	).toBeVisible();
	await page
		.getByRole('group', { name: 'Floating bar alignment' })
		.getByRole('button', { name: 'Left', exact: true })
		.click();
	const mouth = page.getByRole('slider', { name: 'Mouth movement' });
	await mouth.focus();
	await mouth.press('ArrowLeft');
	await mouth.press('ArrowLeft');
	await expect(mouth).toHaveAttribute('aria-valuetext', '0.90x');

	await page.reload();
	await waitForHydration(page);
	await expect(mode.getByRole('button', { name: 'Immersive', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(dock.getByRole('button', { name: 'Left', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(reveal.getByRole('button', { name: 'Fast', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('switch', { name: 'Wait tone', exact: true })).toBeChecked();
	await expect(page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toHaveValue('0.2');
	await expect(
		page.getByRole('group', { name: 'Floating bar alignment' }).getByRole('button', { name: 'Left', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('slider', { name: 'Mouth movement' })).toHaveAttribute('aria-valuetext', '0.90x');
});

test('T9e Display reset restores chat defaults and leaves other settings', async ({ page }) => {
	await openApp(page, {
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		textRevealSpeed: 'normal',
		chatWindowSplit: '50-50',
		camera: { panX: 0.25 },
		waitToneEnabled: true,
		typingIndicatorDelayMs: 200,
		moodExpressions: false,
		generatedMoments: false
	});
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const mode = page.getByRole('group', { name: 'Chat display mode' });
	const dock = page.getByRole('group', { name: 'Chat window dock side' });
	const reveal = page.getByRole('group', { name: 'Text reveal speed' });
	const sections = page.locator('.display-page .settings-section');
	await sections
		.filter({ has: page.getByRole('heading', { name: 'Appearance', exact: true }) })
		.getByRole('button', { name: 'Dark', exact: true })
		.click();
	await dock.getByRole('button', { name: 'Left', exact: true }).click();
	await reveal.getByRole('button', { name: 'Fast', exact: true }).click();
	await mode.getByRole('button', { name: 'Immersive', exact: true }).click();

	await page.getByRole('button', { name: 'Reset to defaults' }).click();
	await expect(mode.getByRole('button', { name: 'Chat window', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(dock.getByRole('button', { name: 'Right', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(reveal.getByRole('button', { name: 'Normal', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(sections).toHaveCount(5);
	await expect(page.getByRole('switch', { name: 'Wait tone', exact: true })).toBeChecked();
	await expect(page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toHaveValue('0.2');
	await expect(page.getByRole('switch', { name: 'Mood expressions', exact: true })).not.toBeChecked();
	await expect(page.getByRole('switch', { name: 'Personalized moments', exact: true })).not.toBeChecked();
	await expect(
		sections
			.filter({ has: page.getByRole('heading', { name: 'Appearance', exact: true }) })
			.getByRole('button', { name: 'Dark', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-display')!));
	expect(saved).toMatchObject({
		chatDisplayMode: 'sidebar',
		sidebarPosition: 'right',
		textRevealSpeed: 'normal',
		chatWindowSplit: '70-30',
		waitToneEnabled: true,
		typingIndicatorDelayMs: 200,
		moodExpressions: false,
		generatedMoments: false,
		camera: { panX: 0.25 }
	});

	await page.getByRole('button', { name: 'Increase typing delay' }).click();
	await expect(page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toHaveValue('0.3');
	await page.getByRole('button', { name: 'Decrease typing delay' }).click();
	await expect(page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toHaveValue('0.2');
	await page.reload();
	await waitForHydration(page);
	await expect(mode.getByRole('button', { name: 'Chat window', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(dock.getByRole('button', { name: 'Right', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('switch', { name: 'Wait tone', exact: true })).toBeChecked();
	await expect(page.getByRole('spinbutton', { name: 'Typing indicator delay in seconds' })).toHaveValue('0.2');
});

for (const theme of ['light', 'dark'] as const) {
	test(`T13 Display packs left-column sections without the Typing indicator gap (${theme})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1600 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'sidebar' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		const sections = page.locator('.display-page .settings-section');
		const section = (title: string) =>
			sections.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const box = async (title: string) =>
			section(title).evaluate(el => el.getBoundingClientRect().toJSON());
		const capture = async (name: string) => {
			const dir = process.env.MODORA_SETTINGS_CAPTURES;
			if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${theme}-${name}.png` });
		};

		// Chat window: 03 Typing indicator and 05 Overlay stack left; 04 Behavior stays right.
		await expect(sections).toHaveCount(5);
		const appearance = await box('Appearance');
		const chat = await box('Chat display');
		const typing = await box('Typing indicator');
		const behavior = await box('Behavior');
		const overlay = await box('Overlay');
		expect.soft(chat.width).toBeCloseTo(appearance.width, 0);
		expect.soft(appearance.width).toBeGreaterThan(typing.width);
		expect.soft(typing.width).toBeCloseTo(behavior.width, 0);
		expect.soft(behavior.left - typing.right).toBeCloseTo(28, 0);
		expect.soft(typing.top).toBeCloseTo(behavior.top, 0);
		expect.soft(chat.bottom).toBeLessThan(typing.top);
		expect.soft(typing.top - chat.bottom).toBeCloseTo(30, 0);
		expect.soft(overlay.left).toBeCloseTo(typing.left, 0);
		expect.soft(overlay.width).toBeCloseTo(typing.width, 0);
		expect.soft(overlay.top - typing.bottom).toBeCloseTo(30, 0);
		expect.soft(overlay.top).toBeLessThan(behavior.bottom);
		expect(Object.fromEntries(await sectionCounters(page, '.display-page .settings-section'))).toEqual({
			Appearance: 1,
			'Chat display': 2,
			'Typing indicator': 3,
			Behavior: 4,
			Overlay: 5
		});
		await capture('t13-display-chat');

		// Immersive: Floating bar lands between 03 Typing indicator and 06 Overlay on the left.
		await page.getByRole('group', { name: 'Chat display mode' }).getByRole('button', { name: 'Immersive', exact: true }).click();
		await expect(section('Floating bar')).toBeVisible();
		await expect(sections).toHaveCount(6);
		const immersiveTyping = await box('Typing indicator');
		const floating = await box('Floating bar');
		const immersiveOverlay = await box('Overlay');
		const immersiveBehavior = await box('Behavior');
		expect.soft(floating.left).toBeCloseTo(immersiveTyping.left, 0);
		expect.soft(floating.width).toBeCloseTo(immersiveTyping.width, 0);
		expect.soft(floating.top - immersiveTyping.bottom).toBeCloseTo(30, 0);
		expect.soft(immersiveOverlay.left).toBeCloseTo(immersiveTyping.left, 0);
		expect.soft(immersiveOverlay.width).toBeCloseTo(immersiveTyping.width, 0);
		expect.soft(immersiveOverlay.top - floating.bottom).toBeCloseTo(30, 0);
		expect.soft(immersiveOverlay.top).toBeLessThan(immersiveBehavior.bottom);
		expect.soft(immersiveBehavior.left).toBeCloseTo(behavior.left, 0);
		expect.soft(immersiveBehavior.top).toBeCloseTo(immersiveTyping.top, 0);
		expect(Object.fromEntries(await sectionCounters(page, '.display-page .settings-section'))).toEqual({
			Appearance: 1,
			'Chat display': 2,
			'Typing indicator': 3,
			Behavior: 4,
			'Floating bar': 5,
			Overlay: 6
		});
		await capture('t13-display-immersive');

		// Narrow: one column keeps the readable order Appearance, Chat display, Typing, Behavior, Floating, Overlay.
		await page.setViewportSize({ width: 390, height: 1600 });
		await expect.poll(async () => new Set(await sections.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const narrowImmersive = ['Appearance', 'Chat display', 'Typing indicator', 'Behavior', 'Floating bar', 'Overlay'];
		let previous = await box(narrowImmersive[0]);
		for (const title of narrowImmersive.slice(1)) {
			const current = await box(title);
			expect.soft(current.left, title).toBeCloseTo(previous.left, 0);
			expect.soft(current.top - previous.bottom, `${title} gap`).toBeCloseTo(30, 0);
			expect.soft(current.top, title).toBeGreaterThan(previous.top);
			previous = current;
		}
		await capture('t13-display-narrow-immersive');
		await page
			.getByRole('group', { name: 'Color mode' })
			.getByRole('button', { name: 'System', exact: true })
			.focus();
		expect(await tabSections(page, 'Appearance', 6)).toEqual([
			'Appearance',
			'Chat display',
			'Typing indicator',
			'Behavior',
			'Floating bar',
			'Overlay'
		]);

		await page.getByRole('group', { name: 'Chat display mode' }).getByRole('button', { name: 'Chat window', exact: true }).click();
		await expect(section('Floating bar')).toHaveCount(0);
		await expect(sections).toHaveCount(5);
		const narrowChat = ['Appearance', 'Chat display', 'Typing indicator', 'Behavior', 'Overlay'];
		previous = await box(narrowChat[0]);
		for (const title of narrowChat.slice(1)) {
			const current = await box(title);
			expect.soft(current.left, title).toBeCloseTo(previous.left, 0);
			expect.soft(current.top - previous.bottom, `${title} gap`).toBeCloseTo(30, 0);
			expect.soft(current.top, title).toBeGreaterThan(previous.top);
			previous = current;
		}
		await capture('t13-display-narrow-chat');
		await page
			.getByRole('group', { name: 'Color mode' })
			.getByRole('button', { name: 'System', exact: true })
			.focus();
		expect(await tabSections(page, 'Appearance', 5)).toEqual([
			'Appearance',
			'Chat display',
			'Typing indicator',
			'Behavior',
			'Overlay'
		]);
	});
}
