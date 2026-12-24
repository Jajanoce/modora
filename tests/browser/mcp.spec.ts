import { writeFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration, snap } from './helpers';

const captureDir = process.env.MODORA_V32_13A_CAPTURES;
const preserveDir = process.env.MODORA_V32_13A_PRESERVE;

// Settings → 07 MCP captures for visual review; nothing compares them.
async function capture(page: Page, name: string) {
	const dir = process.env.MODORA_T9U_CAPTURES;
	if (dir) await page.screenshot({ animations: 'disabled', path: `${dir}/${name}.png` });
}

const outsideContent = (page: Page) => page.evaluate(() => {
	const content = document.querySelector('.content')!.getBoundingClientRect();
	return Array.from(document.querySelectorAll('.content input, .content select, .content textarea, .content button'))
		.filter((el) => {
			const box = el.getBoundingClientRect();
			return box.width > 0 && box.height > 0 && !el.classList.contains('sr-only') && (box.x < content.x - 1 || box.right > content.right + 1);
		})
		.map((el) => el.outerHTML.slice(0, 160));
});

const serverSeed = [{
	id: 'srv-1',
	name: 'MCPHub',
	transport: 'http',
	url: 'http://127.0.0.1:3100/mcp/utsuwa',
	auth: { type: 'bearer', token: 'secret' },
	askBeforeRun: false,
	enabled: true
}];

const toolPayload = {
	tools: [
		{ serverId: 'srv-1', serverName: 'MCPHub', name: 'web_search', description: 'Search the web', inputSchema: { type: 'object' } },
		{ serverId: 'srv-1', serverName: 'MCPHub', name: 'read_file', description: 'Read a file', inputSchema: { type: 'object' } }
	],
	errors: []
};

async function seedServers(page: Page, servers = serverSeed) {
	await page.addInitScript((seed) => {
		try { localStorage.setItem('modora-mcp-v1', JSON.stringify(seed)); } catch {}
	}, servers);
}

test('MCP stays hidden when the deployment disables it', async ({ page }) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ status: 404 }));
	await page.goto('/app/settings/mcp');
	await expect(page.getByText('MCP disabled on this server', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'MCP', exact: true })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Memory', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add Server', exact: true })).toHaveCount(0);
});

test('MCP server settings persist and use the shared responsive controls', async ({ page }) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	await expect(page.getByRole('link', { name: 'MCP', exact: true })).toHaveAttribute('aria-current', 'page');
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
	await page.getByLabel('Name', { exact: true }).fill('Home Assistant');
	await page.getByLabel('URL', { exact: true }).fill('https://home.example.test/api/mcp');
	await page.getByRole('radio', { name: 'Bearer', exact: true }).check();
	await page.getByLabel('Token', { exact: true }).fill('test-token');
	await page.locator('.form-actions').getByRole('button', { name: 'Add Server', exact: true }).click();
	await page.reload();
	const enabled = page.getByRole('switch', { name: 'Enable Home Assistant', exact: true });
	await expect(enabled).toBeChecked();
	await enabled.click();
	await expect(enabled).not.toBeChecked();
	await page.getByRole('button', { name: 'Edit server', exact: true }).click();
	await expect(page.getByLabel('URL', { exact: true })).toHaveValue('https://home.example.test/api/mcp');
	await expect(page.getByLabel('Token', { exact: true })).toHaveValue('test-token');
	await page.getByLabel('Name', { exact: true }).fill('Home tools');
	await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
	await expect(page.getByRole('switch', { name: 'Enable Home tools', exact: true })).not.toBeChecked();
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-mcp-v1')!));
	expect(saved[0]).toMatchObject({ name: 'Home tools', enabled: false, auth: { type: 'bearer', token: 'test-token' } });
	const actions = page.locator('.server-actions');
	await expect.poll(async () => {
		const box = (await actions.boundingBox())!;
		return box.x + box.width;
	}).toBeLessThanOrEqual(page.viewportSize()!.width);
	await snap(page, 'mcp-server.png');
	await page.getByRole('button', { name: 'Remove server', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Remove server?' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Remove server', exact: true }).click();
	await expect(page.getByText('No servers configured. Add one above to get started.')).toBeVisible();
});

test('switching from bearer HTTP to stdio does not require a hidden token', async ({ page }) => {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.goto('/app/settings/mcp');
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
	await page.getByLabel('Name', { exact: true }).fill('Local tools');
	await page.getByRole('radio', { name: 'Bearer', exact: true }).check();
	await page.getByRole('radio', { name: 'stdio', exact: true }).check();
	const env = page.getByRole('textbox', { name: /Env Vars/ });
	await expect(env).toHaveCSS('font-family', /JetBrains Mono/);
	expect(await env.evaluate(el => {
		const css = getComputedStyle(el);
		return parseFloat(css.lineHeight) / parseFloat(css.fontSize);
	})).toBeCloseTo(1.55);
	await page.getByLabel('Command', { exact: true }).fill('npx');
	await page.getByLabel('Arguments', { exact: true }).fill('-y example-mcp');
	await page.locator('.form-actions').getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(page.getByRole('switch', { name: 'Enable Local tools', exact: true })).toBeVisible();
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('modora-mcp-v1')!));
	expect(saved[0]).toMatchObject({ transport: 'stdio', command: 'npx', args: ['-y', 'example-mcp'] });
	expect(saved[0].auth).toBeUndefined();
});

for (const theme of ['light', 'dark'] as const) {
	test(`T7c MCP cards and fields in ${theme}`, async ({ page }) => {
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/app/settings/mcp');
		await waitForHydration(page);
		await page.getByRole('button', { name: 'Add Server', exact: true }).press('Enter');
		const dark = theme === 'dark';
		const card = page.locator('.settings-section > .settings-group').first();
		await expect(card).toHaveCSS('background-color', dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)');
		await expect(card).toHaveCSS('border-top-width', '1px');
		await expect(card).toHaveCSS('border-radius', '0px');
		const field = page.getByLabel('Name', { exact: true });
		await expect(field).toHaveCSS('background-color', dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)');
		await expect(field).toHaveCSS('border-top-width', '1px');
		await field.focus();
		await expect(field).toHaveCSS('outline', `${dark ? 'rgb(255, 110, 56)' : 'rgb(22, 22, 21)'} solid 3px`);
		await expect(field).toHaveCSS('outline-offset', '3px');
		await snap(page, `T7c-mcp-${dark ? 'night' : 'day'}.png`);
	});
}

for (const theme of ['light', 'dark'] as const) {
	test(`T9u MCP composes Servers and Available Tools in two V3 columns (${theme})`, async ({ page }) => {
		const dark = theme === 'dark';
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: toolPayload }));
		await seedServers(page);
		await page.goto('/app/settings/mcp');
		await waitForHydration(page);
		await expect(page.getByRole('heading', { name: 'MCP Servers', exact: true })).toBeVisible();
		await expect(page.locator('.page-header p').first()).toHaveText('Connect Model Context Protocol servers so Tsuki can use tools.');
		await expect(page.locator('.mcp-page')).toHaveCSS('max-width', '1040px');
		await expect(page.locator('.mcp-page')).toHaveCSS('padding', '30px 36px 56px');
		const grid = page.locator('.mcp-sections.settings-columns');
		await expect(grid).toBeVisible();
		const sections = grid.locator(':scope > .settings-section');
		await expect(sections).toHaveCount(2);
		const paper = dark ? 'rgb(42, 42, 39)' : 'rgb(255, 255, 255)';
		const indexColor = dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)';
		for (const [i, title] of ['Servers', 'Available Tools'].entries()) {
			const section = sections.nth(i);
			const heading = section.getByRole('heading', { name: title, exact: true });
			const card = section.locator(':scope > .settings-group');
			await expect(card).toHaveCount(1);
			await expect(heading).toHaveCSS('text-transform', 'uppercase');
			await expect(heading).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(heading).toHaveCSS('font-size', '12px');
			await expect(heading).toHaveCSS('letter-spacing', '1.68px');
			expect.soft(await section.evaluate((el) => getComputedStyle(el).counterIncrement)).toBe('settings-card 1');
			const index = await heading.evaluate((el) => {
				const style = getComputedStyle(el, '::before');
				return [style.content, style.color, style.fontSize, style.letterSpacing];
			});
			expect.soft(index).toEqual(['counter(settings-card, decimal-leading-zero) / ""', indexColor, '11px', '0.88px']);
			expect.soft((await section.locator(':scope > header').boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
			await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(card).toHaveCSS('background-color', paper);
			await expect(card).toHaveCSS('border-top-width', '1px');
			await expect(card).toHaveCSS('border-radius', '0px');
		}
		const [serversBox, toolsBox] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect.soft(toolsBox.left - serversBox.right).toBe(28);
		expect.soft(toolsBox.top).toBe(serversBox.top);
		await expect(page.locator('.notice')).toHaveCount(0);
		await expect(sections.nth(0).locator(':scope > header .section-meta')).toHaveText('1 CONFIGURED');
		await expect(sections.nth(1).locator(':scope > header .section-meta')).toHaveText('2 TOOLS');

		const server = page.locator('.server-list .server-card');
		await expect(server).toHaveCount(1);
		await expect(server.locator('.server-name')).toHaveText('MCPHub');
		await expect(server.locator('.server-name')).toHaveCSS('font-size', '13px');
		await expect(server.locator('.server-name')).toHaveCSS('font-weight', '700');
		await expect(server.locator('.server-name')).toHaveCSS('color', dark ? 'rgb(236, 234, 228)' : 'rgb(22, 22, 21)');
		await expect(server.locator('.server-meta')).toContainText('http://127.0.0.1:3100/mcp/utsuwa');
		await expect(server.locator('.server-meta')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(server.locator('.server-meta')).toHaveCSS('font-size', '11px');
		await expect(server).toHaveCSS('padding-top', '12px');
		await expect(server).toHaveCSS('border-top-width', '0px');
		await expect(server).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		const badges = server.locator('.ui-badge');
		await expect(badges).toHaveText(['auth', 'auto-run', 'http']);
		for (const badge of await badges.all()) {
			await expect(badge).toHaveCSS('font-family', /JetBrains Mono/);
			await expect(badge).toHaveCSS('font-size', '9.5px');
			await expect(badge).toHaveCSS('text-transform', 'uppercase');
			await expect(badge).toHaveCSS('background-color', dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)');
			await expect(badge).toHaveCSS('border-top-width', '1px');
			await expect(badge).toHaveCSS('border-top-color', dark ? 'rgba(236, 234, 228, 0.16)' : 'rgb(22, 22, 21)');
		}
		const toggle = page.getByRole('switch', { name: 'Enable MCPHub', exact: true });
		await expect(toggle).toBeChecked();
		await expect(toggle).toHaveCSS('border-radius', '0px');
		expect(await toggle.evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe('rgb(255, 90, 31)');
		await expect(page.getByRole('button', { name: 'Edit server', exact: true })).toHaveAttribute('title', 'Edit server');
		await expect(page.getByRole('button', { name: 'Remove server', exact: true })).toHaveAttribute('title', 'Remove server');

		const tools = page.locator('.tool-list .tool-card');
		await expect(tools).toHaveCount(2);
		const firstTool = tools.first();
		await expect(firstTool.locator('.tool-name')).toHaveText('web_search');
		await expect(firstTool.locator('.tool-name')).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(firstTool.locator('.tool-name')).toHaveCSS('font-size', '12.5px');
		await expect(firstTool.locator('.tool-name')).toHaveCSS('font-weight', '700');
		await expect(firstTool.locator('.tool-meta')).toHaveText('MCPHub · Search the web');
		await expect(firstTool.locator('.tool-meta')).toHaveCSS('font-family', /^Rubik/);
		await expect(firstTool.locator('.tool-meta')).toHaveCSS('font-size', '12px');
		await expect(firstTool.locator('.tool-meta')).toHaveCSS('color', dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)');
		await expect(firstTool).toHaveCSS('border-bottom-width', '1px');
		await expect(firstTool).toHaveCSS('border-bottom-color', dark ? 'rgba(236, 234, 228, 0.09)' : 'rgba(22, 22, 21, 0.16)');
		await expect(tools.last()).toHaveCSS('border-bottom-width', '0px');
		await expect(tools.last().locator('.tool-name')).toHaveText('read_file');
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `mcp-${theme}`);

		await page.setViewportSize({ width: 1000, height: 1000 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		const [serversNarrow, toolsNarrow] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(toolsNarrow.top).toBeGreaterThan(serversNarrow.top);
		expect(await outsideContent(page)).toEqual([]);
		await capture(page, `mcp-narrow-${theme}`);
	});
}

test('T9u MCP info notices and empty states use V3 recipes', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ status: 404 }));
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	const notice = page.locator('.notice');
	await expect(notice).toContainText('MCP disabled on this server');
	await expect(notice.locator('strong')).toHaveText('MCP disabled on this server');
	await expect(notice).toHaveCSS('background-color', 'rgb(237, 235, 229)');
	await expect(notice).toHaveCSS('border-top-width', '1px');
	await expect(notice).toHaveCSS('border-top-color', 'rgba(22, 22, 21, 0.16)');
	await expect(notice).toHaveCSS('border-left-width', '3px');
	await expect(notice).toHaveCSS('border-left-color', 'rgb(255, 90, 31)');
	await expect(notice).toHaveCSS('box-shadow', 'none');
	await expect(notice).toHaveCSS('border-radius', '0px');
	await expect(notice.locator('strong')).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(notice.locator('strong')).toHaveCSS('font-size', '9.5px');
	await expect(notice.locator('strong')).toHaveCSS('text-transform', 'uppercase');
	await expect(notice.locator('strong')).toHaveCSS('color', 'rgb(192, 58, 7)');
	await expect(notice.locator('span')).toHaveCSS('color', 'rgb(85, 82, 75)');
	await expect(notice.locator('span')).toHaveCSS('font-size', '12.5px');
	await expect(notice.locator('code')).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(notice.locator('code')).toHaveCSS('font-size', '11.5px');
	await expect(notice.locator('code')).toHaveCSS('color', 'rgb(22, 22, 21)');
	await expect(page.locator('.settings-section')).toHaveCount(0);
	await capture(page, 'mcp-disabled-light');

	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(notice).toHaveCSS('background-color', 'rgb(31, 31, 29)');
	await expect(notice).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.09)');
	await expect(notice.locator('strong')).toHaveCSS('color', 'rgb(255, 122, 71)');
	await expect(notice.locator('span')).toHaveCSS('color', 'rgb(168, 165, 155)');
	await expect(notice.locator('code')).toHaveCSS('color', 'rgb(236, 234, 228)');
	await expect(notice.locator('code')).toHaveCSS('background-color', 'rgb(53, 53, 48)');
	await capture(page, 'mcp-disabled-dark');

	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.unroute('**/api/mcp/tools');
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.addInitScript(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	const desktopNotice = page.locator('.notice');
	await expect(desktopNotice.locator('strong')).toHaveText('Desktop mode');
	await expect(desktopNotice).toHaveCSS('background-color', 'rgb(237, 235, 229)');
	await expect(desktopNotice).toHaveCSS('border-left-width', '3px');
	await expect(desktopNotice).toHaveCSS('border-left-color', 'rgb(255, 90, 31)');
	await expect(page.locator('.mcp-sections.settings-columns > .settings-section')).toHaveCount(2);
	const emptyBoxes = page.locator('.mcp-sections .empty');
	await expect(emptyBoxes).toHaveCount(2);
	for (const box of await emptyBoxes.all()) {
		await expect(box).toHaveCSS('border-top-style', 'dashed');
		await expect(box).toHaveCSS('border-top-width', '1px');
		await expect(box).toHaveCSS('border-top-color', 'rgb(22, 22, 21)');
		await expect(box).toHaveCSS('padding', '22px 16px');
		await expect(box).toHaveCSS('text-align', 'center');
	}
	await expect(emptyBoxes.nth(0).locator('b')).toHaveText('No servers yet');
	await expect(emptyBoxes.nth(0)).toContainText('No servers configured. Add one above to get started.');
	await expect(emptyBoxes.nth(1).locator('b')).toHaveText('No tools available');
	await expect(emptyBoxes.nth(1)).toContainText('Enable a server above to see its tools.');
	await capture(page, 'mcp-empty-light');
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(emptyBoxes.first()).toHaveCSS('border-top-color', 'rgba(236, 234, 228, 0.16)');
	await expect(emptyBoxes.first().locator('b')).toHaveCSS('color', 'rgb(168, 165, 155)');
	await capture(page, 'mcp-empty-dark');
});

test('T9u MCP preserves tool and server errors with V3 error rows', async ({ page }) => {
	let mode: 'serverErrors' | 'failure' = 'serverErrors';
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.route('**/api/mcp/tools', (route) => {
		const body = JSON.parse(route.request().postData() ?? '{}') as { servers?: unknown[] };
		if (!body.servers?.length) return route.fulfill({ json: { tools: [], errors: [] } });
		if (mode === 'failure') return route.fulfill({ status: 500, json: { error: 'MCP upstream down' } });
		return route.fulfill({ json: { tools: [], errors: [{ serverId: 'srv-1', serverName: 'MCPHub', message: 'Timed out' }] } });
	});
	await seedServers(page);
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	const serverErrors = page.locator('.server-error-list .form-error');
	await expect(serverErrors).toHaveCount(1);
	await expect(serverErrors.first()).toContainText('MCPHub:');
	await expect(serverErrors.first()).toContainText('Timed out');
	await expect(serverErrors.first()).toHaveCSS('border-left-width', '3px');
	await expect(serverErrors.first()).toHaveCSS('border-left-color', 'rgb(217, 56, 41)');
	await expect(serverErrors.first()).toHaveCSS('background-color', 'rgb(252, 235, 236)');
	await expect(serverErrors.first()).toHaveCSS('color', 'rgb(193, 0, 7)');
	await expect(page.locator('.mcp-sections .empty')).toHaveCount(0);
	await capture(page, 'mcp-server-errors-light');

	mode = 'failure';
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	const toolsError = page.locator('.mcp-sections .form-error');
	await expect(toolsError).toHaveCount(1);
	await expect(toolsError).toHaveText('MCP upstream down');
	await expect(serverErrors).toHaveCount(0);
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
	await expect(toolsError).toHaveCSS('background-color', 'rgb(48, 18, 20)');
	await expect(toolsError).toHaveCSS('color', 'rgb(255, 119, 122)');
	await capture(page, 'mcp-tools-error-dark');
});

test('T9u MCP form uses V3 segmented transport, labels and order-independent overrides', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.addInitScript(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });
	await seedServers(page, [{ ...serverSeed[0], id: 'srv-2', enabled: false }]);
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
	await page.getByRole('radio', { name: 'stdio', exact: true }).check();
	const form = page.locator('.form-card');
	await expect(form).toBeVisible();
	await expect(form).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(form).toHaveCSS('border-top-width', '0px');
	await expect(form).toHaveCSS('border-bottom-width', '1px');
	await expect(form).toHaveCSS('border-bottom-color', 'rgba(22, 22, 21, 0.16)');
	await expect(form).toHaveCSS('border-radius', '0px');
	await expect(form).toHaveCSS('padding-top', '0px');
	await expect(form).toHaveCSS('padding-bottom', '16px');
	const title = form.locator('.form-title');
	await expect(title).toHaveText('New Server');
	await expect(title).toHaveCSS('font-family', /JetBrains Mono/);
	await expect(title).toHaveCSS('font-size', '10px');
	await expect(title).toHaveCSS('text-transform', 'uppercase');
	const labels = form.locator('.form-label');
	for (const label of await labels.all()) {
		await expect(label).toHaveCSS('font-family', /JetBrains Mono/);
		await expect(label).toHaveCSS('font-size', '10px');
		await expect(label).toHaveCSS('letter-spacing', '1.4px');
		await expect(label).toHaveCSS('text-transform', 'uppercase');
		await expect(label).toHaveCSS('color', 'rgb(127, 123, 114)');
	}
	const transport = form.locator('.transport-toggle');
	await expect(transport).toHaveCSS('background-color', 'rgb(243, 242, 238)');
	await expect(transport).toHaveCSS('border-top-width', '1px');
	await expect(transport).toHaveCSS('border-top-color', 'rgb(22, 22, 21)');
	await expect(transport).toHaveCSS('padding', '3px');
	await expect(transport).toHaveCSS('gap', '3px');
	const activeTransport = page.getByRole('radio', { name: 'stdio', exact: true }).locator('..');
	await expect(activeTransport).toHaveCSS('background-color', 'rgb(22, 22, 21)');
	await expect(activeTransport).toHaveCSS('color', 'rgb(255, 255, 255)');
	await expect(activeTransport).toHaveCSS('font-weight', '700');
	const env = page.locator('#mcp-env');
	await expect(env).toHaveCSS('font-family', /JetBrains Mono/);
	expect(await env.evaluate((el) => {
		const css = getComputedStyle(el);
		return parseFloat(css.lineHeight) / parseFloat(css.fontSize);
	})).toBeCloseTo(1.55);
	await expect(form.locator('.checkbox-row input')).toHaveCount(2);
	await expect(form.locator('.checkbox-row input').first()).toHaveCSS('border-radius', '0px');

	const readOrder = () => page.evaluate(() => {
		const styles = Array.from(document.querySelectorAll('style'));
		const own = styles.filter((s) => s.textContent?.includes('.form-card') && s.textContent.includes('.mcp-page'));
		if (!own.length) throw new Error('MCP page styles not found in document style tags');
		const others = styles.filter((s) => !own.includes(s));
		const read = () => {
			const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
			const notice = css('.notice');
			const strong = css('.notice strong');
			const span = css('.notice span');
			const label = css('.form-label');
			const title = css('.form-title');
			const env = css('#mcp-env');
			const badge = css('.ui-badge');
			return {
				notice: [notice.backgroundColor, notice.borderTopWidth, notice.borderTopColor, notice.borderLeftWidth, notice.borderLeftColor, notice.boxShadow, notice.padding, strong.color, strong.fontFamily, span.color],
				label: [label.fontFamily, label.fontSize, label.fontWeight, label.letterSpacing, label.textTransform, label.color],
				title: [title.fontFamily, title.fontSize, title.textTransform, title.color],
				env: [env.fontFamily, (parseFloat(env.lineHeight) / parseFloat(env.fontSize)).toFixed(2)],
				badge: [badge.fontFamily, badge.fontSize, badge.textTransform, badge.backgroundColor, badge.borderTopColor]
			};
		};
		for (const sheet of [...others, ...own]) document.head.appendChild(sheet);
		const afterOthers = read();
		for (const sheet of [...own, ...others]) document.head.appendChild(sheet);
		const beforeOthers = read();
		return { afterOthers, beforeOthers };
	});

	for (const theme of ['light', 'dark'] as const) {
		const dark = theme === 'dark';
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
		await expect(page.locator('.notice')).toHaveCSS('background-color', dark ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)');
		const order = await readOrder();
		expect(order.beforeOthers).toEqual(order.afterOthers);
		expect(order.afterOthers.notice[0]).toBe(dark ? 'rgb(31, 31, 29)' : 'rgb(237, 235, 229)');
		expect(order.afterOthers.notice[1]).toBe('1px');
		expect(order.afterOthers.notice[3]).toBe('3px');
		expect(order.afterOthers.notice[4]).toBe('rgb(255, 90, 31)');
		expect(order.afterOthers.notice[5]).toBe('none');
		expect(order.afterOthers.notice[6]).toBe('11px 16px');
		expect(order.afterOthers.notice[7]).toBe(dark ? 'rgb(255, 122, 71)' : 'rgb(192, 58, 7)');
		expect(order.afterOthers.notice[8]).toContain('JetBrains Mono');
		expect(order.afterOthers.label).toEqual([
			'"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, monospace',
			'10px', '700', '1.4px', 'uppercase', dark ? 'rgb(124, 121, 111)' : 'rgb(127, 123, 114)'
		]);
		expect(order.afterOthers.env).toEqual(['"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, monospace', '1.55']);
		expect(order.afterOthers.badge[2]).toBe('uppercase');
		expect(order.afterOthers.badge[3]).toBe(dark ? 'rgb(53, 53, 48)' : 'rgb(243, 242, 238)');
		await capture(page, `mcp-form-${theme}`);
	}
});

test('T9u MCP preserves validation, refresh and server mutations through the V3 layout', async ({ page }) => {
	let fetchCount = 0;
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.route('**/api/mcp/tools', (route) => {
		const body = JSON.parse(route.request().postData() ?? '{}') as { servers?: unknown[] };
		if (!body.servers?.length) return route.fulfill({ json: { tools: [], errors: [] } });
		fetchCount += 1;
		return route.fulfill({
			json: {
				tools: [{ serverId: 'x', serverName: 'Local', name: fetchCount === 1 ? 'first_tool' : 'refreshed_tool', description: 'Tool', inputSchema: { type: 'object' } }],
				errors: []
			}
		});
	});
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
	const form = page.locator('.form-card');
	await form.getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(form.locator('.form-error')).toHaveText('Name is required');
	await page.getByLabel('Name', { exact: true }).fill('Local');
	await form.getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(form.locator('.form-error')).toHaveText('URL is required');
	await page.getByRole('radio', { name: 'Bearer', exact: true }).check();
	await page.getByLabel('URL', { exact: true }).fill('http://localhost:9000/mcp');
	await form.getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(form.locator('.form-error')).toHaveText('Token is required for bearer authentication');
	await page.getByLabel('Token', { exact: true }).fill('tok');
	await form.getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(form).toHaveCount(0);
	await expect(page.getByRole('switch', { name: 'Enable Local', exact: true })).toBeChecked();
	await expect(page.locator('.tool-name')).toHaveText('first_tool');
	await expect(page.locator('.server-badges .ui-badge')).toHaveText(['auth', 'http']);
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	await expect(page.locator('.tool-name')).toHaveText('refreshed_tool');
	expect(fetchCount).toBe(2);
});

const v13aThemes = {
	day: {
		scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', signal: 'rgb(255, 90, 31)', ok: 'rgb(10, 143, 91)',
		okText: 'rgb(6, 104, 74)', hairline: 'rgba(22, 22, 21, 0.16)', inEdge: 'rgb(22, 22, 21)'
	},
	night: {
		scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', signal: 'rgb(255, 90, 31)', ok: 'rgb(52, 211, 153)',
		okText: 'rgb(52, 211, 153)', hairline: 'rgba(236, 234, 228, 0.09)', inEdge: 'rgba(236, 234, 228, 0.16)'
	}
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};

for (const [name, t] of Object.entries(v13aThemes)) {
	test(`V32-13a MCP inline form, server rows and tool typography match V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1500 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: toolPayload }));
		await seedServers(page);
		await page.goto('/app/settings/mcp');
		await waitForHydration(page);
		const sections = page.locator('.mcp-sections.settings-columns > .settings-section');
		await expect(sections).toHaveCount(2);
		const [serversBox, toolsBox] = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
		expect(Math.abs(serversBox.width - toolsBox.width)).toBeLessThan(1);
		expect(toolsBox.left - serversBox.right).toBeCloseTo(28, 0);
		await css(sections.nth(0).locator(':scope > header .section-meta'), [['font-weight', '700']]);

		await page.getByRole('button', { name: 'Add Server', exact: true }).click();
		const form = page.locator('.form-card');
		await expect(form).toBeVisible();
		expect(await form.evaluate((el) => el.parentElement?.classList.contains('settings-group'))).toBe(true);
		await css(form, [
			['background-color', 'rgba(0, 0, 0, 0)'], ['border-top-width', '0px'], ['border-bottom-width', '1px'],
			['border-bottom-color', t.hairline], ['border-radius', '0px'], ['padding-top', '0px'], ['padding-left', '0px'],
			['padding-right', '0px'], ['padding-bottom', '16px'], ['margin-top', '0px'], ['margin-bottom', '0px']
		]);
		await css(form.locator('.form-title'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['text-transform', 'uppercase'], ['color', t.ink2]]);
		await css(form.locator('.form-label').first(), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['letter-spacing', '1.4px'], ['color', t.ink3]]);
		await css(page.locator('#mcp-name'), [['height', '36px'], ['padding-left', '11px'], ['font-family', /^Rubik/], ['font-size', '13px'], ['background-color', t.l3]]);
		await css(page.locator('#mcp-url'), [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['height', '36px']]);
		await css(page.locator('.form-card .checkbox-row input').first(), [['width', '18px'], ['height', '18px'], ['border-radius', '0px']]);
		await css(page.locator('.checkbox-row').first(), [['font-size', '13px'], ['color', t.ink2]]);
		await expect(page.locator('.form-card .checkbox-row input').first()).toBeChecked();

		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		const server = page.locator('.server-list .server-card');
		await expect(server).toHaveCount(1);
		await css(server, [['padding-top', '12px'], ['padding-bottom', '12px'], ['align-items', 'flex-start'], ['border-bottom-width', '0px']]);
		await css(server.locator('.server-info'), [['gap', '4px']]);
		await css(server.locator('.server-name'), [['font-size', '13px'], ['font-weight', '700'], ['color', t.ink]]);
		await css(server.locator('.server-meta'), [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['color', t.ink3], ['white-space', 'normal']]);
		const badges = server.locator('.server-info .server-badges .ui-badge');
		await expect(badges).toHaveText(['auth', 'auto-run', 'http']);
		await expect(server.locator('.server-actions .ui-badge')).toHaveCount(0);
		for (const badge of await badges.all()) {
			await css(badge, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['padding', '3px 7px'], ['border-top-width', '1px'], ['border-top-color', t.inEdge], ['background-color', t.l3], ['text-transform', 'uppercase']]);
		}
		const status = server.locator('.status-inline');
		await expect(status).toHaveText('Enabled');
		await css(status, [['align-items', 'center'], ['gap', '8px'], ['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['color', t.okText]]);
		const led = status.locator('.led-square');
		await css(led, [['width', '7px'], ['height', '7px'], ['background-color', t.ok]]);
		expect(await led.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
		const toggle = page.getByRole('switch', { name: 'Enable MCPHub', exact: true });
		await toggle.click();
		await expect(status).toHaveText('Disabled');
		await expect(status).toHaveClass(/\boff\b/);
		await css(status, [['color', t.ink3]]);
		await css(led, [['background-color', t.ink3], ['box-shadow', 'none']]);
		await toggle.click();
		await expect(status).toHaveText('Enabled');

		const tools = page.locator('.tool-list .tool-card');
		await expect(tools).toHaveCount(2);
		await expect(tools.locator('button')).toHaveCount(0);
		const first = tools.first();
		await css(first, [['padding-top', '10px'], ['padding-bottom', '10px'], ['align-items', 'center'], ['border-bottom-width', '1px'], ['border-bottom-color', t.hairline]]);
		await css(first.locator('.tool-name'), [['font-family', /JetBrains Mono/], ['font-size', '12.5px'], ['font-weight', '700'], ['color', t.ink]]);
		await css(first.locator('.tool-meta'), [['font-family', /^Rubik/], ['font-size', '12px'], ['line-height', '17.4px'], ['color', t.ink3]]);
		await expect(tools.last()).toHaveCSS('border-bottom-width', '0px');
		if (captureDir) await page.screenshot({ animations: 'disabled', path: `${captureDir}/v32-13a-mcp-${name}.png` });

		await page.getByRole('button', { name: 'Add Server', exact: true }).click();
		await expect(form).toBeVisible();
		if (captureDir) await page.screenshot({ animations: 'disabled', path: `${captureDir}/v32-13a-mcp-form-${name}.png` });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(async () => new Set(await sections.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))).size).toBe(1);
		expect(await outsideContent(page)).toEqual([]);
	});
}

test('V32-13a PRESERVE MCP validation, persistence, refresh and D3 removal confirmation', async ({ page }) => {
	let fetchCount = 0;
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.route('**/api/mcp/tools', (route) => {
		const body = JSON.parse(route.request().postData() ?? '{}') as { servers?: unknown[] };
		if (!body.servers?.length) return route.fulfill({ json: { tools: [], errors: [] } });
		fetchCount += 1;
		return route.fulfill({ json: { tools: [{ serverId: 'x', serverName: 'Local', name: `tool-${fetchCount}`, description: 'Tool', inputSchema: { type: 'object' } }], errors: [] } });
	});
	await page.goto('/app/settings/mcp');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Server', exact: true }).click();
	const form = page.locator('.form-card');
	const errors: string[] = [];
	for (const [message, act] of [
		['Name is required', async () => {}],
		['URL is required', async () => { await page.getByLabel('Name', { exact: true }).fill('Local'); }],
		['Token is required for bearer authentication', async () => {
			await page.getByRole('radio', { name: 'Bearer', exact: true }).check();
			await page.getByLabel('URL', { exact: true }).fill('http://localhost:9000/mcp');
		}]
	] as const) {
		await act();
		await form.getByRole('button', { name: 'Add Server', exact: true }).click();
		await expect(form.locator('.form-error')).toHaveText(message);
		errors.push(await form.locator('.form-error').innerText());
	}
	await page.getByLabel('Token', { exact: true }).fill('test-token');
	await form.getByRole('button', { name: 'Add Server', exact: true }).click();
	await expect(form).toHaveCount(0);
	const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('modora-mcp-v1')!) as Array<Record<string, unknown>>);
	const normalized = async () => (await stored()).map(({ id: _id, auth, ...rest }) => ({
		...rest,
		auth: auth ? { type: (auth as { type: string }).type, hasToken: Boolean((auth as { token?: string }).token) } : undefined
	}));
	await expect(page.locator('.form-error')).toHaveCount(0);
	await expect(page.getByLabel('Token', { exact: true })).toHaveCount(0);
	await expect(page.getByRole('switch', { name: 'Enable Local', exact: true })).toBeChecked();
	const afterAdd = await normalized();
	await expect(page.locator('.tool-name')).toHaveText('tool-1');
	await page.getByRole('switch', { name: 'Enable Local', exact: true }).click();
	await expect(page.locator('.tool-name')).toHaveCount(0);
	const afterToggle = await normalized();
	await page.getByRole('button', { name: 'Edit server', exact: true }).click();
	await expect(page.getByLabel('Token', { exact: true })).toHaveValue('test-token');
	await page.getByLabel('Name', { exact: true }).fill('Local tools');
	await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
	await expect(page.getByRole('switch', { name: 'Enable Local tools', exact: true })).not.toBeChecked();
	const afterEdit = await normalized();
	await page.getByRole('switch', { name: 'Enable Local tools', exact: true }).click();
	await expect(page.locator('.tool-name')).toHaveText('tool-2');
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	await expect(page.locator('.tool-name')).toHaveText('tool-3');
	const toolsShown = await page.locator('.tool-name').allInnerTexts();
	const fetchAfterRefresh = fetchCount;

	await page.evaluate(async () => {
		const path = '/src/lib/stores/mcp.svelte.ts';
		const { mcpStore } = await import(/* @vite-ignore */ path);
		const remove = mcpStore.removeServer;
		const calls: string[] = [];
		(window as unknown as { mcp13aRemovals: string[] }).mcp13aRemovals = calls;
		Object.assign(mcpStore, { removeServer: (id: string) => { calls.push(id); remove(id); } });
	});
	const removals = () => page.evaluate(() => (window as unknown as { mcp13aRemovals: string[] }).mcp13aRemovals);
	const serverId = (await stored())[0].id as string;
	const removeButton = page.getByRole('button', { name: 'Remove server', exact: true });
	await removeButton.click();
	const dialog = page.getByRole('dialog', { name: 'Remove server?' });
	await expect(dialog).toBeVisible();
	const dialogText = await dialog.innerText();
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	expect(await removals()).toEqual([]);
	const afterCancel = { serverVisible: await removeButton.isVisible(), stored: await normalized(), removalCalls: (await removals()).length };
	await removeButton.click();
	await dialog.getByRole('button', { name: 'Remove server', exact: true }).evaluate((el) => {
		(el as HTMLButtonElement).click(); (el as HTMLButtonElement).click();
	});
	await expect(dialog).toHaveCount(0);
	expect(await removals()).toEqual([serverId]);
	await expect.poll(async () => (await removals()).length).toBe(1);
	const serversSection = page.locator('.mcp-sections > .settings-section').first();
	await expect(serversSection.locator('.empty')).toContainText('No servers configured. Add one above to get started.');
	const afterConfirm = { stored: await stored(), removalCalls: (await removals()).length, empty: await serversSection.locator('.empty').innerText() };
	const snapshot = { errors, afterAdd, afterToggle, afterEdit, toolsShown, fetchAfterRefresh, dialogText, afterCancel, afterConfirm };
	if (preserveDir) writeFileSync(`${preserveDir}/mcp-preserve.json`, `${JSON.stringify(snapshot, null, 2)}\n`);
});
