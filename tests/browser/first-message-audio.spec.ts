import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

type AudioStats = { constructions: number; resumes: number };

// Replace AudioContext before app code runs so construction and resume are
// observable without opening a real audio device.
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
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		settingsStore.setProviderConfig('fish-audio', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'fish-audio'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
		await modulesStore.setModuleEnabled('speech', true);
	});
}

test('speech enabled prewarms the shared AudioContext before the first send', async ({
	page
}) => {
	await countAudioContexts(page);
	await openApp(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: '{"error":"Upstream exploded"}'
		})
	);
	await enableSpeech(page);

	await expect
		.poll(async () => (await audioStats(page)).constructions, { timeout: 5000 })
		.toBe(1);
	expect(await audioStats(page)).toEqual({ constructions: 1, resumes: 1 });

	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	await expect(page.getByRole('alert')).toBeVisible();
	expect(await audioStats(page)).toEqual({ constructions: 1, resumes: 1 });
});

test('speech disabled never prewarms or creates an AudioContext on send', async ({ page }) => {
	await countAudioContexts(page);
	await openApp(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: '{"error":"Upstream exploded"}'
		})
	);
	await page.waitForTimeout(200);
	expect(await audioStats(page)).toEqual({ constructions: 0, resumes: 0 });

	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
	});
	await page.waitForTimeout(200);
	expect(await audioStats(page)).toEqual({ constructions: 0, resumes: 0 });

	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	await expect(page.getByRole('alert')).toBeVisible();
	expect(await audioStats(page)).toEqual({ constructions: 0, resumes: 0 });
});
