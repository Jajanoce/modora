import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const component = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

const glyphs = {
	photo: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.6"/>',
	overlay: '<rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/>',
	camera: '<rect x="3" y="6" width="13" height="12"/><path d="M16 10l5-3v10l-5-3"/>',
	chat: '<path d="M3 4h18v13H9l-5 4v-4H3z"/>',
	attach: '<path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14 7.5"/>',
	monitor: '<rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/>',
	x: '<path d="M5 5l14 14M19 5L5 19"/>',
	menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
	gear: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
	trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
	bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z"/><path d="M10 21h4"/>',
	info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
	cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
	power: '<path d="M12 3v9"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/>',
	sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
	moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
	brain: '<path d="M12 4.5A3 3 0 0 0 9 7.5a3.2 3.2 0 0 0-2.2 5.4A3.2 3.2 0 0 0 9 18.6a3 3 0 0 0 3 1.4V4.5z"/><path d="M12 4.5a3 3 0 0 1 3 3 3.2 3.2 0 0 1 2.2 5.4A3.2 3.2 0 0 1 15 18.6a3 3 0 0 1-3 1.4"/>',
	image: '<rect x="3" y="4" width="18" height="16"/><circle cx="8.5" cy="9" r="1.5"/><path d="M3 17l5.5-5 4 3.5 3.5-3L21 16"/>'
};

test('ModoraIcon implements the V3.2 sprite defaults, props, fallback and accessibility', () => {
	const source = component('ModoraIcon.svelte');
	assert.match(source, /size = 18/);
	assert.match(source, /strokeWidth = 1\.8/);
	assert.match(source, /color = 'currentColor'/);
	assert.match(source, /class: className = ''/);
	assert.match(source, /viewBox="0 0 24 24"/);
	assert.match(source, /fill="none"/);
	assert.match(source, /stroke=\{color\}/);
	assert.match(source, /stroke-width=\{strokeWidth\}/);
	assert.match(source, /stroke-linecap="square"/);
	assert.match(source, /stroke-linejoin="miter"/);
	assert.match(source, /aria-hidden="true"/);
	assert.match(source, /focusable="false"/);
	assert.match(source, /data-icon=\{name\}/);
	assert.match(source, /class=\{className \? `ic \$\{className\}` : 'ic'\}/);
	assert.match(source, /MODORA_GLYPHS\[name\] \?\? MODORA_GLYPHS\.info/);
	for (const [name, markup] of Object.entries(glyphs)) {
		assert.ok(source.includes(markup), `missing ${name} glyph`);
	}
	assert.ok(source.includes('fill="currentColor" stroke="none"'), 'github stays filled');
});

test('Icon maps V3.2 glyphs, keeps overrides/fallback/brand and excludes ambiguous legacy camera', () => {
	const source = component('Icon.svelte');
	assert.match(source, /import ModoraIcon, \{ MODORA_GLYPHS \} from '\.\/ModoraIcon\.svelte';/);
	assert.match(source, /strokeWidth = 1\.8/);
	assert.match(source, /video:\s*'camera'/);
	assert.match(source, /paperclip:\s*'attach'/);
	assert.match(source, /'message-circle':\s*'chat'/);
	assert.match(source, /settings:\s*'gear'/);
	assert.match(source, /legacyNames = new Set\(\['camera'\]\)/);
	assert.match(source, /name === 'github'[\s\S]*?fill=\{color\}/);
	assert.match(source, /icons\[name\] \?\? CircleHelpIcon/);
	assert.match(source, /<ModoraIcon[^>]*\{size\}[^>]*\{strokeWidth\}[^>]*\{color\}[^>]*class=\{className\}/s);
	assert.match(source, /stroke-width=\{strokeWidth\} stroke-linecap="square" stroke-linejoin="miter"/);
});
