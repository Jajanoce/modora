<script lang="ts">
	import type { Fact } from '$lib/types/memory';
	let {
		fact
	}: {
		fact: Pick<Fact, 'content' | 'category' | 'importance'> & Partial<Pick<Fact, 'confidence'>>;
	} = $props();
	const labels = {
		user: 'About you',
		relationship: 'Relationship',
		shared_experience: 'Shared experience'
	};
</script>

<div class="memory-fact-summary">
	<p class="fact-content">{fact.content}</p>
	<div class="fact-meta">
		<span class="tagchip" class:sig={fact.category === 'user'} class:ok={fact.category === 'relationship'}>{labels[fact.category]}</span>
		<p class="metadata">
			Importance {fact.importance}{#if fact.confidence !== undefined}
				· Confidence {Math.round(fact.confidence * 100)}%{/if}
		</p>
	</div>
</div>

<style>
	.memory-fact-summary { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
	.fact-content { margin: 0; color: var(--ink); font-size: 13px; font-weight: 400; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
	.fact-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
	.metadata { margin: 0; color: var(--ink-3); font: 400 10px/1.45 var(--font-display); letter-spacing: 0.04em; }
	.tagchip {
		display: inline-block; padding: 3px 7px; border: 1px solid var(--in-edge); border-radius: 0;
		background: var(--l3); color: var(--ink-2); font: 400 9.5px/1.2 var(--font-display); letter-spacing: 0.1em;
		text-transform: uppercase; white-space: nowrap;
	}
	.tagchip.sig { border-color: var(--color-signal); color: var(--color-signal-text); }
	.tagchip.ok { border-color: var(--ok); color: var(--ok-text); background: var(--ok-bg); }
</style>
