import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

async function navState(page: Page) {
	const rail = page.getByRole('navigation', { name: 'Settings' });
	return {
		rail,
		labels: await rail.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('aria-label'))),
		numbers: await rail.locator('.z-num').allTextContents()
	};
}

test('V34-T9-2 Settings nav numbers Data 09, Developer 10 and Mods 11 below Developer', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await openApp(page);
	await page.goto('/app/settings/display');
	await waitForHydration(page);

	const baseLabels = ['Character', 'Display', 'Animations', 'LLM Model', 'TTS', 'STT', 'MCP', 'Memory', 'Data', 'Developer'];
	const baseNumbers = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'];

	let state = await navState(page);
	expect(state.labels).toEqual(baseLabels);
	expect(state.numbers).toEqual(baseNumbers);
	await expect(state.rail.getByRole('link', { name: 'Mods', exact: true })).toHaveCount(0);

	await state.rail.getByRole('link', { name: 'Developer', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/developer$/);
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();

	state = await navState(page);
	expect(state.labels).toEqual([...baseLabels, 'Mods']);
	expect(state.numbers).toEqual([...baseNumbers, '11']);
	const developer = state.rail.getByRole('link', { name: 'Developer', exact: true });
	const mods = state.rail.getByRole('link', { name: 'Mods', exact: true });
	await expect(mods).toBeVisible();
	const [developerBox, modsBox] = await Promise.all([developer.boundingBox(), mods.boundingBox()]);
	expect(developerBox).not.toBeNull();
	expect(modsBox).not.toBeNull();
	expect(modsBox!.y).toBeGreaterThan(developerBox!.y);
	await expect(state.rail.getByRole('link', { name: 'Data', exact: true }).locator('.z-num')).toHaveText('09');
	await expect(developer.locator('.z-num')).toHaveText('10');
	await expect(mods.locator('.z-num')).toHaveText('11');

	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).uncheck();
	state = await navState(page);
	expect(state.labels).toEqual(baseLabels);
	expect(state.numbers).toEqual(baseNumbers);
});
