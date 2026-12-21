import {
	DEFAULT_CHAT_DISPLAY_MODE,
	DEFAULT_CHAT_WINDOW_SPLIT,
	DEFAULT_SIDEBAR_POSITION,
	DEFAULT_TEXT_REVEAL_SPEED,
	LEGACY_CHAT_DISPLAY_MODE,
	type ChatDisplayMode,
	type SidebarPosition
} from './display-types.ts';

export interface ChatDisplaySnapshot {
	chatDisplayMode: ChatDisplayMode;
	sidebarPosition: SidebarPosition;
}

export function setChatDisplayMode(
	current: ChatDisplaySnapshot,
	mode: ChatDisplayMode
): ChatDisplaySnapshot {
	return { ...current, chatDisplayMode: mode };
}

export function setSidebarPosition(
	current: ChatDisplaySnapshot,
	pos: SidebarPosition
): ChatDisplaySnapshot {
	return { ...current, sidebarPosition: pos };
}

export function resetChatDisplay(): ChatDisplaySnapshot {
	return {
		chatDisplayMode: LEGACY_CHAT_DISPLAY_MODE,
		sidebarPosition: DEFAULT_SIDEBAR_POSITION
	};
}

export function resetChatDisplayDefaults() {
	return {
		chatDisplayMode: DEFAULT_CHAT_DISPLAY_MODE,
		sidebarPosition: DEFAULT_SIDEBAR_POSITION,
		textRevealSpeed: DEFAULT_TEXT_REVEAL_SPEED,
		chatWindowSplit: DEFAULT_CHAT_WINDOW_SPLIT
	};
}
