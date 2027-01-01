import { expect, test, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// The Mod Host is faked through window.__TAURI_INTERNALS__ (the same seam the
// admin and process specs use). These tests only read the bubble projection, so
// the stub answers mod_host_projection in every window and, for the install
// flow, the administration commands the Mods page already exercises.
type BubbleMode = 'observe' | 'hide-when-present' | 'show-normal';

type BubbleStub = {
	calls: string[];
	reads: number;
	/** Revision events whose listener callback has already run in the page. */
	processed: number;
	listening: boolean;
	revision: number;
	mode: BubbleMode;
	owner: string | null;
	error: string | null;
	setBubble: (next: { mode?: BubbleMode; owner?: string | null; revision: number }) => void;
	emitRevision: (revision: number) => void;
};

type StubOptions = {
	mode?: BubbleMode;
	owner?: string | null;
	revision?: number;
	error?: string | null;
	admin?: boolean;
};

type BubbleWindow = Window & { isTauri?: boolean; bubbleStub: BubbleStub };

const CHAT_REPLY = 'Hello again!';
const FULL_AVATAR = { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' } as const;

// A chat turn on CI's software renderer is slower than the 45 s default.
test.describe.configure({ timeout: 90_000 });

async function stubBubbleHost(page: Page, options: StubOptions = {}) {
	await page.addInitScript((options: StubOptions) => {
		const callbacks = new Map<number, (event: { event: string; id: number; payload: unknown }) => void>();
		let nextCallback = 0;
		let revisionHandler: number | undefined;
		const candidateId = 'local.bubble-control';
		const digest = 'c'.repeat(64);
		const settingsSchema = {};
		let installed = false;
		let active = false;
		let snapshotRevision = 1;
		const stub: BubbleStub = {
			calls: [],
			reads: 0,
			processed: 0,
			listening: false,
			revision: options.revision ?? 1,
			mode: options.mode ?? 'observe',
			owner: options.owner ?? null,
			error: options.error ?? null,
			setBubble(next) {
				if (next.mode !== undefined) stub.mode = next.mode;
				if (next.owner !== undefined) stub.owner = next.owner;
				stub.revision = next.revision;
			},
			emitRevision(revision) {
				if (revisionHandler === undefined) throw new Error('The revision listener is not registered.');
				const handler = callbacks.get(revisionHandler);
				if (!handler) throw new Error('The revision listener was not registered with the event plugin.');
				handler({ event: 'mod-host-revision', id: 1, payload: { revision } });
				// The listener has run for this event, so its revision decision is complete.
				stub.processed += 1;
			}
		};
		const modItem = () => ({
			id: candidateId, active, version: '1.0.0', capabilities: [], settings: {}, settingsSchema, disabled: null,
			provenance: { source: 'local-import', digest, importedAt: 1760000000, approval: 'local' }
		});
		// Admin mode derives the projection from the activation the flow performs.
		const bubble = () => options.admin
			? { owner: active ? candidateId : null, mode: 'hide-when-present' as BubbleMode }
			: { owner: stub.owner, mode: stub.mode };
		const snapshot = () => ({ revision: snapshotRevision, bubble: bubble(), mods: installed ? [modItem()] : [] });
		Object.assign(window, {
			bubbleStub: stub,
			isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback(callback: (event: unknown) => void) {
					callbacks.set(++nextCallback, callback);
					return nextCallback;
				},
				async invoke(command: string, args?: Record<string, unknown>) {
					if (command.startsWith('mod_host_')) stub.calls.push(command);
					if (command === 'plugin:event|listen') {
						if (args?.event === 'mod-host-revision') {
							revisionHandler = Number(args.handler);
							stub.listening = true;
						}
						return 1;
					}
					if (command === 'plugin:event|unlisten') {
						stub.listening = false;
						return 1;
					}
					if (command === 'mod_host_projection') {
						stub.reads += 1;
						if (stub.error) throw stub.error;
						return options.admin
							? { revision: snapshotRevision, bubble: bubble() }
							: { revision: stub.revision, bubble: bubble() };
					}
					if (!options.admin) return undefined;
					if (command === 'mod_host_list') return snapshot();
					if (command === 'mod_host_inspect_import') {
						return {
							id: candidateId,
							version: '1.0.0',
							digest,
							capabilities: [],
							exclusive: false,
							requiresConsent: false,
							settingsSchema
						};
					}
					if (command === 'mod_host_approve_import' || command === 'mod_host_install') {
						if (args?.expectedRevision !== snapshotRevision) throw 'E_CONFLICT';
						if (args?.expectedDigest !== digest) throw 'E_DIGEST';
						if (command === 'mod_host_install') installed = true;
						snapshotRevision += 1;
						return snapshot();
					}
					if (command === 'mod_host_activate') {
						if (args?.expectedRevision !== snapshotRevision) throw 'E_CONFLICT';
						active = true;
						snapshotRevision += 1;
						return snapshot();
					}
					return undefined;
				}
			},
			__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }
		});
	}, options);
}

const bubble = (page: Page) => page.locator('.speech-bubble-container');
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });

async function setChatDisplayMode(page: Page, mode: 'bubble' | 'sidebar') {
	await page.evaluate(async (next) => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setChatDisplayMode(next);
	}, mode);
}

async function expectImmersiveHidesMessageBoxes(page: Page) {
	await setChatDisplayMode(page, 'bubble');
	await expect(bubble(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);
}

const stubState = (page: Page) =>
	page.evaluate(() => {
		const stub = (window as unknown as BubbleWindow).bubbleStub;
		return { calls: [...stub.calls], reads: stub.reads, processed: stub.processed, listening: stub.listening };
	});

const projectionReads = async (page: Page) => (await stubState(page)).reads;

async function waitForProjection(page: Page, minimum = 1) {
	await expect.poll(async () => projectionReads(page)).toBeGreaterThanOrEqual(minimum);
}

/**
 * start() reads once, registers the revision listener and re-reads. Waiting for
 * both reads keeps a later policy change from being applied by an in-flight
 * mount read instead of by the event or focus under test.
 */
async function settleProjection(page: Page) {
	await expect.poll(async () => (await stubState(page)).listening).toBe(true);
	await waitForProjection(page, 2);
}

async function setBubble(page: Page, next: { mode?: BubbleMode; owner?: string | null; revision: number }) {
	await page.evaluate((next) => (window as unknown as BubbleWindow).bubbleStub.setBubble(next), next);
}

const emitRevision = (page: Page, revision: number) =>
	page.evaluate((revision) => (window as unknown as BubbleWindow).bubbleStub.emitRevision(revision), revision);

/**
 * Emits one revision event and reports the projection reads around it. The
 * listener callback runs synchronously inside the first page task, and its
 * `processed` counter proves it ran. The read snapshot is taken in a later page
 * task: the projection client loads `@tauri-apps/api/core` through a dynamic
 * import that is already cached by the startup reads, so a refresh requested by
 * the listener invokes `mod_host_projection` in a microtask that the next task
 * has necessarily drained. No fixed wait is involved.
 */
async function emitRevisionProcessed(page: Page, revision: number) {
	const handled = await page.evaluate((revision) => {
		const stub = (window as unknown as BubbleWindow).bubbleStub;
		const readsBefore = stub.reads;
		const processedBefore = stub.processed;
		stub.emitRevision(revision);
		return { readsBefore, processedBefore };
	}, revision);
	const after = await page.evaluate(() => {
		const stub = (window as unknown as BubbleWindow).bubbleStub;
		return { reads: stub.reads, processed: stub.processed };
	});
	expect(after.processed).toBe(handled.processedBefore + 1);
	return { readsBefore: handled.readsBefore, readsAfter: after.reads };
}
const focusWindow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

// The provider request is answered by the browser instead of the Tauri HTTP
// plugin, so Playwright can route it without faking plugin-http's streaming IPC.
async function answerChat(page: Page, responsePath: 'probe' | 'api') {
	if (responsePath === 'api') {
		await page.route('**/api/chat', (route) =>
			route.fulfill({ contentType: 'text/plain', body: `0:${JSON.stringify(CHAT_REPLY)}\n` })
		);
		return;
	}
	await page.route('**/probe/v1/chat/completions', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'text/event-stream',
			body: `data: ${JSON.stringify({ choices: [{ delta: { content: CHAT_REPLY } }] })}\n\ndata: [DONE]\n\n`
		})
	);
}

async function configureTestProvider(page: Page, direct: boolean) {
	await page.evaluate(async (direct) => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts';
		const settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath);
		const { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', {
			apiKey: 'browser-test-only',
			...(direct ? { baseUrl: `${window.location.origin}/probe/v1` } : {})
		});
		await modulesStore.setModuleSettings('consciousness', {
			activeProvider: 'openai',
			activeModel: 'gpt-4o-mini'
		});
		await modulesStore.setModuleEnabled('consciousness', true);
	}, direct);
}

/** Points the provider at the browser route; the Mod Host client stays native. */
async function sendMessage(page: Page, direct = true) {
	if (direct) {
		await page.evaluate(() => {
			(window as unknown as BubbleWindow).isTauri = false;
		});
	}
	await composer(page).fill('Hello there');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
}

const restoreModHostClient = (page: Page) =>
	page.evaluate(() => {
		(window as unknown as BubbleWindow).isTauri = true;
	});

/** Waits for the rendered reply, which only exists when it is not suppressed. */
async function showReply(page: Page) {
	await expect(bubble(page)).toContainText(CHAT_REPLY, { timeout: 30_000 });
	await restoreModHostClient(page);
}

/** Waits for a suppressed turn to finish through the public composer state. */
async function finishTurn(page: Page) {
	await expect(composer(page)).toHaveAttribute('readonly', '');
	await expect(composer(page)).not.toHaveAttribute('readonly', '', { timeout: 30_000 });
	await restoreModHostClient(page);
}

async function openOverlay(page: Page) {
	await page.goto('/overlay');
	await waitForHydration(page);
	await settleProjection(page);
}

/** Keeps the first-meeting modal from covering the app chrome this flow clicks. */
async function completeFirstMeeting(page: Page) {
	await page.evaluate(async () => {
		const eventsPath = '/src/lib/engine/events.ts';
		const dataPath = '/src/lib/data/events/index.ts';
		const { eventsApi } = await import(/* @vite-ignore */ eventsPath);
		const { allEvents } = await import(/* @vite-ignore */ dataPath);
		await eventsApi.recordCompletedEvent(
			allEvents.find((event: { id: string }) => event.id === 'first_conversation')
		);
	});
}

test('activating local.bubble-control hands the bubble policy to the mod and suppresses a real reply', async ({
	page
}) => {
	await stubBubbleHost(page, { admin: true });
	await openApp(page, FULL_AVATAR);
	await waitForProjection(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await completeFirstMeeting(page);
	await sendMessage(page);
	// Control: hide-when-present with no owner leaves the identical reply visible.
	await showReply(page);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
	await expectImmersiveHidesMessageBoxes(page);
	await setChatDisplayMode(page, 'sidebar');
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Developer', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Enable Mods administration' }).check();
	await page.getByRole('link', { name: 'Mods', exact: true }).click();
	await page.getByRole('button', { name: 'Import package', exact: true }).click();
	await page.getByRole('textbox', { name: 'Package path' }).fill('/tmp/bubble-control.json');
	await page.getByRole('button', { name: 'Inspect package', exact: true }).click();
	await expect(page.getByRole('region', { name: 'Import local package', exact: true })).toContainText(
		'local.bubble-control'
	);
	await page.getByRole('button', { name: 'Approve and install', exact: true }).click();
	const mod = page.getByRole('region', { name: 'local.bubble-control', exact: true });
	await expect(mod.getByText('Inactive', { exact: true })).toBeVisible();
	await mod.getByRole('switch', { name: 'Mod activation', exact: true }).click();
	await expect(mod.getByText('Active', { exact: true })).toBeVisible();

	const readsBefore = await projectionReads(page);
	await page.getByRole('link', { name: 'Back', exact: true }).click();
	await expect(composer(page)).toBeVisible();
	await expect.poll(async () => projectionReads(page)).toBeGreaterThan(readsBefore);

	await sendMessage(page);
	await finishTurn(page);
	await expect(bubble(page)).toHaveCount(0);
});

test('the main window keeps observe and show-normal native and suppresses hide-when-present only with an owner', async ({
	page
}) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: null });
	await openApp(page, FULL_AVATAR);
	await settleProjection(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await sendMessage(page);
	await showReply(page);
	// hide-when-present without an owner never suppresses.
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	await setBubble(page, { mode: 'observe', revision: 2 });
	await emitRevision(page, 2);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
	await expectImmersiveHidesMessageBoxes(page);
	await setChatDisplayMode(page, 'sidebar');
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 3 });
	await emitRevision(page, 3);
	await expect(bubble(page)).toHaveCount(0);
	// Suppression removes the bubble, never leaves a blank one behind.
	await expect(page.locator('.speech-bubble')).toHaveCount(0);

	await setBubble(page, { mode: 'show-normal', revision: 4 });
	await emitRevision(page, 4);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
});

test('D1 full avatar follows the same Mod Host projection and shows the latest reply when allowed', async ({ page }) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 2 });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: 'full' }); await settleProjection(page);
	await answerChat(page, 'probe'); await configureTestProvider(page, true); await completeFirstMeeting(page); await sendMessage(page); await finishTurn(page);
	await expect(bubble(page)).toHaveCount(0);
	await setBubble(page, { mode: 'observe', owner: 'local.bubble-control', revision: 3 }); await emitRevision(page, 3);
	await expect(bubble(page)).toContainText(CHAT_REPLY); await expect(bubble(page)).toBeVisible();
	await setBubble(page, { mode: 'show-normal', revision: 4 }); await emitRevision(page, 4);
	await expect(bubble(page)).toContainText(CHAT_REPLY); await expect(bubble(page)).toBeVisible();
	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 5 }); await emitRevision(page, 5);
	await expect(bubble(page)).toHaveCount(0); await expect(page.locator('.speech-bubble')).toHaveCount(0);
});

test('D1 full avatar projection suppresses only Modora entries in the last-three stack without backfilling history', async ({ page }) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 1 });
	await openApp(page, FULL_AVATAR);
	await settleProjection(page);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.addMessage('user', 'Archived user');
		chatStore.addMessage('assistant', 'Archived reply');
		chatStore.addMessage('user', 'Older user');
		chatStore.addMessage('assistant', 'Older reply');
		chatStore.addMessage('user', 'Newest user');
	});
	const visibleFloating = () =>
		page.locator('.speech-bubble-container, .full-avatar-user-message').evaluateAll((elements) =>
			elements.filter((element) => {
				const node = element as HTMLElement & { checkVisibility?: (options?: object) => boolean };
				return node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false;
			}).length
		);

	await expect(bubble(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(page.locator('.full-avatar-user-message')).toHaveCount(2);
	await expect(page.locator('.full-avatar-user-message').first()).toContainText('Older user');
	await expect(page.locator('.full-avatar-user-message').last()).toContainText('Newest user');
	expect(await visibleFloating()).toBe(2);
	await expect(page.locator('.chat-window .message:visible')).toHaveCount(0);

	await setBubble(page, { mode: 'observe', owner: 'local.bubble-control', revision: 2 });
	await emitRevision(page, 2);
	await expect(bubble(page)).toContainText('Older reply');
	await expect(page.locator('.full-avatar-user-message')).toHaveCount(2);
	await expect(page.locator('.full-avatar-user-message').last()).toContainText('Newest user');
	await expect(page.locator('.speech-bubble-container, .full-avatar-user-message')).toHaveCount(3);
	expect(await visibleFloating()).toBe(3);
	const stackText = await page.locator('.full-avatar-stack').textContent();
	expect(stackText).toContain('Older user');
	expect(stackText).toContain('Older reply');
	expect(stackText).toContain('Newest user');
	expect(stackText).not.toContain('Archived user');
	expect(stackText).not.toContain('Archived reply');

	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 3 });
	await emitRevision(page, 3);
	await expect(bubble(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
	await expect(page.locator('.full-avatar-user-message')).toHaveCount(2);
	await expect(page.locator('.full-avatar-user-message').last()).toContainText('Newest user');
	expect(await visibleFloating()).toBe(2);
});

test('the overlay follows the same decision per mode and keeps its bubble docked when shown', async ({
	page
}) => {
	await stubBubbleHost(page, { mode: 'observe', owner: 'local.bubble-control' });
	await openApp(page);
	await openOverlay(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	await sendMessage(page);
	await showReply(page);
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 2 });
	await emitRevision(page, 2);
	await expect(bubble(page)).toHaveCount(0);

	await setBubble(page, { mode: 'show-normal', owner: 'local.bubble-control', revision: 3 });
	await emitRevision(page, 3);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
	await expect(bubble(page)).toHaveClass(/docked/);
});

test('a greater revision event re-reads the projection and flips the bubble live while equal and stale ones are ignored', async ({
	page
}) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 5 });
	await openApp(page, FULL_AVATAR);
	await settleProjection(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await sendMessage(page);
	await finishTurn(page);
	await expect(bubble(page)).toHaveCount(0);

	const readsBefore = await projectionReads(page);
	await setBubble(page, { mode: 'observe', owner: 'local.bubble-control', revision: 6 });
	await emitRevision(page, 6);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
	await expect.poll(async () => projectionReads(page)).toBeGreaterThan(readsBefore);
	await expectImmersiveHidesMessageBoxes(page);
	await setChatDisplayMode(page, 'sidebar');
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	// Equal and stale revisions cannot replace the accepted policy, so neither may
	// start a projection read. The listener has provably run for each event before
	// the read counts are compared, so this is not racing the event dispatch.
	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 6 });
	const equal = await emitRevisionProcessed(page, 6);
	expect(equal.readsAfter).toBe(equal.readsBefore);
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 4 });
	const stale = await emitRevisionProcessed(page, 4);
	expect(stale.readsAfter).toBe(stale.readsBefore);
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	// A strictly greater revision still applies, so those two were ignored.
	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 7 });
	await emitRevision(page, 7);
	await expect(bubble(page)).toHaveCount(0);
});

test('window focus re-reads the projection when the revision event was lost', async ({ page }) => {
	await stubBubbleHost(page, { mode: 'observe', owner: 'local.bubble-control', revision: 3 });
	await openApp(page);
	await openOverlay(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await page.getByRole('button', { name: 'Open chat', exact: true }).click();
	await sendMessage(page);
	await showReply(page);
	await expect(bubble(page)).toContainText(CHAT_REPLY);

	// No event is emitted: only the focus fallback can deliver this revision.
	await setBubble(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 4 });
	const readsBefore = await projectionReads(page);
	await focusWindow(page);
	await expect(bubble(page)).toHaveCount(0);
	await expect.poll(async () => projectionReads(page)).toBeGreaterThan(readsBefore);
});

test('the overlay only invokes the projection among mod host commands', async ({ page }) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 2 });
	await openApp(page);
	await openOverlay(page);
	await setBubble(page, { mode: 'observe', owner: 'local.bubble-control', revision: 3 });
	const readsBefore = await projectionReads(page);
	await focusWindow(page);
	await expect.poll(async () => projectionReads(page)).toBeGreaterThan(readsBefore);
	const commands = (await stubState(page)).calls;
	expect(commands.length).toBeGreaterThan(0);
	// ADR-001: the overlay is a read-only projection, never list/snapshot/mutations;
	// desktop conversation flags are host coordination, not mod state.
	const coordination = new Set(['mod_host_conversation_state', 'mod_host_set_wake_barge_in']);
	expect(commands.filter((command) => command !== 'mod_host_projection' && !coordination.has(command))).toEqual([]);
});

test('no bubble content renders nothing in either window under any mode', async ({ page }) => {
	await stubBubbleHost(page, { mode: 'hide-when-present', owner: 'local.bubble-control', revision: 2 });
	await openApp(page);
	await openOverlay(page);
	await expect(bubble(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);

	await setBubble(page, { mode: 'observe', owner: 'local.bubble-control', revision: 3 });
	const readsBefore = await projectionReads(page);
	await focusWindow(page);
	await expect.poll(async () => projectionReads(page)).toBeGreaterThan(readsBefore);
	await expect(bubble(page)).toHaveCount(0);

	await page.goto('/app');
	await waitForHydration(page);
	await waitForProjection(page);
	await expect(bubble(page)).toHaveCount(0);
	await expect(page.locator('.speech-bubble')).toHaveCount(0);
});

test('without Tauri the web build keeps the native bubble', async ({ page }) => {
	await answerChat(page, 'api');
	await openApp(page, FULL_AVATAR);
	expect(await page.evaluate(() => '__TAURI_INTERNALS__' in window)).toBe(false);
	await configureTestProvider(page, false);
	await sendMessage(page, false);
	await expect(bubble(page)).toContainText(CHAT_REPLY, { timeout: 30_000 });
	await expectImmersiveHidesMessageBoxes(page);
	await setChatDisplayMode(page, 'sidebar');
	await expect(bubble(page)).toContainText(CHAT_REPLY);
});

test('a failed projection read keeps the native bubble', async ({ page }) => {
	await stubBubbleHost(page, { error: 'E_STORAGE' });
	await openApp(page, FULL_AVATAR);
	await settleProjection(page);
	await answerChat(page, 'probe');
	await configureTestProvider(page, true);
	await sendMessage(page);
	await showReply(page);
	await expect(bubble(page)).toContainText(CHAT_REPLY);
	await expectImmersiveHidesMessageBoxes(page);
	await setChatDisplayMode(page, 'sidebar');
	await expect(bubble(page)).toContainText(CHAT_REPLY);
});
