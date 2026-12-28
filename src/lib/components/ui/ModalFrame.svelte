<script lang="ts">
	import { Dialog } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';
	import '$lib/styles/modora-modal.css';
	interface Props {
		open: boolean; title: string; onCancel: () => void; kicker?: string; description?: string;
		size?: 'sm' | 'md' | 'lg' | 'xl' | 'ob'; closeLabel?: string;
		initialFocus?: () => HTMLElement | null; children?: Snippet; footer?: Snippet;
		panelClass?: string; focusClose?: boolean;
	}
	let { open, title, onCancel, kicker = '', description = '', size = 'md', closeLabel = 'Close', initialFocus, children, footer, panelClass = '', focusClose = false }: Props = $props();
	let content = $state<HTMLElement | null>(null);
	let closeButton = $state<HTMLButtonElement | null>(null);
	let opener: HTMLElement | null = null;
	let candidates: HTMLElement[] = [];
	let openerIndex = -1;
	const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
	const canFocus = (el: HTMLElement) => el.isConnected && !el.matches(':disabled') && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0;
	$effect(() => {
		if (!open) return;
		const active = document.activeElement;
		opener = active instanceof HTMLElement ? active : null;
		candidates = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[role="dialog"]') && canFocus(el));
		openerIndex = opener ? candidates.indexOf(opener) : -1;
	});
	function focusInitial(event: Event) {
		event.preventDefault();
		queueMicrotask(() => (initialFocus?.() ?? (focusClose ? closeButton : content))?.focus({ preventScroll: true }));
	}
	function restoreFocus(event: Event) {
		event.preventDefault();
		queueMicrotask(() => {
			if (opener && canFocus(opener)) return opener.focus({ preventScroll: true });
			const next = candidates.slice(openerIndex + 1).find(canFocus);
			const previous = candidates.slice(0, Math.max(openerIndex, 0)).reverse().find(canFocus);
			(next ?? previous)?.focus({ preventScroll: true });
		});
	}
</script>
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onCancel(); }}>
	<Dialog.Portal>
		<div class="modal-layer">
			<Dialog.Overlay class="modal-scrim" />
			<Dialog.Content bind:ref={content} onOpenAutoFocus={focusInitial} onCloseAutoFocus={restoreFocus}>
				{#snippet child({ props })}
					<div {...props} class="modal {size}{panelClass ? ` ${panelClass}` : ''}">
						<div class="modal-head"><div>
							{#if kicker}<div class="modal-kicker"><span class="sq"></span><span>{kicker}</span></div>{/if}
							<Dialog.Title class="modal-title">{title}</Dialog.Title>
						</div><button type="button" class="modal-close" bind:this={closeButton} aria-label={closeLabel} onclick={onCancel}><Icon name="x" size={14} /></button></div>
						<div class="modal-body">
							{#if description}<Dialog.Description class="modal-text">{description}</Dialog.Description>{/if}
							{@render children?.()}
						</div>
						{#if footer}<div class="modal-foot"><span></span><div class="right">{@render footer()}</div></div>{/if}
					</div>
				{/snippet}
			</Dialog.Content>
		</div>
	</Dialog.Portal>
</Dialog.Root>
