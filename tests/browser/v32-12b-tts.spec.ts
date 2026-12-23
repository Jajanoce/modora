import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_12B_CAPTURES;
const hosts = ['localhost:8881', 'localhost:8899'];

type ProxyHit = { host: string; path: string; method: string };

function interceptProxies(page: Page) {
	const hits: ProxyHit[] = [];
	const cors = {
		'access-control-allow-origin': '*',
		'access-control-allow-methods': '*',
		'access-control-allow-headers': '*'
	};
	for (const origin of ['http://localhost:8880', 'http://localhost:8881', 'http://localhost:8899']) {
		void page.route(`${origin}/**`, (route) => {
			const request = route.request();
			const url = new URL(request.url());
			hits.push({ host: url.host, path: url.pathname, method: request.method() });
			if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
			if (url.pathname === '/health') return route.fulfill({ headers: cors, json: { status: 'ok' } });
			if (url.pathname === '/v1/voices') return route.fulfill({ headers: cors, json: { clones: [] } });
			return route.fulfill({ headers: cors, json: { status: 'ok' } });
		});
	}
	return hits;
}

async function prepareOmniVoice(page: Page) {
	const hits = interceptProxies(page);
	await openApp(page);
	await waitForHydration(page);
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		await modulesStore.setModuleSettings('speech', {
			...modulesStore.getModuleSettings('speech'),
			activeProvider: 'omnivoice', activeVoiceId: 'alloy', activeLanguage: 'en',
			speed: 1, numStep: 32, positionTemperature: 1, classTemperature: 0.2,
			enableAltLanguage: true, altLanguage: 'ja', altVoiceId: 'nova', altSpeed: 1.2, altNumStep: 24
		});
		await modulesStore.setModuleEnabled('speech', true);
		settingsStore.setProviderConfig('omnivoice', { baseUrl: 'http://localhost:8881/v1/' });
	});
	return hits;
}

const section = (page: Page, title: string) =>
	page.locator('.tts-sections > .settings-section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

test('V32-12b TTS card arrangement and proxy relocation match V3.2 in Day/Night', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);

	const sections = page.locator('.tts-sections > .settings-section');
	await expect(sections).toHaveCount(3);
	await expect(sections.locator('h3')).toHaveText(['Speech (TTS)', 'Primary voice', 'Alternative voice']);
	const speech = section(page, 'Speech (TTS)');
	const primary = section(page, 'Primary voice');
	const alt = section(page, 'Alternative voice');

	const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
	const [s1, s2, s3] = boxes;
	expect(Math.abs(s1.left - s3.left)).toBeLessThan(1);
	expect(Math.abs(s1.width - s3.width)).toBeLessThan(1);
	expect(s2.left - s1.right).toBeCloseTo(28, 0);
	expect(s2.top).toBeCloseTo(s1.top, 0);
	expect(s3.top - s1.bottom).toBeCloseTo(30, 0);
	expect(s2.width).toBeGreaterThan(s1.width * 1.3);
	await expect(alt).not.toHaveAttribute('data-span', 'full');

	await expect(speech.locator('#omnivoice-base-url')).toHaveCount(1);
	await expect(speech.locator('.card-divider')).toHaveCount(1);
	await expect(primary.locator('#omnivoice-base-url')).toHaveCount(0);
	await expect(primary.locator('label[for="omnivoice-base-url"]')).toHaveCount(0);
	await expect(speech.locator('#omnivoice-base-url')).toHaveValue('http://localhost:8881/v1/');
	await expect(speech.locator('label[for="omnivoice-base-url"]')).toHaveText('OmniVoice Proxy');
	await expect(speech.locator('.omnivoice-proxy-status')).toContainText('Connected');
	expect(await speech.locator('.settings-group').evaluate((card) => {
		const fields = card.querySelector('.ai-fields')!;
		const provider = fields.firstElementChild!;
		const divider = card.querySelector('.card-divider')!;
		const proxy = card.querySelector('#omnivoice-base-url')!;
		const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
		return before(provider, divider) && before(divider, proxy);
	})).toBe(true);
	await expect(speech.locator('.proxy-row')).toHaveCSS('flex-direction', 'column');
	await expect(speech.locator('.proxy-row')).toHaveCSS('gap', '9px');

	for (const [name, scheme, dark, paper] of [
		['day', 'light', false, 'rgb(255, 255, 255)'],
		['night', 'dark', true, 'rgb(42, 42, 39)']
	] as const) {
		await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(dark ? /dark/ : /^(?!.*dark)/);
		for (const card of [speech, primary, alt]) {
			await expect(card.locator(':scope > .settings-group')).toHaveCSS('background-color', paper);
		}
		if (captureDir) {
			await page.screenshot({ animations: 'disabled', path: `${captureDir}/v32-12b-tts-${name}.png` });
		}
	}
});

test('V32-12b PRESERVE proxy handler, persistence, untouched controls and narrow stack', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const hits = await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);

	const input = page.locator('#omnivoice-base-url');
	await expect(input).toHaveAttribute('type', 'text');
	await expect(input).toHaveAttribute('placeholder', 'http://localhost:8881/v1/');
	await expect(input).toHaveValue('http://localhost:8881/v1/');
	await expect(page.getByRole('checkbox', { name: 'Speak foreign words with a second voice', exact: true })).toBeChecked();
	await expect(page.locator('#omnivoice-speed')).toHaveValue('1');
	await expect(page.locator('#omnivoice-alt-speed')).toHaveValue('1.2');

	await input.fill('http://localhost:8899/v1/');
	await input.press('Tab');
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('modora-settings')!).providerConfigs.omnivoice.baseUrl))
		.toBe('http://localhost:8899/v1/');
	await expect(page.locator('.omnivoice-proxy-status')).toContainText('Connected');
	await expect.poll(() => hits.some((hit) => hit.host === 'localhost:8899' && hit.path === '/health')).toBe(true);

	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('#omnivoice-base-url')).toHaveValue('http://localhost:8899/v1/');

	await page.setViewportSize({ width: 1000, height: 1000 });
	const sections = page.locator('.tts-sections > .settings-section');
	await expect.poll(async () =>
		new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size
	).toBe(1);
	const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
	expect(boxes[0].top).toBeLessThan(boxes[1].top);
	expect(boxes[1].top).toBeLessThan(boxes[2].top);
	console.log('V32-12B PRESERVE persistence', JSON.stringify({
		value: await page.locator('#omnivoice-base-url').inputValue(),
		stored: await page.evaluate(() => JSON.parse(localStorage.getItem('modora-settings')!).providerConfigs.omnivoice.baseUrl),
		narrowLefts: boxes.map((box) => Math.round(box.left)),
		targets: [...new Set(hits.filter((hit) => hit.path === '/health').map((hit) => hit.host + hit.path))]
	}));
});

test('V32-12b PRESERVE reparented proxy cleanup across disable, re-enable and provider switch', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepareOmniVoice(page);
	await page.goto('/app/settings/tts');
	await waitForHydration(page);
	const sections = page.locator('.tts-sections > .settings-section');
	const speech = section(page, 'Speech (TTS)');
	const primary = section(page, 'Primary voice');
	await expect(speech.locator('#omnivoice-base-url')).toHaveCount(1);
	await expect(page.locator('.omnivoice-proxy-slot')).toHaveCount(1);

	const speechSwitch = page.getByRole('switch', { name: 'Speech (TTS)', exact: true });
	await speechSwitch.uncheck();
	await expect(sections).toHaveCount(1);
	await expect(page.locator('.omnivoice-proxy-slot, #omnivoice-base-url, .omnivoice-proxy-status')).toHaveCount(0);
	await expect(speech.locator('.card-divider')).toHaveCount(0);
	await speechSwitch.check();
	await expect(sections).toHaveCount(3);
	await expect(page.locator('.omnivoice-proxy-slot')).toHaveCount(1);
	await expect(speech.locator('#omnivoice-base-url')).toHaveCount(1);
	await expect(primary.locator('#omnivoice-base-url')).toHaveCount(0);

	await page.locator('.content .dropdown-trigger').click();
	await page.getByRole('menuitem', { name: /^Local TTS/ }).click();
	await expect(page.locator('#tts-local-voice')).toBeVisible();
	await expect(sections).toHaveCount(1);
	await expect(page.locator('.omnivoice-proxy-slot, #omnivoice-base-url, .omnivoice-proxy-status')).toHaveCount(0);
	await expect(page.getByText('OmniVoice Proxy', { exact: true })).toHaveCount(0);
	await page.locator('.content .dropdown-trigger').click();
	await page.getByRole('menuitem', { name: /^OmniVoice/ }).click();
	await expect(sections).toHaveCount(3);
	await expect(page.locator('.omnivoice-proxy-slot')).toHaveCount(1);
	await expect(speech.locator('#omnivoice-base-url')).toHaveCount(1);
	await expect(primary.locator('#omnivoice-base-url')).toHaveCount(0);
	await expect(speech.locator('#omnivoice-base-url')).toHaveValue('http://localhost:8881/v1/');
	console.log('V32-12B PRESERVE cleanup', JSON.stringify({
		value: await speech.locator('#omnivoice-base-url').inputValue(),
		sections: await sections.count(),
		slots: await page.locator('.omnivoice-proxy-slot').count(),
		speechProxy: await speech.locator('#omnivoice-base-url').count(),
		primaryProxy: await primary.locator('#omnivoice-base-url').count()
	}));
});

test('V32-12b PRESERVE polling implementation cadence, target and teardown with deterministic clock', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const hits = await prepareOmniVoice(page);
	await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
	await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
	await page.goto('/app/settings/tts');
	await expect.poll(() => page.evaluate(async () => {
		if (!('__SVELTEKIT_APP_VERSION__' in globalThis)) return false;
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		if (!modulesStore.getModuleState('speech')) return false;
		const app = document.querySelector<HTMLElement>('.app');
		return (!app || !!app.style.height) && !!document.querySelector('.tts-sections');
	}), { timeout: 20_000 }).toBe(true);

	const health = (host: string) => hits.filter((hit) => hit.method === 'GET' && hit.host === host && hit.path === '/health').length;
	const clones = (host: string) => hits.filter((hit) => hit.method === 'GET' && hit.host === host && hit.path === '/v1/voices').length;
	const snapshot = () => Object.fromEntries(hosts.map((host) => [host, { health: health(host), clones: clones(host) }]));

	await expect.poll(() => [health('localhost:8881'), clones('localhost:8881')]).toEqual([1, 1]);
	await page.clock.runFor(4999);
	expect([health('localhost:8881'), clones('localhost:8881')]).toEqual([1, 1]);
	await page.clock.runFor(1);
	await expect.poll(() => health('localhost:8881')).toBe(2);
	await page.clock.runFor(5000);
	await expect.poll(() => health('localhost:8881')).toBe(3);
	expect(clones('localhost:8881')).toBe(1);

	const input = page.locator('#omnivoice-base-url');
	await input.fill('http://localhost:8899/v1/');
	await input.press('Tab');
	await expect.poll(() => [health('localhost:8899'), clones('localhost:8899')]).toEqual([1, 1]);
	await page.clock.runFor(5000);
	await expect.poll(() => health('localhost:8899')).toBe(2);
	expect(health('localhost:8881')).toBe(3);
	await page.clock.runFor(5000);
	await expect.poll(() => health('localhost:8899')).toBe(3);
	expect(health('localhost:8881')).toBe(3);
	expect(clones('localhost:8899')).toBe(1);
	const retargeted = snapshot();

	const displayHref = await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Display', exact: true }).getAttribute('href');
	await page.evaluate((href) => {
		(document.querySelector(`.sidebar nav a[href="${href}"]`) as HTMLElement).click();
	}, displayHref!);
	await page.clock.runFor(1000);
	await expect.poll(() => new URL(page.url()).pathname).toBe('/app/settings/display');
	await expect.poll(() => page.evaluate(() => document.querySelector('.page-header h2')?.textContent)).toBe('Display');
	await page.clock.runFor(15000);
	const afterTeardown = snapshot();
	expect(afterTeardown).toEqual(retargeted);
	console.log('V32-12B PRESERVE polling', JSON.stringify({
		initial: { 'localhost:8881': { health: 1, clones: 1 } },
		after4999: { 'localhost:8881': { health: 1, clones: 1 } },
		after5000: { 'localhost:8881': { health: 2, clones: 1 } },
		after10000: { 'localhost:8881': { health: 3, clones: 1 } },
		retargeted,
		afterTeardown,
		healthTargets: [...new Set(hits.filter((hit) => hit.path === '/health').map((hit) => hit.host + hit.path))]
	}));
});
