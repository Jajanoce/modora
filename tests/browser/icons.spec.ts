import { expect, test } from '@playwright/test';

const manifestIcons = ['any', 'maskable'].flatMap((purpose) =>
	[192, 512].map((size) => ({
		src: `/icon-${purpose === 'maskable' ? 'maskable-' : ''}${size}.png`,
		sizes: `${size}x${size}`,
		type: 'image/png',
		purpose
	}))
);

const links = [
	{ rel: 'icon', href: '/favicon.ico', type: 'image/x-icon', sizes: '16x16 32x32 48x48', mode: undefined },
	{ rel: 'apple-touch-icon', href: '/apple-touch-icon.png', type: 'image/png', sizes: '180x180', mode: undefined },
	...['light', 'dark'].flatMap((mode) => [
		{ rel: 'icon', href: `/favicon-${mode}.png`, type: 'image/png', sizes: '32x32', mode },
		{ rel: 'icon', href: `/favicon-${mode}.svg`, type: 'image/svg+xml', sizes: 'any', mode }
	])
];

test('serves Modora icon links, manifest and image sizes', async ({ page, request }) => {
	const document = await page.goto('/app/settings/display', { waitUntil: 'domcontentloaded' });
	expect(document?.status()).toBe(200);

	await expect(page.locator('head link[rel="icon"], head link[rel="apple-touch-icon"]')).toHaveCount(links.length);
	for (const { rel, href, type, sizes, mode } of links) {
		// SvelteKit rewrites icon hrefs to absolute URLs during startup.
		const link = page.locator(`head link[rel="${rel}"][href$="${href}"]`);
		expect(await link.evaluate((node: HTMLLinkElement) => node.href)).toBe(new URL(href, page.url()).href);
		await expect.soft(link).toHaveAttribute('sizes', sizes, { timeout: 2000 });
		if (mode) {
			await expect(link).toHaveAttribute('type', type);
			await expect(link).toHaveAttribute('media', `(prefers-color-scheme: ${mode})`);
			} else {
			expect(await link.getAttribute('media')).toBeNull();
		}
	}

	const manifestLink = page.locator('head link[rel="manifest"]');
	await expect(manifestLink).toHaveAttribute('href', '/manifest.webmanifest', { timeout: 2000 });
	const manifest = await request.get('/manifest.webmanifest');
	expect(manifest.status()).toBe(200);
	expect(manifest.headers()['content-type']).toMatch(/^application\/manifest\+json(?:;|$)/);
	expect(await manifest.json()).toEqual({ name: 'Modora', short_name: 'Modora', icons: manifestIcons });

	const images = [...links, ...manifestIcons.map(({ src, type, sizes }) => ({ href: src, type, sizes }))];
	for (const { href, type, sizes } of images) {
		const response = await request.get(href);
		expect(response.status(), href).toBe(200);
		const mime = response.headers()['content-type']?.split(';')[0];
		if (type === 'image/x-icon') {
			// The dev server leaves the ICO MIME empty; verify the actual format below.
			if (mime) expect(['image/x-icon', 'image/vnd.microsoft.icon'], href).toContain(mime);
			const ico = await response.body();
			expect(ico.readUInt32LE(0), href).toBe(0x00010000);
			const frames = Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
				const offset = 6 + 16 * index;
				return `${ico[offset]}x${ico[offset + 1]}`;
			});
			expect(frames.join(' '), href).toBe(sizes);
		} else {
			expect(mime, href).toBe(type);
			const dimensions = await page.evaluate(async (url) => {
				const image = new Image();
				image.src = url;
				await image.decode();
				return [image.naturalWidth, image.naturalHeight];
			}, href);
			if (sizes === 'any') {
				expect(dimensions[0], href).toBeGreaterThan(0);
				expect(dimensions[0], href).toBe(dimensions[1]);
			} else {
				expect(dimensions.join('x'), href).toBe(sizes);
			}
		}
	}
});

for (const scheme of ['light', 'dark'] as const) {
	test(`matches only the ${scheme} favicon media queries`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: scheme });
		await page.goto('/app/settings/display', { waitUntil: 'domcontentloaded' });
		for (const { href, mode } of links.filter(({ mode }) => mode)) {
			const link = page.locator(`head link[rel="icon"][href$="${href}"]`);
			expect(await link.evaluate((node: HTMLLinkElement) => matchMedia(node.media).matches)).toBe(mode === scheme);
		}
	});
}

for (const scheme of ['light', 'dark'] as const) {
	test(`capture Modora icon contact sheet in ${scheme} (opt-in)`, async ({ page, request }) => {
		test.skip(process.env.MODORA_ICON_CAPTURES !== '1', 'Set MODORA_ICON_CAPTURES=1');
		// Preview the kit’s embedded 48 px PNG without resampling another frame.
		const ico = await (await request.get('/favicon.ico')).body();
		const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => 6 + 16 * i);
		const entry = entries.find(offset => ico[offset] === 48 && ico[offset + 1] === 48);
		expect(entry).toBeDefined();
		const start = ico.readUInt32LE(entry! + 12);
		const png = ico.subarray(start, start + ico.readUInt32LE(entry! + 8));
		const fallbackPreview = `data:image/png;base64,${png.toString('base64')}`;
		const dark = scheme === 'dark';
		const figures = [...links.filter(({ mode }) => !mode || mode === scheme),
			...manifestIcons.map(({ src, sizes }) => ({ href: src, sizes }))];
		await page.route('**/__icon-contact-sheet', (route) => route.fulfill({
			contentType: 'text/html',
			body: `<!doctype html><meta charset="utf-8"><title>Modora web icons</title>
				<body style="background:${dark ? '#131312' : '#F4F2ED'};color:${dark ? '#ECEAE4' : '#161615'};font:16px system-ui;padding:24px">
				<h1>Modora · ${dark ? 'Noche' : 'Día'}</h1>
				<main style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">
				${figures.map(({ href, sizes }) => `<figure style="margin:0;text-align:center">
					<div style="height:144px;display:grid;place-items:center"><img src="${href === '/favicon.ico' ? fallbackPreview : href}" alt="" width="${href.endsWith('.ico') ? 48 : sizes === 'any' || sizes === '32x32' ? 32 : 128}"></div>
					<figcaption>${href.slice(1)}<br>${sizes}</figcaption></figure>`).join('')}
				</main></body>`
		}));
		await page.goto('/__icon-contact-sheet');
		await page.locator('img').evaluateAll((icons: HTMLImageElement[]) => Promise.all(icons.map(async (icon) => {
			await icon.decode().catch(() => { throw new Error(`Could not decode ${icon.closest('figure')?.textContent?.trim()}`); });
		})));
		await page.screenshot({ path: `test-results/icons-${dark ? 'night' : 'day'}.png`, animations: 'disabled' });
	});
}
