import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = process.env.MODORA_V32_7_CAPTURES;
const panelOf = (page: Page) => page.getByRole('region', { name: 'Photo mode', exact: true });
const stripOf = (page: Page) => page.locator('.photo-strip');

async function openPhoto(page: Page) {
	await page.getByRole('button', { name: 'Open photo mode', exact: true }).click();
	const panel = panelOf(page);
	await expect(panel).toBeVisible();
	return panel;
}

interface StoredKeepsake {
	id: string;
	kind: string | null;
	note: string | null;
	createdAt: number;
	mimeType: string;
	size: number;
	digest: string | null;
}

async function readKeepsakes(page: Page): Promise<StoredKeepsake[]> {
	return page.evaluate(async () => {
		const path = '/src/lib/services/storage/keepsakes.ts';
		const mod = await import(/* @vite-ignore */ path);
		const records = await mod.listKeepsakes();
		const digest = async (blob: Blob | null) => {
			if (!blob) return null;
			const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
			return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
		};
		return Promise.all(
			records.map(async (record: { id: string; kind?: string; note?: string; createdAt: number; mimeType: string }) => {
				const blob = await mod.getKeepsakeBlob(record.id);
				return {
					id: record.id,
					kind: record.kind ?? null,
					note: record.note ?? null,
					createdAt: record.createdAt,
					mimeType: record.mimeType,
					size: blob?.size ?? 0,
					digest: await digest(blob)
				};
			})
		);
	});
}

interface RenderedShot {
	hasImg: boolean;
	src?: string;
	title?: string | null;
	natural?: number[];
	digest?: string;
}

async function readStrip(page: Page): Promise<RenderedShot[]> {
	return page.evaluate(async () => {
		const shots = Array.from(document.querySelectorAll<HTMLElement>('.photo-strip .ps-shot'));
		const result: Array<{
			hasImg: boolean;
			src?: string;
			title?: string | null;
			natural?: number[];
			digest?: string;
		}> = [];
		for (const shot of shots) {
			const img = shot.querySelector('img');
			if (!img) {
				result.push({ hasImg: false });
				continue;
			}
			await img.decode();
			const response = await fetch(img.src);
			const blob = await response.blob();
			const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
			result.push({
				hasImg: true,
				src: img.src,
				title: shot.getAttribute('title'),
				natural: [img.naturalWidth, img.naturalHeight],
				digest: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
			});
		}
		return result;
	});
}

async function capturePhoto(page: Page, panel: ReturnType<typeof panelOf>, background: string) {
	await panel.getByRole('tab', { name: 'Scene', exact: true }).click();
	await panel.getByRole('button', { name: background, exact: true }).click();
	const snap = panel.getByRole('button', { name: 'Snap', exact: true });
	await expect(snap).toBeEnabled();
	const download = page.waitForEvent('download');
	await snap.click();
	await download;
	await expect(panel.getByRole('status')).toHaveText('Photo saved', { timeout: 20_000 });
}

const settle = (page: Page) =>
	page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function trackSaveEvents(page: Page) {
	await page.evaluate(() => {
		const target = window as unknown as { __v327SaveEvents?: number };
		target.__v327SaveEvents = 0;
		window.addEventListener('modora:photo-saved', () => {
			target.__v327SaveEvents = (target.__v327SaveEvents ?? 0) + 1;
		});
	});
}

const saveEvents = (page: Page) =>
	page.evaluate(() => (window as unknown as { __v327SaveEvents?: number }).__v327SaveEvents ?? 0);

test('V32-7 keeps the photo strip hidden without saved photos and renders newest three real captures in Day/Night', async ({ page }) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });

	// Mode-only and strictly linked to real storage: no photos means no strip.
	await expect(stripOf(page)).toHaveCount(0);
	const panel = await openPhoto(page);
	await expect(stripOf(page)).toHaveCount(0);
	expect.soft(await readKeepsakes(page)).toEqual([]);

	// Capture four genuine photos through the real UI/capture/persistence pipeline.
	await trackSaveEvents(page);
	for (const background of ['White', 'Black', 'Blossom', 'Lagoon']) {
		await capturePhoto(page, panel, background);
	}
	await expect.poll(async () => (await readKeepsakes(page)).length, { timeout: 20_000 }).toBe(4);
	expect(await saveEvents(page)).toBe(4);
	const stored = await readKeepsakes(page);
	expect.soft(stored).toHaveLength(4);
	expect.soft(stored.every((r) => r.kind === 'photo' && r.note === 'Photo mode')).toBe(true);
	expect.soft(stored.every((r) => r.size > 0 && r.mimeType === 'image/png' && !!r.digest)).toBe(true);
	expect.soft(stored.map((r) => r.createdAt)).toEqual([...stored.map((r) => r.createdAt)].sort((a, b) => b - a));

	await expect(stripOf(page).locator('.ps-shot')).toHaveCount(3, { timeout: 20_000 });
	await expect.poll(async () => (await readStrip(page)).map((s) => s.digest), { timeout: 5_000 }).toEqual(
		stored.slice(0, 3).map((r) => r.digest)
	);
	const shown = await readStrip(page);
	expect.soft(shown).toHaveLength(3);
	expect.soft(shown.every((s) => s.hasImg && s.src?.startsWith('blob:'))).toBe(true);
	expect.soft(shown.every((s) => (s.natural?.[0] ?? 0) > 0 && (s.natural?.[1] ?? 0) > 0)).toBe(true);
	expect.soft(shown.map((s) => s.title)).toEqual(['Photo mode', 'Photo mode', 'Photo mode']);
	expect.soft(shown.map((s) => s.digest)).toEqual(stored.slice(0, 3).map((r) => r.digest));
	expect.soft(shown.map((s) => s.digest)).not.toContain(stored[3].digest);

	// Passive: no controls and clicks pass through the strip.
	const passive = await page.evaluate(() => {
		const node = document.querySelector<HTMLElement>('.photo-strip')!;
		const shot = node.querySelector<HTMLElement>('.ps-shot')!;
		const box = shot.getBoundingClientRect();
		const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		return {
			interactive: node.querySelectorAll('button, a, input, select, textarea, [tabindex], [role="button"]').length,
			stripPointerEvents: getComputedStyle(node).pointerEvents,
			shotPointerEvents: getComputedStyle(shot).pointerEvents,
			hitInsideStrip: !!hit?.closest('.photo-strip')
		};
	});
	expect.soft(passive).toEqual({
		interactive: 0,
		stripPointerEvents: 'none',
		shotPointerEvents: 'none',
		hitInsideStrip: false
	});

	const themes = {
		day: { scheme: 'light', ink: 'rgb(22, 22, 21)', l2: 'rgb(255, 255, 255)' },
		night: { scheme: 'dark', ink: 'rgb(236, 234, 228)', l2: 'rgb(42, 42, 39)' }
	} as const;
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await settle(page);
		const styles = await page.evaluate(() => {
			const read = (sel: string, props: string[]) => {
				const cs = getComputedStyle(document.querySelector(sel)!);
				return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
			};
			const strip = document.querySelector<HTMLElement>('.photo-strip')!;
			const shot = document.querySelector<HTMLElement>('.ps-shot')!;
			const img = document.querySelector<HTMLImageElement>('.ps-shot img')!;
			const sr = strip.getBoundingClientRect();
			const br = shot.getBoundingClientRect();
			const ir = img.getBoundingClientRect();
			return {
				strip: read('.photo-strip', ['position', 'right', 'top', 'z-index', 'display', 'flex-direction', 'gap', 'align-items', 'pointer-events']),
				shot: read('.ps-shot', ['width', 'height', 'border-top-width', 'border-top-style', 'border-top-color', 'background-color', 'overflow', 'align-items', 'justify-content']),
				shotShadow: getComputedStyle(shot).boxShadow,
				img: read('.ps-shot img', ['width', 'height', 'object-fit', 'display']),
				stripRect: [Math.round(sr.left), Math.round(sr.top), Math.round(sr.right), Math.round(sr.bottom)],
				shotRects: Array.from(document.querySelectorAll<HTMLElement>('.ps-shot')).map((el) => {
					const r = el.getBoundingClientRect();
					return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
				}),
				imgRect: [Math.round(ir.width), Math.round(ir.height)],
				shotRect: [Math.round(br.width), Math.round(br.height)],
				count: document.querySelectorAll('.ps-shot').length
			};
		});
		expect.soft(styles.strip).toEqual({
			position: 'absolute',
			right: '14px',
			top: '56px',
			'z-index': '18',
			display: 'flex',
			'flex-direction': 'column',
			gap: '8px',
			'align-items': 'flex-end',
			'pointer-events': 'none'
		});
		expect.soft(styles.shot).toEqual({
			width: '74px',
			height: '52px',
			'border-top-width': '1px',
			'border-top-style': 'solid',
			'border-top-color': spec.ink,
			'background-color': spec.l2,
			overflow: 'hidden',
			'align-items': 'flex-end',
			'justify-content': 'center'
		});
		expect.soft(styles.shotShadow).toContain('3px 3px 0px 0px');
		expect.soft(styles.shotShadow).not.toContain('4px 4px 0px 0px');
		expect.soft(styles.img).toEqual({ width: '72px', height: '50px', 'object-fit': 'cover', display: 'block' });
		expect.soft(styles.stripRect[0]).toBeGreaterThan(0);
		expect.soft(styles.stripRect[1]).toBe(56);
		expect.soft(styles.stripRect[2]).toBe(1266);
		expect.soft(styles.shotRects).toHaveLength(3);
		for (let i = 1; i < styles.shotRects.length; i++) {
			expect.soft(styles.shotRects[i][1] - (styles.shotRects[i - 1][1] + styles.shotRects[i - 1][3])).toBe(8);
			expect.soft(styles.shotRects[i][2]).toBe(74);
			expect.soft(styles.shotRects[i][3]).toBe(52);
		}
		expect.soft(styles.shotRects.every((r) => r[0] + r[2] === styles.stripRect[2])).toBe(true);
		expect.soft(styles.imgRect).toEqual([72, 50]);
		expect.soft(styles.shotRect).toEqual([74, 52]);
		expect.soft(styles.count).toBe(3);
		const rendered = await readStrip(page);
		expect.soft(rendered.map((s) => s.digest)).toEqual(stored.slice(0, 3).map((r) => r.digest));
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-7-photo-strip-${name}.png`, animations: 'disabled' });
	}
});

test('V32-7 preserves mode-only passive strip and genuine photos across exit and reload', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30', keepScreenAwake: true });
	const input = page.getByRole('textbox', { name: 'Message', exact: true });

	await expect(stripOf(page)).toHaveCount(0);
	const panel = await openPhoto(page);
	await expect(stripOf(page)).toHaveCount(0);
	expect.soft(await readKeepsakes(page)).toEqual([]);

	await trackSaveEvents(page);
	await capturePhoto(page, panel, 'White');
	expect(await saveEvents(page)).toBe(1);
	await expect(stripOf(page).locator('.ps-shot')).toHaveCount(1, { timeout: 20_000 });
	const stored = await readKeepsakes(page);
	expect.soft(stored).toHaveLength(1);
	const first = await readStrip(page);
	expect.soft(first).toHaveLength(1);
	expect.soft(first[0].digest).toBe(stored[0].digest);
	expect.soft(first[0].src?.startsWith('blob:')).toBe(true);

	// Collapsing the dock keeps the strip visible, as in V3.2.
	await panel.getByRole('button', { name: 'Collapse panel', exact: true }).click();
	await expect(page.locator('.photo-pill')).toBeVisible();
	await expect(stripOf(page).locator('.ps-shot')).toHaveCount(1);
	await page.getByRole('button', { name: 'Open photo controls', exact: true }).click();
	await expect(panel).toBeVisible();

	// Leaving photo mode hides the strip without deleting the saved photo.
	await panel.getByRole('button', { name: 'Exit photo mode', exact: true }).click();
	await expect(panelOf(page)).toHaveCount(0);
	await expect(stripOf(page)).toHaveCount(0);
	await expect(input).toBeVisible();
	expect.soft(await readKeepsakes(page)).toHaveLength(1);

	// Re-entering reads the persisted photo back into the strip.
	let reopened = await openPhoto(page);
	await expect(stripOf(page).locator('.ps-shot')).toHaveCount(1, { timeout: 20_000 });
	const reopenedShown = await readStrip(page);
	expect.soft(reopenedShown.map((s) => s.digest)).toEqual([stored[0].digest]);
	await reopened.getByRole('button', { name: 'Exit photo mode', exact: true }).click();
	await expect(panelOf(page)).toHaveCount(0);

	// A real reload keeps the same persisted photo; the strip stays mode-only.
	await page.reload();
	await waitForHydration(page);
	await expect(input).toBeVisible();
	await expect(stripOf(page)).toHaveCount(0);
	const afterReload = await readKeepsakes(page);
	expect.soft(afterReload.map((r) => r.id)).toEqual(stored.map((r) => r.id));
	reopened = await openPhoto(page);
	await expect(stripOf(page).locator('.ps-shot')).toHaveCount(1, { timeout: 20_000 });
	const reloadedShown = await readStrip(page);
	expect.soft(reloadedShown.map((s) => s.digest)).toEqual([stored[0].digest]);
	expect.soft(reloadedShown[0].title).toBe('Photo mode');
});
