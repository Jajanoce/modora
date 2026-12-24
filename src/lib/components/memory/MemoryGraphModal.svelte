<script lang="ts">
	import { Dialog } from 'bits-ui';
	import '$lib/styles/modora-modal.css';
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
	let graphStats = $state({ nodes: 0, links: 0 });
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<div class="modal-layer" class:expanded-memory-graph={open}>
			<Dialog.Overlay class="modal-scrim" />
			<Dialog.Content>
				{#snippet child({ props })}
					<div {...props} class="modal xl graph-modal expanded-memory-card">
						<header class="modal-head">
							<div>
								<div class="modal-kicker"><span class="sq"></span><span>Memory</span></div>
								<Dialog.Title class="modal-title expanded-memory-title">Memory graph</Dialog.Title>
								<Dialog.Description class="modal-sub expanded-memory-description"
									>Select a memory to inspect it, or drag and zoom to explore connections.</Dialog.Description
								>
							</div>
							<Dialog.Close class="modal-close btn-icon" aria-label="Collapse graph"
								><Icon name="x" size={14} /></Dialog.Close
							>
						</header>
						<div class="modal-body graph-content">
							<MemoryGraph
								bind:selectedId
								bind:categories
								bind:stats={graphStats}
								{onInspect}
								{onOpenFacts}
								expanded
							/>
						</div>
						<div class="modal-foot">
							<span class="field-hint graph-modal-stats"
								>{graphStats.nodes}
								{graphStats.nodes === 1 ? 'memory' : 'memories'} · {graphStats.links}
								{graphStats.links === 1 ? 'connection' : 'connections'}</span
							>
							<div class="right"
								><Dialog.Close class="btn btn-secondary">Collapse graph</Dialog.Close></div
							>
						</div>
					</div>
				{/snippet}
			</Dialog.Content>
		</div>
	</Dialog.Portal>
</Dialog.Root>

<style>
	:global(.expanded-memory-graph) { background: var(--l0); }
	:global(.modal.graph-modal .modal-close) { width: 28px; height: 28px; }
	:global(.modal.graph-modal .field-hint) { margin: 0; font: 400 12px/1.45 var(--font-ui); color: var(--ink-3); }
	.graph-content { flex: 1; min-height: 0; gap: 12px; }
</style>
