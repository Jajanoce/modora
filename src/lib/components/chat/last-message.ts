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

export type FullAvatarView =
	| { kind: 'none'; id: null; content: '' }
	| { kind: 'user'; id: string; content: string }
	| { kind: 'typing'; id: string | null; content: '' }
	| { kind: 'streaming'; id: string; content: string }
	| { kind: 'reply'; id: string; content: string };

const NONE: FullAvatarView = { kind: 'none', id: null, content: '' };

/**
 * T6b/S4a(2)+L25: full-avatar chat shows one message box at a time. Settled
 * history shows the last visible message; while a turn is in flight it keeps
 * the user's box during the typing delay, flips to Modora's typing dots when
 * the existing indicator timing fires, renders clean incremental streaming text
 * in the same left box, and settles on the clean reply. Selection is read-only.
 */
export function fullAvatarView(
	messages: readonly AvatarChatMessage[],
	state: FullAvatarTurnState
): FullAvatarView {
	const last = lastVisible(messages);
	if (!state.turnInFlight) {
		const settled = lastVisibleWithContent(messages);
		if (!settled) return NONE;
		return settled.role === 'assistant'
			? { kind: 'reply', id: settled.id, content: settled.content }
			: { kind: 'user', id: settled.id, content: settled.content };
	}

	if (last?.role === 'assistant') {
		const clean = streamingReplyText(last.content);
		if (clean) {
			return { kind: 'streaming', id: last.id, content: clean };
		}
	}

	if (state.isTyping && state.typingDotsVisible) {
		return { kind: 'typing', id: last?.role === 'assistant' ? last.id : null, content: '' };
	}

	// Still inside the typing delay (or post-processing without visible text):
	// keep the last committed message, skipping the in-flight assistant message.
	const skipId = last?.role === 'assistant' ? last.id : null;
	const committed = lastVisibleWithContent(messages, skipId);
	if (!committed) return NONE;
	return committed.role === 'assistant'
		? { kind: 'reply', id: committed.id, content: committed.content }
		: { kind: 'user', id: committed.id, content: committed.content };
}

function lastVisible(messages: readonly AvatarChatMessage[]): AvatarChatMessage | null {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message.role !== 'system') return message;
	}
	return null;
}

function lastVisibleWithContent(
	messages: readonly AvatarChatMessage[],
	skipId: string | null = null
): AvatarChatMessage | null {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message.role === 'system') continue;
		if (message.id === skipId) continue;
		if (message.content.trim().length === 0) continue;
		return message;
	}
	return null;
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
