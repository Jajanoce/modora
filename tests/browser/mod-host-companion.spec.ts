import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp } from './helpers';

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
