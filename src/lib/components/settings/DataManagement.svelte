<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import SettingsSection from './SettingsSection.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { pop, slideOpen } from '$lib/utils/motion';
	import {
		exportSave,
		importSave,
		validateSaveFile,
		getSaveFilePreview,
		downloadSaveFile,
		clearAllData,
		type SaveFile,
		type SaveFilePreview,
		type LegacySaveFile
	} from '$lib/db/export';

	let isExporting = $state(false);
	let isImporting = $state(false);
	let isClearing = $state(false);
	let showClearConfirm = $state(false);

	let importFile = $state<File | null>(null);
	let importPreview = $state<SaveFilePreview | null>(null);
	let importMode = $state<'merge' | 'replace'>('replace');
	let importError = $state<string | null>(null);
	let importSuccess = $state<{ imported: number; skipped: number } | null>(null);
	let exportMessage = $state<{ kind: 'success' | 'error'; text: string } | null>(null);

	let fileInput: HTMLInputElement;

	async function handleExport() {
		isExporting = true;
		exportMessage = null;
		try {
			const saveFile = await exportSave();
			const { filename, savedToDownloads } = await downloadSaveFile(saveFile);
			// The browser shows its own download UI; the desktop app writes silently,
			// so tell the user where the file went.
			if (savedToDownloads) {
				exportMessage = { kind: 'success', text: `Saved to your Downloads folder as ${filename}` };
			}
		} catch (e) {
			console.error('Export failed:', e);
			exportMessage = { kind: 'error', text: `Export failed: ${e instanceof Error ? e.message : String(e)}` };
		} finally {
			isExporting = false;
		}
	}

	function handleFileSelect(event: Event) {
		const target = event.target as HTMLInputElement;
		const file = target.files?.[0];

		if (!file) return;

		importFile = file;
		importError = null;
		importSuccess = null;
		importPreview = null;

		const reader = new FileReader();
		reader.onload = (e) => {
			try {
				const json = JSON.parse(e.target?.result as string);
				const validated = validateSaveFile(json);

				if (!validated) {
					importError = 'Invalid save file format';
					importFile = null;
					return;
				}

				importPreview = getSaveFilePreview(validated);
			} catch {
				importError = 'Failed to parse JSON file';
				importFile = null;
			}
		};
		reader.readAsText(file);
	}

	async function handleImport() {
		if (!importFile || !importPreview) return;

		isImporting = true;
		importError = null;

		try {
			const reader = new FileReader();
			const saveFile = await new Promise<SaveFile | LegacySaveFile>((resolve, reject) => {
				reader.onload = (e) => {
					try {
						const json = JSON.parse(e.target?.result as string);
						const validated = validateSaveFile(json);
						if (!validated) reject(new Error('Invalid save file'));
						else resolve(validated);
					} catch {
						reject(new Error('Failed to parse file'));
					}
				};
				reader.onerror = () => reject(new Error('Failed to read file'));
				reader.readAsText(importFile!);
			});

			const result = await importSave(saveFile, importMode);
			importSuccess = result;
			importFile = null;
			importPreview = null;

			// Refresh the page after a short delay to reload stores
			setTimeout(() => {
				window.location.reload();
			}, 1500);
		} catch (e) {
			importError = e instanceof Error ? e.message : 'Import failed';
		} finally {
			isImporting = false;
		}
	}

	function cancelImport() {
		importFile = null;
		importPreview = null;
		importError = null;
		importSuccess = null;
		if (fileInput) fileInput.value = '';
	}

	async function handleClear() {
		if (!showClearConfirm) {
			showClearConfirm = true;
			return;
		}

		isClearing = true;
		try {
			// Reloads the page when it finishes
			await clearAllData();
		} catch (e) {
			console.error('Clear failed:', e);
		} finally {
			isClearing = false;
		}
	}

	function formatDate(date: Date): string {
		return date.toLocaleDateString(undefined, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<div class="data-management">
	<header class="page-header"><h2>Data Management</h2>
	<p>
		Export your data as a save file or import a previous save. All data is stored locally in your
		browser.
	</p></header>

	<div class="cols eq">
		<!-- Export -->
		<SettingsSection title="Export Save">
			<p class="card-text">Download all your data as a JSON file. Includes character states, memories, conversation history, and milestones.</p>
			<div class="dialog-info"><b>Save files</b> stay on your machine. They hold your save, memories, and conversations — not provider keys or settings.</div>
			<div class="btn-row">
				<Button variant="secondary" onclick={handleExport} disabled={isExporting}>
					{#snippet children()}
						{#if isExporting}
							Exporting...
						{:else}
							<Icon name="download" size={16} />
							Download Save File
						{/if}
					{/snippet}
				</Button>
			</div>
			{#if exportMessage}
				<div
					class={exportMessage.kind === 'error' ? 'error-message' : 'success-message'}
					transition:pop={{ duration: 200, y: 6 }}
				>
					<Icon name={exportMessage.kind === 'error' ? 'alert' : 'check-circle'} size={16} />
					<span>{exportMessage.text}</span>
				</div>
			{/if}
		</SettingsSection>

		<!-- Import -->
		<SettingsSection title="Import Save">
			<p class="card-text">Restore data from a previously exported save file.</p>
			<div class="drop">
				<span>{importFile?.name ?? 'No file selected'}</span>
				<input
					type="file"
					accept=".json"
					onchange={handleFileSelect}
					bind:this={fileInput}
					class="sr-only" aria-label="Import save file"
				/>
				<Button variant="secondary" size="sm" onclick={() => fileInput.click()}>
					{#snippet children()}<Icon name="file" size={14} />Choose file…{/snippet}
				</Button>
			</div>

			{#if importError}
				<div class="error-message" role="alert" transition:pop={{ duration: 200, y: 6 }}>
					{importError}
				</div>
			{/if}

			{#if importSuccess}
				<div class="success-message" transition:pop={{ duration: 200, y: 6 }}>
					<Icon name="check" size={16} />
					Imported {importSuccess.imported} records
					{#if importSuccess.skipped > 0}
						(skipped {importSuccess.skipped})
					{/if}
					- Reloading...
				</div>
			{/if}

			{#if importPreview && !importSuccess}
				<div class="import-preview" transition:slideOpen>
					<div class="preview-header">
						<Icon name="file" size={16} />
						<span>Save File Preview</span>
					</div>
					<div class="preview-details">
						<div class="preview-row">
							<span class="label">Exported:</span>
							<span class="value">{formatDate(importPreview.exportedAt)}</span>
						</div>
						<div class="preview-row">
							<span class="label">Character:</span>
							<span class="value">{importPreview.characterName || 'Unknown'}</span>
						</div>
						<div class="preview-row">
							<span class="label">Records:</span>
							<span class="value">
								{importPreview.counts.facts} facts, {importPreview.counts.conversationTurns} messages
							</span>
						</div>
					</div>

					<div class="import-mode">
						<span class="field-label">Import mode</span>
						<div class="mode-cards">
							<label class="mode-option">
								<input type="radio" bind:group={importMode} value="replace" />
								<span class="mc-box"></span>
								<span><b class="mode-label">Replace</b><small class="mode-description">Clear existing data and import</small></span>
							</label>
							<label class="mode-option">
								<input type="radio" bind:group={importMode} value="merge" />
								<span class="mc-box"></span>
								<span><b class="mode-label">Merge</b><small class="mode-description">Add to existing data (skip duplicates)</small></span>
							</label>
						</div>
					</div>

					<div class="import-actions">
						<Button variant="secondary" size="sm" onclick={cancelImport}>
							{#snippet children()}Cancel{/snippet}
						</Button>
						<Button size="sm" onclick={handleImport} disabled={isImporting}>
							{#snippet children()}
								{#if isImporting}
									Importing...
								{:else}
									<Icon name="upload" size={14} />
									Import
								{/if}
							{/snippet}
						</Button>
					</div>
				</div>
			{/if}
		</SettingsSection>
	</div>

	<!-- Clear Data -->
	<SettingsSection title="Clear All Data">
		<p class="card-text clear-copy">Permanently delete everything Modora stores on this device: saves, memories, conversations, reminders, photos, custom models and animations, backgrounds, provider keys, MCP servers, and settings. <b>This cannot be undone.</b> An export only holds your save, memories, and conversations.</p>

		{#if showClearConfirm}
			<div class="confirm-message" transition:pop={{ duration: 200, y: 6 }}>
				<Icon name="warning" size={16} />
				<div class="warn-body">
					<div>Are you sure? Saves, memories, conversations, reminders, photos, custom models and animations, backgrounds, provider keys, MCP servers, and settings will all be deleted.</div>
					<div class="confirm-actions">
						<Button variant="secondary" size="sm" onclick={() => (showClearConfirm = false)}>
							{#snippet children()}Cancel{/snippet}
						</Button>
						<Button variant="danger" size="sm" onclick={handleClear} disabled={isClearing}>
							{#snippet children()}
								{#if isClearing}
									Clearing...
								{:else}
									<Icon name="trash" size={14} />
									Yes, Delete Everything
								{/if}
							{/snippet}
						</Button>
					</div>
				</div>
			</div>
		{:else}
			<div class="btn-row">
				<Button variant="danger" onclick={handleClear}>
					{#snippet children()}
						<Icon name="trash" size={16} />
						Clear All Data
					{/snippet}
				</Button>
			</div>
		{/if}
	</SettingsSection>
</div>

<style>
	.data-management { display: flex; flex-direction: column; gap: 30px; }
	.cols { display: grid; gap: 30px; align-items: start; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 28px; }
	.data-management :global(.settings-group) { display: flex; flex-direction: column; gap: 16px; }
	:global(.settings-layout) .data-management .page-header p { margin: 8px 0 0; font-size: 13.5px; }
	.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
	.card-text { margin: 0; color: var(--ink-2); font: 400 13px/1.55 var(--font-ui); }
	.card-text b { color: var(--ink); }
	.dialog-info { border: 1px solid var(--in-edge); background: var(--l3); padding: 11px 12px; font-size: 13px; line-height: 1.5; color: var(--ink-2); }
	.dialog-info b { color: var(--ink); }
	.btn-row, .import-actions, .confirm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 0 3px 3px 0; }
	.error-message { color: var(--error-text); font-size: 12.5px; line-height: 1.45; }
	.success-message { display: flex; align-items: center; gap: 10px; padding: 9px 12px 9px 14px; background: var(--l2); border: 1px solid var(--edge); box-shadow: var(--sh-btn); color: var(--ink-2); font-size: 12.5px; }
	.success-message :global(svg) { color: var(--signal-text); flex-shrink: 0; }
	.drop { border: 1px dashed var(--in-edge); padding: 16px 18px; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12.5px; color: var(--ink-3); font-family: var(--font-display); }
	.import-preview { display: flex; flex-direction: column; gap: 12px; padding: 12px; background: var(--l3); border: 1px solid var(--in-edge); box-shadow: var(--sh-seg); }
	.preview-header { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--ink); }
	.preview-details { display: grid; grid-template-columns: auto 1fr; gap: 9px 18px; font-size: 13px; margin: 0; }
	.preview-row { display: contents; }
	.preview-row .label { color: var(--ink-3); font: 700 10px/1.4 var(--font-display); letter-spacing: .14em; text-transform: uppercase; padding-top: 2px; }
	.preview-row .value { color: var(--ink); min-width: 0; }
	.import-mode { display: flex; flex-direction: column; gap: 7px; }
	.field-label { color: var(--ink-3); font: 700 10px/1.3 var(--font-display); letter-spacing: .15em; text-transform: uppercase; }
	.mode-cards { display: flex; flex-direction: column; gap: 8px; }
	.mode-option { position: relative; display: flex; align-items: flex-start; gap: 9px; padding: 9px 10px; background: var(--l2); border: 1px solid var(--in-edge); cursor: pointer; font-size: 12.5px; color: var(--ink-2); }
	.mode-option:has(input:focus-visible) { outline: 3px solid var(--color-focus); outline-offset: 3px; }
	.mode-option input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
	.mc-box { width: 16px; height: 16px; border: 1px solid var(--in-edge); background: var(--l3); flex: none; margin-top: 1px; position: relative; }
	.mode-option input:checked + .mc-box { background: var(--signal); border-color: var(--act-edge); }
	.mode-option input:checked + .mc-box::after { content: ""; position: absolute; left: 4px; top: 1px; width: 5px; height: 9px; border-right: 2px solid var(--on-signal); border-bottom: 2px solid var(--on-signal); transform: rotate(45deg); }
	.mode-label { display: block; color: var(--ink); font-weight: 600; }
	.mode-description { display: block; margin-top: 1px; font-size: 11.5px; color: var(--ink-3); line-height: 1.4; }
	.confirm-message { display: flex; align-items: flex-start; gap: 10px; padding: 11px 12px; background: var(--error-surface); border: 1px solid var(--danger); color: var(--error-text); font-size: 13px; line-height: 1.5; }
	.confirm-message :global(svg) { width: 16px; height: 16px; flex: none; margin-top: 2px; }
	.warn-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
	.clear-copy { max-width: 760px; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.data-page .data-management .btn) { font-size: 12.5px; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.data-page .data-management .btn-sm) { height: 30px; min-height: 30px; padding: 0 10px; font-size: 11.5px; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.data-page .data-management .btn:not(.btn-sm)) { height: 36px; min-height: 36px; padding: 0 14px; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.data-page .data-management .btn-secondary) { background: var(--l3); color: var(--ink); font-weight: 600; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.data-page .data-management .btn-secondary:hover:not(:disabled)) { background: var(--l4); }
	@media (max-width: 1039px) { .cols { grid-template-columns: minmax(0, 1fr); } }
	:global(.data-management .cols > .settings-section:nth-child(1) > header h3::before) { content: "01"; }
	:global(.data-management .cols > .settings-section:nth-child(2) > header h3::before) { content: "02"; }
	:global(.data-management > .settings-section > header h3::before) { content: "03"; }
</style>
