<script lang="ts">
	import DataManagement from '$lib/components/settings/DataManagement.svelte';
</script>

<div class="page data-page z-settings-detail">
	<DataManagement />
</div>

<style>
	:global(.settings-layout) .data-page.z-settings-detail {
		--settings-frame-max: 1200px;
		max-width: 1200px;
		width: 100%;
	}
</style>
