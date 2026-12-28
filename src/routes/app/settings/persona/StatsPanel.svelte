<script lang="ts">
	import CompanionStateSummary from '$lib/components/ui/CompanionStateSummary.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import { Icon } from '$lib/components/ui';
	import type { PersonaPageState } from './persona-page.svelte';
	let { page }: { page: PersonaPageState } = $props();
</script>

<div class="state-panel settings-columns">
	<SettingsSection title="Companion state">
		{#snippet actions()}<span class="section-meta">LIVE</span>{/snippet}
		<p class="field-hint">The same live view you'll find beside the chat input. These values change as you spend time together.</p>
		{#if page.isCharacterLoading}<p class="loading" role="status">Loading character data...</p>{/if}
		<CompanionStateSummary />
	</SettingsSection>
	{#if page.isDatingSimMode}
		<SettingsSection title="Achievements">
			{#snippet actions()}<span class="section-meta">{page.achievements.length} EARNED</span>{/snippet}
			<p class="field-hint">Moments you've shared with your companion.</p>
			{#if page.achievements.length}
				<ul>{#each page.achievements as achievement}<li>
					<span class="ach-ico" aria-hidden="true"><Icon name={page.achievementConfig[achievement.type].icon} size={14} /></span>
					<div class="ach-main"><strong>{achievement.name}</strong><span>{page.achievementConfig[achievement.type].label}</span></div>
					<time>{page.formatAchievementDate(achievement.completedAt)}</time>
				</li>{/each}</ul>
			{:else}<p class="empty">No achievements yet. They'll appear here as your relationship grows.</p>{/if}
		</SettingsSection>
	{/if}
</div>
<style>
	.state-panel.settings-columns { gap: 30px 28px; }
	@container (min-width: 900px) {
		.state-panel.settings-columns { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
	/* A lone real section spans the frame instead of sitting in the left column. */
	.state-panel > :global(.settings-section:only-child) { grid-column: 1 / -1; }
	.section-meta { font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; color: var(--ink-3); text-transform: uppercase; white-space: nowrap; }
	.field-hint { margin: 0 0 16px; font: 400 12px/1.45 var(--font-ui); color: var(--ink-3); }
	/* Character-scoped V3.2 state recipes; the chat popover keeps its own styles. */
	.state-panel :global(.companion-state-summary section) { padding: 0; }
	.state-panel :global(.companion-state-summary section + section) { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--hairline); }
	.state-panel :global(.companion-state-summary h4) { margin: 0 0 9px; color: var(--ink); font: 600 13px/1.35 var(--font-ui); }
	.state-panel :global(.companion-state-summary .section-heading) { margin-bottom: 9px; }
	.state-panel :global(.companion-state-summary .section-heading h4) { margin: 0; }
	.state-panel :global(.companion-state-summary .mood-summary) { margin: 0 0 9px; align-items: flex-start; gap: 10px; }
	.state-panel :global(.companion-state-summary .mood-symbol) {
		width: 30px; height: 30px; border: 1px solid var(--in-edge); border-radius: 0;
		background: var(--l3); color: var(--signal-text) !important;
	}
	.state-panel :global(.companion-state-summary .mood-summary strong) { font: 600 13px/1.35 var(--font-ui); color: var(--ink); }
	.state-panel :global(.companion-state-summary .mood-summary p) { margin: 2px 0 0; font-size: 12px; line-height: 1.45; color: var(--ink-3); }
	.state-panel :global(.companion-state-summary .section-description),
	.state-panel :global(.companion-state-summary .mood-cause) { margin: 0 0 9px; font-size: 12px; line-height: 1.45; color: var(--ink-3); }
	.state-panel :global(.companion-state-summary .stage-name) {
		padding: 3px 7px; border: 1px solid var(--signal); border-radius: 0; background: var(--l3); color: var(--signal-text);
		font: 400 9.5px/1.3 var(--font-mono); letter-spacing: .1em; text-transform: uppercase;
	}
	.state-panel :global(.companion-state-summary dl) { display: flex; flex-direction: column; gap: 9px; margin: 0; }
	.state-panel :global(.companion-state-summary .metric) { grid-template-columns: 96px minmax(0, 1fr) 44px; gap: 10px; padding: 0; color: var(--ink-2); font-size: 12px; }
	.state-panel :global(.companion-state-summary .metric dt) { color: var(--ink-2); }
	.state-panel :global(.companion-state-summary .metric dd) { color: var(--ink); font-family: var(--font-mono); font-size: 11px; }
	.state-panel :global(.companion-state-summary .track) { height: 4px; border-radius: 0; background: var(--l4); }
	.state-panel :global(.companion-state-summary .track span) { border-radius: 0; background: var(--signal); }
	.state-panel :global(.companion-state-summary .activity) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0; }
	.state-panel :global(.companion-state-summary .activity > div) {
		display: flex; flex-direction: column; gap: 3px; padding: 10px 12px;
		background: var(--l3); border: 1px solid var(--in-edge); box-shadow: var(--sh-seg);
	}
	.state-panel :global(.companion-state-summary .activity dt) { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-mono); letter-spacing: .14em; text-transform: uppercase; }
	.state-panel :global(.companion-state-summary .activity dd) { margin: 0; color: var(--ink); font: 600 13px/1.35 var(--font-ui); }
	ul { margin: 0; padding: 0; list-style: none; }
	li { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--hairline); }
	li:last-child { border-bottom: 0; }
	.ach-ico {
		width: 26px; height: 26px; flex: none; display: inline-flex; align-items: center; justify-content: center;
		background: var(--l3); border: 1px solid var(--in-edge); color: var(--signal-text);
	}
	.ach-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
	strong { display: block; color: var(--ink); font: 600 13px/1.35 var(--font-ui); }
	.ach-main span { color: var(--ink-3); font: 400 9.5px/1.4 var(--font-mono); letter-spacing: .1em; text-transform: uppercase; }
	time { font-family: var(--font-mono); font-size: 10px; color: var(--ink-3); white-space: nowrap; }
	.empty, .loading { font-size: 11.5px; font-family: var(--font-display); color: var(--ink-3); line-height: 1.5; }
	@media (max-width: 480px) { li { flex-wrap: wrap; } time { width: 100%; padding-left: 36px; } }
</style>
