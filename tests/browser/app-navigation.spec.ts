import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

type TransitionStats = { calls: number };

type TestWindow = Window & {
	__MODORA_PLATFORM_WORKAROUNDS__?: { webkitCompositing?: boolean };
	__viewTransitionStats?: TransitionStats;
};

async function setWorkarounds(page: Page, workarounds: { webkitCompositing: boolean }) {
	await page.addInitScript((flags) => {
		(window as TestWindow).__MODORA_PLATFORM_WORKAROUNDS__ = flags;
	}, workarounds);
}

async function installTransitionProbe(page: Page) {
	await page.addInitScript(() => {
		const stats: TransitionStats = { calls: 0 };
		(window as TestWindow).__viewTransitionStats = stats;
		Object.defineProperty(document, 'startViewTransition', {
			configurable: true,
			value: (update: () => Promise<void> | void) => {
				stats.calls += 1;
				void update();
				return {
					finished: Promise.resolve(),
					ready: Promise.resolve(),
					updateCallbackDone: Promise.resolve(),
					skipTransition() {}
				};
			}
		});
	});
}

async function resetTransitionCalls(page: Page) {
	await page.evaluate(() => {
		const stats = (window as TestWindow).__viewTransitionStats;
		if (stats) stats.calls = 0;
	});
}

async function transitionCalls(page: Page) {
	return page.evaluate(() => (window as TestWindow).__viewTransitionStats?.calls ?? -1);
}

async function openSettingsFromApp(page: Page) {
	await openApp(page);
	await resetTransitionCalls(page);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/persona$/);
	await expect(page.getByRole('heading', { name: 'Character', exact: true })).toBeVisible();
}

test('webkitCompositing skips the view transition when opening Settings from the app', async ({
	page
}) => {
	await setWorkarounds(page, { webkitCompositing: true });
	await installTransitionProbe(page);
	await openSettingsFromApp(page);
	expect(await transitionCalls(page)).toBe(0);
});

test('default browser flags keep the view transition when opening Settings from the app', async ({
	page
}) => {
	await installTransitionProbe(page);
	await openSettingsFromApp(page);
	expect(await transitionCalls(page)).toBeGreaterThan(0);
});
