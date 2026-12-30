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

test('fullAvatarView returns none without displayable messages', () => {
	assert.deepEqual(fullAvatarView([], state()), { kind: 'none', id: null, content: '' });
	assert.deepEqual(fullAvatarView([msg('s1', 'system', 'note')], state()), {
		kind: 'none',
		id: null,
		content: ''
	});
});

test('fullAvatarView selects the last user message when the user spoke last', () => {
	const messages = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'reply'), msg('u2', 'user', 'latest')];
	assert.deepEqual(fullAvatarView(messages, state()), {
		kind: 'user',
		id: 'u2',
		content: 'latest'
	});
});

test('fullAvatarView selects the settled assistant reply without re-cleaning it', () => {
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', 'reply **kept**')];
	assert.deepEqual(fullAvatarView(messages, state()), {
		kind: 'reply',
		id: 'a1',
		content: 'reply **kept**'
	});
});

test('fullAvatarView skips system notes and empty assistant placeholders', () => {
	const messages = [msg('u1', 'user', 'question'), msg('s1', 'system', 'internal'), msg('a1', 'assistant', '')];
	assert.deepEqual(fullAvatarView(messages, state()), {
		kind: 'user',
		id: 'u1',
		content: 'question'
	});
});

test('fullAvatarView keeps the user box during the typing delay', () => {
	const messages = [msg('u1', 'user', 'question')];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: false })),
		{ kind: 'user', id: 'u1', content: 'question' }
	);
});

test('fullAvatarView flips to Modora typing once the typing indicator is due', () => {
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', '')];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: true })),
		{ kind: 'typing', id: 'a1', content: '' }
	);
	// The placeholder may not exist yet while the prompt is being built.
	assert.deepEqual(
		fullAvatarView([msg('u1', 'user', 'question')], state({ turnInFlight: true, isTyping: true, typingDotsVisible: true })),
		{ kind: 'typing', id: null, content: '' }
	);
});

test('fullAvatarView shows clean streaming text in place of typing dots as soon as it arrives', () => {
	const raw = '<thinking>oculto</thinking>Hola speak({"text":"bonito"})';
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', raw)];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: true })),
		{ kind: 'streaming', id: 'a1', content: 'Hola bonito' }
	);
	// Text can arrive before a delayed typing indicator would become visible.
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: true, typingDotsVisible: false })),
		{ kind: 'streaming', id: 'a1', content: 'Hola bonito' }
	);
});

test('fullAvatarView keeps streaming through post-processing and settles on the clean reply', () => {
	const raw = 'Hola ```json\n{"mood_change":{"emotion":"happy"}}';
	const messages = [msg('u1', 'user', 'question'), msg('a1', 'assistant', raw)];
	assert.deepEqual(
		fullAvatarView(messages, state({ turnInFlight: true, isTyping: false, typingDotsVisible: false })),
		{ kind: 'streaming', id: 'a1', content: 'Hola' }
	);
	assert.deepEqual(fullAvatarView(messages, state()), {
		kind: 'reply',
		id: 'a1',
		content: raw
	});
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
