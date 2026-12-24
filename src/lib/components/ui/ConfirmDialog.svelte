<script lang="ts">
	import ModalFrame from './ModalFrame.svelte';
	interface Props {
		open: boolean; title: string; text: string; confirmLabel: string; onCancel: () => void; onConfirm: () => void;
		cancelLabel?: string; kicker?: string; danger?: boolean;
	}
	let { open, title, text, confirmLabel, onCancel, onConfirm, cancelLabel = 'Cancel', kicker = 'Confirm', danger = false }: Props = $props();
	let cancelButton = $state<HTMLButtonElement | null>(null);
	let settled = false;
	$effect(() => { if (open) settled = false; });
	function cancel() { if (!settled) { settled = true; onCancel(); } }
	function accept() { if (!settled) { settled = true; onConfirm(); } }
</script>
<ModalFrame {open} {kicker} {title} description={text} size="sm" onCancel={cancel} initialFocus={() => cancelButton}>
	{#snippet footer()}
		<button type="button" class="btn btn-secondary" bind:this={cancelButton} onclick={cancel}>{cancelLabel}</button>
		<button type="button" class="btn {danger ? 'btn-danger' : 'btn-primary'}" onclick={accept}>{confirmLabel}</button>
	{/snippet}
</ModalFrame>
