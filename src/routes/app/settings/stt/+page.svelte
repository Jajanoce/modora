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
