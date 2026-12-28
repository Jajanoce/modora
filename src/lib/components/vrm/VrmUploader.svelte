<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { isTauri } from '$lib/services/platform/platform';

	interface Props {
		onUpload: (file: File) => void | Promise<void>;
	}

	let { onUpload }: Props = $props();
	let isDragging = $state(false);
	let uploadError = $state('');

	async function upload(file: File) {
		uploadError = '';
		try {
			await onUpload(file);
		} catch (e) {
			uploadError = e instanceof Error ? e.message : "Couldn't add that model.";
		}
	}
	let fileInput: HTMLInputElement;

	// Tauri's webview intercepts native drag-and-drop, so dataTransfer.files
	// is empty. Use Tauri's own drag-drop event + fs plugin to read the file.
	$effect(() => {
		if (!isTauri()) return;

		let cancelled = false;
		let unlisten: (() => void) | undefined;

		(async () => {
			const { getCurrentWindow } = await import('@tauri-apps/api/window');
			if (cancelled) return;

			unlisten = await getCurrentWindow().onDragDropEvent(async (event) => {
				if (event.payload.type === 'over') {
					isDragging = true;
				} else if (event.payload.type === 'leave') {
					isDragging = false;
				} else if (event.payload.type === 'drop') {
					isDragging = false;
					const vrmPath = event.payload.paths.find((p) => /\.vrm$/i.test(p));
					if (!vrmPath) return;

					const { readFile } = await import('@tauri-apps/plugin-fs');
					const contents = await readFile(vrmPath);
					const fileName = vrmPath.split(/[/\\]/).pop() || 'model.vrm';
					const file = new File([contents], fileName, { type: 'application/octet-stream' });
					void upload(file);
				}
			});
		})();

		return () => {
			cancelled = true;
			unlisten?.();
		};
	});

	function handleDragOver(e: DragEvent) {
		e.preventDefault();
		isDragging = true;
	}

	function handleDragLeave() {
		isDragging = false;
	}

	function handleDrop(e: DragEvent) {
		e.preventDefault();
		isDragging = false;

		const file = e.dataTransfer?.files[0];
		if (file && /\.vrm$/i.test(file.name)) {
			void upload(file);
		}
	}

	function handleFileSelect(e: Event) {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		if (file && /\.vrm$/i.test(file.name)) {
			void upload(file);
		}
		// Reset input
		input.value = '';
	}

	function handleClick() {
		fileInput?.click();
	}
</script>

<div
	class="uploader upload-drop"
	class:dragging={isDragging}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
	role="button"
	tabindex="0"
	onclick={handleClick}
	onkeydown={(e) => e.key === 'Enter' && handleClick()}
>
	<input
		type="file"
		accept=".vrm"
		bind:this={fileInput}
		onchange={handleFileSelect}
		style="display: none;"
	/>

	<Icon name="upload" size={22} strokeWidth={1.5} />
	<span class="label ud-t">Upload VRM</span>
	{#if uploadError}
		<span class="hint ud-hint err" role="alert">{uploadError}</span>
	{:else}
		<span class="hint ud-hint">Drag & drop or click to browse</span>
	{/if}
</div>

<style>
	/* V3.2 .upload-drop recipe. */
	.uploader {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 9px;
		padding: 30px 16px;
		/* Auto fills the host content box minus its outside-scope margin. */
		width: auto;
		border: 1px dashed var(--in-edge);
		background: var(--l1);
		color: var(--ink-2);
		cursor: pointer;
		transition: border-color 0.1s ease, background 0.1s ease, color 0.1s ease;
	}

	.uploader:hover,
	.uploader.dragging {
		border-color: var(--signal);
		background: var(--hover-tint);
		color: var(--ink);
	}

	.uploader:focus-visible {
		outline: 3px solid var(--color-focus);
		outline-offset: 3px;
	}

	.ud-t {
		font-size: 13px;
		font-weight: 700;
		color: var(--ink);
	}

	.ud-hint {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-3);
		letter-spacing: 0.04em;
	}

	.ud-hint.err { color: var(--error-text); }

	@media (prefers-reduced-motion: reduce) {
		.uploader { transition: none; }
	}
</style>
