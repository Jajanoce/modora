import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForHydration, selectOption } from './helpers';

const captureDir = process.env.MODORA_V32_17_CAPTURES;
const themes = {
	day: { scheme: 'light', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', edge: 'rgb(22, 22, 21)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', inEdge: 'rgb(22, 22, 21)', signalText: 'rgb(192, 58, 7)', shadow: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' },
	night: { scheme: 'dark', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', edge: 'rgb(60, 59, 54)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', inEdge: 'rgba(236, 234, 228, 0.16)', signalText: 'rgb(255, 122, 71)', shadow: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset' }
} as const;
const css = async (locator: Locator, entries: Array<[string, string | RegExp]>) => {
	for (const [property, value] of entries) await expect(locator).toHaveCSS(property, value);
};
const capture = async (page: Page, name: string) => {
	if (!captureDir) return;
	mkdirSync(captureDir, { recursive: true });
	await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}.png` });
};
const prepare = (page: Page) => page.addInitScript(() => Object.assign(globalThis, { __modoraE2eNoAvatar: true }));
async function openDeveloper(page: Page) {
	await page.goto('/app/settings/developer');
	await waitForHydration(page);
}
const setExpressions = (page: Page, names: string[]) => page.evaluate(async (names) => {
	const path = '/src/lib/stores/vrm.svelte.ts';
	const { vrmStore } = await import(/* @vite-ignore */ path);
	const calls: Array<[string, number]> = [];
	Object.assign(window, { __v32SetValueCalls: calls });
	vrmStore.setVrm({ scene: { traverse() {} }, expressionManager: { expressions: names.map((expressionName) => ({ expressionName })), setValue: (name: string, value: number) => calls.push([name, value]) } } as never);
}, names);

for (const [name, t] of Object.entries(themes)) {
	test(`V32-17 Developer tools match V3.2 with coherent 04.. numbering (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 2300 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await prepare(page);
		await openDeveloper(page);
		await expect(page.locator('html')).toHaveClass(t.scheme === 'dark' ? /dark/ : /^(?!.*dark)/);
		await setExpressions(page, ['happy', 'neutral', 'eyeBlinkLeft', 'eyeBlinkRight']);
		const controls = page.locator('.controls-panel');
		const blocks = controls.locator(':scope > .section-block');
		await expect(blocks.locator(':scope > .section-header-outside .section-index')).toHaveText(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
		const section = (title: string) => blocks.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
		const titles = ['MATERIAL DEBUG', 'QUICK TESTS', 'EVENT SYSTEM', 'STORAGE', 'AVAILABLE EXPRESSIONS (4)', 'EYES', 'OTHER'];
		for (const title of titles) {
			await expect(controls.getByRole('heading', { name: title, exact: true })).toBeVisible();
			const block = section(title);
			await css(block.locator(':scope > .section-header-outside .section-label'), [['font-family', /JetBrains Mono/], ['font-size', '12px'], ['font-weight', '700'], ['letter-spacing', '1.68px'], ['text-transform', 'uppercase'], ['color', t.ink]]);
			await css(block.locator(':scope > .section-header-outside .section-index'), [['font-family', /JetBrains Mono/], ['font-size', '11px'], ['font-weight', '700'], ['color', t.signalText]]);
			await css(block.locator(':scope > .flat-card'), [['background-color', t.l2], ['border-top-width', '1px'], ['border-top-color', t.edge], ['box-shadow', t.shadow], ['padding', '18px'], ['gap', '16px']]);
		}
		const material = section('MATERIAL DEBUG');
		await expect(material.locator('.field-hint')).toHaveText('Visualize different material properties (MToon).');
		await css(material.locator('.field-label'), [['font-family', /JetBrains Mono/], ['font-size', '10px'], ['font-weight', '700'], ['letter-spacing', '1.4px'], ['color', t.ink3], ['text-transform', 'uppercase']]);
		const materialSelect = page.getByRole('button', { name: 'Material debug', exact: true });
		await expect(materialSelect).toContainText('None (Normal Rendering)');
		await css(materialSelect, [['border-top-width', '1px'], ['border-radius', '0px'], ['background-color', t.l3], ['color', t.ink]]);
		const quick = section('QUICK TESTS');
		await css(quick.locator('.quick-grid'), [['display', 'grid'], ['gap', '10px'], ['padding-right', '3px'], ['padding-bottom', '3px']]);
		await expect(quick.locator('.quick-grid button')).toHaveCount(5);
		await css(quick.locator('.quick-grid button').first(), [['border-top-width', '1px'], ['border-radius', '0px'], ['font-weight', '700']]);
		const resetAll = quick.locator('.btn-row').getByRole('button', { name: 'Reset All', exact: true });
		await expect(resetAll).toHaveCount(1);
		await css(resetAll, [['border-top-width', '1px'], ['border-radius', '0px']]);
		const events = section('EVENT SYSTEM');
		await expect(events.locator(':scope > .section-header-outside .section-meta')).toHaveText('PREVIEW');
		await expect(events.locator('.btn-row button')).toHaveCount(4);
		await expect(events.locator('.btn-row button svg')).toHaveCount(4);
		await expect(events.locator('.field-hint')).toHaveText('Trigger test events to preview the event modal styling.');
		const storage = section('STORAGE');
		await expect(storage.locator('.field-hint')).toHaveText('Clear cached data from browser storage.');
		await expect(storage.locator('.btn-row button')).toHaveText(['Clear VRM Storage', 'Reset Character Data']);
		await css(storage.locator('.btn-row button').first(), [['border-top-width', '1px'], ['border-radius', '0px']]);
		const available = section('AVAILABLE EXPRESSIONS (4)');
		await css(available.locator('.tag-row'), [['display', 'flex'], ['flex-wrap', 'wrap'], ['gap', '7px']]);
		await expect(available.locator('.tagchip')).toHaveText(['happy', 'neutral', 'eyeBlinkLeft', 'eyeBlinkRight']);
		await css(available.locator('.tagchip').first(), [['padding', '3px 7px'], ['border-top-color', t.inEdge], ['background-color', t.l3], ['color', t.ink2], ['font-family', /JetBrains Mono/], ['font-size', '9.5px'], ['text-transform', 'uppercase']]);
		const eyes = section('EYES');
		await expect(eyes.locator(':scope > .section-header-outside .section-meta')).toHaveText('2 EXPRESSIONS');
		await expect(eyes.locator('.field-hint')).toHaveText("Blend weights for the model's eyes expressions.");
		await css(eyes.locator('.expr-sliders'), [['display', 'grid'], ['gap', '12px 20px']]);
		await expect(eyes.locator('.expr-item')).toHaveCount(2);
		await css(eyes.locator('.expr-item .et').first(), [['display', 'flex'], ['justify-content', 'space-between'], ['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['color', t.ink2]]);
		await css(eyes.locator('.expr-item .ev').first(), [['color', t.signalText], ['font-weight', '700']]);
		await css(eyes.locator('input.sq-range').first(), [['height', '20px']]);
		await expect(eyes.getByRole('slider', { name: 'eyeBlinkLeft', exact: true })).toHaveCount(1);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-17-developer-tools-${name}`);
	});
}

test('V32-17 D4 excludes the design event log, Emit and Clear log controls', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1400 });
	await prepare(page);
	await openDeveloper(page);
	const events = page.locator('section').filter({ has: page.getByRole('button', { name: 'Test Milestone', exact: true }) });
	await expect(events).toHaveCount(1);
	await expect(events.locator('button')).toHaveCount(4);
	await expect(events.locator('.log-box')).toHaveCount(0);
	await expect(page.locator('.log-box')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Emit test event', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Clear log', exact: true })).toHaveCount(0);
	await expect(page.getByText(/No events yet/)).toHaveCount(0);
});

test('V32-17 PRESERVE Material Debug, Quick Tests, Events, Storage and Expressions', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1600 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await prepare(page);
	await openDeveloper(page);

	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		const threePath = '/node_modules/.vite/deps/three.js';
		const THREE = await import(/* @vite-ignore */ threePath);
		const material = { debugMode: 'none', needsUpdate: false };
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material as never);
		Object.assign(window, { __v32Material: material });
		vrmStore.setVrm({ scene: { traverse: (fn: (object: unknown) => void) => fn(mesh) }, expressionManager: { expressions: [], setValue() {} } } as never);
	});
	const materialSelect = page.getByRole('button', { name: 'Material debug', exact: true });
	await selectOption(page, materialSelect, 'normal');
	await expect(materialSelect).toContainText('Normals');
	expect(await page.evaluate(() => (window as unknown as { __v32Material: { debugMode: string; needsUpdate: boolean } }).__v32Material)).toEqual({ debugMode: 'normal', needsUpdate: true });

	await setExpressions(page, ['happy', 'neutral', 'eyeBlinkLeft', 'eyeBlinkRight']);
	const exprSection = page.locator('section').filter({ has: page.getByRole('heading', { name: /Available Expressions \(4\)/i }) });
	await expect(exprSection.locator('.tag, .tagchip')).toHaveCount(4);
	const quick = page.locator('section').filter({ has: page.getByRole('button', { name: 'Test Smile', exact: true }) });
	await expect(quick.locator('button')).toHaveCount(6);
	await expect(quick.getByRole('button', { name: 'Test Surprised', exact: true })).toBeDisabled();
	await quick.getByRole('button', { name: 'Test Smile', exact: true }).click();
	expect(await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ path);
		const calls = (window as unknown as { __v32SetValueCalls: Array<[string, number]> }).__v32SetValueCalls;
		return { manual: vrmStore.manualExpressions.get('happy'), calls: calls.filter(([key]) => key === 'happy') };
	})).toEqual({ manual: 0.8, calls: [['happy', 0.8]] });
	await expect.poll(() => page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		return (await import(/* @vite-ignore */ path)).vrmStore.manualExpressions.has('happy');
	})).toBe(false);
	const happy = page.getByRole('slider', { name: 'happy', exact: true });
	await happy.evaluate((el) => {
		const input = el as HTMLInputElement;
		input.value = '0.5';
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await expect(happy).toHaveValue('0.5');
	expect(await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		return (await import(/* @vite-ignore */ path)).vrmStore.manualExpressions.get('happy');
	})).toBe(0.5);
	await expect(page.locator('.expr-item, .slider-row').filter({ has: happy }).locator('.ev, .value')).toHaveText('0.50');
	await quick.getByRole('button', { name: 'Reset All', exact: true }).click();
	await expect(happy).toHaveValue('0');
	await expect(page.locator('.expr-item, .slider-row').filter({ has: happy }).locator('.ev, .value')).toHaveText('0.00');
	expect(await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm.svelte.ts';
		return (await import(/* @vite-ignore */ path)).vrmStore.manualExpressions.size;
	})).toBe(0);
	const vrmProbe = (write: boolean) => page.evaluate((write) => new Promise<string | undefined>((resolve, reject) => {
		const open = (version?: number) => {
			const request = version ? indexedDB.open('modora-vrm', version) : indexedDB.open('modora-vrm');
			request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('models')) request.result.createObjectStore('models'); };
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains('models')) { const next = db.version + 1; db.close(); open(next); return; }
				const tx = db.transaction('models', write ? 'readwrite' : 'readonly');
				if (write) tx.objectStore('models').put('data', 'v32-17-probe');
				const item = tx.objectStore('models').get('v32-17-probe');
				tx.oncomplete = () => { db.close(); resolve(item.result as string | undefined); };
				tx.onerror = () => reject(tx.error);
			};
		};
		open();
	}), write);
	expect(await vrmProbe(true)).toBe('data');
	const storage = page.locator('section').filter({ has: page.getByRole('button', { name: 'Clear VRM Storage', exact: true }) });
	await expect(storage.getByRole('button', { name: 'Reset Character Data', exact: true })).toBeEnabled();
	await Promise.all([page.waitForEvent('load'), storage.getByRole('button', { name: 'Clear VRM Storage', exact: true }).click()]);
	await expect.poll(() => vrmProbe(false)).toBeUndefined();
	await waitForHydration(page);
	const events = page.locator('section').filter({ has: page.getByRole('button', { name: 'Test Milestone', exact: true }) });
	await expect(events.locator('button')).toHaveCount(4);
	await events.getByRole('button', { name: 'Test Conditional', exact: true }).click();
	await expect(page).toHaveURL(/\/app$/);
});
