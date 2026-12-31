import test from 'node:test';
import assert from 'node:assert/strict';

import { fullAvatarView, streamingReplyText } from './last-message.ts';

const msg = (id: string, role: 'user' | 'assistant' | 'system', content: string) => ({
	id,
	role,
	content
});

const state = (overrides: Partial<{ turnInFlight: boolean; isTyping: boolean; typingDotsVisible: boolean }> = {}) => ({
	turnInFlight: false,
	isTyping: false,
	typingDotsVisible: false,
	...overrides
});

test('fullAvatarView returns no entries without displayable messages', () => {
	assert.deepEqual(fullAvatarView([], state()), []);
	assert.deepEqual(fullAvatarView([msg('s1', 'system', 'note')], state()), []);
});

test('fullAvatarView returns the last two eligible messages, oldest above newest', () => {
	const messages = [
		msg('u0', 'user', 'zero'),
		msg('a0', 'assistant', 'reply zero'),
		msg('u1', 'user', 'one'),
		msg('a1', 'assistant', 'reply one'),
		msg('u2', 'user', 'latest')
	];
	assert.deepEqual(fullAvatarView(messages, state()), [
		{ key: 'assistant:u1:0', kind: 'reply', id: 'a1', content: 'reply one' },
		{ key: 'user:u2', kind: 'user', id: 'u2', content: 'latest' }
	]);
});

test('fullAvatarView selects the settled assistant reply without re-cleaning it', () => {
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', 'reply **kept**')];
	assert.deepEqual(fullAvatarView(messages, state()), [
		{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
		{ key: 'assistant:u1:0', kind: 'reply', id: 'a1', content: 'reply **kept**' }
	]);
});

test('fullAvatarView skips system notes and empty assistant placeholders', () => {
	const messages = [
		msg('u0', 'user', 'older'),
		msg('a0', 'assistant', 'older reply'),
		msg('u1', 'user', 'question'),
		msg('s1', 'system', 'internal'),
		msg('a1', 'assistant', '')
	];
	assert.deepEqual(fullAvatarView(messages, state()), [
		{ key: 'assistant:u0:0', kind: 'reply', id: 'a0', content: 'older reply' },
		{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' }
	]);
});

test('fullAvatarView keeps the last two committed messages during the typing delay', () => {
	const messages = [
		msg('u0', 'user', 'zero'),
		msg('a0', 'assistant', 'zero reply'),
		msg('u1', 'user', 'question')
	];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: false })),
		[
			{ key: 'assistant:u0:0', kind: 'reply', id: 'a0', content: 'zero reply' },
			{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' }
		]
	);
});

test('fullAvatarView adds Modora typing below the recent user once the indicator is due', () => {
	const messages = [
		msg('u0', 'user', 'zero'),
		msg('a0', 'assistant', 'zero reply'),
		msg('u1', 'user', 'question')
	];
	const typing = state({ turnInFlight: true, isTyping: true, typingDotsVisible: true });
	assert.deepEqual(fullAvatarView(messages, typing), [
		{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
		{ key: 'assistant:u1:0', kind: 'typing', id: null, content: '' }
	]);
	// The placeholder may not exist yet while the prompt is being built.
	assert.deepEqual(fullAvatarView([...messages, msg('a1', 'assistant', '')], typing), [
		{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
		{ key: 'assistant:u1:0', kind: 'typing', id: 'a1', content: '' }
	]);
});

test('fullAvatarView keeps stable keys from provisional typing through placeholder, streaming and final', () => {
	const user = msg('u1', 'user', 'question');
	const typing = state({ turnInFlight: true, isTyping: true, typingDotsVisible: true });
	const raw = '<thinking>oculto</thinking>Hola speak({"text":"bonito"})';
	const entries = [
		fullAvatarView([user], typing),
		fullAvatarView([user, msg('a1', 'assistant', '')], typing),
		fullAvatarView([user, msg('a1', 'assistant', raw)], typing),
		fullAvatarView([user, msg('a1', 'assistant', raw)], state({
			turnInFlight: true,
			isTyping: false,
			typingDotsVisible: false
		})),
		fullAvatarView([user, msg('a1', 'assistant', raw)], state())
	];
	for (const view of entries) {
		assert.equal(view.length, 2);
		assert.equal(view[0].key, 'user:u1');
		assert.equal(view[1].key, 'assistant:u1:0');
	}
	assert.deepEqual(entries[0][1], { key: 'assistant:u1:0', kind: 'typing', id: null, content: '' });
	assert.deepEqual(entries[1][1], { key: 'assistant:u1:0', kind: 'typing', id: 'a1', content: '' });
	assert.deepEqual(entries[2][1], {
		key: 'assistant:u1:0',
		kind: 'streaming',
		id: 'a1',
		content: 'Hola bonito'
	});
	assert.deepEqual(entries[3][1], {
		key: 'assistant:u1:0',
		kind: 'streaming',
		id: 'a1',
		content: 'Hola bonito'
	});
	assert.deepEqual(entries[4][1], {
		key: 'assistant:u1:0',
		kind: 'reply',
		id: 'a1',
		content: raw
	});
});

test('fullAvatarView shows clean streaming text before the typing indicator is visible', () => {
	const raw = '<thinking>oculto</thinking>Hola speak({"text":"bonito"})';
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', raw)];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: false })),
		[
			{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
			{ key: 'assistant:u1:0', kind: 'streaming', id: 'a1', content: 'Hola bonito' }
		]
	);
});

test('fullAvatarView keeps streaming through post-processing and settles on the clean reply', () => {
	const raw = 'Hola ```json\n{"mood_change":{"emotion":"happy"}}';
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', raw)];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: false, typingDotsVisible: false })),
		[
			{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
			{ key: 'assistant:u1:0', kind: 'streaming', id: 'a1', content: 'Hola' }
		]
	);
	assert.deepEqual(fullAvatarView(messages, state()), [
		{ key: 'user:u1', kind: 'user', id: 'u1', content: 'question' },
		{ key: 'assistant:u1:0', kind: 'reply', id: 'a1', content: raw }
	]);
});

test('fullAvatarView evicts the previous user and keeps Modora when the next user sends', () => {
	const settled = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'reply one')];
	const before = fullAvatarView(settled, state());
	const nextSend = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'reply one'), msg('u2', 'user', 'second')];
	const after = fullAvatarView(nextSend, state({ turnInFlight: true, isTyping: true, typingDotsVisible: false }));
	assert.deepEqual(after, [
		{ key: 'assistant:u1:0', kind: 'reply', id: 'a1', content: 'reply one' },
		{ key: 'user:u2', kind: 'user', id: 'u2', content: 'second' }
	]);
	assert.equal(before[1].key, after[0].key);
	assert.ok(!after.some((entry) => entry.id === 'u1'));
	const typingDue = fullAvatarView(nextSend, state({ turnInFlight: true, isTyping: true, typingDotsVisible: true }));
	assert.deepEqual(typingDue, [
		{ key: 'user:u2', kind: 'user', id: 'u2', content: 'second' },
		{ key: 'assistant:u2:0', kind: 'typing', id: null, content: '' }
	]);
});

test('fullAvatarView keeps assistant keys distinct when a system turn adds a second reply', () => {
	const messages = [
		msg('u1', 'user', 'question'),
		msg('a1', 'assistant', 'first reply'),
		msg('a2', 'assistant', '')
	];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: true })),
		[
			{ key: 'assistant:u1:0', kind: 'reply', id: 'a1', content: 'first reply' },
			{ key: 'assistant:u1:1', kind: 'typing', id: 'a2', content: '' }
		]
	);
});

test('fullAvatarView shows typing without history for a system turn', () => {
	assert.deepEqual(
		fullAvatarView([], state({ turnInFlight: true, isTyping: true, typingDotsVisible: true })),
		[{ key: 'assistant:start:0', kind: 'typing', id: null, content: '' }]
	);
});

test('fullAvatarView does not mutate the stored message list', () => {
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', '<thinking>x</thinking>Hola')];
	const before = structuredClone(messages);
	fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: true }));
	assert.deepEqual(messages, before);
});

test('streamingReplyText removes thinking blocks, speech markup and complete state fences', () => {
	assert.equal(streamingReplyText('<thinking>oculto</thinking>Hola'), 'Hola');
	assert.equal(streamingReplyText('Hola speak({"text":"bonito"}) mundo'), 'Hola bonito mundo');
	assert.equal(streamingReplyText('Hola [laughter] mundo'), 'Hola mundo');
	assert.equal(streamingReplyText('Hola [lang:es]bonito[/lang] mundo'), 'Hola bonito mundo');
	assert.equal(streamingReplyText('Hola <speak text="bonito" /> mundo'), 'Hola bonito mundo');
	assert.equal(streamingReplyText('Hola ```json\n{"mood_change":{"emotion":"happy"}}'), 'Hola');
});

test('streamingReplyText hides incomplete trailing markup until it completes', () => {
	assert.equal(streamingReplyText('Hola speak({"text":"bon'), 'Hola');
	assert.equal(streamingReplyText('Hola <speak text="bonito"'), 'Hola');
	assert.equal(streamingReplyText('Hola [lang:es'), 'Hola');
	assert.equal(streamingReplyText('Hola [gesture:wa'), 'Hola');
	assert.equal(streamingReplyText('Hola ```j'), 'Hola');
	assert.equal(streamingReplyText('Hola `'), 'Hola');
	assert.equal(streamingReplyText('Hola <thinking>secret'), 'Hola');
});

test('streamingReplyText keeps incremental text as chunks complete', () => {
	assert.equal(streamingReplyText('Hola'), 'Hola');
	assert.equal(streamingReplyText('Hola speak({"text":"bonito"})'), 'Hola bonito');
	assert.equal(
		streamingReplyText('Hola speak({"text":"bonito"}) speak({"text":"mundo"})'),
		'Hola bonito mundo'
	);
	assert.equal(
		streamingReplyText('Hola speak({"text":"bonito"}) speak({"text":"mundo"}) ```json\n{"mood'),
		'Hola bonito mundo'
	);
});
