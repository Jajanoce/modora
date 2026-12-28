import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

// S4 computed-style audit. Port is playwright.config.ts (5188); never 5173.
// Switch contrast threshold: WCAG 2.2 non-text 3:1 between the thumb fill and the
// track fill. A thumb whose own border is at least 1px and also ≥ 3:1 against the
// track satisfies the same bar. Do not lower this if a control fails.
// Screenshots: set H6_AUDIT_SHOT_DIR to an absolute directory. The owner review
// path is /mnt/Datos-2TB/AI/Tools/utsuwa-modded/test-builds/custom-ui-2026-12-27/audit-h6.
// When H6_AUDIT_SHOT_DIR is unset, captures go to Playwright's testInfo.outputPath().
const MIN_SWITCH_CONTRAST = 3;
const SIGNAL = 'rgb(255, 90, 31)';
const DAY_SEAM = 'rgb(22, 22, 21)';
const NIGHT_SEAM = 'rgb(10, 10, 9)';
const DAY_EDGE = 'rgb(22, 22, 21)';

// Ordinals match src/routes/app/settings/+layout.svelte (01 Character … 11 Mods).
const sections = [
	{ id: 'character', ordinal: '01', path: '/app/settings/persona', heading: 'Character', shot: 'character' },
	{ id: 'display', ordinal: '02', path: '/app/settings/display', heading: 'Display', shot: 'display' },
	{ id: 'animations', ordinal: '03', path: '/app/settings/animations', heading: 'Animations', shot: 'animations' },
	{ id: 'llm-model', ordinal: '04', path: '/app/settings/llm', heading: 'LLM Model', shot: 'llm-model' },
	{ id: 'tts', ordinal: '05', path: '/app/settings/tts', heading: 'Text-to-Speech', shot: null },
	{ id: 'stt', ordinal: '06', path: '/app/settings/stt', heading: 'Voice Input', shot: null },
	{ id: 'mcp', ordinal: '07', path: '/app/settings/mcp', heading: 'MCP Servers', shot: null },
	{ id: 'memory', ordinal: '08', path: '/app/settings/memory', heading: 'Memory', shot: 'memory' },
	{ id: 'data', ordinal: '09', path: '/app/settings/data', heading: 'Data Management', shot: null },
	{ id: 'developer', ordinal: '10', path: '/app/settings/developer', heading: 'Developer Tools', shot: null },
	{ id: 'mods', ordinal: '11', path: '/app/settings/mods', heading: 'Mods', shot: 'mods' }
] as const;

type Mode = 'day' | 'night';
type AuditCounts = {
	buttons: number;
	primary: number;
	cards: number;
	switches: number;
	offSwitches: number;
	inputs: number;
	stamps: number;
	toggles: number;
	companionButtons: number;
};
type AuditReport = { failures: string[]; counts: AuditCounts };

async function installHost(page: Page) {
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
	await page.addInitScript(() => {
		localStorage.setItem('modora-mods-developer-mode', 'true');
		if (!location.pathname.startsWith('/app/settings/mods')) return;
		const mods = [{
			id: 'local.custom-ui', version: '2.1.0', active: false, kind: 'contribution',
			capabilities: [], settings: { enabled: false }, disabled: null,
			settingsSchema: { enabled: { type: 'boolean', default: false } },
			provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1760000000, approval: 'local' }
		}];
		Object.assign(window, {
			isTauri: true,
			__TAURI_INTERNALS__: {
				metadata: { currentWindow: { label: 'main' } },
				transformCallback: () => 1,
				async invoke(command: string) {
					if (command === 'plugin:event|listen') return 1;
					if (command === 'mod_host_list') return { revision: 4, mods: structuredClone(mods) };
					return undefined;
				}
			}
		});
	});
}

async function revealDetails(page: Page, open: boolean) {
	await page.evaluate((next) => {
		for (const details of document.querySelectorAll('details')) details.open = next;
	}, open);
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
}

async function audit(page: Page, mode: Mode): Promise<AuditReport> {
	return page.evaluate(({ mode, minContrast, daySeam, nightSeam, dayEdge }) => {
		const failures: string[] = [];
		const counts = { buttons: 0, primary: 0, cards: 0, switches: 0, offSwitches: 0, inputs: 0, stamps: 0, toggles: 0, companionButtons: 0 };
		const cards = '.z-card, .section, .memory-graph, .modal, .mod-card, .pkg-card, .flat-card, .advanced-card, .model-card, .server-card, .tool-card, .form-card, .speech-bubble, .board-card, .privacy-notice';
		const probes = document.createElement('div');
		probes.dataset.h6Probe = 'true';
		probes.className = 'z-settings-detail';
		probes.style.cssText = 'position:fixed;left:8px;top:8px;z-index:5;display:flex;gap:8px;';
		probes.innerHTML = '<button class="z-chip" type="button">chip</button><label class="pool-option"><input type="checkbox" checked>pool</label><button class="ui-tab" type="button" data-state="active">Tab</button><div class="segmented-control"><button type="button" aria-pressed="true">Seg</button></div>';
		document.body.append(probes);
		const probed = (el: Element) => !!el.closest('[data-h6-probe]');
		const buttonBorders = '.btn-primary, .btn-secondary, .z-btn';
		const probe = document.createElement('span');
		probe.style.color = 'var(--z-ink)';
		document.body.append(probe);
		const zInk = getComputedStyle(probe).color;
		probe.remove();

		const parse = (value: string) => {
			const match = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/);
			if (!match) return null;
			return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: match[4] === undefined ? 1 : Number(match[4]) };
		};
		const same = (value: string, expected: string) => {
			const left = parse(value);
			const right = parse(expected);
			if (!left || !right) return value === expected;
			return Math.abs(left.r - right.r) < 0.6 && Math.abs(left.g - right.g) < 0.6 && Math.abs(left.b - right.b) < 0.6 && Math.abs(left.a - right.a) < 0.02;
		};
		const channel = (value: number) => {
			const unit = value / 255;
			return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
		};
		const contrast = (fore: string, back: string) => {
			const fg = parse(fore);
			const bg = parse(back);
			if (!fg || !bg || fg.a === 0 || bg.a === 0) return 1;
			const over = {
				r: fg.r * fg.a + bg.r * (1 - fg.a),
				g: fg.g * fg.a + bg.g * (1 - fg.a),
				b: fg.b * fg.a + bg.b * (1 - fg.a)
			};
			const lum = (color: { r: number; g: number; b: number }) => 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
			const a = lum(over);
			const b = lum(bg);
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		};
		const visible = (el: Element) => {
			if (!(el instanceof HTMLElement) || !el.isConnected || el.closest('[hidden]')) return false;
			for (let node: Element | null = el; node; node = node.parentElement) {
				const style = getComputedStyle(node);
				if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
				if (Number(style.opacity) === 0) return false;
			}
			const box = el.getBoundingClientRect();
			return box.width >= 1 && box.height >= 1;
		};
		const labelOf = (el: Element) => {
			const text = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
			const classes = [...el.classList].slice(0, 4).map((name) => `.${name}`).join('');
			return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${classes}${text ? ` "${text}"` : ''}`;
		};
		const sides = (style: CSSStyleDeclaration) => (['Top', 'Right', 'Bottom', 'Left'] as const).map((side) => ({
			side: side.toLowerCase(),
			width: style.getPropertyValue(`border-${side.toLowerCase()}-width`),
			style: style.getPropertyValue(`border-${side.toLowerCase()}-style`),
			color: style.getPropertyValue(`border-${side.toLowerCase()}-color`)
		}));
		const transparentSide = (side: { width: string; color: string }) => {
			const width = Number.parseFloat(side.width);
			const color = parse(side.color);
			return !(width > 0) || !color || color.a === 0;
		};
		const layers = (value: string) => {
			if (!value || value === 'none') return [];
			const parts: string[] = [];
			let current = '';
			let depth = 0;
			for (const char of value) {
				if (char === '(') depth += 1;
				if (char === ')') depth -= 1;
				if (char === ',' && depth === 0) { parts.push(current.trim()); current = ''; }
				else current += char;
			}
			if (current.trim()) parts.push(current.trim());
			return parts;
		};
		const hasSeam = (value: string, seam: string) => [...value.matchAll(/rgba?\([^)]+\)/g)].some((match) => same(match[0], seam) && (parse(match[0])?.a ?? 0) > 0);
		const realShadow = (value: string) => layers(value).some((layer) => {
			const color = layer.match(/rgba?\([^)]+\)/)?.[0];
			if (color && (parse(color)?.a ?? 1) === 0) return false;
			return (layer.match(/-?\d+px/g) ?? []).some((offset) => Number.parseFloat(offset) !== 0);
		});
		const insetTop = (value: string) => layers(value).some((layer) => /inset/.test(layer) && /(?:^|\s)0px 1px 0px 0px(?:\s|$)/.test(layer));
		const shadowText = (el: Element) => {
			const style = getComputedStyle(el);
			const nested = el.matches('.z-stamp') ? el.querySelector('.z-stamp__shadow') : null;
			const filter = `${style.filter} ${nested ? getComputedStyle(nested).filter : ''}`;
			return { box: style.boxShadow, filter, text: `${style.boxShadow} ${filter}` };
		};

		const freeze = document.createElement('style');
		freeze.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
		document.head.append(freeze);
		const measureSwitch = (el: HTMLElement) => {
			counts.switches += 1;
			const thumbEl = el.querySelector('.ui-switch-thumb');
			const native = el instanceof HTMLInputElement;
			const previous = {
				state: el.getAttribute('data-state'),
				aria: el.getAttribute('aria-checked'),
				thumb: thumbEl?.getAttribute('data-state') ?? null,
				checked: native ? el.checked : null
			};
			const sample = (on: boolean) => {
				if (native) el.checked = on;
				else {
					el.setAttribute('data-state', on ? 'checked' : 'unchecked');
					el.setAttribute('aria-checked', on ? 'true' : 'false');
					thumbEl?.setAttribute('data-state', on ? 'checked' : 'unchecked');
				}
				const trackStyle = native ? getComputedStyle(el) : getComputedStyle(el, '::before');
				const thumbStyle = native ? getComputedStyle(el, '::before') : getComputedStyle(thumbEl ?? el);
				const track = trackStyle.backgroundColor;
				const thumb = thumbStyle.backgroundColor;
				const borderWidth = thumbStyle.borderTopWidth;
				const borderColor = thumbStyle.borderTopColor;
				const fill = contrast(thumb, track);
				const edge = Number.parseFloat(borderWidth) >= 1 ? contrast(borderColor, track) : 0;
				if (fill < minContrast && edge < minContrast) {
					failures.push(`${labelOf(el)} ${on ? 'ON' : 'OFF'} thumb/track contrast ${fill.toFixed(2)}:1 (border ${edge.toFixed(2)}:1, thumb ${thumb}, track ${track}); need ≥ ${minContrast}:1`);
				}
			};
			sample(false);
			sample(true);
			if (native && previous.checked !== null) el.checked = previous.checked;
			else {
				if (previous.state === null) el.removeAttribute('data-state');
				else el.setAttribute('data-state', previous.state);
				if (previous.aria === null) el.removeAttribute('aria-checked');
				else el.setAttribute('aria-checked', previous.aria);
				if (thumbEl) {
					if (previous.thumb === null) thumbEl.removeAttribute('data-state');
					else thumbEl.setAttribute('data-state', previous.thumb);
				}
			}
		};

		for (const el of document.querySelectorAll(buttonBorders)) {
			if (!visible(el)) continue;
			counts.buttons += 1;
			const bad = sides(getComputedStyle(el)).filter(transparentSide);
			if (bad.length) failures.push(`${labelOf(el)} transparent border ${bad.map((side) => `${side.side} ${side.width} ${side.color}`).join(', ')}`);
			if (el.classList.contains('btn-primary')) {
				counts.primary += 1;
				if (mode === 'day') {
					const pale = sides(getComputedStyle(el)).filter((side) => !(Number.parseFloat(side.width) >= 1) || !same(side.color, dayEdge) || (parse(side.color)?.a ?? 0) === 0);
					if (pale.length) failures.push(`${labelOf(el)} missing Day #161615 border ${pale.map((side) => `${side.side} ${side.width} ${side.color}`).join(', ')}`);
				}
			}
		}
		const shadowed = new Set<Element>();
		for (const el of document.querySelectorAll(`${cards}, button, [role="button"], .z-stamp, .z-stamp__shadow, .z-chip, .pool-option, .ui-tab, .toolbar-icon, .mic-btn, .split-btn, .input-wrapper, .mood-symbol, .stage-name`)) {
			if (!visible(el) || shadowed.has(el)) continue;
			shadowed.add(el);
			if (el.matches(cards) && !probed(el)) counts.cards += 1;
			const shadow = shadowText(el);
			const hasShadow = realShadow(shadow.box) || /drop-shadow\(/.test(shadow.filter);
			if (!hasShadow) continue;
			if (mode === 'day' && !hasSeam(shadow.text, daySeam)) failures.push(`${labelOf(el)} Day shadow missing --seam ${daySeam}: ${shadow.text}`);
			if (mode === 'night' && (hasSeam(shadow.text, nightSeam) || insetTop(shadow.box))) {
				failures.push(`${labelOf(el)} Night shadow has --seam or inset top layer: ${shadow.text}`);
			}
		}
		if (mode === 'night') {
			for (const el of document.querySelectorAll(`input, .ui-switch, input.settings-toggle, ${cards}`)) {
				if (!visible(el)) continue;
				if (el.matches('input')) counts.inputs += 1;
				const inked = [...sides(getComputedStyle(el)), ...sides(getComputedStyle(el, '::before'))].filter((side) => Number.parseFloat(side.width) > 0 && same(side.color, zInk));
				if (inked.length) failures.push(`${labelOf(el)} Night border is --z-ink ${zInk}: ${inked.map((side) => side.side).join(', ')}`);
			}
		}
		for (const el of document.querySelectorAll('.ui-switch, input.settings-toggle')) {
			if (!(el instanceof HTMLElement) || !visible(el) || probed(el)) continue;
			if (el.matches('input.settings-toggle')) counts.toggles += 1;
			const off = el instanceof HTMLInputElement ? !el.checked : el.getAttribute('data-state') !== 'checked' && el.getAttribute('aria-checked') !== 'true';
			if (off) counts.offSwitches += 1;
			measureSwitch(el);
		}
		const radiusOf = (el: Element) => {
			const style = getComputedStyle(el);
			return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].join('/');
		};
		const carrierOf = (stamp: Element) => {
			const nodes = [stamp, ...stamp.querySelectorAll('*')];
			return nodes.find((el) => realShadow(getComputedStyle(el).boxShadow))
				?? nodes.find((el) => /drop-shadow\(/.test(getComputedStyle(el).filter))
				?? stamp;
		};
		for (const stamp of document.querySelectorAll('.z-stamp')) {
			if (!visible(stamp) || probed(stamp)) continue;
			counts.stamps += 1;
			const rollback = [...(stamp.parentElement?.querySelectorAll(':scope > .z-btn') ?? [])]
				.find((el) => (el.textContent || '').replace(/\s+/g, ' ').trim() === 'Rollback');
			if (!rollback) {
				failures.push(`${labelOf(stamp)} has no neighbouring Rollback .z-btn`);
				continue;
			}
			const carrier = carrierOf(stamp);
			const stampShadow = getComputedStyle(carrier).boxShadow;
			const buttonShadow = getComputedStyle(rollback).boxShadow;
			if (stampShadow !== buttonShadow) {
				failures.push(`${labelOf(stamp)} box-shadow ${stampShadow} != Rollback ${buttonShadow}`);
			}
			const stampSides = sides(getComputedStyle(carrier));
			const buttonSides = sides(getComputedStyle(rollback));
			for (let index = 0; index < stampSides.length; index += 1) {
				const left = stampSides[index];
				const right = buttonSides[index];
				if (left.width !== right.width || left.style !== right.style || !same(left.color, right.color)) {
					failures.push(`${labelOf(stamp)} border-${left.side} ${left.width} ${left.style} ${left.color} != Rollback ${right.width} ${right.style} ${right.color}`);
				}
			}
			const stampRadius = radiusOf(carrier);
			const buttonRadius = radiusOf(rollback);
			const stampClip = getComputedStyle(carrier).clipPath;
			const buttonClip = getComputedStyle(rollback).clipPath;
			if (stampRadius !== buttonRadius || stampClip !== buttonClip || /polygon\(/.test(stampClip)) {
				failures.push(`${labelOf(stamp)} shape radius ${stampRadius} clip ${stampClip} != Rollback radius ${buttonRadius} clip ${buttonClip}`);
			}
			for (const node of [stamp, ...stamp.querySelectorAll('*')]) {
				const filter = getComputedStyle(node).filter;
				if (/drop-shadow\(/.test(filter)) failures.push(`${labelOf(node)} has filter drop-shadow: ${filter}`);
				const clip = getComputedStyle(node).clipPath;
				if (/polygon\(/.test(clip)) failures.push(`${labelOf(node)} clip-path polygon: ${clip}`);
			}
		}
		for (const el of document.querySelectorAll('.toolbar-icon, .mic-btn, .split-btn')) {
			if (visible(el) && !probed(el)) counts.companionButtons += 1;
		}
		freeze.remove();
		probes.remove();
		return { failures, counts };
	}, { mode, minContrast: MIN_SWITCH_CONTRAST, daySeam: DAY_SEAM, nightSeam: NIGHT_SEAM, dayEdge: DAY_EDGE });
}

async function shoot(page: Page, name: string) {
	const base = page.viewportSize() ?? { width: 1440, height: 1000 };
	for (let pass = 0; pass < 3; pass += 1) {
		const extra = await page.evaluate(() => {
			const scroller = document.querySelector('.settings-content');
			if (!scroller) return 0;
			return Math.ceil(scroller.scrollHeight - scroller.clientHeight);
		});
		if (extra <= 1) break;
		const current = page.viewportSize() ?? base;
		await page.setViewportSize({ width: current.width, height: Math.min(current.height + extra + 32, 8000) });
	}
	await page.evaluate(async () => {
		document.querySelector('.settings-content')?.scrollTo(0, 0);
		await document.fonts.ready;
	});
	const shotDir = process.env.H6_AUDIT_SHOT_DIR;
	if (shotDir) mkdirSync(shotDir, { recursive: true });
	const path = shotDir ? `${shotDir}/${name}.png` : test.info().outputPath(`${name}.png`);
	await page.screenshot({ path, fullPage: true, animations: 'disabled' });
	await page.setViewportSize(base);
	expect(statSync(path).size, path).toBeGreaterThan(1000);
}

async function shootStampZoom(page: Page, mode: Mode) {
	const row = page.locator('.mod-lifecycle').first();
	await row.scrollIntoViewIfNeeded();
	const shotDir = process.env.H6_AUDIT_SHOT_DIR;
	if (shotDir) mkdirSync(shotDir, { recursive: true });
	const path = shotDir ? `${shotDir}/mods-stamp-zoom-${mode}.png` : test.info().outputPath(`mods-stamp-zoom-${mode}.png`);
	const box = await row.boundingBox();
	if (!box) throw new Error(`mods stamp row has no box (${mode})`);
	const pad = 20;
	const client = await page.context().newCDPSession(page);
	try {
		const shot = await client.send('Page.captureScreenshot', {
			format: 'png',
			captureBeyondViewport: false,
			clip: {
				x: Math.max(0, box.x - pad),
				y: Math.max(0, box.y - pad),
				width: box.width + pad * 2,
				height: box.height + pad * 2,
				scale: 3
			}
		});
		writeFileSync(path, Buffer.from(shot.data, 'base64'));
	} finally {
		await client.detach();
	}
	expect(statSync(path).size, path).toBeGreaterThan(1000);
}

for (const mode of ['day', 'night'] as const) {
	test(`H6 audits Settings 01–11 and Companion in ${mode}`, async ({ page }) => {
		test.setTimeout(180_000);
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.emulateMedia({ colorScheme: mode === 'day' ? 'light' : 'dark', reducedMotion: 'reduce' });
		await installHost(page);
		await openApp(page);
		await expect(page.locator('html')).toHaveClass(mode === 'night' ? /dark/ : /^(?!.*\bdark\b)/);
		const totals = { buttons: 0, primary: 0, cards: 0, switches: 0, offSwitches: 0, inputs: 0, stamps: 0, toggles: 0, companionButtons: 0 };
		const failures: string[] = [];
		const surfaces = [{ id: 'companion', ordinal: '', path: '/app', heading: '', shot: null }, ...sections];
		for (const surface of surfaces) {
			await page.goto(surface.path);
			await waitForHydration(page);
			if (surface.heading) await expect(page.getByRole('heading', { name: surface.heading, exact: true })).toBeVisible();
			else await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
			if (surface.id === 'mods') await expect(page.getByRole('heading', { name: 'local.custom-ui', exact: true })).toBeVisible();
			if (surface.id === 'companion') await seedBotBubble(page, mode);
			await revealDetails(page, true);
			const report = await audit(page, mode);
			for (const failure of report.failures) failures.push(`${mode} ${surface.path}: ${failure}`);
			for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += report.counts[key];
			if (surface.id === 'mods') {
				expect(report.counts.stamps, 'Mods stamps').toBeGreaterThanOrEqual(1);
				expect(report.counts.toggles, 'Mods settings toggles').toBeGreaterThanOrEqual(1);
				expect(report.counts.cards, 'Mods cards').toBeGreaterThanOrEqual(1);
			}
			if (surface.id === 'animations') expect(report.counts.primary, 'Animations primary').toBeGreaterThanOrEqual(1);
			if (surface.id === 'display' || surface.id === 'llm-model' || surface.id === 'tts') {
				expect(report.counts.switches, `${surface.id} switches`).toBeGreaterThanOrEqual(1);
				expect(report.counts.offSwitches, `${surface.id} OFF switches`).toBeGreaterThanOrEqual(1);
			}
			if (surface.id === 'companion') expect(report.counts.companionButtons, 'Companion toolbar/composer buttons').toBeGreaterThanOrEqual(1);
			if (surface.shot) {
				if (surface.id !== 'mods') await revealDetails(page, false);
				await shoot(page, `${surface.shot}-${mode}`);
				if (surface.id === 'mods') await shootStampZoom(page, mode);
			}
		}
		expect(totals.buttons, 'visible themed buttons').toBeGreaterThan(0);
		expect(totals.primary, 'visible primary buttons').toBeGreaterThan(0);
		expect(totals.cards, 'visible cards').toBeGreaterThan(0);
		expect(totals.switches, 'visible switches').toBeGreaterThan(0);
		if (mode === 'night') expect(totals.inputs, 'visible inputs').toBeGreaterThan(0);
		expect(failures, failures.join('\n')).toEqual([]);
	});
}

async function seedBotBubble(page: Page, mode: Mode) {
	await page.evaluate(async () => {
		const displayPath = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ displayPath);
		displayStore.setChatDisplayMode('sidebar');
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ chatPath);
		chatStore.addMessage('assistant', 'H6 seam check.');
	});
	const seam = page.locator('.z-chat-bubble--modora .z-bubble-seam').first();
	await expect(seam).toBeVisible();
	const colors = await seam.evaluate((el) => {
		const bubble = el.closest('.z-chat-bubble--modora')!;
		const layer = getComputedStyle(el);
		const frame = getComputedStyle(bubble);
		return {
			background: layer.backgroundColor,
			bubble: `${frame.backgroundColor} ${frame.borderTopColor} ${frame.boxShadow} ${frame.filter} ${layer.backgroundColor}`
		};
	});
	if (mode === 'night') {
		expect(colors.background).toBe('rgba(0, 0, 0, 0)');
		expect(colors.bubble).not.toContain(NIGHT_SEAM);
	} else expect(colors.background).toBe(DAY_SEAM);
}

test('H6 Day and Night relief tokens isolate', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	const tokens = await page.evaluate(() => {
		const read = () => {
			const probe = document.createElement('div');
			probe.style.cssText = 'box-shadow: var(--sh-btn); border-top: 1px solid var(--primary-edge);';
			const card = document.createElement('div');
			card.style.boxShadow = 'var(--sh-card)';
			document.body.append(probe, card);
			const value = {
				btn: getComputedStyle(probe).boxShadow,
				card: getComputedStyle(card).boxShadow,
				edge: getComputedStyle(probe).borderTopColor
			};
			probe.remove();
			card.remove();
			return value;
		};
		const day = read();
		document.documentElement.classList.add('dark');
		const night = read();
		document.documentElement.classList.remove('dark');
		return { day, night, restored: read() };
	});
	expect(tokens.restored).toEqual(tokens.day);
	expect(tokens.night.btn).not.toBe(tokens.day.btn);
	expect(tokens.night.card).not.toBe(tokens.day.card);
	expect(tokens.night.edge).not.toBe(tokens.day.edge);
	for (const shadow of [tokens.night.btn, tokens.night.card]) {
		expect(shadow).not.toContain(NIGHT_SEAM);
		expect(shadow).not.toContain(DAY_SEAM);
	}
});

for (const mode of ['day', 'night'] as const) {
	test(`H6 disabled checked controls stay legible (${mode})`, async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: mode === 'day' ? 'light' : 'dark', reducedMotion: 'reduce' });
		await page.goto('/app/settings/display');
		await waitForHydration(page);
		await page.evaluate(() => {
			document.body.insertAdjacentHTML('beforeend', `
				<button class="ui-switch h6-disabled-on" type="button" disabled data-state="checked" aria-checked="true"><span class="ui-switch-thumb" data-state="checked"></span></button>
				<button class="ui-switch h6-disabled-off" type="button" disabled data-state="unchecked" aria-checked="false"><span class="ui-switch-thumb" data-state="unchecked"></span></button>
			`);
			document.querySelector('.settings-content')?.insertAdjacentHTML('beforeend', '<input class="h6-native-check" type="checkbox" checked disabled>');
		});
		const onTrack = await page.locator('.h6-disabled-on').evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
		expect(onTrack, 'disabled ON track').toBe(SIGNAL);
		const native = await page.locator('.h6-native-check').evaluate((el) => getComputedStyle(el).backgroundColor);
		expect(native, 'disabled checked checkbox').toBe(SIGNAL);
		const offContrast = await page.locator('.h6-disabled-off').evaluate((el) => {
			const parse = (value: string) => {
				const match = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
				return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
			};
			const channel = (value: number) => {
				const unit = value / 255;
				return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
			};
			const lum = (rgb: number[]) => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
			const thumb = lum(parse(getComputedStyle(el.querySelector('.ui-switch-thumb')!).backgroundColor));
			const track = lum(parse(getComputedStyle(el, '::before').backgroundColor));
			return (Math.max(thumb, track) + 0.05) / (Math.min(thumb, track) + 0.05);
		});
		expect(offContrast, 'disabled OFF thumb/track').toBeGreaterThanOrEqual(3);
		await page.goto('/app/settings/animations');
		await waitForHydration(page);
		const box = page.locator('.sq-check .box').first();
		await page.locator('.sq-check input').first().evaluate((el) => {
			if (!(el instanceof HTMLInputElement)) return;
			el.checked = true;
			el.disabled = true;
		});
		await expect(box).toHaveCSS('background-color', SIGNAL);
		await expect(box).toHaveCSS('opacity', '0.64');
	});
}
