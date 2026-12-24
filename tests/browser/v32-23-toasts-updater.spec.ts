import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = 'test-results/v32-23/captures';
const themes = {
	day: {
		scheme: 'light', dark: false, l2: 'rgb(255, 255, 255)', l4: 'rgb(228, 225, 216)', edge: 'rgb(22, 22, 21)',
		ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', danger: 'rgb(217, 56, 41)', signal: 'rgb(255, 90, 31)',
		shadow: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark', dark: true, l2: 'rgb(42, 42, 39)', l4: 'rgb(69, 68, 63)', edge: 'rgb(60, 59, 54)',
		ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', danger: 'rgb(217, 56, 41)', signal: 'rgb(255, 90, 31)',
		shadow: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
	}
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const showToasts = (page: Page) =>
	page.evaluate(async () => {
		const hintPath = '/src/lib/stores/chat-hint.svelte.ts';
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const hint = await import(/* @vite-ignore */ hintPath);
		const chat = await import(/* @vite-ignore */ chatPath);
		hint.chatHintStore.showHint('Storage is full. Remove a photo or clear old data.');
		chat.chatStore.setError('Connection failed. Check your provider settings.');
	});
async function withTauriUpdater(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as {
			__v3223Finish?: () => void;
			__TAURI_INTERNALS__?: unknown;
			__TAURI_EVENT_PLUGIN_INTERNALS__?: unknown;
		};
		const invoke = async (command: string, args?: Record<string, unknown>) => {
			if (command === 'plugin:updater|check') {
				return { rid: 1, currentVersion: 'v0.1.0', version: '1.2.3', date: '', body: '' };
			}
			if (command === 'plugin:updater|download_and_install') {
				const channel = args?.onEvent as { onmessage?: (message: unknown) => void } | undefined;
				channel?.onmessage?.({ event: 'Started', data: { contentLength: 1000 } });
				channel?.onmessage?.({ event: 'Progress', data: { chunkLength: 400 } });
				if (localStorage.getItem('v3223-fail') === '1') throw new Error('Network offline');
				await new Promise<void>((resolve) => {
					w.__v3223Finish = resolve;
				});
				channel?.onmessage?.({ event: 'Finished' });
				return null;
			}
			if (command === 'plugin:process|restart') return null;
			if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'observe' } };
			if (command.startsWith('plugin:event|')) return 1;
			return null;
		};
		w.__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label: 'main' } },
			transformCallback: () => 1,
			unregisterCallback: () => {},
			invoke
		};
		w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
	});
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-23 Toasts match V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		await showToasts(page);
		const stack = page.locator('.toasts');
		const error = stack.locator('.toast[role="alert"]');
		const info = stack.locator('.toast[role="status"]');
		await expect(stack.locator('.toast')).toHaveCount(2);
		await expect(error).toContainText('Connection failed. Check your provider settings.');
		await expect(info).toContainText('Storage is full. Remove a photo or clear old data.');
		await expect(error).toHaveAttribute('aria-live', 'assertive');
		await expect(info).toHaveAttribute('aria-live', 'polite');
		await css(stack, [
			['position', 'fixed'], ['top', '24px'], ['display', 'flex'], ['flex-direction', 'column'],
			['align-items', 'center'], ['gap', '8px'], ['pointer-events', 'none'], ['z-index', '130']
		]);
		for (const toast of [error, info]) {
			await css(toast, [
				['display', 'flex'], ['align-items', 'center'], ['gap', '9px'], ['padding', '9px 13px'],
				['background-color', t.l2], ['color', t.ink], ['border-top-width', '1px'],
				['box-shadow', t.shadow], ['font-size', '12px'], ['pointer-events', 'auto']
			]);
			await expect(toast.locator(':scope > svg')).toHaveCount(1);
			await expect(toast.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible();
		}
		await css(info, [['border-top-color', t.edge]]);
		await css(error, [['border-top-color', t.danger]]);
		const [errorBox, infoBox] = await Promise.all([error.boundingBox(), info.boundingBox()]);
		expect(errorBox!.y).toBe(24);
		expect(infoBox!.y - (errorBox!.y + errorBox!.height)).toBeCloseTo(8, 0);
		expect(Math.abs(errorBox!.x + errorBox!.width / 2 - 640)).toBeLessThanOrEqual(1);
		await capture(page, `v32-23-toasts-${name}`);
		await info.getByRole('button', { name: 'Dismiss', exact: true }).click();
		await expect(info).toHaveCount(0);
		await expect(error).toBeVisible();
		expect(await page.evaluate(async () => {
			const path = '/src/lib/stores/chat-hint.svelte.ts';
			return (await import(/* @vite-ignore */ path)).chatHintStore.hint;
		})).toBeNull();
		await error.getByRole('button', { name: 'Dismiss', exact: true }).click();
		await expect(error).toHaveCount(0);
		expect(await page.evaluate(async () => {
			const path = '/src/lib/stores/chat.svelte.ts';
			return (await import(/* @vite-ignore */ path)).chatStore.error;
		})).toBeNull();
	});
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-23 UpdateBanner matches V3.2 (${name})`, async ({ page }) => {
		test.setTimeout(90_000);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await withTauriUpdater(page);
		await openApp(page);
		const banner = page.locator('.update-banner');
		const title = banner.locator('.banner-title');
		const sub = banner.locator('.banner-sub');
		await expect(banner).toBeVisible();
		await expect(banner).toHaveAttribute('role', 'status');
		await expect(banner).toHaveAttribute('aria-live', 'polite');
		const chrome = async () => {
			await css(banner, [
				['position', 'fixed'], ['top', '20px'], ['z-index', '900'], ['display', 'flex'],
				['align-items', 'center'], ['justify-content', 'space-between'], ['gap', '14px'],
				['flex-wrap', 'wrap'], ['padding', '9px 12px 9px 14px'], ['background-color', t.l2],
				['color', t.ink2], ['font-size', '12.5px'], ['border-top-width', '1px'],
				['border-top-color', t.edge], ['border-left-width', '3px'], ['border-left-color', t.signal],
				['box-shadow', t.shadow]
			]);
		};
		await expect(title).toHaveText('Update available');
		await expect(sub).toHaveText('Modora v1.2.3 is ready to install');
		await chrome();
		await css(title, [['color', t.ink], ['font-weight', '700']]);
		const box = (await banner.boundingBox())!;
		expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThanOrEqual(1);
		await expect(banner.getByRole('button', { name: 'Later', exact: true })).toBeVisible();
		await expect(banner.getByRole('button', { name: 'Install & Restart', exact: true })).toBeVisible();
		await capture(page, `v32-23-update-available-${name}`);

		await banner.getByRole('button', { name: 'Install & Restart', exact: true }).click();
		await expect(title).toHaveText('Downloading update…');
		await chrome();
		const track = banner.locator('.progress-track');
		const fill = banner.locator('.progress-fill');
		await css(track, [['width', '200px'], ['height', '4px'], ['background-color', t.l4]]);
		await css(fill, [['background-color', t.signal]]);
		const trackBox = (await track.boundingBox())!;
		const fillBox = (await fill.boundingBox())!;
		expect(fillBox.width).toBeCloseTo(trackBox.width * 0.4, 0);
		await capture(page, `v32-23-update-downloading-${name}`);

		await page.evaluate(() => (window as unknown as { __v3223Finish: () => void }).__v3223Finish());
		await expect(title).toHaveText('Update installed');
		await expect(sub).toHaveText('Restarting…');
		await expect(banner.getByRole('button')).toHaveCount(0);
		await chrome();
		await capture(page, `v32-23-update-ready-${name}`);

		await page.evaluate(() => localStorage.setItem('v3223-fail', '1'));
		await page.reload();
		await waitForHydration(page);
		await expect(banner).toBeVisible();
		await expect(title).toHaveText('Update available');
		await banner.getByRole('button', { name: 'Install & Restart', exact: true }).click();
		await expect(title).toHaveText('Update failed');
		await expect(sub).toHaveText('Network offline');
		await chrome();
		await expect(banner.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible();
		await expect(banner.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
		await capture(page, `v32-23-update-error-${name}`);
		await banner.getByRole('button', { name: 'Dismiss', exact: true }).click();
		await expect(banner).toHaveCount(0);
	});
}

test('V32-23 PRESERVE toast auto-dismiss clears the real hint', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.showHint('Temporary hint');
	});
	const toast = page.locator('.toast[role="status"]');
	await expect(toast).toBeVisible();
	await expect(toast).toHaveCount(0, { timeout: 9_000 });
	expect(await page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		return (await import(/* @vite-ignore */ path)).chatHintStore.hint;
	})).toBeNull();
});

test('V32-23 PRESERVE overlay bottom stack keeps click-through', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.addInitScript(() => {
		(globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true;
	});
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page, false);
	await showToasts(page);
	const stack = page.locator('.toasts.bottom');
	await expect(stack.locator('.toast')).toHaveCount(2);
	await css(stack, [
		['position', 'fixed'], ['bottom', '136px'], ['flex-direction', 'column-reverse'],
		['pointer-events', 'none'], ['gap', '8px']
	]);
	await css(stack.locator('.toast[role="alert"]'), [
		['border-top-color', 'rgb(217, 56, 41)'], ['background-color', 'rgb(255, 255, 255)']
	]);
	await page.locator('.chat-controls .floating-chat-icon').click();
	await expect(page.locator('.quick-chat-popover')).toBeVisible();
});

test('V32-23 PRESERVE UpdateBanner responsive layout, Later and Retry', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 480, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await withTauriUpdater(page);
	await openApp(page);
	const banner = page.locator('.update-banner');
	await expect(banner).toBeVisible();
	await css(banner, [['flex-wrap', 'wrap'], ['max-width', '456px']]);
	await css(banner.locator('.banner-actions'), [['justify-content', 'flex-end']]);
	const narrow = (await banner.boundingBox())!;
	expect(narrow.x).toBeGreaterThanOrEqual(0);
	expect(narrow.x + narrow.width).toBeLessThanOrEqual(480);
	await expect(banner.getByRole('button', { name: 'Later', exact: true })).toBeVisible();
	await expect(banner.getByRole('button', { name: 'Install & Restart', exact: true })).toBeVisible();
	await banner.getByRole('button', { name: 'Later', exact: true }).click();
	await expect(banner).toHaveCount(0);

	await page.setViewportSize({ width: 1280, height: 900 });
	await page.evaluate(() => localStorage.setItem('v3223-fail', '1'));
	await page.reload();
	await waitForHydration(page);
	await expect(banner).toBeVisible();
	await banner.getByRole('button', { name: 'Install & Restart', exact: true }).click();
	await expect(banner.locator('.banner-title')).toHaveText('Update failed');
	await page.evaluate(() => localStorage.removeItem('v3223-fail'));
	await banner.getByRole('button', { name: 'Retry', exact: true }).click();
	await expect(banner.locator('.banner-title')).toHaveText('Downloading update…');
});
