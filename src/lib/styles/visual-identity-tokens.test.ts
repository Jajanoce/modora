import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const theme = readFileSync(new URL('./app-theme.css', import.meta.url), 'utf8');
const controls = readFileSync(new URL('./app-controls.css', import.meta.url), 'utf8');
const global = readFileSync(new URL('../../app.css', import.meta.url), 'utf8').replace(/^@import[^;]+;/gm, '');
const palette = [
	['--color-bg', '#F3F2EE', '#1A1A18'],
	['--color-surface', '#FFFFFF', '#2A2A27'],
	['--color-screen', '#F3F2EE', '#353530'],
	['--z-paper', '#FFFFFF', '#2A2A27'],
	['--z-stage', '#F3F2EE', '#1A1A18'],
	['--z-hi', '#F3F2EE', '#353530'],
	['--z-side', '#EDEBE5', '#1F1F1D'],
	['--z-plate', '#B8B3A4', '#3A3933'],
	['--z-flap', '#E4E1D8', '#45443F'],
	['--color-text', '#161615', '#ECEAE4'],
	['--color-text-muted', '#55524B', '#A8A59B'],
	['--color-line', 'RGBA(22,22,21,.16)', 'RGBA(236,234,228,.09)'],
	['--z-ink', '#161615', '#CFCBC2'],
	['--z-shadow', '#161615', '#3A3933'],
	['--color-key-signal-edge', '#A82D04', '#A82D04'],
	['--color-action', '#161615', '#ECEAE4'],
	['--color-on-action', '#FFFFFF', '#2A2A27'],
	['--color-focus', '#161615', '#FF6E38'],
	['--seal-field', '#161615', '#FF5A1F'],
	['--seal-ink', '#161615', '#161615'],
	['--seal-paper', '#F3F2EE', '#F3F2EE'],
	['--seal-cup', '#FF5A1F', '#FFFFFF'],
	['--seal-plate', '#161615', '#ECEAE4'],
	['--seal-katakana', '#A82D04', '#FF6E38']
];

function tokens(css: string, selector: string) {
	const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter(([, head]) => head.replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector);
	assert.ok(rules.length, `Missing CSS selector: ${selector}`);
	return new Map(rules.flatMap(([, , body]) => [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)]
			.map(([, name, value]) => [name, value.trim()] as const)));
}

function luminance(hex: string) {
	assert.match(hex, /^#[0-9a-f]{6}$/i);
	return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
		const s = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
		return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
	}, 0);
}

const lightSelector = 'html:has(.app, .overlay-app)';
const darkSelector = 'html.dark:has(.app, .overlay-app)';
const day = tokens(theme, lightSelector);

for (const [family, weights] of [['Rubik', ['400 700']], ['JetBrains Mono', ['500', '600', '700', '800']]] as const) {
	test(`${family}: required normal weights use local font files and swap`, () => {
		const faces = [...`${global}\n${theme}`.matchAll(/@font-face\s*\{([^{}]*)\}/g)]
			.map(([, body]) => new Map([...body.matchAll(/([\w-]+):\s*([^;]+);/g)]
				.map(([, name, value]) => [name, value.trim()])))
			.filter((face) => face.get('font-family')?.replace(/['"]/g, '') === family);
		assert.deepEqual(faces.map((face) => face.get('font-weight')).sort(), [...weights]);
		for (const face of faces) {
			assert.equal(face.get('font-display'), 'swap');
			assert.equal(face.get('font-style'), 'normal');
			const src = face.get('src')?.match(/^url\(['"]?(\/fonts\/[\w./-]+\.(?:woff2|ttf))['"]?\) format\(['"](?:woff2|truetype)['"]\)$/);
			assert.ok(src, `${family} must use a same-origin font asset`);
			assert.ok(readFileSync(new URL(`../../../static${src[1]}`, import.meta.url)).length > 0);
		}
	});
}

test('the app theme maps sans and mono to the approved typography stacks', () => {
	assert.equal(day.get('--font-ui'), 'Rubik, system-ui, "Segoe UI", sans-serif');
	assert.equal(day.get('--font-display'), '"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, monospace');
	assert.equal(day.get('--font-sans'), 'var(--font-ui)');
	assert.equal(day.get('--font-mono'), 'var(--font-display)');
});
for (const [mode, overrides] of [['Día', day], ['Noche', tokens(theme, darkSelector)]] as const) {
	const active = new Map([...day, ...overrides]);
	function color(name: string): string {
		const value = active.get(name);
		assert.ok(value, `Missing ${name}`);
		const alias = /^var\((--[\w-]+)\)$/.exec(value);
		return alias ? color(alias[1]) : value.toUpperCase();
	}

	test(`${mode}: approved palette and compatibility aliases`, () => {
		for (const [name, light, dark] of palette) assert.equal(color(name), mode === 'Día' ? light : dark, name);
		if (mode === 'Día') assert.notEqual(color('--selection-bg'), color('--bg-primary'), 'Selected tab needs a distinct fill');
		for (const [alias, canonical] of Object.entries({
			'--bg-page': '--color-bg', '--bg-primary': '--color-surface',
			'--text-primary': '--color-text', '--text-secondary': '--color-text-muted',
			'--accent': '--color-signal', '--accent-contrast': '--color-on-signal',
			'--accent-text': '--color-signal-text', '--t3-focus': '--color-focus'
		})) assert.equal(color(alias), color(canonical), alias);
	});

	test(`${mode}: text, state and focus contrast`, () => {
		const success = color('--color-success');
		function contrast(fore: string, back: string, minimum = 4.5) {
			const levels = [luminance(fore), luminance(back)].sort((a, b) => b - a);
			assert.ok((levels[0] + .05) / (levels[1] + .05) >= minimum, `${fore} on ${back} needs ${minimum}:1`);
		}
		contrast(color('--color-on-signal'), color('--color-signal'));
		contrast(color('--color-on-action'), color('--color-action'));
		contrast(color('--color-error-text'), color('--color-error-bg'));
		contrast(color('--color-error-contrast'), color('--color-error-fill'));
		for (const surface of ['--color-bg', '--color-surface', '--color-screen', '--z-side', '--z-chat-panel']) {
			for (const text of ['--color-text-muted', '--color-error-text']) {
				contrast(color(text), color(surface));
			}
			contrast(color('--color-signal-text'), color(surface));
			contrast(success, color(surface));
			contrast(color('--color-focus'), color(surface), 3);
			contrast(color('--z-ink'), color(surface), 3);
		}
	});
}

test('shared fields and open dropdowns retain the Definitiva focus ring', () => {
	const rule = controls.match(/[^{}]*\.ui-select-trigger[^{}]*\.settings-field[^{}]*:focus-visible[^{}]*\{([^{}]*)\}/);
	assert.ok(rule, 'Missing shared field focus rule');
	assert.match(rule[1], /outline:\s*var\(--z-focus-width\) solid var\(--color-focus\);/);
	assert.match(rule[1], /outline-offset:\s*var\(--z-focus-offset\);/);
	assert.match(rule[0], /\.ui-select-trigger[^{}]*\[data-state='open'\]/);
	for (const token of ['--z-focus-width', '--z-focus-offset']) assert.equal(day.get(token), '3px');
});

// Only unconditional, flat rules are relevant to these recipe assertions.
function readControlRules(css: string) {
	const flat = css.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/@media[^{}]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
	return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, head, body], order) => {
		// Commas inside functional pseudo-classes or attributes are not list separators.
		const selectors: string[] = [];
		let depth = 0;
		let start = 0;
		for (const token of head.matchAll(/"[^"]*"|'[^']*'|[()[\],]/g)) {
			if (token[0] === '(' || token[0] === '[') depth++;
			if (token[0] === ')' || token[0] === ']') depth--;
			if (depth === 0 && token[0] === ',') {
				selectors.push(head.slice(start, token.index));
				start = token.index + 1;
			}
		}
		selectors.push(head.slice(start));
		const declarations = new Map([...body.matchAll(/([\w-]+)\s*:\s*([^;]+)(?:;|$)/g)]
			.map(([, key, value]) => [key, value.trim()]));
		return selectors.map((selector) => ({ selector: selector.trim(), order, declarations }));
	});
}

const controlRules = readControlRules(controls);

test('recipe oracle splits inline lists, preserves nested commas and applies later equal-specificity rules', () => {
	const rules = readControlRules(`
		.a, .b:not(.c, .d) { color : red; opacity: 1 }
		/* Ignore .a { color: pink } */
		@media (pointer: coarse) { .a { color: green } }
		.a { color: blue }
	`);
	assert.deepEqual(rules.map(({ selector }) => selector), ['.a', '.b:not(.c, .d)', '.a']);
	const declarations = new Map(rules.filter(({ selector }) => selector === '.a')
		.flatMap(({ declarations }) => [...declarations]));
	assert.equal(declarations.get('color'), 'blue');
	assert.equal(declarations.get('opacity'), '1');
});

function recipe(selector: string, properties: Record<string, string>) {
	const matching = controlRules.filter((rule) => rule.selector === selector);
	assert.ok(matching.length, `Missing recipe: ${selector}`);
	const declarations = new Map(matching.flatMap((rule) => [...rule.declarations]));
	for (const [key, value] of Object.entries(properties)) assert.equal(declarations.get(key), value, `${selector} ${key}`);
}

test('ZBtn has three tones, two sizes, and enabled-only hover and press', () => {
	recipe('.z-btn', { background: 'var(--z-paper)', color: 'var(--color-text)', padding: '9px 18px',
		'font-size': '14px', 'font-weight': '700', 'box-shadow': 'var(--z-shadow-raised)',
		transition: 'transform 80ms ease-out, box-shadow 80ms ease-out' });
	recipe('.z-btn--signal', { background: 'var(--color-signal)', color: 'var(--color-on-signal)' });
	recipe('.z-btn--ink', { background: 'var(--color-action)', color: 'var(--color-on-action)' });
	recipe('.z-btn--small', { padding: '4px 12px', 'font-size': '13px' });
	recipe('.z-btn', { 'user-select': 'none', '-webkit-user-select': 'none' });
	recipe('a.z-btn', { 'text-decoration': 'none' });
	recipe('a.z-btn:hover:not(:disabled)', { 'text-decoration': 'none' });
	recipe('.z-btn:hover:not(:disabled)', {
		background: 'var(--control-hover)',
		'border-color': 'var(--btn-hover-edge)',
		'text-decoration': 'none'
	});
	recipe('.z-btn--signal:hover:not(:disabled)', { background: 'var(--color-signal)' });
	recipe('.z-btn--ink:hover:not(:disabled)', { background: 'var(--color-action)' });
	recipe('.z-btn:disabled', { cursor: 'not-allowed' });
	recipe('.z-btn:active:not(:disabled)', { 'box-shadow': 'none', transform: 'translate(3px, 3px)' });
	assert.match(controls, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.z-btn\s*\{\s*transition: none;/);
});

test('chat bubbles share a neutral paper frame; only the user modifier paints signal', () => {
	recipe('.z-chat-bubble', { padding: '10px 14px', border: '1px solid var(--z-ink)', 'border-radius': '0',
		background: 'var(--z-paper)', color: 'var(--color-text)', font: '400 13.5px/1.5 var(--font-ui)' });
	const base = new Map(controlRules.filter(({ selector }) => selector === '.z-chat-bubble')
		.flatMap(({ declarations }) => [...declarations]));
	assert.equal(base.get('box-shadow'), undefined);
	recipe('.z-chat-bubble--user', { background: 'var(--color-signal)', 'border-color': '#ECEAE4', color: '#161615',
		'font-weight': '700', 'box-shadow': 'var(--sh-btn)' });
	recipe('.z-chat-bubble--modora', { '--bubble-fold-size': '14px', 'padding-right': '20px',
		background: 'transparent', 'border-color': 'transparent', 'box-shadow': 'none' });
});

test('Day user bubbles take the ink edge while Night keeps the shared light rim', () => {
	recipe('html:not(.dark):has(.app, .overlay-app) .z-chat-bubble--user', { 'border-color': 'var(--edge)' });
});

test('fields, numbers, chips and numbered cards use softened edges instead of hard ink', () => {
	recipe('.z-btn', { border: '1px solid var(--btn-edge)', 'border-radius': 'var(--z-radius)' });
	for (const selector of ['.z-field__input', '.z-num', '.z-chip']) {
		recipe(selector, { border: '1px solid var(--in-edge)', 'border-radius': 'var(--z-radius)' });
	}
	recipe('.z-card', { border: 'var(--z-stroke-width) solid var(--btn-edge)', 'border-radius': 'var(--z-radius)' });
	recipe('.z-field__label', { font: '700 11px/1.3 var(--font-display)', color: 'var(--color-text-muted)' });
	recipe('.z-field__input', { font: '500 13px/1.3 var(--font-display)', padding: '8px 10px', background: 'var(--z-hi)' });
	recipe('.z-num', { 'min-width': '30px', font: '800 12px/1.3 var(--font-display)', background: 'var(--z-hi)' });
	recipe('.z-num--active', { background: 'var(--color-signal)', color: 'var(--color-on-signal)' });
	recipe('.z-chip', { font: '800 11px/1.3 var(--font-display)', padding: '4px 10px', background: 'var(--z-hi)', 'box-shadow': '2px 2px 0 var(--z-shadow)' });
	recipe('.z-chip__indicator', { width: '9px', height: '9px', border: '1px solid currentColor' });
	recipe('.z-chip[aria-pressed="true"]', { background: 'var(--color-signal)', color: 'var(--color-on-signal)' });
	recipe('.z-chip[aria-pressed="true"] .z-chip__indicator', { background: 'currentColor' });
	recipe('.z-card', { background: 'var(--z-paper)', padding: '14px 16px 16px', position: 'relative' });
	recipe('.z-card__heading', { font: '800 12px/1.3 var(--font-display)', 'text-transform': 'uppercase' });
});

test('the status switch uses the rectangular V3 button edge and --sh-btn relief', () => {
	recipe('.z-stamp', {
		border: '1px solid var(--btn-edge)',
		'box-shadow': 'var(--sh-btn)',
		'clip-path': 'none',
		filter: 'none',
		background: 'transparent',
		font: '700 26px/1.1 var(--font-ui)'
	});
	recipe('.z-stamp__shadow', { filter: 'none' });
	recipe('.z-stamp__frame', { padding: '0', background: 'transparent', 'clip-path': 'none' });
	recipe('.z-stamp__face', { 'clip-path': 'none', background: 'var(--z-hi)' });
	recipe('.z-stamp[role="switch"][aria-checked="true"] .z-stamp__face', { background: 'var(--color-signal)', color: 'var(--color-on-signal)' });
	recipe('.z-stamp[role="switch"][aria-checked="true"] .z-stamp__dot', { background: 'currentColor' });
	assert.doesNotMatch(controls, /--sh-stamp|--z-stamp-cut/);
	for (const { selector, declarations } of controlRules) {
		if (!selector.includes('.z-stamp')) continue;
		assert.doesNotMatch(declarations.get('clip-path') ?? '', /polygon/, selector);
	}
});

test('native threshold range and new buttons use the shared keyboard ring', () => {
	recipe('.z-thr input[type="range"]', { 'accent-color': 'var(--color-signal)' });
	recipe('.z-thr__value', { font: '800 15px/1.3 var(--font-display)' });
	for (const selector of ['.z-btn', '.z-field__input', '.z-chip', '.z-stamp']) {
		recipe(`${selector}:focus-visible`, { outline: 'var(--z-focus-width) solid var(--color-focus)', 'outline-offset': 'var(--z-focus-offset)' });
	}
});

test('the threshold focus ring wins over the legacy range outline reset only inside .z-thr', () => {
	// Match the competing input selectors; both :has() alternatives contribute one class.
	const candidates = controlRules.filter(({ selector }) =>
		/^(?:html:has\(\.app, \.overlay-app\) )?(?:\.z-thr )?input\[type="range"\]:focus-visible$/.test(selector));
	function winner(inThreshold: boolean, property: string) {
		return candidates.filter(({ selector, declarations }) =>
			(inThreshold || !selector.includes('.z-thr')) && declarations.has(property))
			.map(({ selector, declarations, order }) => ({
				value: declarations.get(property), order,
				classes: 2 + Number(selector.includes(':has(')) + Number(selector.includes('.z-thr')),
				types: 1 + Number(selector.startsWith('html'))
			})).sort((a, b) => b.classes - a.classes || b.types - a.types || b.order - a.order)[0]?.value;
	}
	assert.equal(winner(false, 'outline'), 'none');
	assert.equal(winner(true, 'outline'), 'var(--z-focus-width) solid var(--color-focus)');
	assert.equal(winner(true, 'outline-offset'), 'var(--z-focus-offset)');
});

test('the coarse-pointer chip target overrides the 24px base target', () => {
	recipe('.z-chip', { 'min-height': '24px' });
	const base = /(?:^|\n)\.z-chip\s*\{[^{}]*min-height:\s*24px;/.exec(controls);
	const coarse = /@media \(pointer: coarse\)\s*\{\s*[^{}]*\.z-chip\b[^{}]*\{[^{}]*min-height:\s*44px;/.exec(controls);
	assert.ok(base && coarse && coarse.index > base.index, 'Coarse chip rule must follow the compact base recipe');
});

test('base quarters use the approved fill and ring opacities', () => {
	recipe('.z-quarter__fill', { fill: 'var(--color-text)', 'fill-opacity': '0.07' });
	recipe('.z-quarter__ring', { stroke: 'var(--color-text)', 'stroke-opacity': '0.30' });
});

test('hot quarter paint stays behind card content regardless of markup order', () => {
	recipe('.z-card', { isolation: 'isolate' });
	recipe('.z-quarter--hot .z-quarter__fill', { fill: 'var(--color-signal)', 'fill-opacity': '1' });
	recipe('.z-quarter--hot .z-quarter__ring', { stroke: 'var(--z-ink)', 'stroke-opacity': '1' });
	recipe('.z-card .z-deco', { 'z-index': '0' });
	for (const selector of ['.z-card__heading', '.z-card__body']) {
		recipe(selector, { position: 'relative', 'z-index': '1' });
	}
});

test('rules have a solid 2px divider and a 6px/4px dashed row variant', () => {
	recipe('.z-rule', { width: 'var(--z-stroke-width)', background: 'var(--z-ink)' });
	recipe('.z-rule--dashed', { height: 'var(--z-stroke-width)',
		background: 'repeating-linear-gradient(to right, color-mix(in srgb, var(--color-text) 35%, transparent) 0 6px, transparent 6px 10px)' });
});

for (const [part, geometry] of [
	['Quarter', [/radius = 92/, /class:z-quarter--hot=\{hot\}/,
		/class="z-quarter__fill" cx="0" cy="0" r=\{radius\}/,
		/class="z-quarter__ring" cx="0" cy="0" r=\{innerRadius \?\? radius \* 0\.67\}/]],
	['Rings', [/ringGeometry\(count, step\)/, /geometry\.radii as radius/, /cx="0" cy="0" r=\{radius\}/, /alpha = 0\.22/, /stroke-opacity=\{alpha\}/,
		/width=\{geometry\.size\}/, /height=\{geometry\.size\}/, /viewBox="0 0 \{geometry\.size\} \{geometry\.size\}"/]]
] as const) {
	test(`Z${part}: corner-origin geometry is hidden from assistive technology and pointer hit tests`, () => {
		const markup = readFileSync(new URL(`../components/visual-identity/Z${part}.svelte`, import.meta.url), 'utf8');
		for (const pattern of [/aria-hidden="true"/, /focusable="false"/, /cx="0" cy="0"/, ...geometry]) assert.match(markup, pattern);
		recipe('.z-deco', { 'pointer-events': 'none', position: 'absolute' });
		const transforms = { tl: 'none', tr: 'scaleX(-1)', bl: 'scaleY(-1)', br: 'scale(-1)' };
		for (const corner of ['tl', 'tr', 'bl', 'br'] as const) {
			recipe(`.z-deco--${corner}`, { transform: transforms[corner] });
		}
	});
}

function componentStyle(path: string) {
	const source = readFileSync(new URL(path, import.meta.url), 'utf8');
	const style = source.match(/<style>([\s\S]*?)<\/style>/);
	assert.ok(style, `Missing style block: ${path}`);
	return style[1];
}

for (const path of [
	'../components/chat/BottomChatBar.svelte',
	'../components/display/WakeLockIndicator.svelte',
	'../../routes/overlay/+page.svelte',
	'../../routes/app/settings/persona/AvatarGallery.svelte',
	'../components/onboarding/steps/AvatarStep.svelte'
]) {
	test(`${path}: signal foreground uses the readable role, not the fill`, () => {
		const style = componentStyle(path);
		assert.doesNotMatch(style, /[;{]\s*(?:color|fill|stroke):[^;}]*var\(\s*--accent\s*[,)]/);
		assert.match(style, /[;{]\s*(?:color|fill|stroke):\s*var\(--color-signal-text\);/);
	});
}

for (const [path, focus] of [
	['../../routes/app/settings/+layout.svelte', /\.settings-search:focus-within/],
	['../components/chat/ChatInput.svelte', /\.input-wrapper:focus-within/]
] as const) {
	test(`${path}: focus uses the Definitiva ring instead of an accent wash`, () => {
		const rules = [...componentStyle(path).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter(([, selectors]) => focus.test(selectors));
		assert.ok(rules.length, 'Missing focus rule');
		for (const [, , body] of rules) {
			assert.match(body, /outline:\s*var\(--z-focus-width\) solid var\(--color-focus\);/);
			assert.match(body, /outline-offset:\s*var\(--z-focus-offset\);/);
			assert.doesNotMatch(body, /var\(--accent(?:-muted)?\)/);
		}
	});
}

test('live runtime states use readable signal text and a filled dot; crashed uses error text', () => {
	recipe('.z-runtime__status', { color: 'var(--color-text)' });
	const live = ".z-runtime__status:is([data-state='running'], [data-state='listening'], [data-state='capturing'])";
	recipe(live, { color: 'var(--color-signal-text)' });
	recipe(`${live} .z-runtime__dot`, { background: 'currentColor' });
	recipe(".z-runtime__status[data-state='crashed']", { color: 'var(--color-error-text)' });
});

const v3Palette = [
	["--l0","#F3F2EE","#1A1A18"],
	["--l1","#EDEBE5","#1F1F1D"],
	["--l2","#FFFFFF","#2A2A27"],
	["--l3","#F3F2EE","#353530"],
	["--l4","#E4E1D8","#45443F"],
	["--ink","#161615","#ECEAE4"],
	["--ink-2","#55524B","#A8A59B"],
	["--ink-3","#7F7B72","#7C796F"],
	["--edge","#161615","#3C3B36"],
	["--in-edge","#161615","RGBA(236,234,228,.16)"],
	["--hairline","RGBA(22,22,21,.16)","RGBA(236,234,228,.09)"],
	["--plate","#B8B3A4","#3A3933"],
	["--seam","#161615","#0A0A09"],
	["--color-signal","#FF5A1F","#FF5A1F"],
	["--color-on-signal","#161615","#111110"],
	["--color-signal-text","#C03A07","#FF7A47"],
	["--ok","#0A8F5B","#34D399"],
	["--ok-text","#06684A","#34D399"],
	["--danger","#D93829","#D93829"],
	["--danger-edge","#161615","#8E2018"],
	["--on-danger","#FFFFFF","#FFFFFF"]
];

for (const [index, mode] of ['Día', 'Noche'].entries()) {
	test(`T9a ${mode}: exact V3 token matrix`, () => {
		const active = new Map([...day, ...(index ? tokens(theme, darkSelector) : day)]);
		for (const [name, light, dark] of v3Palette) {
			assert.equal(active.get(name)?.toUpperCase(), index ? dark : light, name);
		}
	});
}

const compact = (value: string) => value.replace(/\s+/g, '').toUpperCase();
const v32SharedTokens = [
	['--signal', 'var(--color-signal)'], ['--signal-hi', '#FF6E38'],
	['--on-signal', 'var(--color-on-signal)'], ['--signal-text', 'var(--color-signal-text)'],
	['--focus', 'var(--color-focus)'],
	['--o-btn', '3px'], ['--o-card', '5px'], ['--chat-frame-color', 'var(--z-ink)'],
	['--fs-page', '30px'], ['--fs-page-sub', '13.5px'], ['--fs-section', '12px'], ['--fs-label', '10px'],
	['--fs-meta', '9.5px'], ['--fs-row', '13px'], ['--fs-desc', '12px'], ['--fs-body', '13px'],
	['--sidebar-w', '236px'], ['--chat-col-max', '740px'], ['--chat-pad', '24px'], ['--sbw', '6px'],
	['--companion-gutter', '1rem'], ['--chat-measure', '42rem'], ['--chat-gutter-divisor', '4'], ['--chat-dock-width', '50vw'],
	['--grid', 'var(--z-grid)'], ['--grid-2', 'var(--z-grid-2)'], ['--menu-drop', 'var(--z-menu-drop)'],
	['--scrim-ink', 'var(--z-scrim-ink)'], ['--scrim-a', 'var(--z-scrim-a)']
] as const;
const v32ThemeTokens = [
	['--btn-edge', '#161615', '#3C3B36'], ['--act-edge', '#161615', '#FF5A1F'],
	['--hover-tint', 'rgba(22,22,21,.06)', 'rgba(236,234,228,.06)'],
	['--ok-bg', '#E3F3EB', 'rgba(52,211,153,.12)'], ['--error-surface', '#FCEBEC', '#301214'],
	['--error-text', '#C10007', '#FF777A'], ['--thumb-edge', '#161615', '#070706'], ['--thumb-sh', '#161615', '#030302'],
	['--sb1', '#E9E6DE', '#252421'], ['--sb2', '#E5E1D7', '#2A2A26'], ['--sb3', '#E0DCCF', '#30302B'], ['--sb4', '#DAD5C5', '#383731'],
	['--sb-line', 'rgba(22,22,21,.06)', 'rgba(255,255,255,.04)'],
	['--cv1', '#EEECE6', '#20201D'], ['--cv2', '#E9E6DD', '#262622'], ['--cv3', '#E3E0D4', '#2D2D28'],
	['--cv4', '#DCD7C8', '#36352F'], ['--cv5', '#D4CEBB', '#403E37'],
	['--cv-line', 'rgba(22,22,21,.07)', 'rgba(255,255,255,.045)']
] as const;

for (const [index, mode] of ['Día', 'Noche'].entries()) {
	test(`V32-1 ${mode}: global V3.2 token matrix`, () => {
		const active = new Map([...day, ...(index ? tokens(theme, darkSelector) : day)]);
		for (const [name, value] of v32SharedTokens) {
			assert.equal(compact(active.get(name) ?? ''), compact(value), name);
		}
		for (const [name, light, dark] of v32ThemeTokens) {
			assert.equal(compact(active.get(name) ?? ''), compact(index ? dark : light), name);
		}
	});

	test(`V32-1 ${mode}: shared aliases and approved Night contrast overrides resolve`, () => {
		const active = new Map([...day, ...(index ? tokens(theme, darkSelector) : day)]);
		function color(name: string): string {
			const value = active.get(name);
			assert.ok(value, `Missing ${name}`);
			const alias = /^var\((--[\w-]+)\)$/.exec(value.trim());
			return alias ? color(alias[1]) : value.toUpperCase();
		}
		assert.equal(color('--signal'), '#FF5A1F');
		assert.equal(color('--signal-hi'), '#FF6E38');
		assert.equal(color('--focus'), index ? '#FF6E38' : '#161615');
		assert.equal(color('--on-signal'), index ? '#111110' : '#161615');
		assert.equal(color('--signal-text'), index ? '#FF7A47' : '#C03A07');
		assert.equal(color('--btn-edge'), index ? '#3C3B36' : '#161615');
		assert.equal(color('--act-edge'), index ? '#FF5A1F' : '#161615');
		assert.equal(color('--chat-frame-color'), index ? '#CFCBC2' : '#161615');
	});
}

const settingsPage = readFileSync(new URL('../../routes/app/settings/settings-page.css', import.meta.url), 'utf8');
test('V32-1 Settings consumes the shared V3.2 aliases without local duplicates', () => {
	for (const token of ['--sb1', '--sb2', '--sb3', '--sb4', '--cv1', '--cv2', '--cv3', '--cv4', '--cv5', '--sb-line', '--btn-edge', '--act-edge']) {
		assert.doesNotMatch(settingsPage, new RegExp(`(?:^|[\\s{;])${token}\\s*:`), `${token} should come from the shared theme`);
	}
	assert.match(settingsPage, /\.settings-layout\s*\{[^}]*--cv-line:\s*var\(--sb-line\);/);
});

const stageArcs = readFileSync(new URL('../components/visual-identity/ZStageArcs.svelte', import.meta.url), 'utf8');
test('V32-1 stage arcs add the 8x4 orange mark at x228 y296', () => {
	assert.match(stageArcs, /<rect class="orange-arc" x="228" y="296" width="8" height="4" fill="#FF5A1F" fill-opacity="\.7" \/>/);
});

const toolbarSource = readFileSync(new URL('../components/ui/TopRightButtons.svelte', import.meta.url), 'utf8');
test('V32-1 Companion toolbar uses sh-seg relief and act-edge states', () => {
	const style = toolbarSource.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
	assert.match(style, /\.top-toolbar :global\(\.toolbar-icon\)\s*\{[^}]*border:\s*1px solid var\(--btn-edge\);[^}]*box-shadow:\s*var\(--sh-seg\);/);
	assert.match(style, /\.top-toolbar :global\(\.toolbar-icon:hover\),[\s\S]*?border-color:\s*var\(--act-edge\);[\s\S]*?color:\s*var\(--on-signal\);/);
});

test('V32-1 App info toolbar control exposes its title', () => {
	const button = /<button[^\n]*aria-label="App info"[^\n]*/.exec(toolbarSource)?.[0] ?? '';
	assert.match(button, /title="App info"/);
});

const modsPage = readFileSync(new URL('../../routes/app/settings/mods/+page.svelte', import.meta.url), 'utf8');
test('H5 secondary buttons take btn-edge; primary uses the per-theme edge and danger stays', () => {
	assert.match(theme, /html:has\(\.app, \.overlay-app\) \.btn-secondary \{\s*background: var\(--control-bg\);\s*border-color: var\(--btn-edge\);\s*color: var\(--text-primary\);/);
	assert.match(theme, /html:has\(\.app, \.overlay-app\) \.btn-primary \{\s*background: var\(--accent\);\s*border-color: var\(--primary-edge\);/);
	assert.match(theme, /html:has\(\.app, \.overlay-app\) \.btn-danger \{[^}]*border-color: var\(--danger-edge\);/);
});

test('H5 settings and control frames drop hard z-ink borders', () => {
	assert.match(controls, /html:has\(:is\(\.z-settings-services, \.z-settings-detail\) \.ui-select-trigger\[data-state='open'\]\) \.ui-select-content,[\s\S]*?border: 1px solid var\(--in-edge\);/);
	assert.doesNotMatch(controls.replace(/\.z-chat-bubble\s*\{[^}]*\}/, ''), /solid var\(--z-ink\)/);
	recipe('.z-chat-bubble', { border: '1px solid var(--z-ink)' });
	assert.doesNotMatch(settingsPage, /solid var\(--z-ink\)/);
	assert.match(settingsPage, /:is\(\.z-settings-services, \.z-settings-detail\) \.ui-switch::before \{\s*border: 1px solid var\(--switch-edge\);/);
	assert.match(settingsPage, /:is\(\.z-settings-services, \.z-settings-detail\) \.ui-switch\[data-state='checked'\]::before \{\s*border-color: var\(--switch-on-edge\);\s*background: var\(--switch-on-track\);/);
	assert.match(settingsPage, /:is\(\.z-settings-services, \.z-settings-detail\) \.ui-switch-thumb \{\s*border: 0;/);
	assert.match(settingsPage, /\.z-settings-services \.llm-advanced-params \{[^}]*border: 1px solid var\(--in-edge\);/);
	assert.match(settingsPage, /\.z-settings-developer \.section > h3::before \{[^}]*border: 1px solid var\(--in-edge\);/);
	assert.match(settingsPage, /html:has\(\.app\) :is\(\.z-settings-detail, \.z-character-dialog\) \.btn-primary \{\s*border-color: var\(--primary-edge\);/);
	assert.match(settingsPage, /html:has\(\.app\) :is\(\.z-settings-detail, \.z-character-dialog\) \.btn-danger \{\s*border-color: var\(--danger-edge\);/);
});

test('Mods and stamp controls use a 1px settings edge and keep danger text distinct', () => {
	const style = modsPage.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
	assert.match(style, /\.mods-page :global\(\.z-btn\)\s*\{[^}]*border:\s*1px solid var\(--btn-edge\);/);
	assert.doesNotMatch(style, /z-stamp-cut|--z-cut|clip-path:\s*polygon/);
	assert.doesNotMatch(style, /\.mod-lifecycle \.z-stamp__frame\s*\{[^}]*padding:\s*1px/);
	assert.match(style, /\.mod-lifecycle \.z-stamp__face\s*\{[^}]*padding:\s*5px 10px;[^}]*gap:\s*6px;/);
	assert.match(style, /\.mod-lifecycle \.mod-uninstall\s*\{[^}]*color:\s*var\(--color-error-text\);[^}]*border-color:\s*var\(--color-error-text\);/);
	assert.match(style, /\.mod-lifecycle \.mod-uninstall:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--color-error-bg\);[^}]*color:\s*var\(--color-error-text\);[^}]*border-color:\s*var\(--color-error-text\);/);
});

const dayOnlySelector = 'html:not(.dark):has(.app, .overlay-app)';
const dayShadows = {
	'--sh-card': '5px 5px 0 0 var(--plate), 6px 6px 0 0 var(--seam)',
	'--sh-btn': '3px 3px 0 0 var(--plate), 4px 4px 0 0 var(--seam)',
	'--sh-seg': '2px 2px 0 0 var(--plate), 3px 3px 0 0 var(--seam)',
	'--sh-act': '3px 3px 0 0 var(--plate), 4px 4px 0 0 var(--seam)'
} as const;
const nightShadows = {
	'--sh-card': '5px 5px 0 0 var(--plate)',
	'--sh-btn': '3px 3px 0 0 var(--plate)',
	'--sh-seg': '2px 2px 0 0 var(--plate)',
	'--sh-act': '3px 3px 0 0 var(--plate)'
} as const;

function resolved(map: Map<string, string>, name: string): string {
	const value = map.get(name);
	assert.ok(value, `Missing ${name}`);
	const alias = /^var\((--[\w-]+)\)$/.exec(value.trim());
	return alias ? resolved(map, alias[1]) : value;
}

test('H6 shadow tokens are defined per theme, not in the shared block', () => {
	for (const name of Object.keys(dayShadows)) assert.equal(day.get(name), undefined, name);
	const dayOnly = tokens(theme, dayOnlySelector);
	const nightOnly = tokens(theme, darkSelector);
	for (const [name, value] of Object.entries(dayShadows)) {
		assert.equal(compact(dayOnly.get(name) ?? ''), compact(value), name);
		assert.doesNotMatch(dayOnly.get(name) ?? '', /inset/);
	}
	for (const [name, value] of Object.entries(nightShadows)) {
		assert.equal(compact(nightOnly.get(name) ?? ''), compact(value), name);
		assert.doesNotMatch(nightOnly.get(name) ?? '', /--seam|inset/);
	}
});

test('H6 Day and Night edges, primary edge and switch tokens stay independent', () => {
	const dayTheme = new Map([...day, ...tokens(theme, dayOnlySelector)]);
	const nightTheme = new Map([...day, ...tokens(theme, darkSelector)]);
	assert.equal(dayTheme.get('--primary-edge'), '#161615');
	assert.equal(nightTheme.get('--primary-edge'), 'var(--accent)');
	assert.equal(resolved(dayTheme, '--switch-track').toUpperCase(), '#F3F2EE');
	assert.equal(resolved(dayTheme, '--switch-thumb').toUpperCase(), '#55524B');
	assert.equal(dayTheme.get('--switch-edge'), '#161615');
	assert.equal(dayTheme.get('--switch-on-track'), 'var(--signal)');
	assert.equal(dayTheme.get('--switch-on-edge'), 'var(--act-edge)');
	assert.equal(dayTheme.get('--switch-on-thumb'), 'var(--on-signal)');
	assert.equal(nightTheme.get('--switch-track'), 'var(--l3)');
	assert.equal(nightTheme.get('--switch-thumb'), 'var(--ink-2)');
	assert.equal(nightTheme.get('--switch-edge'), 'var(--in-edge)');
	assert.equal(nightTheme.get('--switch-on-track'), 'var(--signal)');
	assert.equal(nightTheme.get('--switch-on-edge'), 'var(--act-edge)');
	assert.equal(nightTheme.get('--switch-on-thumb'), 'var(--on-signal)');
	assert.equal(dayTheme.get('--sh-stamp'), undefined);
	assert.equal(nightTheme.get('--sh-stamp'), undefined);
	assert.doesNotMatch(theme, /--sh-stamp/);
	assert.equal(dayTheme.get('--bubble-seam'), 'var(--seam)');
	assert.equal(nightTheme.get('--bubble-seam'), 'transparent');
	assert.equal(dayTheme.get('--check-edge'), '#161615');
	assert.equal(nightTheme.get('--check-edge'), 'var(--ink-2)');
	assert.equal(resolved(dayTheme, '--edge').toUpperCase(), '#161615');
	assert.equal(resolved(nightTheme, '--in-edge').toUpperCase(), 'RGBA(236,234,228,.16)');
});

test('H6 Settings controls drop the z-ink layer and consume the per-theme tokens', () => {
	const switchStyle = componentStyle('../components/ui/Switch.svelte');
	assert.match(switchStyle, /background:\s*var\(--switch-track, var\(--bg-tertiary\)\)/);
	assert.match(switchStyle, /border:\s*1px solid var\(--switch-edge, var\(--border-light, currentColor\)\)/);
	assert.match(switchStyle, /background:\s*var\(--switch-on-track, var\(--accent\)\)/);
	assert.match(switchStyle, /border-color:\s*var\(--switch-on-edge, var\(--accent\)\)/);
	assert.match(switchStyle, /background:\s*var\(--switch-thumb, var\(--text-secondary\)\)/);
	assert.match(switchStyle, /background:\s*var\(--switch-on-thumb, var\(--accent-contrast\)\)/);
	assert.match(controls, /input\[type='checkbox'\]\.settings-toggle \{[^}]*border:\s*1px solid var\(--switch-edge\);[^}]*background:\s*var\(--switch-track\);/);
	assert.match(controls, /input\[type='checkbox'\]\.settings-toggle::before \{[^}]*background:\s*var\(--switch-thumb\);/);
	assert.match(controls, /input\[type='checkbox'\]\.settings-toggle:checked \{[^}]*background:\s*var\(--switch-on-track\);[^}]*border-color:\s*var\(--switch-on-edge\);/);
	assert.match(controls, /input\[type='checkbox'\]\.settings-toggle:checked::before \{[^}]*background:\s*var\(--switch-on-thumb\);/);
	assert.match(controls, /html :is\(\.z-settings-services, \.z-settings-detail\) :is\(\.ui-select-trigger, \.dropdown-trigger, \.model-dropdown-trigger, \.settings-field, \.z-field__input\) \{\s*border: 1px solid var\(--in-edge\);/);
	recipe('.z-stamp', { border: '1px solid var(--btn-edge)', 'box-shadow': 'var(--sh-btn)', filter: 'none', 'clip-path': 'none' });
	recipe('.z-stamp__shadow', { filter: 'none' });
	assert.match(controls, /\.z-chat-bubble--modora \.z-bubble-seam \{[^}]*background-color:\s*var\(--bubble-seam\);/);
	const controlSelector = /\.z-field__input|\.z-btn|\.ui-select-content|\.dropdown-content|\.model-dropdown-content|settings-toggle|\[type=['"]checkbox['"]\]|\[type=['"]radio['"]\]|\.ui-switch|\.z-stamp/;
	for (const [name, css] of [
		['settings-page', settingsPage],
		['controls', controls],
		['modal', readFileSync(new URL('./modora-modal.css', import.meta.url), 'utf8')]
	] as const) {
		for (const [, head, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
			if (!controlSelector.test(head)) continue;
			assert.doesNotMatch(body, /var\(--z-ink\)/, `${name} ${head.trim()} still uses --z-ink`);
		}
	}
	assert.doesNotMatch(settingsPage, /settings-toggle[^}]*var\(--z-ink\)/);
	assert.match(settingsPage, /input:is\(\[type='checkbox'\], \[type='radio'\]\):not\(\.settings-toggle\) \{\s*border: 1px solid var\(--in-edge\);/);
	assert.match(settingsPage, /html:has\(\.app\) \.settings-layout \.z-btn:disabled:not\(\.btn-danger\) \{[^}]*opacity:\s*1;[^}]*color:\s*var\(--ink-2\);[^}]*background:\s*var\(--l3\);[^}]*border-color:\s*var\(--in-edge\);/);
	const developer = readFileSync(new URL('../../routes/app/settings/developer/+page.svelte', import.meta.url), 'utf8');
	assert.match(developer, /\.sq-check \.box \{[^}]*border:\s*1px solid var\(--check-edge\);/);
	assert.doesNotMatch(developer, /\.sq-check \.box \{[^}]*solid var\(--ink\)/);
});
