<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { Icon } from '$lib/components/ui';
	import type { FactCategory } from '$lib/types/memory';
	import MemoryGraph from './MemoryGraph.svelte';
	let {
		open = $bindable(false),
		selectedId = $bindable(null),
		categories = $bindable<FactCategory[]>(['user', 'relationship', 'shared_experience']),
		onInspect,
		onOpenFacts
	}: {
		open?: boolean;
		selectedId?: number | null;
		categories?: FactCategory[];
		onInspect: (id: number) => void;
		onOpenFacts: () => void;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Content class="expanded-memory-graph">
			<header>
				<div>
					<Dialog.Title class="expanded-memory-title">Memory graph</Dialog.Title>
					<Dialog.Description class="expanded-memory-description"
						>Select a memory to inspect it, or drag and zoom to explore connections.</Dialog.Description
					>
				</div>
				<Dialog.Close class="btn btn-ghost btn-icon" aria-label="Collapse graph"
					><Icon name="x" size={20} /></Dialog.Close
				>
			</header>
			<div class="graph-content">
				<MemoryGraph bind:selectedId bind:categories {onInspect} {onOpenFacts} expanded />
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<style>
	:global(.expanded-memory-graph) {
		position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column;
		padding: max(1rem, env(safe-area-inset-top)) max(1rem, env(safe-area-inset-right))
			max(1rem, env(safe-area-inset-bottom)) max(1rem, env(safe-area-inset-left));
		background: var(--l0); color: var(--ink); outline: none;
	}
	header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 1rem; }
	:global(.expanded-memory-title) { margin: 0; color: var(--ink); font: 700 18px/1.2 var(--font-ui); letter-spacing: -0.01em; }
	:global(.expanded-memory-description) { margin: 4px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.45; }
	:global(.expanded-memory-graph .btn-icon) {
		display: inline-grid; place-items: center; width: 34px; height: 34px; padding: 0; border: var(--z-stroke-width) solid var(--ink);
		border-radius: 0; background: var(--l2); color: var(--ink); box-shadow: var(--sh-btn); cursor: pointer;
	}
	:global(.expanded-memory-graph .btn-icon:hover) { background: var(--l4); }
	.graph-content { display: flex; flex-direction: column; gap: 12px; flex: 1; min-height: 0; overflow-y: auto; padding: 0 5px 5px 0; }
</style>
