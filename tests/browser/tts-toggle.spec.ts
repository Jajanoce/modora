import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

type AudioStats = { constructions: number; resumes: number };

// Replace AudioContext before app code runs so construction and resume are
// observable without opening a real audio device. On WebKitGTK/PipeWire the
// first resume() blocks the main thread for seconds; the Settings toggle must
// never reach it.
async function countAudioContexts(page: Page) {
	await page.addInitScript(() => {
		const stats = { constructions: 0, resumes: 0 };
		(window as Window & { __audioStats?: typeof stats }).__audioStats = stats;
		class CountingAudioContext {
			state = 'suspended';
			currentTime = 0;
			destination = {};
			constructor() {
				stats.constructions += 1;
			}
			resume() {
				stats.resumes += 1;
				this.state = 'running';
				return Promise.resolve();
			}
			close() {
				this.state = 'closed';
				return Promise.resolve();
			}
		}
		Object.defineProperty(window, 'AudioContext', {
			configurable: true,
			value: CountingAudioContext
		});
	});
}

async function audioStats(page: Page): Promise<AudioStats> {
	return page.evaluate(
		() => (window as unknown as { __audioStats: AudioStats }).__audioStats
	);
}

async function enableSpeech(page: Page) {
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		await modulesStore.setModuleEnabled('speech', true);
	});
}

test('toggling speech on in Settings does not prewarm until returning to the companion', async ({
	page
}) => {
	await countAudioContexts(page);
	await openApp(page);
	await page.goto('/app/settings/tts');
	const toggle = page.getByRole('switch', { name: 'Speech (TTS)', exact: true });
	await expect(toggle).toBeVisible();
	await expect(toggle).not.toBeChecked();
	expect(await audioStats(page)).toEqual({ constructions: 0, resumes: 0 });

	await toggle.click();
	await expect(toggle).toBeChecked();
	await page.waitForTimeout(400);
	expect(await audioStats(page)).toEqual({
		constructions: 0,
		resumes: 0
	});

	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(/\/app$/);
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
	await expect
		.poll(async () => (await audioStats(page)).constructions, { timeout: 5000 })
		.toBe(1);
	expect(await audioStats(page)).toEqual({ constructions: 1, resumes: 1 });
});

test('speech already enabled does not prewarm while Settings is open', async ({ page }) => {
	await countAudioContexts(page);
	await openApp(page);
	await enableSpeech(page);
	// Reload directly on Settings with speech persisted; the init script gives
	// this document fresh counters.
	await page.goto('/app/settings/tts');
	const toggle = page.getByRole('switch', { name: 'Speech (TTS)', exact: true });
	await expect(toggle).toBeVisible();
	await expect(toggle).toBeChecked();
	await page.waitForTimeout(400);
	expect(await audioStats(page)).toEqual({ constructions: 0, resumes: 0 });

	await page.goto('/app');
	await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
	await expect
		.poll(async () => (await audioStats(page)).constructions, { timeout: 5000 })
		.toBe(1);
	expect(await audioStats(page)).toEqual({ constructions: 1, resumes: 1 });
});
