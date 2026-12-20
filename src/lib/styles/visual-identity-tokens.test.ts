import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const theme = readFileSync(new URL('./app-theme.css', import.meta.url), 'utf8');
const global = readFileSync(new URL('../../app.css', import.meta.url), 'utf8').replace(/^@import[^;]+;/gm, '');
const palette = [
	['--color-bg', '#F4F2ED', '#131312'],
	['--color-surface', '#FAF9F6', '#1D1D1B'],
	['--color-screen', '#FAF9F6', '#232321'],
	['--z-paper', '#FAF9F6', '#1D1D1B'],
	['--z-stage', '#FAF9F6', '#1D1D1B'],
	['--z-hi', '#F4F2ED', '#232321'],
	['--z-side', '#EAE7E0', '#1D1D1B'],
	['--z-plate', '#EAE7E0', '#1D1D1B'],
	['--z-flap', '#DAD8D1', '#2C2C29'],
	['--color-text', '#161615', '#ECEAE4'],
	['--color-text-muted', '#55534E', '#9A9891'],
	['--color-line', '#DAD8D1', '#2C2C29'],
	['--z-ink', '#161615', '#CFCBC2'],
	['--z-shadow', '#161615', '#050505'],
	['--color-signal', '#FF5A1F', '#FF5A1F'],
	['--color-on-signal', '#161615', '#131312'],
	['--color-signal-text', '#A82D04', '#FF6E38'],
	['--color-key-signal-edge', '#A82D04', '#A82D04'],
	['--color-action', '#161615', '#ECEAE4'],
	['--color-on-action', '#FAF9F6', '#131312'],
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
		const success = (mode === 'Día' ? tokens(global, ':root') : overrides).get('--color-success');
		assert.ok(success, `${mode}: missing --color-success in the theme rule`);
		function contrast(fore: string, back: string, minimum = 4.5) {
			const levels = [luminance(fore), luminance(back)].sort((a, b) => b - a);
			assert.ok((levels[0] + .05) / (levels[1] + .05) >= minimum, `${fore} on ${back} needs ${minimum}:1`);
		}
		contrast(color('--color-on-signal'), color('--color-signal'));
		contrast(color('--color-on-action'), color('--color-action'));
		contrast(color('--color-error-text'), color('--color-error-bg'));
		contrast(color('--color-error-contrast'), color('--color-error-fill'));
		for (const surface of ['--color-bg', '--color-surface', '--color-screen', '--z-side']) {
			for (const text of ['--color-text-muted', '--color-signal-text', '--color-error-text']) {
				contrast(color(text), color(surface));
			}
			contrast(success, color(surface));
			contrast(color('--color-focus'), color(surface), 3);
			contrast(color('--z-ink'), color(surface), 3);
		}
	});
}

test('shared fields and open dropdowns retain the Definitiva focus ring', () => {
	const controls = readFileSync(new URL('./app-controls.css', import.meta.url), 'utf8');
	const rule = controls.match(/[^{}]*\.ui-select-trigger[^{}]*\.settings-field[^{}]*:focus-visible[^{}]*\{([^{}]*)\}/);
	assert.ok(rule, 'Missing shared field focus rule');
	assert.match(rule[1], /outline:\s*var\(--z-focus-width\) solid var\(--color-focus\);/);
	assert.match(rule[1], /outline-offset:\s*var\(--z-focus-offset\);/);
	assert.match(rule[0], /\.ui-select-trigger[^{}]*\[data-state='open'\]/);
	for (const token of ['--z-focus-width', '--z-focus-offset']) assert.equal(day.get(token), '3px');
});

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
