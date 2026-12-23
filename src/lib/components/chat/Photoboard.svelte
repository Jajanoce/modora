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
 <Dialog.Portal>
  <div class="modal-layer lightbox-layer">
   <Dialog.Overlay class="modal-scrim" />
   <Dialog.Content>
    {#snippet child({ props })}
    <div {...props} class="modal sm lightbox-modal">
     <Dialog.Title class="sr-only">Photo</Dialog.Title>
     <Dialog.Description class="sr-only">Flip the photo to see its note.</Dialog.Description>
     <div class="modal-head">
      <div>
       <div class="modal-kicker"><span class="sq"></span><span>Photo</span></div>
       <h2 class="modal-title">Keepsake · {shortDate(photo.createdAt)}</h2>
      </div>
      <button type="button" class="modal-close" onclick={closeLightbox} aria-label="Close"><Icon name="x" size={14} /></button>
     </div>
     <div class="modal-body">
      <button class="lb-card" class:flipped onclick={() => (flipped = !flipped)} aria-label="Flip photo">
       <div class="flip-inner">
        <div class="flip-front">
         <div class="lb-photo">{#if selectedFullUrl}<img src={selectedFullUrl} alt="" />{/if}</div>
         <span class="lb-date">{fullDate(photo.createdAt)}</span>
        </div>
        <div class="flip-back">
         <span class="lb-date">{fullDate(photo.createdAt)}</span>
         {#if photo.note}
          <span class="lb-note">“{photo.note}”</span>
         {:else}
          <span class="lb-empty">She hasn't said much about this one… yet.</span>
         {/if}
        </div>
       </div>
      </button>
     </div>
     <div class="modal-foot">
      <span class="field-hint">Click the photo to flip it over</span>
      <div class="right">
       <button type="button" class="btn btn-secondary btn-sm" onclick={() => { void forget(photo.id); closeLightbox(); }}><Icon name="trash" size={13} /><span>Forget this</span></button>
       <button type="button" class="btn btn-primary btn-sm" onclick={closeLightbox}>Done</button>
      </div>
     </div>
    </div>
    {/snippet}
   </Dialog.Content>
  </div>
 </Dialog.Portal>
 </Dialog.Root>
{/if}
</Dialog.Root>

<style>
	/* Lightbox (V32-20b, docs/design/modora-v3.2.html) */
	.lightbox-modal .field-hint { margin: 0; font: 400 12px/1.45 var(--font-ui); color: var(--ink-3); }
	.lb-card {
		width: 100%; aspect-ratio: 4 / 3; background: var(--l1); border: 1px solid var(--in-edge);
		display: flex; align-items: center; justify-content: center; gap: 10px; padding: 18px;
		text-align: center; cursor: pointer; color: var(--ink); box-shadow: var(--sh-seg);
		perspective: 1400px; transition: transform .12s ease;
	}
	.lb-card:hover { transform: translateY(-2px); }
	.lb-card.flipped { background: var(--l2); border-color: var(--signal); }
	.flip-inner { position: relative; width: 100%; height: 100%; transform-style: preserve-3d; transition: transform .55s cubic-bezier(.4, .15, .2, 1); }
	.lb-card.flipped .flip-inner { transform: rotateY(180deg); }
	.flip-front, .flip-back {
		position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
		display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; text-align: center;
	}
	.flip-back { transform: rotateY(180deg); }
	.lb-photo { flex: 1 1 auto; min-height: 0; width: 100%; display: flex; align-items: center; justify-content: center; }
	.lb-photo img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; }
	.lb-date { font-family: var(--font-mono); font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: var(--ink-3); }
	.lb-note { font-size: 13.5px; line-height: 1.5; color: var(--ink); }
	.lb-empty { font-size: 12.5px; color: var(--ink-3); font-style: italic; }
	@media (prefers-reduced-motion: reduce) {
		.lb-card, .flip-inner { transition: none; }
	}
</style>
