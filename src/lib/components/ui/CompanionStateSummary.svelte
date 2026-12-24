<script lang="ts">
	import Icon from './Icon.svelte';
	import { characterStore } from '$lib/stores/character.svelte';
	const character = $derived(characterStore.state);
	const mood = $derived(characterStore.moodInfo);
	const relationship = $derived([
		{ label: 'Affection', value: characterStore.affectionPercent },
		{ label: 'Trust', value: character.trust },
		{ label: 'Intimacy', value: character.intimacy },
		{ label: 'Comfort', value: character.comfort },
		{ label: 'Respect', value: character.respect }
	]);
	const activity = $derived([
		{ label: 'Days together', value: character.daysKnown },
		{ label: 'Interactions', value: character.totalInteractions },
		{ label: 'Day streak', value: character.currentStreak },
		{ label: 'Best streak', value: character.longestStreak }
	]);
</script>

{#snippet metric(label: string, value: number)}
	<div class="metric">
		<dt>{label}</dt>
		<div class="track" aria-hidden="true"><span style:width={`${Math.max(0, Math.min(100, value))}%`}></span></div>
		<div class="z-meter" aria-hidden="true">
			{#each [1, 2, 3, 4, 5] as cell (cell)}
				<span class="z-meter-cell" class:lit={cell <= Math.round(value / 20)}></span>
			{/each}
		</div>
		<dd>{Math.round(value)}%</dd>
	</div>
{/snippet}

<div class="companion-state-summary">
	<section aria-label="Character stats">
		<h4>Right now</h4>
		<div class="mood-summary">
			<span class="mood-symbol" style:color={mood.color}><Icon name={mood.icon} size={22} /></span>
			<div><strong>{mood.name}</strong><p>{mood.description}</p></div>
		</div>
		{#if character.mood.causes.length > 0}<p class="mood-cause">{character.mood.causes.at(-1)}</p>{/if}
		<dl>{@render metric('Energy', character.energy)}{@render metric('Mood intensity', character.mood.intensity)}</dl>
	</section>
	{#if characterStore.appMode === 'dating_sim'}
		<section aria-label="Relationship stats">
			<div class="section-heading"><h4>Relationship</h4><span class="stage-name">{characterStore.stageInfo.name}</span></div>
			<p class="section-description">{characterStore.stageInfo.description}</p>
			<dl>{#each relationship as stat}{@render metric(stat.label, stat.value)}{/each}</dl>
		</section>
	{/if}
	<section aria-label="Activity stats">
		<h4>Time together</h4>
		<dl class="activity">{#each activity as stat}<div><dt>{stat.label}</dt><dd>{stat.value.toLocaleString()}</dd></div>{/each}</dl>
	</section>
</div>

<style>
	.companion-state-summary { min-width: 0; }
	section { padding: 16px 0; }
	section + section { border-top: 1px solid var(--border-light); }
	h4 { margin: 0; color: var(--text-secondary); font-size: 12px; font-weight: 500; }
	.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
	.stage-name { background: var(--control-bg); font-size: 12px; color: var(--text-primary); border: 1px solid var(--border-light); border-radius: 6px; padding: 2px 6px; }
	.section-description, .mood-cause { margin: 8px 0 12px; color: var(--text-secondary); font-size: 13px; line-height: 1.5; }
	.mood-summary { display: flex; align-items: center; gap: 12px; margin: 12px 0; }
	.mood-symbol { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 8px; background: var(--bg-secondary); flex-shrink: 0; }
	.mood-summary strong { font-size: 15px; font-weight: 500; color: var(--text-primary); }
	.mood-summary p { margin: 3px 0 0; font-size: 13px; color: var(--text-secondary); line-height: 1.5; }
	dl { margin: 0; }
	.metric { display: grid; grid-template-columns: 100px minmax(0, 1fr) 36px; align-items: center; gap: 12px; padding: 6px 0; font-size: 13px; }
	dt { color: var(--text-secondary); }
	dd { margin: 0; color: var(--text-primary); font-variant-numeric: tabular-nums; }
	.metric dd { text-align: right; font-size: 12px; }
	.track { height: 4px; background: var(--bg-tertiary); border-radius: 4px; overflow: hidden; }
	.track span { display: block; height: 100%; background: var(--accent); border-radius: inherit; }

	/* The Settings console keeps its continuous track and layout. */
	.z-meter { display: none; }
	:global(.companion-stats-popover) .metric { grid-template-columns: 62px max-content 1fr; gap: 8px; }
	:global(.companion-stats-popover) .metric dt { font: 800 10px/1.3 var(--font-display); overflow-wrap: anywhere; }
	:global(.companion-stats-popover) .track { display: none; }
	:global(.companion-stats-popover) .z-meter { display: flex; gap: 4px; }
	.z-meter-cell { box-sizing: border-box; width: 18px; height: 10px; border: 1px solid var(--z-ink); background: var(--z-hi); }
	.z-meter-cell.lit { background: var(--color-signal); }
	:global(.companion-stats-popover) .mood-symbol, :global(.companion-stats-popover) .stage-name {
		border: 2px solid var(--z-ink); border-radius: 0; background: var(--z-hi); box-shadow: 2px 2px 0 var(--z-shadow);
	}
	:global(.companion-stats-popover) .stage-name { font: 800 11px/1.3 var(--font-display); }
	:global(.companion-stats-popover) .mood-summary strong { font: 700 24px/1.1 var(--font-ui); }
	:global(.companion-stats-popover) h4 { font: 800 11px/1.3 var(--font-display); }
	.activity { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 14px; }
	.activity dt { font-size: 12px; }
	.activity dd { margin-top: 4px; font-size: 18px; font-weight: 500; }
</style>
