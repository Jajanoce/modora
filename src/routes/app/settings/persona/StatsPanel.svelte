<script lang="ts">
	import CompanionStateSummary from '$lib/components/ui/CompanionStateSummary.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import { Icon } from '$lib/components/ui';
	import type { PersonaPageState } from './persona-page.svelte';
	let { page }: { page: PersonaPageState } = $props();
</script>

<div class="state-panel settings-columns">
	<SettingsSection title="Companion state">
		<p class="field-hint">The same live view you'll find beside the chat input. These values change as you spend time together.</p>
		{#if page.isCharacterLoading}<p class="loading" role="status">Loading character data...</p>{/if}
		<CompanionStateSummary />
	</SettingsSection>
	{#if page.isDatingSimMode}
		<SettingsSection title="Achievements">
			<p class="field-hint">Moments you've shared with your companion.</p>
			{#if page.achievements.length}
				<ul>{#each page.achievements as achievement}<li>
					<Icon name={page.achievementConfig[achievement.type].icon} size={16} />
					<div><strong>{achievement.name}</strong><span>{page.achievementConfig[achievement.type].label}</span></div>
					<time>{page.formatAchievementDate(achievement.completedAt)}</time>
				</li>{/each}</ul>
			{:else}<p class="empty">No achievements yet. They'll appear here as your relationship grows.</p>{/if}
		</SettingsSection>
	{/if}
</div>
<style>
	.state-panel.settings-columns { gap: 30px 28px; }
	/* A lone real section spans the frame instead of sitting in the left column. */
	.state-panel > :global(.settings-section:only-child) { grid-column: 1 / -1; }
	.field-hint { margin: 0 0 4px; font: 400 12px/1.5 var(--font-ui); color: var(--ink-3); }
	ul { margin: -4px 0 0; padding: 0; list-style: none; }
	li { display: flex; align-items: center; gap: 12px; padding: 11px 0; color: var(--ink-3); }
	li + li { border-top: 1px solid var(--hairline); }
	li div { flex: 1; min-width: 0; }
	strong { display: block; color: var(--ink); font-size: 13px; font-weight: 500; }
	span, time, .empty, .loading { font-size: 11.5px; font-family: var(--font-display); color: var(--ink-3); line-height: 1.5; }
	time { white-space: nowrap; }
	@media (max-width: 480px) { li { flex-wrap: wrap; } time { width: 100%; padding-left: 28px; } }
</style>
