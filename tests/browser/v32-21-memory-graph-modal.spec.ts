import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration, selectOption } from './helpers';

const captureDir = process.env.MODORA_V32_21_CAPTURES;
const themes = {
	day: {
		scheme: 'light', dark: false, l0: 'rgb(243, 242, 238)', l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)',
		ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)',
		shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	},
	night: {
		scheme: 'dark', dark: true, l0: 'rgb(26, 26, 24)', l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)',
		ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)', hairline: 'rgba(236, 234, 228, 0.09)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)',
		shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset'
	}
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
async function seedGraph(page: Page) {
	const ids = await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const modelPath = '/src/lib/engine/embedding-version.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const { EMBEDDING_MODEL_ID } = await import(/* @vite-ignore */ modelPath);
		const base = {
			importance: 65, confidence: 1, referenceCount: 3, source: 'manual', createdAt: new Date(),
			embedding: [1, ...Array(383).fill(0)], embeddingModel: EMBEDDING_MODEL_ID
		};
		return await db.facts.bulkAdd([
			{ ...base, content: 'Tea after dinner', category: 'user' },
			{ ...base, content: 'Our Friday tea ritual', category: 'relationship' }
		], { allKeys: true });
	});
	if (!Array.isArray(ids) || ids.length !== 2) throw new Error('Failed to seed graph facts');
	return ids as number[];
}
async function openExpanded(page: Page) {
	await page.goto('/app/settings/memory?view=graph');
	await waitForHydration(page);
	const ids = await seedGraph(page);
	await page.reload();
	await waitForHydration(page);
	const expand = page.getByRole('button', { name: 'Expand graph', exact: true });
	await expand.click();
	const dialog = page.getByRole('dialog', { name: 'Memory graph', exact: true });
	await expect(dialog).toBeVisible();
	await expect(dialog.locator('.graph-container canvas')).toBeVisible();
	return { ids, expand, dialog };
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-21 expanded Memory graph modal matches V3.2 (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const { dialog } = await openExpanded(page);
		await expect(page.locator('html')).toHaveClass(t.dark ? /dark/ : /^(?!.*dark)/);
		const layer = page.locator('.modal-layer.expanded-memory-graph');
		await expect(layer).toHaveCount(1);
		await css(layer, [['z-index', '1200'], ['background-color', t.l0]]);
		await expect(layer.locator('.modal-scrim')).toHaveCount(1);
		await expect(dialog).toHaveClass(/\bmodal\b/); await expect(dialog).toHaveClass(/\bxl\b/);
		await expect(dialog).not.toHaveClass(/\bui-dialog\b/);
		expect(await dialog.evaluate((el) => !!el.closest('.modal-layer.expanded-memory-graph'))).toBe(true);
		expect(await dialog.evaluate((el) => {
			const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
			const edge = document.elementFromPoint(4, 4);
			return !!center && el.contains(center) && !!edge && !!edge.closest('.modal-scrim');
		})).toBe(true);
		await css(dialog, [['width', '900px'], ['max-height', '810px'], ['background-color', t.l2], ['border-top-color', t.edge], ['border-radius', '0px'], ['box-shadow', t.shadow]]);
		const head = dialog.locator('header.modal-head');
		await css(head, [['padding', '16px 18px 14px'], ['border-bottom-width', '1px'], ['border-bottom-color', t.hairline]]);
		const kicker = head.locator('.modal-kicker');
		await expect(kicker).toHaveText('Memory');
		await css(kicker, [['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['color', t.signalText]]);
		await css(kicker.locator('.sq'), [['width', '7px'], ['height', '7px'], ['background-color', t.signal]]);
		const title = head.locator('.modal-title');
		await expect(title).toHaveText('Memory graph');
		await css(title, [['font-size', '19px'], ['font-weight', '700'], ['color', t.ink]]);
		const sub = head.locator('.modal-sub');
		await expect(sub).toHaveText('Select a memory to inspect it, or drag and zoom to explore connections.');
		await css(sub, [['font-size', '12.5px'], ['color', t.ink2]]);
		const close = head.locator('.modal-close');
		await expect(close).toHaveAccessibleName('Collapse graph');
		await css(close, [['width', '28px'], ['height', '28px'], ['background-color', t.l2], ['border-top-color', t.edge]]);
		await css(dialog.locator('.modal-body'), [['padding', '18px'], ['display', 'flex'], ['overflow-y', 'auto']]);
		const foot = dialog.locator('.modal-foot');
		await css(foot, [['padding', '13px 18px 16px'], ['border-top-width', '1px'], ['border-top-color', t.hairline]]);
		const stats = foot.locator('.field-hint');
		await expect(stats).toHaveText('2 memories · 1 connection');
		await css(stats, [['font-size', '12px'], ['color', t.ink3]]);
		await expect(foot.getByRole('button', { name: 'Collapse graph', exact: true })).toHaveClass(/\bbtn-secondary\b/);
		const card = dialog.locator('.memory-graph.graph-card');
		await css(card, [['background-color', t.l1], ['border-top-color', t.hairline], ['border-radius', '0px']]);
		const inspector = dialog.locator('.inspector-card');
		await css(inspector, [['padding', '12px 14px'], ['background-color', t.l3], ['border-top-color', t.inEdge]]);
		await expect(dialog).toHaveAccessibleDescription('Select a memory to inspect it, or drag and zoom to explore connections.');
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-21-memory-modal-${name}`);
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
	});
}

test('V32-21 expanded modal preserves filters, real stats, node inspection, drag/zoom controls and Facts', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const { ids, dialog } = await openExpanded(page);
	const categories = dialog.getByRole('group', { name: 'Graph categories' });
	const relationship = categories.getByRole('button', { name: 'Relationship', exact: true });
	await expect(relationship).toHaveAttribute('aria-pressed', 'true');
	await relationship.click();
	await expect(relationship).toHaveAttribute('aria-pressed', 'false');
	await expect(dialog.locator('.modal-foot .field-hint')).toHaveText('1 memory · 0 connections');
	await expect(dialog.locator('.graph-stats')).toHaveText('1 memory · 0 connections');
	await relationship.click();
	await expect(dialog.locator('.modal-foot .field-hint')).toHaveText('2 memories · 1 connection');

	const canvas = dialog.locator('.graph-container canvas');
	let last = '', stable = '';
	await expect.poll(async () => {
		const p = await canvas.evaluate((el: HTMLCanvasElement) => {
			const d = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data;
			let x = 0, y = 0, n = 0;
			for (let i = 0; i < d.length; i += 4) {
				const r = d[i], g = d[i + 1], b = d[i + 2];
				if (d[i + 3] > 200 && r < 80 && g > 130 && b > 190) {
					x += (i / 4) % el.width; y += Math.floor(i / 4 / el.width); n++;
				}
			}
			return n ? { x: (x / n) * el.clientWidth / el.width, y: (y / n) * el.clientHeight / el.height } : null;
		});
		if (!p) return null;
		const next = `${Math.round(p.x)},${Math.round(p.y)}`;
		if (last === next) stable = next;
		last = next;
		return stable || null;
	}, { timeout: 15_000 }).not.toBeNull();
	const [x, y] = stable.split(',').map(Number);
	await canvas.click({ position: { x, y } });
	const detail = dialog.getByRole('complementary', { name: 'Memory details' });
	await expect(detail).toBeVisible();
	await expect(detail.locator('.fact-content')).toHaveText('Tea after dinner');
	await dialog.getByRole('button', { name: 'Reset view', exact: true }).click();
	await expect(detail).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Inspect a memory', exact: true })).toHaveAttribute('data-value', '');

	const box = (await canvas.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 28, box.y + box.height / 2 + 18, { steps: 3 }); await page.mouse.up();
	await page.mouse.wheel(0, -240);
	await expect(canvas).toBeVisible();
	await selectOption(page, dialog.getByRole('button', { name: 'Inspect a memory', exact: true }), String(ids[0]));
	await expect(detail).toContainText('Tea after dinner');
	await detail.getByRole('button', { name: 'Open in Facts', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`view=facts&fact=${ids[0]}$`));
	await expect(dialog).toHaveCount(0);
	await expect(page.locator('.records .fact-content')).toHaveText('Tea after dinner');
});

test('V32-21 PRESERVE X, Escape and Collapse graph close, restore focus and keep names', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const { expand, dialog } = await openExpanded(page);
	await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	const canvas = dialog.locator('.graph-container canvas');
	await expect(canvas).toHaveAttribute('role', 'img');
	await expect(canvas).toHaveAccessibleName(/Memory connections/);
	await dialog.locator('header .modal-close').click();
	await expect(dialog).toHaveCount(0);
	await expect(expand).toBeFocused();
	await expand.click();
	const reopened = page.getByRole('dialog', { name: 'Memory graph', exact: true });
	await expect(reopened).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(reopened).toHaveCount(0);
	await expect(expand).toBeFocused();
	await expand.click();
	const third = page.getByRole('dialog', { name: 'Memory graph', exact: true });
	await expect(third).toBeVisible();
	await third.locator('.modal-foot').getByRole('button', { name: 'Collapse graph', exact: true }).click();
	await expect(third).toHaveCount(0);
	await expect(expand).toBeFocused();
});
