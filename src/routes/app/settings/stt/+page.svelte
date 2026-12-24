<script lang="ts">
	import SttSettings from '$lib/components/settings/SttSettings.svelte';
	import '../settings-page.css';
</script>

<div class="page stt-page z-settings-services">
	<header class="page-header">
		<h2>Voice Input</h2>
		<p>Speech-to-text: how Tsuki hears you.</p>
	</header>

	<SttSettings />
</div>

<style>
	@container (min-width: 900px) {
		.stt-page :global(.stt-sections.settings-columns) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
	.stt-page.z-settings-services :global(.stt-sections .field-hint) { margin: 0; color: var(--ink-3); font: 400 12px/1.45 var(--font-ui); }
	.stt-page.z-settings-services :global(.stt-sections .ai-fields .settings-label) { margin: 0; color: var(--ink-3); font: 700 10px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.stt-page.z-settings-services :global(.stt-sections .ai-fields .settings-field) { height: 36px; padding: 0 11px; font: 400 12px/1.4 var(--font-display); letter-spacing: 0; }
	.stt-page.z-settings-services :global(.stt-sections #stt-local-timeout) { max-width: 120px; }
	.stt-page :global(.stt-sections .ai-fields .hint) { margin: 0; color: var(--ink-3); font: 400 12px/1.45 var(--font-ui); }
</style>
