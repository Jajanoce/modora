import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, waitForHydration } from './helpers';

type AvatarStub = {
	set: (revision: number, roles: Record<string, unknown> | null, delayed?: boolean, warnings?: string[]) => void;
	release: () => void;
};

async function installCompanionStub(page: Page, windowLabel = 'main') {
	await page.addInitScript((label) => {
		const callbacks = new Map<number, (event: unknown) => void>();
		let next = 0, listener: number | undefined, releaseRead: (() => void) | null = null;
		let delayed = false;
		const stub = {
			revision: 1,
			roles: null as Record<string, unknown> | null,
			warnings: [] as string[],
			set(revision: number, roles: Record<string, unknown> | null, hold = false, warnings: string[] = []) {
				delayed = hold; stub.revision = revision; stub.roles = roles; stub.warnings = warnings;
				if (listener !== undefined) callbacks.get(listener)?.({ event: 'mod-host-companion-revision', id: 1, payload: { revision } });
			},
			release() { releaseRead?.(); releaseRead = null; }
		};
		Object.assign(window, { companionStub: stub, isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
		(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label } },
			transformCallback(callback: (event: unknown) => void) { callbacks.set(++next, callback); return next; },
			async invoke(command: string, args?: Record<string, unknown>) {
				if (command === 'plugin:event|listen') {
					if (args?.event === 'mod-host-companion-revision') listener = Number(args.handler);
					return 1;
				}
				if (command === 'plugin:event|unlisten') return 1;
				if (command === 'mod_host_companion_view') {
					if (delayed) { delayed = false; await new Promise<void>((resolve) => { releaseRead = resolve; }); }
					return { revision: stub.revision, roles: stub.roles, warnings: stub.warnings };
				}
				if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'show-normal' } };
				return null;
			}
		};
	}, windowLabel);
}

type CompanionRaceReply = { value: Record<string, unknown> } | { error: string } | { delayed: Record<string, unknown> };
type CompanionRaceGlobal = { companionRace: { label: string; reads: number; replies: unknown[]; held: unknown[]; emit(revision: number): void; release(): void } };
async function installCompanionRaceStub(page: Page, replies: CompanionRaceReply[], windowLabel = 'main') {
	await page.addInitScript(({ initial, label }) => {
		const callbacks = new Map<number, (event: unknown) => void>();
		const held: (() => void)[] = [], replies: unknown[] = initial;
		let next = 0, listener: number | undefined;
		const race = {
			label, reads: 0, replies, held,
			emit(revision: number) { if (listener !== undefined) callbacks.get(listener)?.({ event: 'mod-host-companion-revision', id: 1, payload: { revision } }); },
			release() { held.shift()?.(); }
		};
		Object.assign(window, { isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }, companionRace: race });
		(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label } },
			transformCallback(callback: (event: unknown) => void) { callbacks.set(++next, callback); return next; },
			async invoke(command: string, args?: Record<string, unknown>) {
				if (command === 'plugin:event|listen') {
					if (args?.event === 'mod-host-companion-revision') listener = Number(args.handler);
					return 1;
				}
				if (command === 'plugin:event|unlisten') return 1;
				if (command === 'mod_host_companion_view') {
					race.reads++;
					const reply = replies.shift() as { value?: unknown; error?: string; delayed?: unknown } | undefined;
					if (!reply) return { revision: 0, roles: null, warnings: [] };
					if ('delayed' in reply) return new Promise((resolve) => held.push(() => resolve(reply.delayed)));
					if ('error' in reply) throw reply.error;
					return reply.value;
				}
				if (command === 'mod_host_projection') return { revision: 1, bubble: { owner: null, mode: 'show-normal' } };
				return null;
			}
		};
	}, { initial: replies, label: windowLabel });
}
const pushRaceReplies = (page: Page, replies: CompanionRaceReply[]) => page.evaluate((items) => {
	(window as unknown as CompanionRaceGlobal).companionRace.replies.push(...items);
}, replies);
const emitRaceRevision = (page: Page, revision: number) => page.evaluate((value) => {
	(window as unknown as CompanionRaceGlobal).companionRace.emit(value);
}, revision);
const releaseRaceReply = (page: Page) => page.evaluate(() => {
	(window as unknown as CompanionRaceGlobal).companionRace.release();
});
const raceHeld = (page: Page) => page.evaluate(() => (window as unknown as CompanionRaceGlobal).companionRace.held.length);
const raceReads = (page: Page) => page.evaluate(() => (window as unknown as CompanionRaceGlobal).companionRace.reads);
const companionState = (page: Page) => page.evaluate(async () => {
	const path = '/src/lib/stores/mod-host.svelte.ts';
	const { modHostStore } = await import(/* @vite-ignore */ path);
	const view = modHostStore.companionView;
	return view ? { revision: view.revision, roles: view.roles, warnings: view.warnings } : null;
});

test('every companion message key exists in every locale', () => {
	const keys = [
		'mod_host_companion_label', 'mod_host_companion_desc', 'mod_host_companion_apply', 'mod_host_companion_clear', 'mod_host_companion_status_applied', 'mod_host_companion_status_not_applied',
		'mod_host_companion_status_pending_apply', 'mod_host_companion_status_pending_clear', 'mod_host_companion_owner', 'mod_host_companion_takeover_prompt', 'mod_host_companion_takeover_confirm',
		'mod_host_companion_warning_snapshot', 'mod_host_companion_warning_snapshot_stale', 'mod_host_companion_warning_voice', 'mod_host_companion_warning_animation', 'mod_host_companion_warning_pose', 'mod_host_companion_warning_avatar', 'mod_host_companion_warning_asset',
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
	await installCompanionStub(overlay, 'overlay');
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

test('companion startup race and stale replies keep main and overlay coherent and fail closed', async ({ page, context }) => {
	const overlay = await context.newPage();
	const targets = [page, overlay], labels = ['main', 'overlay'];
	const initial: CompanionRaceReply[] = [
		{ delayed: { revision: 1, roles: { name: 'Stale' }, warnings: [] } },
		{ delayed: { revision: 2, roles: { name: 'Fresh' }, warnings: [] } }
	];
	for (const [index, target] of targets.entries()) await installCompanionRaceStub(target, initial, labels[index]);
	await openApp(page);
	await overlay.goto('/overlay');
	await waitForHydration(overlay);
	expect(await Promise.all(targets.map((target) => target.evaluate(() => (window as unknown as CompanionRaceGlobal).companionRace.label)))).toEqual(labels);
	for (const target of targets) await expect.poll(() => raceHeld(target)).toBe(1);
	for (const target of targets) await emitRaceRevision(target, 2);
	for (const target of targets) await expect.poll(async () => companionState(target)).toBe(null);
	for (const target of targets) await releaseRaceReply(target);
	for (const target of targets) {
		await expect.poll(() => raceReads(target)).toBe(2);
		await expect.poll(() => raceHeld(target)).toBe(1);
		expect(await companionState(target)).toBe(null);
	}
	for (const target of targets) await releaseRaceReply(target);
	for (const target of targets) await expect.poll(async () => companionState(target)).toEqual({ revision: 2, roles: { name: 'Fresh' }, warnings: [] });
	for (const target of targets) await pushRaceReplies(target, [{ delayed: { revision: 3, roles: { name: 'Next' }, warnings: [] } }]);
	for (const target of targets) await emitRaceRevision(target, 3);
	for (const target of targets) {
		await expect.poll(async () => companionState(target)).toBe(null);
		await expect.poll(() => raceHeld(target)).toBe(1);
	}
	for (const target of targets) await releaseRaceReply(target);
	for (const target of targets) await expect.poll(async () => companionState(target)).toEqual({ revision: 3, roles: { name: 'Next' }, warnings: [] });
	for (const target of targets) await pushRaceReplies(target, [{ error: 'E_STORAGE' }, { value: { revision: 4, roles: { name: 'Fresh' }, warnings: [] } }]);
	for (const target of targets) await target.evaluate(() => window.dispatchEvent(new Event('focus')));
	for (const target of targets) await expect.poll(async () => companionState(target)).toBe(null);
	for (const target of targets) await target.evaluate(() => window.dispatchEvent(new Event('focus')));
	for (const target of targets) await expect.poll(async () => companionState(target)).toEqual({ revision: 4, roles: { name: 'Fresh' }, warnings: [] });
});

test('accepted turn snapshots finish while deactivation and special invalidation return base to new turns', async ({ page }) => {
	await installCompanionStub(page);
	await openApp(page);
	const setView = (revision: number, roles: Record<string, unknown> | null, warnings: string[] = []) => page.evaluate(([r, value, w]) =>
		(window as unknown as { companionStub: { set(r: number, v: Record<string, unknown> | null, h?: boolean, w?: string[]): void } }).companionStub.set(r, value, false, w),
		[revision, roles, warnings] as const);
	await setView(2, { name: 'Aki', personality: 'Calm' });
	await expect.poll(async () => companionState(page)).toMatchObject({ revision: 2 });
	const storage = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
	const beforeStorage = await storage();
	await page.evaluate(async () => {
		const paths = ['/src/lib/stores/mod-host.svelte.ts', '/src/lib/services/chat/companion-turn-snapshot.ts'];
		const [{ modHostStore }, { captureCompanionTurnSnapshot }] = await Promise.all(paths.map((path) => import(/* @vite-ignore */ path)));
		const persona = { id: 'default', name: 'Modora', systemPrompt: 'Warm, playful.', customSystemPrompt: '', extensions: {} };
		const speech = { activeProvider: 'omnivoice', activeVoiceId: 'voice-1', activeLanguage: 'en', altLanguage: 'es', enableAltLanguage: true, enableToolCalling: true, altVoiceId: '', altInstructions: '', altSpeed: 1, altNumStep: 1, altPositionTemperature: 0, altClassTemperature: 0, speed: 1, numStep: 1, positionTemperature: 0, classTemperature: 0 };
		const capture = () => captureCompanionTurnSnapshot({ view: modHostStore.companionView, persona, speech: { settings: speech, enabled: true, config: { apiKey: 'k', baseUrl: 'https://x.invalid' } }, avatarActions: [] });
		const w = window as unknown as { accepted: unknown; current: () => unknown };
		w.accepted = capture(); w.current = capture;
	});
	const snapshot = (key: 'accepted' | 'current') => page.evaluate((name) => {
		const w = window as unknown as { accepted: { revision: number; roles: unknown }; current: () => { revision: number; roles: unknown } };
		const value = name === 'accepted' ? w.accepted : w.current();
		return { revision: value.revision, roles: value.roles, frozen: Object.isFrozen(value) && Object.isFrozen(value.roles) };
	}, key);
	const accepted = await snapshot('accepted');
	expect(accepted).toEqual({ revision: 2, roles: { name: 'Aki', personality: 'Calm' }, frozen: true });
	await setView(3, null);
	await expect.poll(async () => companionState(page)).toEqual({ revision: 3, roles: null, warnings: [] });
	expect(await snapshot('accepted')).toEqual(accepted);
	expect(await snapshot('current')).toEqual({ revision: 3, roles: null, frozen: true });
	await setView(4, null, ['E_SNAPSHOT_UNREADABLE']);
	await expect.poll(async () => companionState(page)).toEqual({ revision: 4, roles: null, warnings: ['E_SNAPSHOT_UNREADABLE'] });
	expect(await snapshot('accepted')).toEqual(accepted);
	expect(await snapshot('current')).toEqual({ revision: 4, roles: null, frozen: true });
	expect(await storage()).toBe(beforeStorage);
});

test('v4 profile manager id-set record values project idle, gesture and poses roles', async ({ page }) => {
	const { companion } = JSON.parse(readFileSync(new URL('./fixtures/v4-profile-manager.json', import.meta.url), 'utf8')) as { companion: Record<string, string> };
	await installCompanionStub(page);
	await openApp(page);
	const values = {
		'display-name': 'Aki', 'character-brief': 'Calm', 'voice-id': 'alloy-voice', 'avatar-id': 'default-vita',
		'idle-set': ['idle_2', 'idle_3'], 'thinking-clip': 'vrma_02', 'gesture-set': ['vrma_02', 'vrma_05'],
		'photo-poses': ['wave', 'rest'], enabled: true,
	};
	const idSetRoles = ['animations.idle', 'animations.gesture', 'poses'];
	const roles = Object.fromEntries(Object.entries(companion).map(([role, field]) => {
		const raw = values[field as keyof typeof values];
		return [role, idSetRoles.includes(role) ? (Array.isArray(raw) ? raw : []) : (typeof raw === 'string' && raw.trim() ? raw : null)];
	}));
	await page.evaluate(([revision, value]) => {
		(window as unknown as { companionStub: AvatarStub }).companionStub.set(revision, value, false);
	}, [2, roles] as const);
	await expect.poll(async () => companionState(page)).toEqual({ revision: 2, roles, warnings: [] });
	const projected = () => page.evaluate(async () => {
		const paths = ['/src/lib/stores/mod-host.svelte.ts', '/src/lib/stores/vrm.svelte.ts', '/src/lib/stores/animation-library.svelte.ts'];
		const [{ modHostStore }, { vrmStore }, { animationLibraryStore }] = await Promise.all(paths.map((path) => import(/* @vite-ignore */ path)));
		return {
			revision: modHostStore.companionView?.revision ?? null,
			roles: modHostStore.companionView?.roles ?? null,
			ready: animationLibraryStore.isReady,
			idle: [...vrmStore.idleAnimationUrls],
		};
	});
	await expect.poll(async () => projected()).toMatchObject({
		revision: 2, roles, ready: true, idle: ['/animations/idle_2.vrma', '/animations/idle_3.vrma'],
	});
});

test('both v4 fixture layouts render absent, unset and unresolved views without writing global storage', async ({ page }) => {
	const layouts = ['v4-profile-manager.json', 'v4-persona-studio.json'].map((name) => ({
		name, companion: (JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as { companion: Record<string, string> }).companion
	}));
	await installCompanionStub(page);
	await openApp(page);
	const storage = () => page.evaluate(async () => {
		const databases: Record<string, unknown> = {};
		for (const info of await indexedDB.databases()) {
			if (!info.name) continue;
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open(info.name!); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
			});
			const stores: Record<string, unknown> = {};
			for (const store of Array.from(db.objectStoreNames)) {
				const tx = db.transaction(store, 'readonly'), objectStore = tx.objectStore(store);
				const keys = objectStore.getAllKeys(), values = objectStore.getAll();
				await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
				stores[store] = { keys: keys.result.map(String).sort(), values: values.result.map(String) };
			}
			db.close(); databases[info.name] = stores;
		}
		return JSON.stringify({ local: Object.entries(localStorage).sort(), databases });
	});
	const render = () => page.evaluate(async () => {
		const paths = ['/src/lib/stores/mod-host.svelte.ts', '/src/lib/stores/vrm.svelte.ts', '/src/lib/stores/vrm-gallery.svelte.ts', '/src/lib/stores/animation-library.svelte.ts', '/src/lib/stores/chat-hint.svelte.ts'];
		const [{ modHostStore }, { vrmStore }, { vrmGalleryStore }, { animationLibraryStore }, { chatHintStore }] = await Promise.all(paths.map((path) => import(/* @vite-ignore */ path)));
		return {
			revision: modHostStore.companionView?.revision ?? null, roles: modHostStore.companionView?.roles ?? null,
			resolution: vrmStore.avatarResolution, effective: vrmStore.effectiveModelUrl,
			scene: document.querySelector('.vrm-scene')?.getAttribute('data-model-url') ?? null,
			idle: [...vrmStore.idleAnimationUrls], baseIdle: [...animationLibraryStore.idlePoolUrls],
			activeModelId: vrmGalleryStore.activeModelId, galleryUrl: vrmGalleryStore.modelUrl, hint: chatHintStore.hint
		};
	});
	const record = (companion: Record<string, string>, roles: Record<string, unknown>) =>
		Object.fromEntries(Object.entries(roles).filter(([role]) => role in companion).map(([role, value]) => [companion[role], value]));
	const rolesFor = (companion: Record<string, string>, values: Record<string, unknown>) => Object.fromEntries(
		Object.entries(companion).map(([role, field]) => {
			const raw = values[field];
			return [role, ['animations.idle', 'animations.gesture', 'poses'].includes(role) ? (Array.isArray(raw) ? raw : []) : (typeof raw === 'string' && raw.trim() ? raw : null)];
		})
	);
	const setView = (revision: number, roles: Record<string, unknown> | null) =>
		page.evaluate(([r, value]) => (window as unknown as { companionStub: AvatarStub }).companionStub.set(r, value, false), [revision, roles] as const);
	const clearHint = () => page.evaluate(async () => {
		const path = '/src/lib/stores/chat-hint.svelte.ts';
		(await import(/* @vite-ignore */ path)).chatHintStore.clearHint();
	});
	const before = await storage();
	let revision = 1;
	for (const { companion } of layouts) {
		const unset = rolesFor(companion, record(companion, { name: '', personality: '', voice: '', avatar: '   ', 'animations.idle': [] }));
		await setView(++revision, unset);
		await expect.poll(async () => (await render()).revision).toBe(revision);
		expect(await render()).toMatchObject({
			roles: unset, resolution: { status: 'resolved', id: null, url: null, warnings: [] },
			effective: '/models/AvatarSample_B.vrm', scene: '/models/AvatarSample_B.vrm', idle: []
		});
		const unresolved = rolesFor(companion, record(companion, {
			name: 'Aki', personality: 'Calm', voice: 'ghost-voice', avatar: 'ghost-model', 'animations.idle': ['ghost-idle']
		}));
		await clearHint();
		await setView(++revision, unresolved);
		await expect.poll(async () => (await render()).revision).toBe(revision);
		await expect.poll(async () => (await render()).hint).toBe('The profile avatar is missing. The base model stays visible.');
		expect(await render()).toMatchObject({
			roles: unresolved, resolution: { status: 'resolved', id: null, url: null, warnings: [{ code: 'E_AVATAR_MISSING', id: 'ghost-model', reason: 'unknown' }] },
			effective: '/models/AvatarSample_B.vrm', scene: '/models/AvatarSample_B.vrm', idle: [], activeModelId: 'default-sample-b', galleryUrl: '/models/AvatarSample_B.vrm'
		});
		await clearHint();
		await setView(++revision, null);
		await expect.poll(async () => (await render()).revision).toBe(revision);
		const absent = await render();
		expect(absent).toMatchObject({
			roles: null, resolution: { status: 'base', id: null, url: null, warnings: [] },
			effective: '/models/AvatarSample_B.vrm', scene: '/models/AvatarSample_B.vrm', hint: null
		});
		expect(absent.idle).toEqual(absent.baseIdle);
	}
	expect(await storage()).toBe(before);
});
