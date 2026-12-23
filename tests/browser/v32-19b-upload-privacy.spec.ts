import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_19B_CAPTURES;
const themes = {
	day: {
		scheme: 'light', l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', ink: 'rgb(22, 22, 21)',
		ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', inEdge: 'rgb(22, 22, 21)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(192, 58, 7)', actEdge: 'rgb(22, 22, 21)', onSignal: 'rgb(22, 22, 21)',
		error: 'rgb(193, 0, 7)', focus: 'rgb(22, 22, 21)', hover: 'rgba(22, 22, 21, 0.06)',
		shCard: 'rgb(184, 179, 164) 5px 5px 0px 0px, rgb(22, 22, 21) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		shAct: 'rgb(184, 179, 164) 3px 3px 0px 0px, rgb(22, 22, 21) 4px 4px 0px 0px'
	},
	night: {
		scheme: 'dark', l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', ink: 'rgb(236, 234, 228)',
		ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', inEdge: 'rgba(236, 234, 228, 0.16)',
		signal: 'rgb(255, 90, 31)', signalText: 'rgb(255, 122, 71)', actEdge: 'rgb(255, 90, 31)', onSignal: 'rgb(17, 17, 16)',
		error: 'rgb(255, 119, 122)', focus: 'rgb(255, 110, 56)', hover: 'rgba(236, 234, 228, 0.06)',
		shCard: 'rgb(58, 57, 51) 5px 5px 0px 0px, rgb(10, 10, 9) 6px 6px 0px 0px, rgba(255, 255, 255, 0.09) 0px 1px 0px 0px inset',
		shAct: 'rgb(58, 57, 51) 3px 3px 0px 0px, rgb(10, 10, 9) 4px 4px 0px 0px'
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
async function openUploader(page: Page) {
	await openApp(page);
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	await page.getByRole('button', { name: 'Add Custom', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Upload Custom Model' });
	await expect(dialog).toBeVisible();
	return dialog.locator('.uploader');
}
async function showNotice(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.requestPrivacyNotice();
	});
	const notice = page.getByRole('dialog', { name: 'Photo privacy' });
	await expect(notice).toBeVisible();
	return notice;
}
async function setProvider(page: Page, provider: string, model: string) {
	await page.evaluate(async ({ provider, model }) => {
		const path = '/src/lib/stores/modules.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ path);
		await modulesStore.setModuleEnabled('vision', false);
		await modulesStore.setModuleSettings('consciousness', {
			...modulesStore.getModuleSettings('consciousness'),
			activeProvider: provider,
			activeModel: model
		});
		await modulesStore.setModuleEnabled('consciousness', true);
	}, { provider, model });
}

for (const [name, t] of Object.entries(themes)) {
	test(`V32-19b VrmUploader matches V3.2 upload-drop (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		const uploader = await openUploader(page);
		const geometry = await page.evaluate(() => {
			const dialog = document.querySelector<HTMLElement>('.ui-dialog.upload-content')!;
			const drop = dialog.querySelector<HTMLElement>('.upload-drop')!;
			const dr = dialog.getBoundingClientRect(), ur = drop.getBoundingClientRect(), cs = getComputedStyle(dialog);
			const left = dr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
			const right = dr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
			const top = dr.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
			const bottom = dr.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom);
			return { inside: ur.left >= left - 0.5 && ur.right <= right + 0.5 && ur.top >= top - 0.5 && ur.bottom <= bottom + 0.5, left: ur.left - left, right: right - ur.right };
		});
		expect(geometry.inside, JSON.stringify(geometry)).toBe(true);
		expect(Math.abs(geometry.left - geometry.right), JSON.stringify(geometry)).toBeLessThanOrEqual(1);
		await expect(uploader).toHaveClass(/\buploader\b/);
		await expect(uploader).toHaveClass(/\bupload-drop\b/);
		await expect(uploader.locator('.ud-t')).toHaveText('Upload VRM');
		await expect(uploader.locator('.ud-hint')).toHaveText('Drag & drop or click to browse');
		await css(uploader, [
			['display', 'flex'], ['flex-direction', 'column'], ['align-items', 'center'], ['justify-content', 'center'],
			['gap', '9px'], ['padding', '30px 16px'], ['border-top-style', 'dashed'], ['border-top-width', '1px'],
			['border-top-color', t.inEdge], ['background-color', t.l1], ['color', t.ink2]
		]);
		await css(uploader.locator('svg'), [['width', '22px'], ['height', '22px']]);
		await css(uploader.locator('.ud-t'), [['font-size', '13px'], ['font-weight', '700'], ['color', t.ink]]);
		await css(uploader.locator('.ud-hint'), [
			['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['color', t.ink3], ['letter-spacing', '0.42px']
		]);
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await capture(page, `v32-19b-uploader-${name}`);
		await uploader.hover();
		await css(uploader, [['border-top-color', t.signal], ['background-color', t.hover], ['color', t.ink]]);
		await page.mouse.move(0, 0);
		await uploader.dispatchEvent('dragover');
		await expect(uploader).toHaveClass(/\bdragging\b/);
		await css(uploader, [['border-top-color', t.signal], ['background-color', t.hover], ['color', t.ink]]);
		await uploader.dispatchEvent('dragleave');
		await expect(uploader).not.toHaveClass(/\bdragging\b/);
		for (let i = 0; i < 4 && !(await uploader.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
		await expect(uploader).toBeFocused();
		await css(uploader, [['outline-style', 'solid'], ['outline-width', '3px'], ['outline-color', t.focus], ['outline-offset', '3px']]);
		await page.evaluate(async () => {
			const path = '/src/lib/stores/vrm-gallery.svelte.ts';
			const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
			vrmGalleryStore.addModel = async () => { throw new Error('Could not read model'); };
		});
		await uploader.locator('input[type=file]').setInputFiles({ name: 'broken.vrm', mimeType: 'model/vrm', buffer: Buffer.from('bad') });
		const alert = uploader.getByRole('alert');
		await expect(alert).toHaveText('Could not read model');
		await expect(alert).toHaveClass(/\bud-hint\b/);
		await expect(alert).toHaveClass(/\berr\b/);
		await expect(uploader.locator('.ud-hint:not(.err)')).toHaveCount(0);
		await css(alert, [['font-family', /JetBrains Mono/], ['font-size', '10.5px'], ['color', t.error]]);
		await expect(uploader.locator('input[type=file]')).toHaveValue('');
	});

	test(`V32-19b privacy notice matches V3.2 recipe (${name})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: t.scheme, reducedMotion: 'reduce' });
		await openApp(page, { chatDisplayMode: 'bubble' });
		const notice = await showNotice(page);
		const copy = notice.locator('span');
		await expect(copy).toHaveText("Photos you show her are sent to your AI provider so she can see them. They're also saved on this device; delete them anytime from the board.");
		await expect(notice).not.toContainText('stay on your machine');
		await css(notice, [
			['position', 'fixed'], ['top', '20px'], ['z-index', '95'], ['width', '560px'], ['display', 'flex'],
			['align-items', 'center'], ['gap', '10px'], ['padding', '11px 12px'], ['font-size', '13px'], ['line-height', '19.5px'],
			['color', t.ink2], ['background-color', t.l2], ['border-top-width', '1px'], ['border-top-color', t.edge],
			['box-shadow', t.shCard], ['border-radius', '0px'], ['animation-name', 'none']
		]);
		const box = (await notice.boundingBox())!;
		expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThanOrEqual(1);
		expect(Math.abs(box.y - 20)).toBeLessThanOrEqual(1);
		await css(notice.locator('svg'), [['width', '18px'], ['height', '18px'], ['color', t.signalText], ['flex-shrink', '0']]);
		await css(copy, [['flex-grow', '1']]);
		const ack = notice.getByRole('button', { name: 'Got it' });
		await css(ack, [
			['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center'], ['height', '30px'],
			['padding', '0px 10px'], ['font-size', '11.5px'], ['font-weight', '700'], ['font-family', /Rubik/],
			['border-top-width', '1px'], ['border-top-color', t.actEdge], ['background-color', t.signal],
			['color', t.onSignal], ['box-shadow', t.shAct], ['border-radius', '0px'], ['flex-shrink', '0']
		]);
		await capture(page, `v32-19b-privacy-${name}`);
		await ack.hover();
		await css(ack, [['background-color', 'rgb(255, 110, 56)']]);
		await page.mouse.move(0, 0);
	});
}

test('V32-19b PRESERVE VrmUploader click, Enter, drag-drop, .vrm filter, reset and uploadError', async ({ page }) => {
	test.setTimeout(90_000);
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	const uploader = await openUploader(page);
	const dialog = page.getByRole('dialog', { name: 'Upload Custom Model' });
	const input = uploader.locator('input[type=file]');
	await expect(input).toHaveAttribute('accept', '.vrm');
	const chooserPromise = page.waitForEvent('filechooser');
	await uploader.click();
	const chooser = await chooserPromise;
	expect(await chooser.element().getAttribute('accept')).toBe('.vrm');
	await chooser.setFiles({ name: 'not-vrm.txt', mimeType: 'text/plain', buffer: Buffer.from('nope') });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('alert')).toHaveCount(0);
	await expect(input).toHaveValue('');
	await page.evaluate(async () => {
		const path = '/src/lib/stores/vrm-gallery.svelte.ts';
		const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
		const real = vrmGalleryStore.addModel.bind(vrmGalleryStore);
		const state = window as unknown as { calls: string[] };
		state.calls = [];
		vrmGalleryStore.addModel = async (file: File) => {
			state.calls.push(file.name);
			if (state.calls.length === 1) throw new Error('Native error text');
			await real(file);
		};
	});
	await input.setInputFiles({ name: 'broken.vrm', mimeType: 'model/vrm', buffer: Buffer.from('bad') });
	await expect(dialog.getByRole('alert')).toHaveText('Native error text');
	await expect(input).toHaveValue('');
	await expect(dialog).toBeVisible();
	const enterChooser = page.waitForEvent('filechooser');
	await uploader.focus();
	await page.keyboard.press('Enter');
	const chooser2 = await enterChooser;
	await chooser2.setFiles({ name: 'entered.vrm', mimeType: 'model/vrm', buffer: Buffer.from('vrm-bytes') });
	await expect(dialog).toHaveCount(0);
	const calls = () => page.evaluate(() => (window as unknown as { calls: string[] }).calls);
	expect(await calls()).toEqual(['broken.vrm', 'entered.vrm']);
	await expect.poll(async () => page.evaluate(async () => {
		const path = '/src/lib/stores/vrm-gallery.svelte.ts';
		const { vrmGalleryStore } = await import(/* @vite-ignore */ path);
		return vrmGalleryStore.models.some((model: { name: string }) => model.name === 'entered');
	})).toBe(true);
	await page.getByRole('button', { name: 'Add Custom', exact: true }).click();
	const uploader2 = dialog.locator('.uploader');
	await uploader2.evaluate((el) => {
		const data = new DataTransfer();
		data.items.add(new File(['text'], 'notes.txt', { type: 'text/plain' }));
		el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
	});
	await expect(dialog).toBeVisible();
	expect(await calls()).toEqual(['broken.vrm', 'entered.vrm']);
	await uploader2.evaluate((el) => {
		const data = new DataTransfer();
		data.items.add(new File(['vrm-bytes'], 'dropped.VRM', { type: 'model/vrm' }));
		el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
	});
	await expect(dialog).toHaveCount(0);
	expect(await calls()).toEqual(['broken.vrm', 'entered.vrm', 'dropped.VRM']);
});

test('V32-19b PRESERVE privacy notice dismiss, persistence and conditional provider copy', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'bubble' });
	await setProvider(page, 'openai', 'gpt-4o-mini');
	let notice = await showNotice(page);
	await expect(notice.locator('span')).toHaveText("Photos you show her are sent to OpenAI so she can see them. They're also saved on this device; delete them anytime from the board.");
	await expect(notice).not.toContainText('stay on your machine');
	await notice.getByRole('button', { name: 'Got it' }).press('Enter');
	await expect(notice).toHaveCount(0);
	expect(await page.evaluate(() => localStorage.getItem('modora-image-privacy-ack'))).toBe('1');
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.requestPrivacyNotice();
	});
	await expect(page.getByRole('dialog', { name: 'Photo privacy' })).toHaveCount(0);
	await page.evaluate(() => localStorage.removeItem('modora-image-privacy-ack'));
	await setProvider(page, 'ollama', 'llama3');
	notice = await showNotice(page);
	await expect(notice.locator('span')).toHaveText('Photos you show her stay on your machine. They never leave this device.');
	await expect(notice).not.toContainText('sent to');
	await expect(page.locator('.bottom-chat-bar')).toBeVisible();
	await expect(page.locator('.bottom-chat-bar .input-wrapper')).toBeVisible();
});
