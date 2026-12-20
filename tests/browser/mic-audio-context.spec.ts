import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

type AudioStats = { constructions: number; resumes: number };

// Replace AudioContext before app code runs so a construction is observable
// without opening a real audio device (the WebKitGTK/PipeWire stall starts at
// construction, regardless of backend).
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

test('main mic button shows the unsupported error without creating an AudioContext', async ({
	page
}) => {
	await countAudioContexts(page);
	await openApp(page);
	// Exercise the desktop shell copy (STT is not configured in this fresh profile).
	await page.evaluate(() => {
		(window as Window & { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
	});

	await page.getByRole('button', { name: 'Voice input', exact: true }).click();

	await expect(page.getByRole('alert')).toContainText(
		'Add a Groq key or a local STT server in Settings > STT for voice input on desktop.'
	);
	expect((await audioStats(page)).constructions).toBe(0);
});

test('sending with speech disabled does not create an AudioContext', async ({ page }) => {
	await countAudioContexts(page);
	await openApp(page);
	await page.route('**/api/chat', (route) =>
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: '{"error":"Upstream exploded"}'
		})
	);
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

	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	await expect(page.getByRole('alert')).toBeVisible();
	expect((await audioStats(page)).constructions).toBe(0);
});

test('sending with speech enabled still unlocks the shared AudioContext during the click', async ({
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

	await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();

	await expect(page.getByRole('alert')).toBeVisible();
	const stats = await audioStats(page);
	expect(stats.constructions).toBe(1);
	expect(stats.resumes).toBe(1);
});
