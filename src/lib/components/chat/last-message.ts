import { cleanSpeechMarkers, cutAtStateFence, stripThinkingBlocks } from '../../services/tts/chat-text.ts';

export type AvatarChatRole = 'user' | 'assistant' | 'system';

export interface AvatarChatMessage {
	id: string;
	role: AvatarChatRole;
	content: string;
}

export interface FullAvatarTurnState {
	turnInFlight: boolean;
	isTyping: boolean;
	typingDotsVisible: boolean;
}

export type FullAvatarEntryKind = 'user' | 'typing' | 'streaming' | 'reply';

export interface FullAvatarEntry {
	/** Stable render key through typing dots, streaming chunks and the settled reply. */
	key: string;
	kind: FullAvatarEntryKind;
	/** Stored message id; null only for provisional typing before the placeholder exists. */
	id: string | null;
	content: string;
}

export type FullAvatarView = FullAvatarEntry[];

/**
 * T6b/L25 + Part 5 T2/L2 + Part 7 T1/S1: full-avatar chat shows at most the
 * last three eligible messages, oldest above newest. Settled history keeps the
 * last three displayable turns; while a turn is in flight the Modora entry
 * keeps the existing delayed typing dots, clean incremental streaming text in
 * the same box, and settles on the clean reply. A provisional typing entry
 * before the assistant placeholder exists shares the placeholder's key, so
 * typing -> streaming -> final never remounts the box. Selection is read-only
 * and never mutates stored messages.
 */
export function fullAvatarView(
	messages: readonly AvatarChatMessage[],
	state: FullAvatarTurnState
): FullAvatarView {
	const lastIndex = lastNonSystemIndex(messages);
	const last = lastIndex >= 0 ? messages[lastIndex] : null;
	const inFlight = state.turnInFlight && last?.role === 'assistant';
	let inFlightEntry: FullAvatarEntry | null = null;

	if (inFlight && lastIndex >= 0) {
		const clean = streamingReplyText(last.content);
		if (clean) {
			inFlightEntry = {
				key: assistantKeyAt(messages, lastIndex),
				kind: 'streaming',
				id: last.id,
				content: clean
			};
		} else if (state.isTyping && state.typingDotsVisible) {
			inFlightEntry = {
				key: assistantKeyAt(messages, lastIndex),
				kind: 'typing',
				id: last.id,
				content: ''
			};
		}
	}

	const entries: FullAvatarEntry[] = [];
	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (message.role === 'system') continue;
		if (inFlight && index === lastIndex) {
			if (inFlightEntry) entries.push(inFlightEntry);
			continue;
		}
		if (message.role === 'assistant') {
			if (message.content.trim().length === 0) continue;
			entries.push({
				key: assistantKeyAt(messages, index),
				kind: 'reply',
				id: message.id,
				content: message.content
			});
			continue;
		}
		if (message.content.trim().length === 0) continue;
		entries.push({ key: `user:${message.id}`, kind: 'user', id: message.id, content: message.content });
	}

	if (state.turnInFlight && state.isTyping && state.typingDotsVisible && last?.role !== 'assistant') {
		entries.push({ key: nextAssistantKey(messages), kind: 'typing', id: null, content: '' });
	}

	return entries.slice(-3);
}

function lastNonSystemIndex(messages: readonly AvatarChatMessage[]): number {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index].role !== 'system') return index;
	}
	return -1;
}

/**
 * Key the assistant box by its turn anchor (the preceding user id, or 'start')
 * plus its ordinal among assistant turns since that anchor. Before the
 * assistant placeholder exists, nextAssistantKey computes the same key the
 * placeholder will get once appended, so the provisional typing box survives
 * typing -> streaming -> final without remounting.
 */
function assistantKeyAt(messages: readonly AvatarChatMessage[], targetIndex: number): string {
	let anchor = 'start';
	let ordinal = 0;
	for (let index = 0; index <= targetIndex; index += 1) {
		const message = messages[index];
		if (message.role === 'system') continue;
		if (message.role === 'user') {
			anchor = message.id;
			ordinal = 0;
		} else if (message.role === 'assistant') {
			if (index === targetIndex) return `assistant:${anchor}:${ordinal}`;
			ordinal += 1;
		}
	}
	return `assistant:${anchor}:${ordinal}`;
}

function nextAssistantKey(messages: readonly AvatarChatMessage[]): string {
	let anchor = 'start';
	let ordinal = 0;
	for (const message of messages) {
		if (message.role === 'system') continue;
		if (message.role === 'user') {
			anchor = message.id;
			ordinal = 0;
		} else if (message.role === 'assistant') {
			ordinal += 1;
		}
	}
	return `assistant:${anchor}:${ordinal}`;
}

/**
 * Clean incremental text for a streaming assistant message. It never mutates
 * the stored content: thinking blocks, speech/gesture markup, legacy tags,
 * state fences and any incomplete trailing markup are hidden until complete,
 * so raw model markup never reaches the full-avatar box.
 */
export function streamingReplyText(raw: string): string {
	if (!raw) return '';
	const withoutThinking = stripThinkingBlocks(raw);
	const { visible } = cutAtStateFence(withoutThinking);
	const safe = dropIncompleteTrailingMarkup(visible);
	return cleanSpeechMarkers(safe).trim();
}

function dropIncompleteTrailingMarkup(text: string): string {
	let cut = text.length;
	const trimmedEnd = text.trimEnd();
	const consider = (index: number | null | undefined) => {
		if (index !== null && index !== undefined && index >= 0 && index < cut) cut = index;
	};

	// Unmatched backtick run (partial or unclosed state fence / code span).
	const runs = [...trimmedEnd.matchAll(/`+/g)];
	let openIndex: number | null = null;
	let openLength = 0;
	for (const run of runs) {
		const length = run[0].length;
		if (openIndex === null) {
			openIndex = run.index ?? null;
			openLength = length;
		} else if (length === openLength) {
			openIndex = null;
			openLength = 0;
		}
	}
	consider(openIndex);

	// Incomplete speak/pause/gesture call with unbalanced parens or braces.
	const callRe = /(speak|pause|gesture)\s*\(/gi;
	let lastCall: RegExpExecArray | null = null;
	let callMatch: RegExpExecArray | null;
	while ((callMatch = callRe.exec(trimmedEnd)) !== null) lastCall = callMatch;
	if (lastCall) {
		let parenDepth = 1;
		let braceDepth = 0;
		let inString = false;
		for (let index = lastCall.index + lastCall[0].length; index < trimmedEnd.length; index += 1) {
			const char = trimmedEnd[index];
			if (inString && char === '\\') {
				index += 1;
				continue;
			}
			if (char === '"') inString = !inString;
			else if (!inString && char === '(') parenDepth += 1;
			else if (!inString && char === ')') parenDepth -= 1;
			else if (!inString && char === '{') braceDepth += 1;
			else if (!inString && char === '}') braceDepth -= 1;
			if (!inString && parenDepth === 0 && braceDepth === 0) break;
		}
		if (parenDepth > 0 || braceDepth > 0) consider(lastCall.index);
	}

	// Incomplete legacy/speech tags.
	const angleLang = trimmedEnd.match(/<lang\b[^>]*$/i);
	consider(angleLang?.index);
	const bracketTag = trimmedEnd.match(/\[(?:lang|gesture):[^\]]*$/i);
	consider(bracketTag?.index);
	const xmlTag = trimmedEnd.match(/<(speak|gesture|pause)\b[^>]*$/i);
	consider(xmlTag?.index);

	// Incomplete {"actions":[...]} envelope.
	const actionsMatches = [...trimmedEnd.matchAll(/\{\s*"actions"\s*:/gi)];
	const actions = actionsMatches.at(-1);
	if (actions?.index !== undefined) {
		let depth = 0;
		let inString = false;
		for (let index = actions.index; index < trimmedEnd.length; index += 1) {
			const char = trimmedEnd[index];
			if (inString && char === '\\') {
				index += 1;
				continue;
			}
			if (char === '"') inString = !inString;
			else if (!inString && char === '{') depth += 1;
			else if (!inString && char === '}') depth -= 1;
		}
		if (depth > 0) consider(actions.index);
	}

	return text.slice(0, cut);
}
