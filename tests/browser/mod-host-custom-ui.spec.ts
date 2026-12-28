import { expect, test, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

type HostStub = {
	calls: string[];
	requests: [string, Record<string, unknown> | undefined][];
};

const MODS = [
	{
		id: 'local.custom-ui',
		version: '2.1.0',
		active: true,
		kind: 'screens',
		uiEntry: 'ui/index.html',
		capabilities: ['ui.screens'],
		settings: {},
		disabled: null,
		provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
	},
	{
		id: 'local.legacy-screens',
		version: '1.0.0',
		active: true,
		kind: 'screens',
		capabilities: ['ui.screens'],
		settings: {},
		disabled: null,
		provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
	},
	{
		id: 'local.inactive-ui',
		version: '1.0.0',
		active: false,
		kind: 'screens',
		uiEntry: 'ui/index.html',
		capabilities: ['ui.screens'],
		settings: {},
		disabled: null,
		provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' },
	},
];

const CUSTOM_SCREEN = {
	screen: {
		id: 'list',
		title: 'Custom profiles',
		titleField: 'name',
		maxRecords: 10,
		fields: [{ type: 'string', id: 'name', label: 'Name', required: true, maxLength: 40, default: '' }],
		actions: ['create', 'edit', 'delete', 'select'],
	},
	records: [{ id: 'r1', values: { name: 'Alpha' } }],
	selection: null,
	revision: 3,
	draft: { name: '' },
	problem: null,
};

const LEGACY_SCREEN = {
	screen: {
		id: 'list',
		title: 'Legacy profiles',
		titleField: 'name',
		maxRecords: 10,
		fields: [{ type: 'string', id: 'name', label: 'Name', required: true, maxLength: 40, default: '' }],
		actions: [],
	},
	records: [],
	selection: null,
	revision: 1,
	draft: { name: '' },
	problem: null,
};

const FRAME_DOCUMENT = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Custom mod UI</title></head>
<body>
<output id="response-1"></output>
<output id="response-2"></output>
<script>
(() => {
  const pending = new Map([
    ['1', { method: 'theme.get' }],
    ['2', { method: 'records.load', params: { screenId: 'list' } }],
  ]);
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || !pending.has(data.id)) return;
    pending.delete(data.id);
    const target = document.getElementById('response-' + data.id);
    if (target) target.textContent = JSON.stringify(data);
  });
  const send = () => {
    for (const [id, request] of pending) {
      const message = { protocol: 'modora-mod-ui', version: 1, id, method: request.method };
      if (request.params) message.params = request.params;
      parent.postMessage(message, '*');
    }
    if (pending.size > 0) setTimeout(send, 60);
  };
  send();
})();
</script>
</body>
</html>`;

async function stubHost(page: Page, options: { failFirstList?: boolean; profile?: boolean } = {}) {
	const mods = options.profile
		? MODS.map((mod) => mod.id === 'local.custom-ui'
			? { ...mod, capabilities: ['ui.screens', 'companion.profile'] }
			: mod)
		: MODS;
	await page.addInitScript(({ mods, customScreen, legacyScreen, failFirstList }) => {
		// Chromium cannot route the custom `modora-mod://` scheme in a regular
		// browser page. Emulate the Windows user agent so the documented WebView2
		// `http://modora-mod.localhost/...` form is produced and can be intercepted
		// with page.route (no production test hook is added).
		Object.defineProperty(navigator, 'userAgent', {
			configurable: true,
			get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		});
		const stub: HostStub = { calls: [], requests: [] };
		let listAttempts = 0;
		Object.assign(window, {
			hostStub: stub,
			isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command.startsWith('mod_host_')) {
						stub.calls.push(command);
						stub.requests.push([command, args]);
					}
					if (command === 'mod_host_list') {
						listAttempts += 1;
						if (failFirstList && listAttempts === 1) throw 'E_STORAGE';
						return structuredClone({
							revision: 4,
							bubble: { owner: null, mode: 'show-normal' },
							mods,
						});
					}
					if (command === 'mod_host_screen_load') {
						return structuredClone(args?.id === 'local.custom-ui' ? customScreen : legacyScreen);
					}
					if (command === 'mod_host_companion_view') {
						return { revision: 0, roles: null, warnings: [], owner: null, provenance: null, status: { applied: false, pending: null } };
					}
					return undefined;
				},
			},
		});
	}, { mods, customScreen: CUSTOM_SCREEN, legacyScreen: LEGACY_SCREEN, failFirstList: options.failFirstList ?? false });
}

const BRIDGE_PROBE_DOCUMENT = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Custom mod UI</title></head>
<body>
<script src="app.js"></script>
</body>
</html>`;

const FRAME_APP = `window.__replies = [];
window.__events = [];
window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.protocol !== 'modora-mod-ui') return;
  if (typeof data.id === 'string') window.__replies.push(data);
  if (typeof data.event === 'string') window.__events.push(data);
});
const status = document.getElementById('script-status');
if (status) status.textContent = window.__logicLoaded ? 'logic+app' : 'app-only';
`;

const CUSTOM_UI_SOURCE = 'http://modora-mod.localhost/local.custom-ui/2.1.0/';
// Mirrors Rust `content_security_policy` for the Windows URL form this spec
// loads. The trailing slash is the path prefix WebKitGTK 2.54.4 matches.
const PROTOCOL_CSP = `default-src 'none'; script-src ${CUSTOM_UI_SOURCE}; style-src ${CUSTOM_UI_SOURCE} 'unsafe-inline'; img-src ${CUSTOM_UI_SOURCE} data:; font-src ${CUSTOM_UI_SOURCE}; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;

const EXTERNAL_FRAME_DOCUMENT = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Custom mod UI</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
<p id="notice">Standby</p>
<p id="script-status">pending</p>
<script src="logic.js"></script>
<script src="http://modora-mod.localhost/other.mod/1.0.0/evil.js"></script>
<script src="app.js"></script>
</body>
</html>`;

async function routeCustomFrame(page: Page, body = FRAME_DOCUMENT) {
	const headers = {
		'content-security-policy': PROTOCOL_CSP,
		'x-content-type-options': 'nosniff',
		'cache-control': 'no-store',
		'referrer-policy': 'no-referrer',
	};
	await page.route('http://modora-mod.localhost/**', async (route) => {
		const url = route.request().url();
		if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html') {
			await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers, body });
		} else if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/styles.css') {
			await route.fulfill({
				status: 200,
				contentType: 'text/css; charset=utf-8',
				headers,
				body: '#notice { color: rgb(4, 5, 6); }\n',
			});
		} else if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/logic.js') {
			await route.fulfill({
				status: 200,
				contentType: 'text/javascript; charset=utf-8',
				headers,
				body: 'window.__logicLoaded = true;\n',
			});
		} else if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/app.js') {
			await route.fulfill({
				status: 200,
				contentType: 'text/javascript; charset=utf-8',
				headers,
				body: FRAME_APP,
			});
		} else if (url === 'http://modora-mod.localhost/other.mod/1.0.0/evil.js') {
			await route.fulfill({
				status: 200,
				contentType: 'text/javascript; charset=utf-8',
				headers,
				body: 'window.__evil = true;\n',
			});
		} else {
			await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', headers, body: 'not found' });
		}
	});
}

async function openCustomScreen(page: Page) {
	await openApp(page);
	const response = await page.goto('/app/settings/mods/local.custom-ui');
	expect(response?.status()).toBe(200);
	await waitForHydration(page);
	await expect(page.locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
}

async function bridgeCall(page: Page, id: string, method: string, params?: Record<string, unknown>) {
	const frame = page.frameLocator('iframe[sandbox="allow-scripts"]');
	await expect.poll(async () => {
		await frame.locator('body').evaluate((_body, request) => {
			const state = window as unknown as { __replies: Array<{ id: string }> };
			if (state.__replies.some((reply) => reply.id === request.id)) return;
			const message: Record<string, unknown> = {
				protocol: 'modora-mod-ui',
				version: 1,
				id: request.id,
				method: request.method,
			};
			if (request.params !== undefined) message.params = request.params;
			parent.postMessage(message, '*');
		}, { id, method, params });
		return frame.locator('body').evaluate((_body, requestId) => {
			const replies = (window as unknown as { __replies: Array<{ id: string }> }).__replies;
			return replies.some((reply) => reply.id === requestId);
		}, id);
	}).toBe(true);
	return frame.locator('body').evaluate((_body, requestId) => {
		const replies = (window as unknown as { __replies: Array<{ id: string }> }).__replies;
		return replies.find((reply) => reply.id === requestId) ?? null;
	}, id);
}

async function enableMods(page: Page) {
	await openApp(page);
	const response = await page.goto('/app/settings/developer');
	expect(response?.status()).toBe(200);
	await waitForHydration(page);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible();
	await expect(page.getByRole('region', { name: 'local.custom-ui', exact: true })).toBeVisible();
}

const hostRequests = (page: Page) => page.evaluate(() =>
	(window as unknown as { hostStub: HostStub }).hostStub.requests);

test('Settings / Mods opens a clean full-screen v5 screen with a typed postMessage round-trip', async ({ page }) => {
	await stubHost(page);
	const frameRequests: string[] = [];
	await page.route('http://modora-mod.localhost/**', async (route) => {
		const url = route.request().url();
		frameRequests.push(url);
		if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html') {
			await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FRAME_DOCUMENT });
		} else {
			await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
		}
	});
	await enableMods(page);

	const custom = page.getByRole('region', { name: 'local.custom-ui', exact: true });
	const openScreen = custom.getByRole('link', { name: 'Open Screen →', exact: true });
	await expect(openScreen).toBeVisible();
	await expect(openScreen).toHaveAttribute('href', '/app/settings/mods/local.custom-ui');
	await expect(custom.getByText('Screen', { exact: true })).toHaveCount(0);

	const legacy = page.getByRole('region', { name: 'local.legacy-screens', exact: true });
	await expect(legacy.getByText('Open Screen →', { exact: true })).toHaveCount(0);
	await legacy.getByText('Screen', { exact: true }).click();
	await expect(legacy.getByRole('heading', { name: 'Legacy profiles', exact: true })).toBeVisible();
	expect(await hostRequests(page)).toContainEqual(['mod_host_screen_load', { id: 'local.legacy-screens' }]);

	await openScreen.click();
	await expect(page).toHaveURL(/\/app\/settings\/mods\/local\.custom-ui$/);

	const bar = page.locator('header.mod-view-bar');
	await expect(bar).toBeVisible();
	await expect(page.locator('header')).toHaveCount(1);
	await expect(page.locator('.settings-topbar')).toHaveCount(0);
	await expect(page.locator('.sidebar')).toHaveCount(0);
	await expect(bar.locator('.mod-bar-reload')).toHaveCount(0);
	await expect(bar.getByRole('button')).toHaveCount(0);
	const barStyle = await bar.evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			minHeight: style.minHeight,
			paddingTop: style.paddingTop,
			paddingRight: style.paddingRight,
			paddingBottom: style.paddingBottom,
			paddingLeft: style.paddingLeft,
		};
	});
	expect(barStyle).toEqual({
		minHeight: '52px',
		paddingTop: '10px',
		paddingRight: '28px',
		paddingBottom: '10px',
		paddingLeft: '28px',
	});
	await expect(bar.getByRole('link', { name: /Mods/ })).toHaveAttribute('href', '/app/settings/mods');
	await expect(bar.getByRole('heading', { name: 'local.custom-ui', exact: true })).toBeVisible();
	await expect(bar.getByText('v2.1.0', { exact: true })).toBeVisible();

	const iframe = page.locator('iframe[sandbox="allow-scripts"]');
	await expect(iframe).toBeVisible();
	await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
	await expect(iframe).toHaveAttribute('title', /local\.custom-ui/);

	const layout = await iframe.evaluate((element) => {
		const style = getComputedStyle(element);
		const rect = element.getBoundingClientRect();
		const ancestors: Array<{ boxShadow: string; borders: string[] }> = [];
		let node = element.parentElement;
		while (node) {
			const computed = getComputedStyle(node);
			ancestors.push({
				boxShadow: computed.boxShadow,
				borders: [computed.borderTopWidth, computed.borderRightWidth, computed.borderBottomWidth, computed.borderLeftWidth],
			});
			node = node.parentElement;
		}
		return {
			borderWidths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
			boxShadow: style.boxShadow,
			width: rect.width,
			bottom: rect.bottom,
			left: rect.left,
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			ancestors,
		};
	});
	expect(layout.borderWidths).toEqual(['0px', '0px', '0px', '0px']);
	expect(layout.boxShadow).toBe('none');
	expect(Math.abs(layout.left)).toBeLessThanOrEqual(1);
	expect(Math.abs(layout.width - layout.innerWidth)).toBeLessThanOrEqual(1);
	expect(Math.abs(layout.bottom - layout.innerHeight)).toBeLessThanOrEqual(1);
	expect(layout.ancestors.every((ancestor) => ancestor.boxShadow === 'none')).toBe(true);
	expect(layout.ancestors.every((ancestor) => ancestor.borders.every((width) => width === '0px'))).toBe(true);

	const frame = page.frameLocator('iframe[sandbox="allow-scripts"]');
	await expect(frame.locator('#response-1')).toContainText('"ok":true');
	await expect(frame.locator('#response-2')).toContainText('"ok":true');
	const themeResponse = JSON.parse(await frame.locator('#response-1').textContent() ?? 'null');
	expect(themeResponse).toMatchObject({ protocol: 'modora-mod-ui', version: 1, id: '1', ok: true });
	expect(['light', 'dark']).toContain(themeResponse.result.mode);
	expect(themeResponse.result.tokens['--l0']).toEqual(expect.any(String));
	expect(themeResponse.result.tokens['--l0'].length).toBeGreaterThan(0);
	const recordResponse = JSON.parse(await frame.locator('#response-2').textContent() ?? 'null');
	expect(recordResponse).toMatchObject({
		protocol: 'modora-mod-ui',
		version: 1,
		id: '2',
		ok: true,
		result: { revision: 3, selection: null, problem: null, screen: { id: 'list' } },
	});
	expect(await hostRequests(page)).toContainEqual([
		'mod_host_screen_load',
		{ id: 'local.custom-ui', screenId: 'list' },
	]);
	expect(frameRequests).toEqual(['http://modora-mod.localhost/local.custom-ui/2.1.0/index.html']);

	await page.evaluate(() => {
		const state = window as unknown as { spoofResponses: unknown[] };
		state.spoofResponses = [];
		window.addEventListener('message', (event) => {
			const data = event.data as { id?: string; ok?: unknown } | null;
			if (data?.id === 'spoof' && typeof data.ok === 'boolean') state.spoofResponses.push(event.data);
		});
		window.postMessage({ protocol: 'modora-mod-ui', version: 1, id: 'spoof', method: 'theme.get' }, '*');
	});
	await page.waitForTimeout(120);
	expect(await page.evaluate(() => (window as unknown as { spoofResponses: unknown[] }).spoofResponses)).toEqual([]);

	await frame.locator('body').evaluate(() => {
		parent.postMessage(
			{ protocol: 'modora-mod-ui', version: 1, id: 'reload-1', method: 'ui.reload' },
			'*',
		);
	});
	await expect.poll(() => frameRequests.length).toBe(2);
	expect(frameRequests).toEqual([
		'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html',
		'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html',
	]);
	await expect(frame.locator('#response-1')).toContainText('"ok":true');
	await expect(frame.locator('#response-2')).toContainText('"ok":true');

	await bar.getByRole('link', { name: /Mods/ }).click();
	await expect(page).toHaveURL(/\/app\/settings\/mods$/);
	await expect(page.getByRole('heading', { name: 'Mods', exact: true })).toBeVisible();
});

test('the dedicated screen route shows clear states and a way back for unavailable mod UI', async ({ page }) => {
	await stubHost(page);
	await openApp(page);
	for (const [id, message] of [
		['local.missing', 'The mod was not found.'],
		['local.inactive-ui', 'Activate this mod to open its screen.'],
		['local.legacy-screens', 'This mod does not provide a screen.'],
	] as const) {
		const response = await page.goto(`/app/settings/mods/${id}`);
		expect(response?.status(), `status for ${id}`).toBe(200);
		await waitForHydration(page);
		await expect(page.locator('header.mod-view-bar')).toBeVisible();
		await expect(page.getByText(message, { exact: true })).toBeVisible();
		await expect(page.locator('iframe')).toHaveCount(0);
		const back = page.getByRole('link', { name: 'Back to Mods', exact: true });
		await expect(back).toBeVisible();
		await expect(back).toHaveAttribute('href', '/app/settings/mods');
		const fallback = page.locator('.mod-state').getByRole('button', { name: 'Reload screen', exact: true });
		await expect(fallback).toBeVisible();
	}
	await page.getByRole('link', { name: 'Back to Mods', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/mods$/);
});

test('a screen load failure keeps a fallback reload control that retries the host and mounts the iframe', async ({ page }) => {
	await stubHost(page, { failFirstList: true });
	const frameRequests: string[] = [];
	await page.route('http://modora-mod.localhost/**', async (route) => {
		const url = route.request().url();
		frameRequests.push(url);
		if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html') {
			await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FRAME_DOCUMENT });
		} else {
			await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
		}
	});
	await openApp(page);
	const response = await page.goto('/app/settings/mods/local.custom-ui');
	expect(response?.status()).toBe(200);
	await waitForHydration(page);
	const state = page.locator('.mod-state');
	await expect(state).toBeVisible();
	await expect(state.getByText('The Mod Host could not access its storage.', { exact: true })).toBeVisible();
	const fallback = state.getByRole('button', { name: 'Reload screen', exact: true });
	await expect(fallback).toBeVisible();
	await expect(page.locator('iframe')).toHaveCount(0);
	const before = (await hostRequests(page)).filter(([command]) => command === 'mod_host_list').length;
	await fallback.click();
	const iframe = page.locator('iframe[sandbox="allow-scripts"]');
	await expect(iframe).toBeVisible();
	await expect.poll(() => frameRequests.length).toBe(1);
	expect(frameRequests).toEqual(['http://modora-mod.localhost/local.custom-ui/2.1.0/index.html']);
	const after = (await hostRequests(page)).filter(([command]) => command === 'mod_host_list').length;
	expect(after).toBe(before + 1);
});

test('a failed iframe shows a fallback reload control that remounts the screen', async ({ page }) => {
	await stubHost(page);
	const frameRequests: string[] = [];
	await page.route('http://modora-mod.localhost/**', async (route) => {
		const url = route.request().url();
		frameRequests.push(url);
		if (url === 'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html') {
			await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FRAME_DOCUMENT });
		} else {
			await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
		}
	});
	await openApp(page);
	await page.goto('/app/settings/mods/local.custom-ui');
	await waitForHydration(page);
	const iframe = page.locator('iframe[sandbox="allow-scripts"]');
	await expect(iframe).toBeVisible();
	await expect.poll(() => frameRequests.length).toBe(1);
	await iframe.dispatchEvent('error');
	const state = page.locator('.mod-state');
	await expect(state).toBeVisible();
	await expect(state.getByText('The screen could not be loaded.', { exact: true })).toBeVisible();
	const fallback = state.getByRole('button', { name: 'Reload screen', exact: true });
	await expect(fallback).toBeVisible();
	await expect(page.locator('iframe')).toHaveCount(0);
	await fallback.click();
	await expect(page.locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
	await expect.poll(() => frameRequests.length).toBe(2);
	await expect(page.locator('.mod-state')).toHaveCount(0);
});

test('settings.setStandby and animations.preview require companion.profile', async ({ page }) => {
	await stubHost(page);
	await routeCustomFrame(page, BRIDGE_PROBE_DOCUMENT);
	await openCustomScreen(page);
	const deniedStandby = await bridgeCall(page, 'deny-standby', 'settings.setStandby', { standby: true });
	expect(deniedStandby).toMatchObject({
		ok: false,
		error: { code: 'E_PERMISSION', message: 'Companion profile permission is required' },
	});
	const deniedPreview = await bridgeCall(page, 'deny-preview', 'animations.preview', { id: 'vrma_02' });
	expect(deniedPreview).toMatchObject({
		ok: false,
		error: { code: 'E_PERMISSION', message: 'Companion profile permission is required' },
	});
	await expect(page).toHaveURL(/\/app\/settings\/mods\/local\.custom-ui$/);
});

test('settings.setStandby persists manual standby across reload and does not change companion settings', async ({ page }) => {
	await stubHost(page, { profile: true });
	await routeCustomFrame(page, BRIDGE_PROBE_DOCUMENT);
	await openCustomScreen(page);
	const nameBefore = await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		return characterStore.name;
	});

	const invalid = await bridgeCall(page, 'standby-invalid', 'settings.setStandby', { standby: 'yes' });
	expect(invalid).toMatchObject({
		ok: false,
		error: { code: 'E_PARAMS', message: 'Invalid method parameters' },
	});

	const entered = await bridgeCall(page, 'standby-set', 'settings.setStandby', { standby: true });
	expect(entered).toMatchObject({
		ok: true,
		result: { active: false, standby: true, manualOverride: true },
	});
	const frame = page.frameLocator('iframe[sandbox="allow-scripts"]');
	await expect.poll(async () => frame.locator('body').evaluate(() => {
		const events = (window as unknown as { __events: Array<{ event: string; data?: { standby?: boolean } }> }).__events;
		return events.some((event) => event.event === 'standby.changed' && event.data?.standby === true);
	})).toBe(true);
	const stored = await page.evaluate(() => localStorage.getItem('modora-settings:mod-host-profile-standby'));
	expect(stored).toBeTruthy();
	expect(JSON.parse(stored ?? 'null')).toMatchObject({ standby: true, manualOverride: true, active: false });
	const nameAfter = await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts';
		const { characterStore } = await import(/* @vite-ignore */ path);
		return characterStore.name;
	});
	expect(nameAfter).toBe(nameBefore);

	await page.reload();
	await waitForHydration(page);
	await expect(page.locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
	const reread = await bridgeCall(page, 'standby-read', 'settings.standby');
	expect(reread).toMatchObject({
		ok: true,
		result: { active: false, standby: true, manualOverride: true },
	});
	const cleared = await bridgeCall(page, 'standby-clear', 'settings.setStandby', { standby: false });
	expect(cleared).toMatchObject({
		ok: true,
		result: { active: false, standby: false, manualOverride: false },
	});
});

test('animations.preview rejects an unknown id and navigates like Settings animations', async ({ page }) => {
	await stubHost(page, { profile: true });
	await routeCustomFrame(page, BRIDGE_PROBE_DOCUMENT);
	await openCustomScreen(page);
	const invalid = await bridgeCall(page, 'preview-invalid', 'animations.preview', { id: '' });
	expect(invalid).toMatchObject({
		ok: false,
		error: { code: 'E_PARAMS', message: 'Invalid method parameters' },
	});
	const unknown = await bridgeCall(page, 'preview-unknown', 'animations.preview', { id: 'ghost-animation' });
	expect(unknown).toMatchObject({
		ok: false,
		error: { code: 'E_PROFILE_INVALID', message: 'Unknown animation id: ghost-animation' },
	});
	await expect(page).toHaveURL(/\/app\/settings\/mods\/local\.custom-ui$/);
	const animationBefore = await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		return vrmStore.currentAnimation;
	});
	expect(animationBefore).toBeNull();

	const preview = await bridgeCall(page, 'preview-ok', 'animations.preview', { id: 'vrma_02' });
	expect(preview).toMatchObject({ ok: true, result: { id: 'vrma_02' } });
	await expect(page).toHaveURL(/\/app$/);
	await expect.poll(async () => page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		return vrmStore.currentAnimation;
	})).toBe('/animations/VRMA_02.vrma');
});

test('sandboxed custom frame loads external CSS and JS under the protocol CSP', async ({ page }) => {
	await stubHost(page);
	await routeCustomFrame(page, EXTERNAL_FRAME_DOCUMENT);
	const htmlResponse = page.waitForResponse(
		(response) => response.url() === 'http://modora-mod.localhost/local.custom-ui/2.1.0/index.html',
	);
	await openCustomScreen(page);
	expect((await htmlResponse).headers()['content-security-policy']).toBe(PROTOCOL_CSP);
	const frame = page.frameLocator('iframe[sandbox="allow-scripts"]');
	await expect(frame.locator('#notice')).toHaveCSS('color', 'rgb(4, 5, 6)');
	await expect(frame.locator('#script-status')).toHaveText('logic+app');
	expect(await frame.locator('body').evaluate(() => (window as unknown as { __evil?: boolean }).__evil === true)).toBe(false);
});
