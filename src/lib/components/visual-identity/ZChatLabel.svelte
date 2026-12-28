<script lang="ts">
	import * as m from '$lib/paraglide/messages';

	let { kind }: { kind: 'title' | 'assistant' | 'user' } = $props();
</script>

<span class:title={kind === 'title'}>
	{kind === 'title' ? m.chat_panel_title() : kind === 'user' ? m.chat_speaker_you() : m.chat_speaker_modora()}
</span>

<style>
	span {
		font: 800 10px/1.3 var(--font-display);
		color: var(--color-text-muted);
		text-transform: uppercase;
	}
	.title { font-size: 11px; }
</style>
