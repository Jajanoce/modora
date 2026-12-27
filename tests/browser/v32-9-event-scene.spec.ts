import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';
const captureDir = process.env.MODORA_V32_9_CAPTURES;
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function seedCharacter(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/character.svelte.ts'; const { characterStore } = await import(/* @vite-ignore */ path);
		Object.assign(characterStore.state, { name: 'Hana', appMode: 'dating_sim', energy: 72, affection: 600, trust: 40, intimacy: 20, comfort: 60, respect: 70, daysKnown: 23, totalInteractions: 1234, currentStreak: 4, longestStreak: 9, completedEvents: [] });
	});
}
async function fireEvent(page: Page, id: string) {
	await page.evaluate(async (id) => {
		const debugPath = '/src/lib/stores/debug-events.svelte.ts', dataPath = '/src/lib/data/events/index.ts';
		const { debugEventsStore } = await import(/* @vite-ignore */ debugPath), { allEvents } = await import(/* @vite-ignore */ dataPath);
		debugEventsStore.trigger(allEvents.find((event: { id: string }) => event.id === id));
	}, id);
}
const readState = (page: Page) => page.evaluate(async () => { const path = '/src/lib/stores/character.svelte.ts'; const { characterStore } = await import(/* @vite-ignore */ path); const s = characterStore.state; return { affection: s.affection, trust: s.trust, intimacy: s.intimacy, comfort: s.comfort, respect: s.respect, energy: s.energy, totalInteractions: s.totalInteractions, completedEvents: [...s.completedEvents] }; });
const readRecords = (page: Page) => page.evaluate(async () => { const path = '/src/lib/engine/events.ts'; const { eventsApi } = await import(/* @vite-ignore */ path); return (await eventsApi.getCompletedEvents()).map(({ eventId, eventType, choiceIndex, outcome, stateChanges }: Record<string, unknown>) => ({ eventId, eventType, choiceIndex, outcome, stateChanges })); });
const readDismissed = (page: Page, id: string) => page.evaluate(async (id) => { const path = '/src/lib/services/session/event-session.svelte.ts'; const { dismissedEventIds } = await import(/* @vite-ignore */ path); return dismissedEventIds.has(id); }, id);

const styles = (page: Page, map: Record<string, [string, string[]]>) => page.evaluate((map) => {
	const read = (sel: string, props: string[]) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)])); };
	const box = (sel: string) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
	const out: Record<string, unknown> = { rect: box('.scene-container'), titleIcon: box('.event-title svg') };
	for (const [key, [sel, props]] of Object.entries(map)) out[key] = read(sel, props);
	return out;
}, map);
test('V32-9 EventScene matches the V3.2 card, stage, choices and response in Day/Night', async ({ page }) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page, { chatDisplayMode: 'sidebar', sidebarPosition: 'right', chatWindowSplit: '70-30' });
	await seedCharacter(page);
	await fireEvent(page, 'one_month_anniversary');
	const dialog = page.getByRole('dialog', { name: 'One Month Together', exact: true });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(dialog.locator('.dialogue-text')).toContainText('a month');
	await dialog.locator('.scene-content').click();
	await page.mouse.move(1270, 10);
	await expect(dialog.locator('.choice-btn')).toHaveCount(2);
	const themes = {
		day: { scheme: 'light', l1: 'rgb(237, 235, 229)', l2: 'rgb(255, 255, 255)', l3: 'rgb(243, 242, 238)', l4: 'rgb(228, 225, 216)', ink: 'rgb(22, 22, 21)', ink2: 'rgb(85, 82, 75)', ink3: 'rgb(127, 123, 114)', edge: 'rgb(22, 22, 21)', hairline: 'rgba(22, 22, 21, 0.16)', inEdge: 'rgb(22, 22, 21)', actEdge: 'rgb(22, 22, 21)', plate: 'rgb(184, 179, 164)', seam: 'rgb(22, 22, 21)', onSignal: 'rgb(22, 22, 21)' },
		night: { scheme: 'dark', l1: 'rgb(31, 31, 29)', l2: 'rgb(42, 42, 39)', l3: 'rgb(53, 53, 48)', l4: 'rgb(69, 68, 63)', ink: 'rgb(236, 234, 228)', ink2: 'rgb(168, 165, 155)', ink3: 'rgb(124, 121, 111)', edge: 'rgb(60, 59, 54)', hairline: 'rgba(236, 234, 228, 0.09)', inEdge: 'rgba(236, 234, 228, 0.16)', actEdge: 'rgb(255, 90, 31)', plate: 'rgb(58, 57, 51)', seam: 'rgb(10, 10, 9)', onSignal: 'rgb(17, 17, 16)' }
	} as const;
	const LAYOUT = ['display', 'flex-direction', 'gap', 'padding', 'align-items', 'justify-content', 'flex-wrap'];
	const CHOICE_MAP = {
		backdrop: ['.ui-dialog-backdrop', ['background-image', 'backdrop-filter']],
		card: ['.scene-container', ['background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'backdrop-filter', 'box-shadow']],
		header: ['.scene-header', ['display', 'align-items', 'justify-content', 'gap', 'flex-wrap', 'padding-top', 'padding-left', 'background-color']],
		title: ['.event-title', ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color', 'gap']],
		close: ['.scene-header button', ['width', 'height', 'background-color', 'border-top-color', 'border-top-width', 'box-shadow', 'color']],
		stage: ['.scene-content', ['background-color', 'border-top-width', 'border-top-color', 'padding-top', 'padding-left', 'display', 'gap', 'align-items', 'min-height']],
		phase: ['.phase-wrap', ['display', 'flex-direction', 'gap', 'min-width', 'flex-grow']],
		text: ['.scene-choices .dialogue-text', ['font-size', 'line-height', 'color', 'margin-top', 'font-style', 'text-align']],
		speaker: ['.scene-choices .speaker-name', ['font-size', 'font-weight', 'color', 'background-color', 'padding-left']],
		grid: ['.choice-grid', LAYOUT],
		choice: ['.choice-btn', ['display', 'align-items', 'justify-content', 'gap', 'padding-top', 'padding-left', 'background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'color', 'font-size', 'font-weight', 'width', 'text-align', 'box-shadow']],
		number: ['.choice-number', ['font-family', 'font-size', 'letter-spacing', 'padding-top', 'padding-left', 'border-top-width', 'border-top-color', 'background-color', 'color', 'text-transform']],
		hint: ['.choice-btn small', ['font-family', 'font-size', 'letter-spacing', 'color']]
	} as const;
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await settle(page);
		const s = await styles(page, CHOICE_MAP as unknown as Record<string, [string, string[]]>);
		const card = s.card as Record<string, string>;
		expect.soft(s.rect && [(s.rect as number[])[0], (s.rect as number[])[1] + (s.rect as number[])[3], (s.rect as number[])[2]]).toEqual([320, 776, 640]);
		expect.soft((s.titleIcon as number[]).slice(2)).toEqual([14, 14]);
		expect.soft(s.backdrop).toEqual({ 'background-image': 'linear-gradient(rgba(0, 0, 0, 0.25), rgba(0, 0, 0, 0.55))', 'backdrop-filter': 'none' });
		expect.soft(s.card).toMatchObject({ 'background-color': spec.l2, 'border-top-width': '1px', 'border-top-color': spec.edge, 'border-top-left-radius': '0px', 'padding-top': '18px', 'padding-right': '18px', 'padding-bottom': '18px', 'padding-left': '18px', gap: '14px', 'backdrop-filter': 'none' });
		expect.soft(card['box-shadow']).toBe(name === 'night' ? `${spec.plate} 5px 5px 0px 0px` : `${spec.plate} 5px 5px 0px 0px, ${spec.seam} 6px 6px 0px 0px`);
		expect.soft(s.header).toEqual({ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '10px', 'flex-wrap': 'wrap', 'padding-top': '0px', 'padding-left': '0px', 'background-color': 'rgba(0, 0, 0, 0)' });
		expect.soft(s.title).toMatchObject({ 'font-size': '12px', 'font-weight': '700', 'text-transform': 'uppercase', color: spec.ink, gap: '8px' });
		expect.soft((s.title as Record<string, string>)['font-family']).toContain('JetBrains Mono');
		expect.soft(parseFloat((s.title as Record<string, string>)['letter-spacing'])).toBeCloseTo(1.68, 2);
		expect.soft(s.close).toEqual({ width: '34px', height: '34px', 'background-color': 'rgba(0, 0, 0, 0)', 'border-top-color': 'rgba(0, 0, 0, 0)', 'border-top-width': '1px', 'box-shadow': 'none', color: spec.ink3 });
		expect.soft(s.stage).toEqual({ 'background-color': spec.l1, 'border-top-width': '1px', 'border-top-color': spec.hairline, 'padding-top': '14px', 'padding-left': '14px', display: 'flex', gap: '14px', 'align-items': 'flex-end', 'min-height': '112px' });
		expect.soft(s.phase).toMatchObject({ display: 'flex', 'flex-direction': 'column', gap: '10px', 'min-width': '0px', 'flex-grow': '1' });
		expect.soft(s.text).toMatchObject({ 'font-size': '13.5px', color: spec.ink2, 'margin-top': '0px', 'font-style': 'normal', 'text-align': 'start' });
		expect.soft(parseFloat((s.text as Record<string, string>)['line-height']) / 13.5).toBeCloseTo(1.55, 2);
		expect.soft(s.speaker).toMatchObject({ 'font-size': '13.5px', 'font-weight': '700', color: spec.ink, 'background-color': 'rgba(0, 0, 0, 0)', 'padding-left': '0px' });
		expect.soft(s.grid).toEqual({ display: 'flex', 'flex-direction': 'column', gap: '8px', padding: '0px', 'align-items': 'normal', 'justify-content': 'normal', 'flex-wrap': 'nowrap' });
		expect.soft(s.choice).toMatchObject({ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '12px', 'padding-top': '11px', 'padding-left': '12px', 'background-color': spec.l3, 'border-top-width': '1px', 'border-top-color': spec.edge, 'border-top-left-radius': '0px', color: spec.ink, 'font-size': '13px', 'font-weight': '500', width: '572px', 'text-align': 'left' });
		const choice = s.choice as Record<string, string>;
		expect.soft(choice['box-shadow']).toBe(name === 'night' ? `${spec.plate} 2px 2px 0px 0px` : `${spec.plate} 2px 2px 0px 0px, ${spec.seam} 3px 3px 0px 0px`);
		expect.soft(s.number).toMatchObject({ 'font-size': '9.5px', 'letter-spacing': '0.95px', 'padding-top': '3px', 'padding-left': '7px', 'border-top-width': '1px', 'border-top-color': spec.inEdge, 'background-color': spec.l3, color: spec.ink2, 'text-transform': 'uppercase' });
		expect.soft((s.number as Record<string, string>)['font-family']).toContain('JetBrains Mono');
		expect.soft(s.hint).toMatchObject({ 'font-size': '9.5px', 'letter-spacing': '0.95px', color: spec.ink3 });
		expect.soft((s.hint as Record<string, string>)['font-family']).toContain('JetBrains Mono');
		if (captureDir) await page.screenshot({ path: `${captureDir}/v32-9-event-${name}.png`, animations: 'disabled' });
	}
	await expect(dialog.getByRole('group', { name: 'Choices' })).toBeVisible();
	await dialog.locator('.choice-btn').first().click();
	await expect(dialog.locator('.your-choice')).toBeVisible();
	const RESPONSE_MAP = {
		youSaid: ['.your-choice', ['background-color', 'border-top-width', 'border-left-width', 'border-top-color', 'padding-top', 'padding-left', 'font-size']], label: ['.your-choice .choice-label', ['font-family', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'color', 'margin-bottom']],
		actions: ['.scene-response .scene-actions', ['display', 'gap', 'align-items', 'justify-content', 'padding-right', 'padding-bottom', 'flex-wrap']], hint: ['.scene-response .hint', ['font-size', 'color', 'line-height', 'margin-top']],
		button: ['.scene-response .btn-primary', ['height', 'min-height', 'padding-left', 'padding-right', 'font-size', 'font-weight', 'background-color', 'border-top-color', 'color', 'box-shadow']]
	} as const;
	for (const [name, spec] of Object.entries(themes)) {
		await page.emulateMedia({ colorScheme: spec.scheme as 'light' | 'dark', reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(name === 'night' ? /dark/ : /^(?!.*dark)/);
		await settle(page);
		const s = await styles(page, RESPONSE_MAP as unknown as Record<string, [string, string[]]>);
		const button = s.button as Record<string, string>;
		expect.soft(s.youSaid).toEqual({ 'background-color': spec.l3, 'border-top-width': '1px', 'border-left-width': '1px', 'border-top-color': spec.inEdge, 'padding-top': '11px', 'padding-left': '12px', 'font-size': '13px' });
		expect.soft(s.label).toMatchObject({ 'font-size': '10px', 'font-weight': '700', 'letter-spacing': '1.4px', 'text-transform': 'uppercase', color: spec.ink3, 'margin-bottom': '3px' });
		expect.soft((s.label as Record<string, string>)['font-family']).toContain('JetBrains Mono');
		expect.soft(s.actions).toEqual({ display: 'flex', gap: '10px', 'align-items': 'center', 'justify-content': 'flex-end', 'padding-right': '3px', 'padding-bottom': '3px', 'flex-wrap': 'wrap' });
		expect.soft(s.hint).toMatchObject({ 'font-size': '12px', color: spec.ink3, 'margin-top': '0px' });
		expect.soft(parseFloat((s.hint as Record<string, string>)['line-height']) / 12).toBeCloseTo(1.45, 2);
		expect.soft(s.button).toMatchObject({ height: '30px', 'min-height': '30px', 'padding-left': '10px', 'padding-right': '10px', 'font-size': '11.5px', 'font-weight': '700', 'background-color': 'rgb(255, 90, 31)', 'border-top-color': spec.actEdge, color: spec.onSignal });
		expect.soft(button['box-shadow']).toContain(`${spec.plate} 3px 3px 0px 0px`);
		if (name !== 'night') expect.soft(button['box-shadow']).toContain(`${spec.seam} 4px 4px 0px 0px`);
	}
	await dialog.getByRole('button', { name: 'Continue', exact: true }).press('Enter');
	await expect(dialog).toHaveCount(0);
	await page.setViewportSize({ width: 390, height: 844 });
	await fireEvent(page, 'one_month_anniversary');
	await expect(dialog).toBeVisible();
	expect(await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.width), Math.round(innerHeight - r.bottom)]; })).toEqual([20, 350, 24]);
});
test('V32-9 preserves EventScene flow, choices, state, close, focus and records', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seedCharacter(page);
	const input = page.getByRole('textbox', { name: 'Message', exact: true });
	await input.focus();
	const before = await readState(page), recordsBefore = await readRecords(page);
	await fireEvent(page, 'first_deep_conversation');
	const scene = page.getByRole('dialog', { name: 'Opening Up', exact: true });
	await expect(scene).toBeVisible();
	await expect(scene.getByRole('button', { name: 'Continue', exact: true })).toBeFocused();
	const introText = await scene.locator('.intro-text').textContent(), introHint = await scene.locator('.hint').textContent();
	await page.keyboard.press('Escape');
	await expect(scene).toHaveCount(0);
	await expect(input).toBeFocused();
	const dismissed = await readDismissed(page, 'first_deep_conversation'), afterEscapeState = await readState(page), afterEscapeRecords = await readRecords(page);
	await fireEvent(page, 'first_deep_conversation');
	await expect(scene).toBeVisible();
	await page.keyboard.press('Enter');
	const speaker = await scene.locator('.speaker-name').textContent(), dialogueText = await scene.locator('.dialogue-text').textContent();
	await scene.locator('.scene-content').click();
	const choices = scene.locator('.choice-btn');
	await expect(choices).toHaveCount(2);
	await expect(choices.first()).toBeFocused();
	const choiceNumbers = await scene.locator('.choice-btn .choice-number').allTextContents(), choiceTexts = await scene.locator('.choice-btn .choice-text').allTextContents();
	await choices.nth(1).click();
	const youSaid = await scene.locator('.choice-label').textContent(), yourChoice = await scene.locator('.your-choice .choice-text').textContent(), responseText = await scene.locator('.dialogue-text').textContent();
	await expect(scene.getByRole('button', { name: 'Continue', exact: true })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(scene).toHaveCount(0);
	await expect.poll(async () => (await readRecords(page)).length).toBe(recordsBefore.length + 1);
	const after = await readState(page), records = await readRecords(page), newRecords = records.slice(0, records.length - recordsBefore.length);
	const snapshot = {
		introText, introHint, speaker, dialogueText, choiceNumbers, choiceTexts, youSaid, yourChoice, responseText,
		close: { dismissed, returnedFocus: true, stateUnchanged: JSON.stringify(afterEscapeState) === JSON.stringify(before), recordsUnchanged: afterEscapeRecords.length === recordsBefore.length },
		deltas: { affection: after.affection - before.affection, trust: after.trust - before.trust, intimacy: after.intimacy - before.intimacy, comfort: after.comfort - before.comfort, respect: after.respect - before.respect, energy: after.energy - before.energy, totalInteractions: after.totalInteractions - before.totalInteractions },
		completedAdded: after.completedEvents.filter((id: string) => !before.completedEvents.includes(id)), record: newRecords[0]
	};
	expect(snapshot).toEqual({
		introText: "She's quieter than usual, staring off into the distance...", introHint: 'Click to continue', speaker: 'Hana',
		dialogueText: `"Can I... tell you something? Something I don't usually talk about?"`,
		choiceNumbers: ['1', '2'], choiceTexts: ["Of course, I'm here for you.", 'Only if you want to.'],
		youSaid: 'You said:', yourChoice: '"Only if you want to."', responseText: `"I think... I think I want to. With you. It's just... sometimes the quiet gets to me. But you make it easier to bear."`,
		close: { dismissed: true, returnedFocus: true, stateUnchanged: true, recordsUnchanged: true },
		deltas: { affection: 0, trust: 10, intimacy: 0, comfort: 15, respect: 0, energy: 0, totalInteractions: 1 },
		completedAdded: ['first_deep_conversation'], record: { eventId: 'first_deep_conversation', eventType: 'conditional', choiceIndex: 1, outcome: 'Choice 2', stateChanges: undefined }
	});
	console.log(`V32-9 PRESERVE ${JSON.stringify(snapshot)}`);
});
test('V32-9 preserves EventScene overlay routing', async ({ page }) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 420, height: 700 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.addInitScript(() => { (globalThis as { __modoraE2eNoAvatar?: boolean }).__modoraE2eNoAvatar = true; });
	await page.route(/huggingface\.co|cdn-lfs|cdn\.jsdelivr\.net/, (route) => route.abort());
	await page.goto('/overlay');
	await waitForHydration(page);
	await fireEvent(page, 'one_week_anniversary');
	const scene = page.getByRole('dialog', { name: 'One Week Together', exact: true });
	await expect(scene).toBeVisible();
	await expect(scene.getByRole('button', { name: 'Continue', exact: true })).toBeFocused();
	await expect(page.locator('.ui-dialog-backdrop, .scene-backdrop')).toHaveCount(0);
	const recordBefore = (await readRecords(page)).length;
	await scene.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(scene).toHaveCount(0);
	expect(await readRecords(page)).toHaveLength(recordBefore);
	expect(await readDismissed(page, 'one_week_anniversary')).toBe(true);
});
test('V32-9 preserves pending writing focus/cancellation and timeout fallback', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await openApp(page);
	await seedCharacter(page);
	await page.evaluate(async () => {
		const modulesPath = '/src/lib/stores/modules.svelte.ts', settingsPath = '/src/lib/stores/settings.svelte.ts';
		const { modulesStore } = await import(/* @vite-ignore */ modulesPath), { settingsStore } = await import(/* @vite-ignore */ settingsPath);
		settingsStore.setProviderConfig('openai', { apiKey: 'browser-test-only' });
		await modulesStore.setModuleSettings('consciousness', { activeProvider: 'openai', activeModel: 'gpt-4o-mini' });
		await modulesStore.setModuleEnabled('consciousness', true);
	});
	let behavior: 'hold' | 'timeout' = 'hold', held = 0; const hold = { release: () => {} };
	await page.route('**/api/chat', async (route) => {
		if (behavior === 'hold') { held += 1; await new Promise<void>((resolve) => { hold.release = resolve; }); try { await route.abort(); } catch { /* fetch canceled */ } }
		else { await new Promise<void>((resolve) => setTimeout(resolve, 16_500)); try { await route.abort(); } catch { /* timed out */ } }
	});
	await fireEvent(page, 'one_week_anniversary');
	const scene = page.getByRole('dialog', { name: 'One Week Together', exact: true });
	await expect(scene).toBeVisible();
	await expect(scene.getByRole('status', { name: 'Hana is writing', exact: true })).toBeVisible();
	const continueButton = scene.getByRole('button', { name: 'Continue', exact: true });
	await expect(continueButton).toBeDisabled();
	await expect.poll(() => held).toBe(1);
	expect.soft(await scene.evaluate((el) => el.contains(document.activeElement))).toBe(true);
	await scene.locator('.scene-content').click();
	await expect(scene.getByRole('status', { name: 'Hana is writing', exact: true })).toBeVisible();
	await scene.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(scene).toHaveCount(0);
	hold.release();
	await page.waitForTimeout(250);
	await expect(scene).toHaveCount(0);
	expect(await readDismissed(page, 'one_week_anniversary')).toBe(true);
	behavior = 'timeout';
	await fireEvent(page, 'first_long_conversation');
	const fallback = page.getByRole('dialog', { name: 'Long Conversation', exact: true });
	await expect(fallback).toBeVisible();
	await expect(fallback.getByRole('status', { name: 'Hana is writing', exact: true })).toBeVisible();
	const fallbackContinue = fallback.getByRole('button', { name: 'Continue', exact: true });
	await expect(fallbackContinue).toBeVisible();
	await expect(fallbackContinue).toBeEnabled({ timeout: 30_000 });
	await expect(fallbackContinue).toBeFocused();
	await expect(fallback.getByText("You know, I just realized we've talked quite a bit now.", { exact: false })).toBeVisible();
});
