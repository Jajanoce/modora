<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { Icon } from '$lib/components/ui';
	import '$lib/styles/modora-modal.css';
	import { Dialog } from 'bits-ui';
	import {
		listKeepsakes,
		getKeepsakeImageUrl,
		forgetKeepsakeImage,
		type KeepsakeRecord
	} from '$lib/services/storage/keepsakes';

	interface Props {
		onClose: () => void;
	}

	let { onClose }: Props = $props();

	type Item = KeepsakeRecord & { url: string; isBlobUrl: boolean };
	let items = $state<Item[]>([]);
	let loading = $state(true);
	let visibleCount = $state(60);

	// Lightbox
	let selected = $state<Item | null>(null);
	let selectedFullUrl = $state<string | null>(null);
	let flipped = $state(false);

	let sentinel = $state<HTMLDivElement>();
	let observer: IntersectionObserver | null = null;

	onMount(async () => {
		// The board is "things you've shown her"; photo-mode captures are
		// persisted under kind 'photo' and stay off this wall. The note check
		// covers captures saved before the kind field existed.
		const records = (await listKeepsakes()).filter(
			(r) => r.kind !== 'photo' && r.note !== 'Photo mode'
		);
		const result: Item[] = [];
		for (const r of records) {
			if (r.thumb) {
				result.push({ ...r, url: r.thumb, isBlobUrl: false });
			} else {
				const url = await getKeepsakeImageUrl(r.id);
				if (url) result.push({ ...r, url, isBlobUrl: true });
			}
		}
		items = result;
		loading = false;
	});

	// Windowed reveal: render 60 at a time, bumping as the sentinel scrolls in.
	$effect(() => {
		if (!sentinel) return;
		observer?.disconnect();
		observer = new IntersectionObserver((entries) => {
			if (entries[0]?.isIntersecting && visibleCount < items.length) {
				visibleCount = Math.min(visibleCount + 60, items.length);
			}
		});
		observer.observe(sentinel);
		return () => observer?.disconnect();
	});

	onDestroy(() => {
		observer?.disconnect();
		items.forEach((i) => i.isBlobUrl && URL.revokeObjectURL(i.url));
		if (selectedFullUrl && !selected?.isBlobUrl) URL.revokeObjectURL(selectedFullUrl);
	});

	function groupLabel(ms: number): string {
		const week = 7 * 24 * 60 * 60 * 1000;
		if (Date.now() - ms < week) return 'This week';
		return new Date(ms).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
	}

	const sections = $derived.by(() => {
		const visible = items.slice(0, visibleCount);
		const groups: { label: string; items: Item[] }[] = [];
		for (const it of visible) {
			const label = groupLabel(it.createdAt);
			const last = groups[groups.length - 1];
			if (last && last.label === label) last.items.push(it);
			else groups.push({ label, items: [it] });
		}
		return groups;
	});

	function shortDate(ms: number): string {
		return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
	}
	function fullDate(ms: number): string {
		return new Date(ms).toLocaleDateString('en-US', {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		});
	}

	async function openLightbox(item: Item) {
		selected = item;
		flipped = false;
		selectedFullUrl = item.isBlobUrl ? item.url : await getKeepsakeImageUrl(item.id);
	}
	function closeLightbox() {
		if (selectedFullUrl && !selected?.isBlobUrl) URL.revokeObjectURL(selectedFullUrl);
		selected = null;
		selectedFullUrl = null;
		flipped = false;
	}

	async function forget(id: string) {
		const item = items.find((i) => i.id === id);
		if (item?.isBlobUrl) URL.revokeObjectURL(item.url);
		items = items.filter((i) => i.id !== id);
		await forgetKeepsakeImage(id);
	}

</script>

<Dialog.Root open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
<Dialog.Portal>
 <div class="modal-layer board-layer">
  <Dialog.Overlay class="modal-scrim" />
  <Dialog.Content>
   {#snippet child({ props })}
   <div {...props} class="modal lg board-modal">
    <Dialog.Title class="sr-only">Photoboard</Dialog.Title>
    <Dialog.Description class="sr-only">Photos you've shared with your companion.</Dialog.Description>
    <div class="modal-head">
     <div>
      <div class="modal-kicker"><span class="sq"></span><span>Keepsakes</span></div>
      <h2 class="modal-title">Things you've shown her{#if items.length}<span class="tagchip board-count">{items.length}</span>{/if}</h2>
      <p class="modal-sub">Photos you've shared with your companion.</p>
     </div>
     <button type="button" class="modal-close" onclick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
    </div>
    <div class="modal-body">
     {#if loading}
      <div class="board-empty board-loading"><span>Loading…</span></div>
     {:else if items.length === 0}
      <div class="empty board-empty"><b>Nothing on the board yet.</b> Show her a photo and she'll keep it here.</div>
     {:else}
      <div class="board-grid">
       {#each sections as section (section.label)}
        <div class="board-group-label">{section.label}</div>
        {#each section.items as item (item.id)}
         <div class="board-card">
          <button class="photo-btn" onclick={(event) => { event.currentTarget.focus(); void openLightbox(item); }} aria-label="View photo">
           <span class="bc-thumb"><img src={item.url} alt="" loading="lazy" /></span>
           <span class="bc-meta"><span>{shortDate(item.createdAt)}</span></span>
           <span class="bc-note">{item.note || "She hasn't said much about this one… yet."}</span>
          </button>
          <button class="bc-forget" aria-label="Forget this" onclick={() => forget(item.id)}><Icon name="x" size={11} /></button>
         </div>
        {/each}
       {/each}
       {#if visibleCount < items.length}
        <div class="sentinel" bind:this={sentinel}></div>
       {/if}
      </div>
     {/if}
    </div>
    <div class="modal-foot">
     <span class="field-hint">Click a photo to open it. Flip it over to read her note.</span>
     <div class="right"><button type="button" class="btn btn-secondary" onclick={onClose}>Close</button></div>
    </div>
   </div>
   {/snippet}
  </Dialog.Content>
 </div>
</Dialog.Portal>

{#if selected}
 {@const photo = selected}
 <Dialog.Root open={true} onOpenChange={(open) => { if (!open) closeLightbox(); }}>
 <Dialog.Portal><Dialog.Content>
 {#snippet child({ props })}
 <div {...props} class="lightbox">
  <Dialog.Title class="sr-only">Photo</Dialog.Title>
  <Dialog.Description class="sr-only">Flip the photo to see its note.</Dialog.Description>
		<button class="lb-close btn btn-secondary btn-icon" onclick={closeLightbox} aria-label="Close">
			<Icon name="x" size={18} />
		</button>
		<button class="flip-card" class:flipped onclick={() => (flipped = !flipped)} aria-label="Flip photo">
			<div class="flip-inner">
				<div class="flip-front">
					{#if selectedFullUrl}<img src={selectedFullUrl} alt="" />{/if}
				</div>
				<div class="flip-back">
					<div class="back-content">
						<div class="back-date">{fullDate(photo.createdAt)}</div>
						{#if photo.note}
							<p class="back-note">“{photo.note}”</p>
						{:else}
							<p class="back-empty">She hasn't said much about this one… yet.</p>
						{/if}
					</div>
				</div>
			</div>
		</button>
		<div class="lb-hint">Click the photo to flip it over</div>
	</div>
 {/snippet}</Dialog.Content></Dialog.Portal>
 </Dialog.Root>
{/if}
</Dialog.Root>

<style>

	/* Lightbox */
	.lightbox {
		position: fixed;
		inset: 0;
		background: var(--dialog-backdrop);
		backdrop-filter: blur(6px);
		-webkit-backdrop-filter: blur(6px);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		z-index: 1100;
		padding: 2rem;
		animation: fadeIn 0.2s ease-out;
	}

	@keyframes fadeIn {
		from { opacity: 0; }
		to { opacity: 1; }
	}

	.lb-close {
		position: absolute;
		top: 1.25rem;
		right: 1.25rem;
	}

	.flip-card {
		width: min(82vw, 520px);
		height: min(72vh, 520px);
		perspective: 1400px;
		background: none;
		border: none;
		padding: 0;
		cursor: pointer;
		animation: pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.flip-inner {
		position: relative;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
		transition: transform 0.55s cubic-bezier(0.4, 0.15, 0.2, 1);
	}

	.flip-card.flipped .flip-inner {
		transform: rotateY(180deg);
	}

	.flip-front,
	.flip-back {
		position: absolute;
		inset: 0;
		backface-visibility: hidden;
		-webkit-backface-visibility: hidden;
		border-radius: var(--radius-lg);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.flip-front {
		background: var(--bg-primary);
		box-shadow: var(--shadow-xl);
	}

	.flip-front img {
		max-width: 100%;
		max-height: 100%;
		object-fit: contain;
	}

	.flip-back {
		transform: rotateY(180deg);
		background: var(--bg-primary);
		box-shadow: var(--shadow-xl);
		padding: 2rem;
	}

	.back-content {
		text-align: center;
		max-width: 90%;
	}

	.back-date {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--text-secondary);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		margin-bottom: 1.25rem;
	}

	.back-note {
		font-size: 1.15rem;
		line-height: 1.6;
		color: var(--text-primary);
		font-style: italic;
		margin: 0;
	}

	.back-empty {
		font-size: 1rem;
		color: var(--text-tertiary);
		font-style: italic;
		margin: 0;
	}

	.lb-hint {
		color: var(--text-secondary);
		font-size: 13px;
	}

	@media (prefers-reduced-motion: reduce) {
		.flip-inner {
			transition: none;
		}
	}
</style>
