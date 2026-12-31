<script lang="ts">
	import Select from '$lib/components/ui/Select.svelte';
	import { onMount, untrack } from 'svelte';
	import type ForceGraph from 'force-graph';
	import type { LinkObject } from 'force-graph';
	import type { FactCategory } from '$lib/types/memory';
	import { Button, Icon } from '$lib/components/ui';
	import { storageStatus } from '$lib/stores/storage-status.svelte';
	import MemoryFactSummary from './MemoryFactSummary.svelte';
	import {
		getFactsWithEmbeddings,
		buildGraph,
		filterGraph,
		getConnectedNodes,
		categoryColors,
		type GraphData,
		type GraphNode
	} from '$lib/services/memory-graph';

	let {
		selectedId = $bindable(null),
		categories = $bindable<FactCategory[]>(['user', 'relationship', 'shared_experience']),
		onInspect,
		onOpenFacts,
		expanded = false,
		stats = $bindable<{ nodes: number; links: number }>({ nodes: 0, links: 0 })
	}: {
		selectedId?: number | null;
		categories?: FactCategory[];
		onInspect: (id: number) => void;
		onOpenFacts: () => void;
		expanded?: boolean;
		stats?: { nodes: number; links: number };
	} = $props();
	let container: HTMLDivElement;
	let graph = $state.raw<ForceGraph<GraphNode, LinkObject<GraphNode>> | null>(null);
	let fullData = $state<GraphData>({ nodes: [], links: [] });
	let loading = $state(true);
	let error = $state('');
	let dark = $state(false);
	let reducedMotion = $state(false);
	const categoryOptions: { value: FactCategory; label: string }[] = [
		{ value: 'user', label: 'About you' },
		{ value: 'relationship', label: 'Relationship' },
		{ value: 'shared_experience', label: 'Shared' }
	];
	const categoryVars: Record<FactCategory, string> = {
		user: '--color-signal',
		relationship: '--ok',
		shared_experience: '--ink-2'
	};
	const data = $derived(
		filterGraph(fullData, { categories: new Set(categories), minSimilarity: 0.5 })
	);
	const selected = $derived(data.nodes.find((node) => node.id === selectedId));
	$effect(() => {
		stats = { nodes: data.nodes.length, links: data.links.length };
	});
	let destroyed = false;
	let fitAfterLayout = true;

	function fit() {
		const bounds = graph?.getGraphBbox();
		if (!bounds || ![...bounds.x, ...bounds.y].every(Number.isFinite)) return false;
		graph?.zoomToFit(reducedMotion ? 0 : 300, 40);
		return true;
	}
	function toggleCategory(category: FactCategory) {
		categories = categories.includes(category)
			? categories.filter((value) => value !== category)
			: [...categories, category];
	}
	function selectAt(event: MouseEvent) {
		if (!graph) return;
		const canvas = container.querySelector('canvas');
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const touch = event instanceof PointerEvent && event.pointerType === 'touch';
		const radius = Math.max(graph.nodeRelSize() * graph.zoom(), touch ? 22 : 4);
		let nearest: number | null = null;
		let distance = radius;
		// A quick tap can precede force-graph's hover update. Resolve the click
		// from current coordinates; its click callbacks still exclude drags.
		for (const node of graph.graphData().nodes) {
			if (node.x === undefined || node.y === undefined) continue;
			const position = graph.graph2ScreenCoords(node.x, node.y);
			const delta = Math.hypot(
				event.clientX - rect.left - position.x,
				event.clientY - rect.top - position.y
			);
			if (delta <= distance) {
				nearest = node.id;
				distance = delta;
			}
		}
		selectedId = selectedId === nearest ? null : nearest;
	}

	$effect(() => {
		const current = graph;
		const next = data;
		if (current)
			untrack(() => {
				// force-graph mutates coordinates and link endpoints. Keep its copy separate.
				current.graphData({
					nodes: next.nodes.map((node) => ({ ...node })),
					links: next.links.map((link) => ({ ...link }))
				});
			});
	});
	$effect(() => {
		const current = graph;
		const active = selected;
		const connected = active ? getConnectedNodes(data, active.id) : null;
		const isDark = dark;
		const reduce = reducedMotion;
		if (!current) return;
		const styles = getComputedStyle(document.documentElement);
		const accent = styles.getPropertyValue('--accent').trim();
		const palette = expanded
			? categoryColors
			: {
					user: styles.getPropertyValue('--color-signal').trim() || categoryColors.user,
					relationship: styles.getPropertyValue('--ok').trim() || categoryColors.relationship,
					shared_experience: styles.getPropertyValue('--ink-2').trim() || categoryColors.shared_experience
				};
		const touches = (link: LinkObject<GraphNode>) =>
			[link.source, link.target].some(
				(node) => (typeof node === 'object' ? node.id : node) === active?.id
			);
		current
			.nodeColor((node) =>
				!active || node.id === active.id || connected?.has(node.id)
					? palette[node.category]
					: isDark
						? '#333'
						: '#ddd'
			)
			.linkColor((link) =>
				active && touches(link)
					? accent
					: isDark
						? `rgba(255,255,255,${active ? 0.05 : 0.2})`
						: `rgba(0,0,0,${active ? 0.05 : 0.15})`
			)
			.linkWidth((link) => (active ? (touches(link) ? 2 : 0.5) : 1))
			.linkDirectionalParticles(reduce ? 0 : 2)
			.linkDirectionalParticleColor(() => accent)
			.cooldownTicks(reduce ? 0 : 160);
	});

	async function load() {
		loading = true;
		error = '';
		try {
			const facts = await getFactsWithEmbeddings();
			if (destroyed) return;
			fullData = buildGraph(facts, 0.5);
			if (facts.length && !graph) {
				const ForceGraph = (await import('force-graph')).default;
				if (destroyed) return;
				graph = new ForceGraph<GraphNode, LinkObject<GraphNode>>(container)
					.width(container.clientWidth)
					.height(container.clientHeight)
					.backgroundColor('transparent')
					.nodeRelSize(3)
					.nodeVal(1)
					.nodeId('id')
					.linkSource('source')
					.linkTarget('target')
					.linkDirectionalParticleSpeed(0.005)
					.linkDirectionalParticleWidth(1.5)
					.d3AlphaDecay(0.02)
					.d3VelocityDecay(0.3)
					.warmupTicks(reducedMotion ? 80 : 0)
					.onEngineStop(() => {
						// Fit after the layout settles, including its reduced-motion warmup.
						if (fitAfterLayout && fit()) fitAfterLayout = false;
					})
					.onNodeClick((_node, event) => selectAt(event))
					.onLinkClick((_link, event) => selectAt(event))
					.onBackgroundClick(selectAt);
				const canvas = container.querySelector('canvas');
				canvas?.setAttribute(
					'aria-label',
					'Memory connections. Use Inspect a memory to select a node with the keyboard.'
				);
				canvas?.setAttribute('role', 'img');
			}
		} catch (e) {
			if (!destroyed) {
				error =
					'Could not load the memory graph. Your saved memories are still available in Facts.';
				storageStatus.reportStorageFailure(e, 'load');
			}
		} finally {
			if (!destroyed) loading = false;
		}
	}

	onMount(() => {
		const media = matchMedia('(prefers-reduced-motion: reduce)');
		const motion = () => (reducedMotion = media.matches);
		const theme = () => (dark = document.documentElement.classList.contains('dark'));
		motion();
		theme();
		media.addEventListener('change', motion);
		const themes = new MutationObserver(theme);
		themes.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		const resize = new ResizeObserver(() => {
			if (graph && container.clientWidth && container.clientHeight) {
				graph.width(container.clientWidth).height(container.clientHeight);
			}
		});
		resize.observe(container);
		const visibility = () => (document.hidden ? graph?.pauseAnimation() : graph?.resumeAnimation());
		document.addEventListener('visibilitychange', visibility);
		void load();
		return () => {
			destroyed = true;
			resize.disconnect();
			themes.disconnect();
			media.removeEventListener('change', motion);
			document.removeEventListener('visibilitychange', visibility);
			graph?._destructor();
		};
	});
</script>

<div class="memory-graph-shell" class:expanded>
	<div class="controls">
		<div class="category-toggles" role="group" aria-label="Graph categories">
			{#each categoryOptions as category}<Button
					variant={categories.includes(category.value) ? 'secondary' : 'ghost'}
					size="sm"
					aria-pressed={categories.includes(category.value)}
					onclick={() => toggleCategory(category.value)}
					><span class="category-dot" style:background={expanded ? categoryColors[category.value] : `var(${categoryVars[category.value]})`}
					></span>{category.label}</Button
				>{/each}
		</div>
		<Button
			variant="secondary"
			size="sm"
			onclick={() => {
				selectedId = null;
				fit();
			}}
			disabled={loading || !data.nodes.length}><Icon name="refresh" size={14} />Reset view</Button
		>
	</div>
	<div class="graph-layout" class:has-selection={!!selected}>
		<section class="graph-section">
			<header class="section-header-outside">
				<div class="section-title-group">
					<span class="section-index">01</span>
					<h2 class="section-label">Memory graph</h2>
				</div>
				<span class="section-meta">{data.nodes.length} {data.nodes.length === 1 ? 'NODE' : 'NODES'}</span>
			</header>
			<div class="memory-graph graph-card" class:graph-modal-card={expanded}>
				<div class="graph-container" bind:this={container}>
					{#if loading}<div class="graph-message" role="status">Loading graph...</div>
					{:else if error}<div class="graph-message" role="alert">
							<p>{error}</p>
							<Button
								variant="secondary"
								onclick={() => {
									storageStatus.clearStorageFailure();
									void load();
								}}>Retry graph</Button
							>
						</div>
					{:else if !fullData.nodes.length}<div class="graph-message">
							<Icon name="brain" size={28} />
							<h3>No connected memories yet</h3>
							<p>
								The graph shows memories once their connections are ready. You can still read and manage
								all saved memories in Facts.
							</p>
							<Button variant="secondary" onclick={onOpenFacts}>View facts</Button>
						</div>
					{:else if !data.nodes.length}<div class="graph-message">
							<p>No memories match these categories.</p>
							<Button
								variant="secondary"
								onclick={() => (categories = ['user', 'relationship', 'shared_experience'])}
								>Show all categories</Button
							>
						</div>{/if}
				</div>
				<div class="graph-foot">
					<p class="graph-stats">
						{data.nodes.length}
						{data.nodes.length === 1 ? 'memory' : 'memories'} · {data.links.length}
						{data.links.length === 1 ? 'connection' : 'connections'}
					</p>
					<span class="graph-hint"
						>Connections show similarities between memories. Select a memory to see its details.</span
					>
				</div>
			</div>
		</section>
		<section class="inspector-section">
			<header class="section-header-outside">
				<div class="section-title-group">
					<span class="section-index">02</span>
					<h2 class="section-label">Inspect a memory</h2>
				</div>
			</header>
			<div class="flat-card inspector-card" class:graph-modal-inspect={expanded}>
				<label class="memory-picker"
					>Inspect a memory
					<Select label="Inspect a memory" value={selected ? String(selected.id) : ''} onchange={(value) => selectedId = value ? Number(value) : null} disabled={!data.nodes.length} options={[{ value: '', label: 'Select a memory' }, ...data.nodes.map(node => ({ value: String(node.id), label: node.content.length > 90 ? `${node.content.slice(0, 90)}…` : node.content }))]} />
				</label>
				{#if selected}<aside class="selected-detail" aria-label="Memory details">
						<div class="detail-heading">
							<h3>Memory details</h3>
							<Button
								variant="ghost"
								size="sm"
								aria-label="Close memory details"
								onclick={() => (selectedId = null)}><Icon name="x" size={14} /></Button
							>
						</div>
						<MemoryFactSummary fact={selected} />
						<dl>
							<dt>Referenced</dt>
							<dd>{selected.referenceCount} times</dd>
							<dt>Created</dt>
							<dd>{new Date(selected.createdAt).toLocaleString()}</dd>
						</dl>
						<Button variant="secondary" size="sm" onclick={() => onInspect(selected!.id)}
							>Open in Facts<Icon name="arrow-right" size={14} /></Button
						>
					</aside>{:else}<div class="empty inspect-empty">
						<b>Inspect a memory</b>
						Select a node in the graph to see what your companion knows and when it learned it.
					</div>{/if}
			</div>
		</section>
	</div>
</div>

<style>
	.memory-graph-shell { display: contents; }
	.controls, .category-toggles { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
	.controls { justify-content: space-between; gap: 10px; min-width: 0; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell .controls .category-toggles .btn) {
		display: inline-flex; align-items: center; gap: 8px; height: 30px; min-height: 30px; padding: 0 12px;
		border: 1px solid var(--edge); border-radius: 0; background: var(--l3); color: var(--ink-3);
		font: 600 12px/1.2 var(--font-ui); box-shadow: var(--sh-btn);
	}
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell .controls .category-toggles .btn:hover:not(:disabled)) { background: var(--l4); color: var(--ink); }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell .controls .category-toggles .btn[aria-pressed='true']) { color: var(--ink); }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell .controls .category-toggles .btn:active:not(:disabled)) { transform: translate(3px, 3px); box-shadow: none; }
	.memory-graph-shell .controls .category-toggles :global(.btn) {
		display: inline-flex; align-items: center; gap: 8px; height: 30px; min-height: 30px; padding: 0 12px;
		border: 1px solid var(--edge); border-radius: 0; background: var(--l3); color: var(--ink-3);
		font: 600 12px/1.2 var(--font-ui); box-shadow: var(--sh-btn);
	}
	.memory-graph-shell .controls .category-toggles :global(.btn[aria-pressed='true']) { color: var(--ink); }
	.category-dot { width: 8px; height: 8px; border-radius: 0; flex-shrink: 0; opacity: 0.35; }
	:global(.category-toggles .btn[aria-pressed='true'] .category-dot) { opacity: 1; }
	.memory-picker { display: flex; flex-direction: column; gap: 7px; margin: 0; color: var(--ink-3); font: 400 10px/1.3 var(--font-display); letter-spacing: 0.15em; text-transform: uppercase; }
	.graph-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 30px 28px; align-items: start; min-width: 0; }
	@media (min-width: 1040px) { .graph-layout { grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); } }
	.graph-section, .inspector-section { min-width: 0; }
	.section-header-outside { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 28px; margin-bottom: 12px; padding-right: 5px; }
	.section-title-group { display: flex; align-items: baseline; gap: 9px; min-width: 0; }
	.section-index { color: var(--color-signal-text); font: 700 11px/1.3 var(--font-display); letter-spacing: 0.08em; }
	.section-label { margin: 0; color: var(--ink); font: 700 12px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; }
	.section-meta { color: var(--ink-3); font: 400 9.5px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; white-space: nowrap; }
	.memory-graph.graph-card {
		display: flex; flex-direction: column; min-width: 0; padding: 0; gap: 0; overflow: hidden;
		border: 1px solid var(--edge); border-radius: var(--z-radius);
		background: var(--l2); box-shadow: var(--sh-card); margin: 0 5px 5px 0;
	}
	.graph-container { position: relative; height: 340px; min-width: 0; overflow: hidden; background: var(--l1); border: 0; border-radius: 0; }
	.graph-container :global(canvas) { display: block; transition: none; }
	.graph-message { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.75rem; padding: 1.5rem; color: var(--ink-2); text-align: center; }
	.graph-message p { max-width: 380px; margin: 0; font-size: 0.875rem; }
	.graph-message h3 { margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--ink); }
	.graph-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 12px 16px; border-top: 1px solid var(--hairline); color: var(--ink-3); font-size: 12px; }
	.graph-stats { margin: 0; color: var(--ink-3); font: 400 11.5px/1.45 var(--font-display); }
	.graph-hint { flex: 1 1 200px; text-align: right; font-size: 12px; line-height: 1.45; color: var(--ink-3); }
	.inspector-card {
		display: flex; flex-direction: column; gap: 14px; min-width: 0; padding: 18px;
		border: 1px solid var(--edge); border-radius: var(--z-radius);
		background: var(--l2); box-shadow: var(--sh-card); margin: 0 5px 5px 0;
	}
	.selected-detail { align-self: stretch; min-width: 0; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; font-size: 0.875rem; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell .inspector-section .selected-detail) { border: 0; border-radius: 0; background: transparent; box-shadow: none; }
	.detail-heading { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 0.75rem; }
	.detail-heading h3 { margin: 0; color: var(--ink); font: 600 14px/1.35 var(--font-ui); }
	dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 18px; margin: 14px 0; font-size: 12.5px; }
	dt { padding-top: 2px; color: var(--ink-3); font: 400 10px/1.4 var(--font-display); letter-spacing: 0.12em; text-transform: uppercase; }
	dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
	.inspector-card .empty { padding: 22px 16px; border: 1px dashed var(--in-edge); border-radius: 0; color: var(--ink-3); font: 400 12.5px/1.5 var(--font-ui); text-align: center; }
	.inspector-card .empty b { display: block; margin-bottom: 3px; color: var(--ink-2); font-size: 13px; font-weight: 600; }
	.memory-graph-shell.expanded .memory-graph.graph-modal-card { background: var(--l1); border: 1px solid var(--hairline); border-radius: 0; box-shadow: var(--sh-seg); margin: 0; }
	.memory-graph-shell.expanded .inspector-card.graph-modal-inspect { padding: 12px 14px; background: var(--l3); border: 1px solid var(--in-edge); border-radius: 0; box-shadow: none; min-height: 56px; gap: 8px; }
	.expanded .graph-container { height: 400px; }
	@media (max-width: 640px) { .graph-hint { text-align: left; } }
	.memory-graph-shell:not(.expanded) .category-toggles { gap: 8px; }
	.memory-graph-shell:not(.expanded) .section-meta { font-weight: 700; }
	.memory-graph-shell:not(.expanded) .graph-stats { font: 400 12px/1.45 var(--font-ui); }
	.memory-graph-shell:not(.expanded) .memory-picker { font-weight: 700; letter-spacing: 0.14em; }
	.memory-graph-shell:not(.expanded) .inspector-card { gap: 16px; }
	.memory-graph-shell:not(.expanded) .inspector-card .empty b { color: var(--ink); }
	.memory-graph-shell:not(.expanded) .selected-detail :global(.fact-content) { font-size: 13.5px; line-height: 1.55; }
	.memory-graph-shell:not(.expanded) .selected-detail :global(.tagchip.ok) { background: var(--ok-bg); }
	.memory-graph-shell:not(.expanded) .selected-detail :global(.metadata) { font-size: 10px; letter-spacing: 0.04em; }
	.memory-graph-shell:not(.expanded) dl { gap: 9px 18px; font-size: 13px; }
	.memory-graph-shell:not(.expanded) dt { font-weight: 700; letter-spacing: 0.14em; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell:not(.expanded) .btn-secondary) {
		background: var(--l3); color: var(--ink);
	}
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail .memory-graph-shell:not(.expanded) .btn-secondary:hover:not(:disabled)) {
		background: var(--l4);
	}
	@media (pointer: coarse) { .controls :global(button), .selected-detail :global(button) { min-height: 44px; } }
</style>
