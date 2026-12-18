import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { STORAGE_INVENTORY, listClearTargets } from './storage-inventory.ts';

const SRC = fileURLToPath(new URL('../../', import.meta.url));

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === 'paraglide' ? [] : sourceFiles(path);
		return /\.(ts|svelte)$/.test(name) && !name.endsWith('.test.ts') ? [path] : [];
	});
}

test('every localforage store and localStorage key in the inventory is a clear target', () => {
	const keys = [
		...Object.values(STORAGE_INVENTORY.localStorage),
		`${STORAGE_INVENTORY.localStorageModulePrefix}vision`,
		'someone-elses-key'
	];
	const targets = listClearTargets(keys);
	assert.deepEqual(
		targets.localforage.map((s) => s.name).sort(),
		Object.values(STORAGE_INVENTORY.localforage).map((s) => s.name).sort()
	);
	assert.deepEqual(targets.localStorage.sort(), keys.filter((k) => k !== 'someone-elses-key').sort());
});

test('clear targets ignore legacy utsuwa- keys and keep colorMode', () => {
	const legacy = ['utsuwa-settings', 'utsuwa-module-vision', 'utsuwa-db', 'utsuwa-'];
	const targets = listClearTargets([
		...legacy,
		'modora-settings',
		'modora-module-vision',
		'colorMode',
		'someone-elses-key'
	]);
	assert.deepEqual(targets.localStorage.sort(), [
		'colorMode',
		'modora-module-vision',
		'modora-settings'
	]);
});

// Owned target names: every persisted namespace key is a Modora key, while colorMode stays.
const EXPECTED_INVENTORY = {
	indexedDb: 'modora-db',
	localforage: {
		vrm: { name: 'modora-vrm', storeName: 'models' },
		keepsakes: { name: 'modora-keepsakes', storeName: 'images' },
		backgrounds: { name: 'modora-backgrounds', storeName: 'images' },
		animations: { name: 'modora-animations', storeName: 'files' }
	},
	localStorage: {
		settings: 'modora-settings',
		modsDeveloperMode: 'modora-mods-developer-mode',
		wakeBargeIn: 'modora-wake-barge-in',
		mcp: 'modora-mcp-v1',
		display: 'modora-display',
		animations: 'modora-animations',
		overlayPosition: 'modora-overlay-position',
		overlaySize: 'modora-overlay-size',
		overlayLocked: 'modora-overlay-locked',
		imagePrivacyAck: 'modora-image-privacy-ack',
		imageSearchTool: 'modora-image-search-tool-v1',
		legacyPersonaCards: 'modora-persona-cards',
		legacyPersonaActiveId: 'modora-persona-active-id',
		colorMode: 'colorMode'
	},
	localStorageModulePrefix: 'modora-module-',
	broadcast: {
		character: 'modora-character-state',
		reminders: 'modora-reminders',
		memory: 'modora-memory',
		images: 'modora-images'
	}
} as const;

test('storage inventory owns the Modora target names and keeps colorMode unchanged', () => {
	assert.deepEqual(STORAGE_INVENTORY, EXPECTED_INVENTORY);
	for (const key of Object.values(STORAGE_INVENTORY.localStorage)) {
		assert.ok(key.startsWith('modora-') || key === 'colorMode', key);
	}
});

// A store that names its own storage bypasses the inventory, and Clear All Data
// would miss it. Strings that merely look like keys (event names, ids) are listed.
const NOT_STORAGE = new Set(['modora-logo', 'modora-open-character-settings', 'modora-open-settings']);

test('no source file names a store or storage key outside the inventory', () => {
	const offenders: string[] = [];
	for (const file of sourceFiles(SRC)) {
		if (file.endsWith('storage-inventory.ts')) continue;
		const text = readFileSync(file, 'utf8');
		if (/createInstance\(\s*\{\s*name:\s*['"`]/.test(text)) offenders.push(`${file}: createInstance literal`);
		if (/localStorage\.setItem\(\s*['"`]/.test(text)) offenders.push(`${file}: setItem literal`);
		for (const [, literal] of text.matchAll(/['"`]((?:modora|utsuwa)-[\w-]+)['"`]/g)) {
			if (literal.startsWith('utsuwa-')) offenders.push(`${file}: old namespace ${literal}`);
			else if (!NOT_STORAGE.has(literal)) offenders.push(`${file}: ${literal}`);
		}
	}
	assert.deepEqual(offenders, []);
});
