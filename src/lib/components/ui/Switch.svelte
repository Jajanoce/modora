<script lang="ts">
	import { Switch } from 'bits-ui';
	let {
		checked,
		onchange,
		label,
		disabled = false,
		id
	}: {
		checked: boolean;
		onchange: (checked: boolean) => void;
		label: string;
		disabled?: boolean;
		id?: string;
	} = $props();
</script>

<Switch.Root
	{id}
	{checked}
	onCheckedChange={onchange}
	{disabled}
	aria-label={label}
	class="ui-switch"
>
	<Switch.Thumb class="ui-switch-thumb" />
</Switch.Root>

<style>
	:global(.ui-switch) {
		display: inline-flex;
		align-items: center;
		flex: 0 0 30px;
		width: 30px;
		height: 18px;
		padding: 2px;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		position: relative;
		cursor: pointer;
	}
	:global(.ui-switch)::before {
		content: '';
		position: absolute;
		left: 0;
		right: 0;
		height: 18px;
		border-radius: inherit;
		border: 1px solid var(--switch-edge, var(--border-light, currentColor));
		background: var(--switch-track, var(--bg-tertiary));
		box-sizing: border-box;
		transition: background 200ms ease-out, border-color 200ms ease-out;
	}
	:global(.ui-switch[data-state='checked'])::before {
		background: var(--switch-on-track, var(--accent));
		border-color: var(--switch-on-edge, var(--accent));
	}
	:global(.ui-switch-thumb) {
		display: block;
		width: 14px;
		height: 14px;
		margin-left: 0;
		border: 0;
		border-radius: 50%;
		background: var(--switch-thumb, var(--text-secondary));
		box-shadow: none;
		z-index: 1;
		transition: transform 200ms ease-out, background 200ms ease-out;
	}
	:global(.ui-switch-thumb[data-state='checked']) {
		background: var(--switch-on-thumb, var(--accent-contrast));
		transform: translateX(12px);
	}
	:global(.ui-switch:disabled) {
		opacity: 1;
		cursor: not-allowed;
	}
	:global(.ui-switch:disabled:not([data-state='checked']))::before {
		background: var(--l4, var(--bg-tertiary));
		border-color: var(--switch-edge, var(--border-light, currentColor));
	}
	:global(.ui-switch:disabled[data-state='checked'])::before {
		background: var(--switch-on-track, var(--accent));
		border-color: var(--switch-on-edge, var(--accent));
	}
	:global(.ui-switch:disabled:not([data-state='checked'])) :global(.ui-switch-thumb) {
		background: var(--ink-2, var(--text-secondary));
	}
	:global(.ui-switch:disabled[data-state='checked']) :global(.ui-switch-thumb) {
		background: var(--switch-on-thumb, var(--accent-contrast));
	}
	:global(.ui-switch)::after { content: ''; position: absolute; inset: -13px -7px; }
	@media (pointer: coarse) {
		:global(.ui-switch) { flex-basis: 38px; width: 38px; height: 22px; }
		:global(.ui-switch)::before { height: 22px; }
		:global(.ui-switch-thumb) { width: 18px; height: 18px; }
		:global(.ui-switch-thumb[data-state='checked']) { transform: translateX(16px); }
	}
	@media (prefers-reduced-motion: reduce) {
		:global(.ui-switch)::before,
		:global(.ui-switch-thumb) {
			transition: none;
		}
	}
</style>
