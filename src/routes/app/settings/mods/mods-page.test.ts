import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';

import { WAKE_BARGE_IN_MOD_ID } from '../../../../lib/services/platform/wake-barge-in.ts';

const PAGE = fileURLToPath(new URL('./+page.svelte', import.meta.url));
const STT = fileURLToPath(new URL('../../../../lib/components/settings/SttSettings.svelte', import.meta.url));
const MOD_SETTINGS_FORM = fileURLToPath(new URL('../../../../lib/components/mod-host/ModSettingsForm.svelte', import.meta.url));

interface AstNode {
	type: string;
	start: number;
	end: number;
	[key: string]: any;
}

function walk(node: unknown, visit: (node: AstNode, ancestors: AstNode[]) => void, ancestors: AstNode[] = []) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) {
		for (const child of node) walk(child, visit, ancestors);
		return;
	}
	const current = node as AstNode;
	const visitable =
		typeof current.type === 'string' && typeof current.start === 'number' && typeof current.end === 'number';
	if (visitable) visit(current, ancestors);
	const nextAncestors = visitable ? [...ancestors, current] : ancestors;
	for (const [key, value] of Object.entries(current)) {
		if (key === 'parent' || key === 'loc' || key === 'metadata' || key === 'name_loc') continue;
		if (value && typeof value === 'object') walk(value, visit, nextAncestors);
	}
}

test('Wake Word mod card is the only place with the wake barge-in switch', () => {
	const source = readFileSync(PAGE, 'utf8');
	const ast = parse(source, { modern: true }) as unknown as AstNode;
	const switches: Array<{ node: AstNode; ancestors: AstNode[] }> = [];
	walk(ast, (node, ancestors) => {
		if (node.type === 'Component' && node.name === 'Switch') switches.push({ node, ancestors });
	});
	assert.equal(switches.length, 1, 'exactly one switch on the Mods page');
	const { node, ancestors } = switches[0]!;
	const ifBlock = [...ancestors].reverse().find((item) => item.type === 'IfBlock');
	assert.ok(ifBlock, 'the switch is inside an explicit mod card condition');
	assert.equal(
		source.slice(ifBlock.test.start, ifBlock.test.end).trim(),
		'mod.id === WAKE_BARGE_IN_MOD_ID'
	);
	const eachBlock = [...ancestors].reverse().find((item) => item.type === 'EachBlock');
	assert.ok(eachBlock, 'the switch lives inside the mod card loop');
	assert.match(source.slice(eachBlock.expression.start, eachBlock.expression.end), /snapshot\?\.mods/);

	const attributes = new Map<string, string>();
	for (const attribute of node.attributes) {
		if (attribute.type !== 'Attribute') continue;
		attributes.set(attribute.name, source.slice(attribute.value.start, attribute.value.end).trim());
	}
	assert.equal(attributes.get('checked'), '{wakeBargeIn.enabled}');
	assert.match(attributes.get('onchange') ?? '', /wakeBargeIn\.setEnabled/);
	assert.equal(attributes.get('label'), '{m.wake_barge_in_label()}');

	const conditionSource = source.slice(ifBlock.start, ifBlock.end);
	assert.match(conditionSource, /class="setting-row"/);
	assert.match(conditionSource, /class="setting-info"/);
	assert.match(conditionSource, /class="setting-label">\{m\.wake_barge_in_label\(\)\}/);
	assert.match(conditionSource, /class="setting-desc">\{m\.wake_barge_in_desc\(\)\}/);
	assert.equal((source.match(/wakeBargeIn\.listen\(\)/g) ?? []).length, 1);
	assert.equal(WAKE_BARGE_IN_MOD_ID, 'modora.wake');

	const style = source.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
	assert.ok(!style.includes('setting-row'), 'no new row CSS');
	assert.ok(!style.includes('wake'), 'no new wake card CSS');
	assert.ok(!style.includes('alert'), 'no new alert CSS');
});

test('STT settings contain no wake barge-in control or copy', () => {
	const source = readFileSync(STT, 'utf8');
	for (const token of ['wakeBargeIn', 'wake_barge_in', 'stt_wake_barge_in', 'Switch']) {
		assert.ok(!source.includes(token), token);
	}
});

test('visible Wake Word toggle texts live only in both message catalogs', () => {
	const catalogs = Object.fromEntries(
		['en', 'ja'].map((locale) => [
			locale,
			JSON.parse(
				readFileSync(new URL(`../../../../../messages/${locale}.json`, import.meta.url), 'utf8')
			) as Record<string, string>
		])
	);
	for (const locale of ['en', 'ja']) {
		for (const key of ['wake_barge_in_label', 'wake_barge_in_desc', 'wake_barge_in_enable_unsaved', 'wake_barge_in_off_unsaved']) {
			assert.match(catalogs[locale]![key] ?? '', /\S/, `${locale} ${key}`);
		}
		for (const key of ['stt_wake_barge_in_title', 'stt_wake_barge_in_label', 'stt_wake_barge_in_desc']) {
			assert.equal(catalogs[locale]![key], undefined, `${locale} ${key}`);
		}
	}
	const page = readFileSync(PAGE, 'utf8');
	const stt = readFileSync(STT, 'utf8');
	for (const locale of ['en', 'ja']) {
		for (const key of ['wake_barge_in_label', 'wake_barge_in_desc', 'wake_barge_in_enable_unsaved', 'wake_barge_in_off_unsaved']) {
			const visible = catalogs[locale]![key]!;
			assert.ok(!page.includes(visible), `page must not embed ${locale} ${key}`);
			assert.ok(!stt.includes(visible), `STT must not embed ${locale} ${key}`);
		}
	}
});

test('Wake Word card reuses the existing Mods alert for unsaved warnings', () => {
	const source = readFileSync(PAGE, 'utf8');
	assert.match(source, /<p role="alert">\{error\}<\/p>/, 'existing Mods error alert preserved');
	assert.match(source, /\{#if wakeBargeIn\.warning\}<p role="alert">\{wakeBargeIn\.warning === 'remove' \? m\.wake_barge_in_off_unsaved\(\) : m\.wake_barge_in_enable_unsaved\(\)\}<\/p>\{\/if\}/);
});

test('Mods page header hosts the refresh action as a compact secondary button', () => {
	const source = readFileSync(PAGE, 'utf8');
	const header = source.match(/<header class="page-header[^"]*">[\s\S]*?<\/header>/)?.[0] ?? '';
	assert.match(header, /class="btn btn-sm btn-secondary"[^>]*onclick=\{refresh\}[^>]*>Refresh<\/button>/);
});

test('Mod card uses a status badge and a separated lifecycle action row', () => {
	const source = readFileSync(PAGE, 'utf8');
	assert.match(source, /class="ui-badge mod-status"/);
	assert.match(source, /class="mod-lifecycle"/);
	assert.match(source, /class="btn btn-sm btn-ghost mod-uninstall"/);
});

test('Boolean mod settings render as a row with a switch-style toggle', () => {
	const source = readFileSync(MOD_SETTINGS_FORM, 'utf8');
	const row = source.match(/<label class="setting-row mod-setting-row">[\s\S]*?<\/label>/)?.[0] ?? '';
	assert.match(row, /class="setting-info"/);
	assert.match(row, /class="settings-toggle"/);
	assert.match(row, /type="checkbox"/);
});
