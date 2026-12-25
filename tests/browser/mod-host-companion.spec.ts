import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, waitForHydration } from './helpers';

type AvatarStub = {
	set: (revision: number, roles: Record<string, unknown> | null, delayed?: boolean) => void;
	release: () => void;
};

async function installCompanionStub(page: Page) {
	await page.addInitScript(() => {
		const callbacks = new Map<number, (event: unknown) => void>();
		let next = 0, listener: number | undefined, releaseRead: (() => void) | null = null;
		let delayed = false;
		const stub = {
			revision: 1,
			roles: null as Record<string, unknown> | null,
			set(revision: number, roles: Record<string, unknown> | null, hold = false) {
				delayed = hold; stub.revision = revision; stub.roles = roles;
				if (listener !== undefined) callbacks.get(listener)?.({ event: 'mod-host-companion-revision', id: 1, payload: { revision } });
			},
			release() { releaseRead?.(); releaseRead = null; }
		};
		Object.assign(window, { companionStub: stub, isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
		(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label: 'main' } },
			transformCallback(callback: (event: unknown) => void) { callbacks.set(++next, callback); return next; },
			async invoke(command: string, args?: Record<string, unknown>) {
				if (command === 'plugin:event|listen') {
					if (args?.event === 'mod-host-companion-revision') listener = Number(args.handler);
					return 1;
				}
				if (command === 'plugin:event|unlisten') return 1;
				if (command === 'mod_host_companion_view') {
					if (delayed) { delayed = false; await new Promise<void>((resolve) => { releaseRead = resolve; }); }
					return { revision: stub.revision, roles: stub.roles, warnings: [] };
				}
				if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'show-normal' } };
				return null;
			}
		};
	});
}

test('every companion message key exists in every locale', () => {
	const keys = [
		'mod_host_companion_label', 'mod_host_companion_desc', 'mod_host_companion_apply', 'mod_host_companion_clear', 'mod_host_companion_status_applied', 'mod_host_companion_status_not_applied',
		'mod_host_companion_status_pending_apply', 'mod_host_companion_status_pending_clear', 'mod_host_companion_owner', 'mod_host_companion_takeover_prompt', 'mod_host_companion_takeover_confirm',
		'mod_host_companion_warning_snapshot', 'mod_host_companion_warning_voice', 'mod_host_companion_warning_animation', 'mod_host_companion_warning_pose', 'mod_host_companion_warning_avatar', 'mod_host_companion_warning_asset',
	];
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), 'utf8'));
		for (const key of keys) expect(typeof messages[key] === 'string' && messages[key].trim().length > 0, `${locale}:${key}`).toBe(true);
	}
});

test('photo poses and avatar idle/thinking follow the projection overlay and restore base', async ({ page }) => {
	await page.addInitScript(() => {
		const callbacks = new Map<number, (event: unknown) => void>();
		let next = 0, listener: number | undefined;
		const stub = {
			revision: 1,
			roles: { poses: ['wave', 'ghost'], 'animations.idle': ['idle_1', 'ghost'], 'animations.thinking': 'vrma_03' } as Record<string, unknown> | null,
			set(revision: number, roles: Record<string, unknown> | null) {
				stub.revision = revision; stub.roles = roles;
				if (listener !== undefined) callbacks.get(listener)?.({ event: 'mod-host-companion-revision', id: 1, payload: { revision } });
			}
		};
		Object.assign(window, { companionStub: stub, isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
		(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label: 'main' } },
			transformCallback(callback: (event: unknown) => void) { callbacks.set(++next, callback); return next; },
			async invoke(command: string, args?: Record<string, unknown>) {
				if (command === 'plugin:event|listen') {
					if (args?.event === 'mod-host-companion-revision') listener = Number(args.handler);
					return 1;
				}
				if (command === 'plugin:event|unlisten') return 1;
				if (command === 'mod_host_companion_view') return { revision: stub.revision, roles: stub.roles, warnings: [] };
				if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'show-normal' } };
				return null;
			}
		};
	});
	await openApp(page);
	const state = () => page.evaluate(async () => {
		const paths = ['/src/lib/stores/mod-host.svelte.ts', '/src/lib/stores/vrm.svelte.ts', '/src/lib/stores/animation-library.svelte.ts'];
		const [{ modHostStore }, { vrmStore }, { animationLibraryStore }] = await Promise.all(paths.map((path) => import(/* @vite-ignore */ path)));
		animationLibraryStore.setThinkingId('vrma_02');
		const base = vrmStore.thinkingUrl;
		vrmStore.setThinking(true, { status: 'resolved', url: '/animations/VRMA_03.vrma' }); const resolved = vrmStore.thinkingUrl;
		vrmStore.setThinking(true, { status: 'resolved', url: null }); const blank = vrmStore.thinkingUrl;
		vrmStore.setThinking(true, null); const absent = vrmStore.thinkingUrl;
		vrmStore.setThinking(false);
		return {
			revision: modHostStore.companionView?.revision ?? null, ready: animationLibraryStore.isReady,
			idle: vrmStore.idleAnimationUrls, baseIdle: animationLibraryStore.idlePoolUrls,
			thinking: [base, resolved, blank, absent]
		};
	});
	await expect.poll(async () => (await state()).revision).toBe(1);
	await expect.poll(async () => (await state()).ready).toBe(true);
	await expect.poll(async () => (await state()).idle).toEqual(['/animations/idle.vrma']);
	expect((await state()).thinking).toEqual(['/animations/VRMA_02.vrma', '/animations/VRMA_03.vrma', null, '/animations/VRMA_02.vrma']);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/photomode.svelte.ts';
		(await import(/* @vite-ignore */ path)).photomodeStore.enter();
	});
	const panel = page.getByRole('region', { name: 'Photo mode', exact: true });
	await expect(panel).toBeVisible();
	await panel.getByRole('tab', { name: 'Pose', exact: true }).click();
	const pose = (name: string) => panel.getByRole('button', { name, exact: true });
	const setView = (revision: number, roles: Record<string, unknown> | null) =>
		page.evaluate(([r, value]) => (window as unknown as { companionStub: { set(r: number, v: Record<string, unknown> | null): void } }).companionStub.set(r, value), [revision, roles] as const);
	await expect(pose('Wave')).toBeVisible();
	await expect(pose('Natural')).toBeVisible();
	for (const base of ['Present', 'Peace', 'Point', 'Rest', 'Sway']) await expect(pose(base)).toHaveCount(0);
	await expect(page.getByText('Some profile poses are unavailable and were skipped.', { exact: true })).toBeVisible();
	await setView(2, { poses: [] });
	await expect.poll(async () => (await state()).revision).toBe(2);
	await expect(pose('Natural')).toBeVisible();
	await expect(pose('Wave')).toHaveCount(0);
	await expect(pose('Capture')).toBeEnabled();
	await pose('Natural').click();
	await expect(pose('Natural')).toHaveAttribute('aria-pressed', 'true');
	await setView(3, null);
	await expect.poll(async () => (await state()).revision).toBe(3);
	for (const base of ['Present', 'Wave', 'Peace', 'Point', 'Rest', 'Sway']) await expect(pose(base)).toBeVisible();
	await expect.poll(async () => (await state()).idle).toEqual((await state()).baseIdle);
});

test('effective avatar follows the companion projection in main and overlay without mutating the gallery', async ({ page, context }) => {
	await installCompanionStub(page);
	await openApp(page);
	const overlay = await context.newPage();
	await installCompanionStub(overlay);
	await overlay.goto('/overlay');
	await waitForHydration(overlay);
	const state = (target: Page) => target.evaluate(async () => {
		const [{ modHostStore }, { vrmStore }, { vrmGalleryStore }, { chatHintStore }] = await Promise.all(
			['/src/lib/stores/mod-host.svelte.ts', '/src/lib/stores/vrm.svelte.ts', '/src/lib/stores/vrm-gallery.svelte.ts', '/src/lib/stores/chat-hint.svelte.ts']
				.map((path) => import(/* @vite-ignore */ path))
		);
		const storage = await new Promise<{ keys: string[]; values: string[] }>((resolve, reject) => {
			const request = indexedDB.open('modora-vrm');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const db = request.result;
				const tx = db.transaction('models', 'readonly');
				const store = tx.objectStore('models');
				const keys = store.getAllKeys(), values = store.getAll();
				tx.oncomplete = () => { db.close(); resolve({ keys: keys.result.map(String).sort(), values: values.result.map(String) }); };
				tx.onerror = () => reject(tx.error);
			};
		});
		const resolution = vrmStore.avatarResolution;
		return {
			revision: modHostStore.companionView?.revision ?? null,
			id: resolution?.id ?? null, url: resolution?.url ?? null,
			warning: resolution?.warnings?.[0]?.reason ?? null,
			effective: vrmStore.effectiveModelUrl,
			scene: document.querySelector('.vrm-scene')?.getAttribute('data-model-url') ?? null,
			activeModelId: vrmGalleryStore.activeModelId, galleryUrl: vrmGalleryStore.modelUrl,
			previews: vrmGalleryStore.models.map((model: { id: string; previewUrl?: string }) => [model.id, model.previewUrl]),
			storage, local: Object.entries(localStorage).sort(), hint: chatHintStore.hint,
			setActiveCalls: (window as unknown as { avatarSetActiveCalls?: number }).avatarSetActiveCalls ?? 0
		};
	});
	for (const target of [page, overlay]) await target.evaluate(async () => {
		for (const path of ['/src/lib/stores/vrm-gallery.svelte.ts', '/src/lib/stores/chat-hint.svelte.ts']) {
			const mod = await import(/* @vite-ignore */ path);
			if (mod.chatHintStore) mod.chatHintStore.clearHint();
			if (mod.vrmGalleryStore) {
				const original = mod.vrmGalleryStore.setActiveModel;
				let calls = 0;
				mod.vrmGalleryStore.setActiveModel = async (id: string) => { calls++; return original(id); };
				Object.defineProperty(window, 'avatarSetActiveCalls', { get: () => calls });
			}
		}
	});
	const setView = (target: Page, revision: number, roles: Record<string, unknown> | null, hold = false) => target.evaluate(([r, value, delayed]) => {
		(window as unknown as { companionStub: AvatarStub }).companionStub.set(r, value, delayed);
	}, [revision, roles, hold] as const);
	const release = (target: Page) => target.evaluate(() => (window as unknown as { companionStub: AvatarStub }).companionStub.release());
	const base = '/models/AvatarSample_B.vrm', projected = '/models/Vita.vrm';
	const hint = 'The profile avatar is missing. The base model stays visible.';
	await expect.poll(async () => (await state(page)).revision).toBe(1);
	await expect.poll(async () => (await state(overlay)).revision).toBe(1);
	const before = await state(page), beforeOverlay = await state(overlay);
	assertInvariants(before, beforeOverlay, base);

	for (const target of [page, overlay]) await setView(target, 2, { avatar: 'default-vita' });
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).effective).toBe(projected);
		const current = await state(target);
		expect(current).toMatchObject({ revision: 2, id: 'default-vita', url: projected, effective: projected, scene: projected, warning: null, hint: null, setActiveCalls: 0 });
		assertGalleryUnchanged(current, target === page ? before : beforeOverlay);
	}

	const clearHint = (target: Page) => target.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.clearHint();
	});
	for (const target of [page, overlay]) await clearHint(target);
	for (const target of [page, overlay]) await setView(target, 3, { avatar: '   ' });
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).revision).toBe(3);
		const current = await state(target);
		expect(current).toMatchObject({ id: null, url: null, effective: base, scene: base, hint: null });
	}

	for (const target of [page, overlay]) await clearHint(target);
	for (const target of [page, overlay]) await setView(target, 4, { avatar: 'ghost-model' });
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).revision).toBe(4);
		await expect.poll(async () => (await state(target)).hint).toBe(hint);
		const current = await state(target);
		expect(current).toMatchObject({ id: null, url: null, warning: 'unknown', effective: base, scene: base, hint });
	}

	for (const target of [page, overlay]) await clearHint(target);
	for (const target of [page, overlay]) await setView(target, 5, { avatar: '/models/Vita.vrm' });
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).revision).toBe(5);
		await expect.poll(async () => (await state(target)).hint).toBe(hint);
		const current = await state(target);
		expect(current).toMatchObject({ id: null, url: null, warning: 'foreign', effective: base, scene: base, hint });
	}

	// A revision event withdraws to base while the new read is pending; no half-apply.
	for (const target of [page, overlay]) await setView(target, 6, { avatar: 'default-vita' }, true);
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).revision).toBe(null);
		expect((await state(target))).toMatchObject({ effective: base, scene: base });
	}
	for (const target of [page, overlay]) await release(target);
	for (const target of [page, overlay]) {
		await expect.poll(async () => (await state(target)).revision).toBe(6);
		expect(await state(target)).toMatchObject({ id: 'default-vita', url: projected, effective: projected, scene: projected });
	}
});

function assertInvariants(main: Record<string, unknown>, overlay: Record<string, unknown>, base: string) {
	for (const state of [main, overlay]) expect(state).toMatchObject({ effective: base, scene: base, activeModelId: 'default-sample-b', galleryUrl: base });
}
function assertGalleryUnchanged(after: Record<string, unknown>, before: Record<string, unknown>) {
	expect({ activeModelId: after.activeModelId, galleryUrl: after.galleryUrl, previews: after.previews, storage: after.storage, local: after.local })
		.toEqual({ activeModelId: before.activeModelId, galleryUrl: before.galleryUrl, previews: before.previews, storage: before.storage, local: before.local });
}
