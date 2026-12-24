<script lang="ts" module>
	// V3.2 monochrome sprite glyphs, copied verbatim from docs/design/modora-v3.2.html.
	export const MODORA_GLYPHS: Record<string, string> = {
		photo: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.6"/>',
		graph: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M12 8c-3 0-4.5 1.5-4.5 3.5M12 14c-2.5 0-4 1-4.5 3M12 8c3 0 4.5 1.5 4.5 3.5M12 14c2.5 0 4 1 4.5 3"/>',
		board: '<rect x="3" y="4" width="18" height="16"/><circle cx="9" cy="9.5" r="1.6"/><path d="M3 17l5.5-5 4 3.5 3.5-3L21 16"/>',
		bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z"/><path d="M10 21h4"/>',
		overlay: '<rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/>',
		info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
		menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
		x: '<path d="M5 5l14 14M19 5L5 19"/>',
		gear: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
		camera: '<rect x="3" y="6" width="13" height="12"/><path d="M16 10l5-3v10l-5-3"/>',
		moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
		sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
		cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
		power: '<path d="M12 3v9"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/>',
		trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
		chat: '<path d="M3 4h18v13H9l-5 4v-4H3z"/>',
		mic: '<path d="M9 3h6v11H9z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
		send: '<path d="M12 20V5M5 11l7-7 7 7"/>',
		attach: '<path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14 7.5"/>',
		'chev-up': '<path d="M6 15l6-6 6 6"/>',
		'chev-down': '<path d="M6 9l6 6 6-6"/>',
		'chev-left': '<path d="M15 5l-7 7 7 7"/>',
		'chev-right': '<path d="M9 5l7 7-7 7"/>',
		plus: '<path d="M12 5v14M5 12h14"/>',
		minus: '<path d="M5 12h14"/>',
		refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/>',
		play: '<path d="M7 4l13 8-13 8z"/>',
		stop: '<rect x="5" y="5" width="14" height="14"/>',
		upload: '<path d="M12 16V4M6 10l6-6 6 6M4 20h16"/>',
		download: '<path d="M12 4v12M6 10l6 6 6-6M4 20h16"/>',
		copy: '<path d="M8 8h12v12H8z"/><path d="M4 16V4h12"/>',
		check: '<path d="M5 12l5 5L20 6"/>',
		'check-circle': '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
		eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
		'eye-off': '<path d="M3 3l18 18M10.5 5.2A10.8 10.8 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.3 4.1M6.2 7.4A17 17 0 0 0 2 12s4 7 10 7c1.7 0 3.3-.5 4.7-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
		lock: '<rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
		unlock: '<rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
		alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
		'alert-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>',
		sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
		heart: '<path d="M12 20s-8-4.6-8-10.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 8 3.5C20 15.4 12 20 12 20z"/>',
		calendar: '<rect x="3" y="5" width="18" height="16"/><path d="M3 10h18M8 3v4M16 3v4"/>',
		clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
		shuffle: '<path d="M3 7h4l10 10h4M3 17h4l3-3M14 7h7M17 4l4 3-4 3M17 14l4 3-4 3"/>',
		brain: '<path d="M12 4.5A3 3 0 0 0 9 7.5a3.2 3.2 0 0 0-2.2 5.4A3.2 3.2 0 0 0 9 18.6a3 3 0 0 0 3 1.4V4.5z"/><path d="M12 4.5a3 3 0 0 1 3 3 3.2 3.2 0 0 1 2.2 5.4A3.2 3.2 0 0 1 15 18.6a3 3 0 0 1-3 1.4"/>',
		user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
		users: '<circle cx="9" cy="8" r="3.4"/><path d="M2 20c0-3.8 3.1-6 7-6s7 2.2 7 6"/><path d="M16 5.2a3.4 3.4 0 0 1 0 6.6M18 14.3c2.4.6 4 2.5 4 5.7"/>',
		shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
		zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
		image: '<rect x="3" y="4" width="18" height="16"/><circle cx="8.5" cy="9" r="1.5"/><path d="M3 17l5.5-5 4 3.5 3.5-3L21 16"/>',
		folder: '<path d="M3 6h7l2 3h9v11H3z"/>',
		file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
		search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>',
		external: '<path d="M14 4h6v6M20 4l-9 9M10 5H4v15h15v-6"/>',
		'arrow-right': '<path d="M4 12h16M13 5l7 7-7 7"/>',
		'arrow-left': '<path d="M20 12H4M11 5l-7 7 7 7"/>',
		edit: '<path d="M4 20h4l11-11-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
		sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><rect x="14" y="4" width="4" height="4"/><rect x="8" y="10" width="4" height="4"/><rect x="16" y="16" width="4" height="4"/>',
		pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
		monitor: '<rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/>',
		globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
		terminal: '<path d="M3 4h18v16H3z"/><path d="M7 9l4 3-4 3M13 15h4"/>',
		database: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6M4 11.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
		volume: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
		link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
		star: '<path d="M12 3l2.7 5.6 6.3.9-4.5 4.3 1 6.2L12 17l-5.5 3 1-6.2L3 9.5l6.3-.9z"/>',
		corner: '<path d="M4 20V4h16"/>',
		target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
		hash: '<path d="M9 3L7 21M17 3l-2 18M4 9h17M3 15h17"/>',
		layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5M3 17l9 5 9-5"/>',
		pin: '<path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/>',
		github: '<path fill="currentColor" stroke="none" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/>',
		code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/>',
		wand: '<path d="M4 20L16 8M14 6l4 4M18 3v3M21 6h-3M7 4v3M5.5 5.5h3"/>',
		rotate: '<path d="M4 4v6h6"/><path d="M4.5 10a8 8 0 1 1 1.8 8"/>',
		record: '<circle cx="12" cy="12" r="6"/>',
		speaker: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9.5l4 5M20 9.5l-4 5"/>',
		phi: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16"/>',
	};
</script>

<script lang="ts">
	interface Props {
		name: string;
		size?: number;
		strokeWidth?: number;
		color?: string;
		class?: string;
	}

	let { name, size = 18, strokeWidth = 1.8, color = 'currentColor', class: className = '' }: Props = $props();
	const glyph = $derived(MODORA_GLYPHS[name] ?? MODORA_GLYPHS.info);
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	viewBox="0 0 24 24"
	width={size}
	height={size}
	fill="none"
	stroke={color}
	stroke-width={strokeWidth}
	stroke-linecap="square"
	stroke-linejoin="miter"
	class={className ? `ic ${className}` : 'ic'}
	aria-hidden="true"
	focusable="false"
	data-icon={name}
	style="flex: none; display: inline-block; vertical-align: middle; transition: none;"
>
	{@html glyph}
</svg>
