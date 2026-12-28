<script lang="ts">
	import { onMount } from 'svelte';
	import { getColorMode, setColorMode, type ColorMode } from '$lib/utils/color-mode';
	let colorMode = $state<ColorMode>('system');
	const colorModes: { value: ColorMode; label: string }[] = [
		{ value: 'system', label: 'System' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' }
	];
	onMount(() => { colorMode = getColorMode(); });

	import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import { Button, Icon } from '$lib/components/ui';
	import { wakeLockStore } from '$lib/stores/wake-lock.svelte';
	import { setOverlayNoBlur } from '$lib/services/overlay-blur';
	import { setOverlayNoBorder } from '$lib/services/overlay-border';
	import { rangeProgress } from '$lib/utils/range-progress';
	import {
		LIPSYNC_INTENSITY_DEFAULT,
		LIPSYNC_INTENSITY_MAX,
		LIPSYNC_INTENSITY_MIN
	} from '$lib/services/lipsync/analyzer';
	import {
		displayStore,
		type ChatDisplayMode,
		type SidebarPosition,
		type ChatBarAlignment,
		type TextRevealSpeed
	} from '$lib/stores/display.svelte';

	// Stored values keep their original names; only the labels changed
	const modes: { value: ChatDisplayMode; label: string }[] = [
		{ value: 'bubble', label: 'Immersive' },
		{ value: 'sidebar', label: 'Chat window' }
	];

	const positions: { value: SidebarPosition; label: string }[] = [
		{ value: 'left', label: 'Left' },
		{ value: 'right', label: 'Right' }
	];

	const alignments: { value: ChatBarAlignment; label: string }[] = [
		{ value: 'left', label: 'Left' },
		{ value: 'center', label: 'Center' },
		{ value: 'right', label: 'Right' }
	];

	const revealSpeeds: { value: TextRevealSpeed; label: string }[] = [
		{ value: 'off', label: 'Off' },
		{ value: 'slow', label: 'Slow' },
		{ value: 'normal', label: 'Normal' },
		{ value: 'fast', label: 'Fast' }
	];

	const sidebarActive = $derived(displayStore.chatDisplayMode === 'sidebar');

	function stepDelay(delta: number) {
		const current = displayStore.typingIndicatorDelayMs / 1000;
		const next = Math.round((current + delta) * 10) / 10;
		displayStore.setTypingIndicatorDelayMs(next * 1000);
	}

	const mouthLabel = $derived(
		displayStore.lipSyncIntensity === LIPSYNC_INTENSITY_DEFAULT
			? 'Default'
			: `${displayStore.lipSyncIntensity.toFixed(2)}x`
	);
</script>

<div class="display-page z-settings-detail">
	<header class="page-header"><h2>Display</h2><p>Theme, chat presentation and small behaviors.</p></header>
	<SettingsSection title="Appearance" full>
		<div class="setting-row opt-row">
			<div class="setting-info"><span class="setting-label">Color mode</span><span class="setting-desc">Changes the whole app. <strong>System</strong> follows your operating system; try <strong>Light</strong> to see the Day palette.</span></div>
			<SegmentedControl label="Color mode" options={colorModes} value={colorMode} onchange={(value) => { colorMode = value; setColorMode(value); }} compact />
		</div>
	</SettingsSection>
	<SettingsSection title="Chat display" full>
		{#snippet actions()}<Button variant="ghost" size="sm" onclick={() => displayStore.resetChatDisplayDefaults()}><Icon name="rotate" size={14} />Reset to defaults</Button>{/snippet}
		<div class="setting-row opt-row">
			<div class="setting-info"><span class="setting-label">Conversation layout</span><span class="setting-desc">Show replies beside your companion or in a docked chat window.</span></div>
			<SegmentedControl label="Chat display mode" options={modes} value={displayStore.chatDisplayMode} onchange={displayStore.setChatDisplayMode} compact />
		</div>
		<div class="setting-row opt-row">
			<div class="setting-info"><span class="setting-label">Dock side</span><span class="setting-desc">Dock beside the avatar on wide screens, or below it on small screens.</span></div>
			<SegmentedControl label="Chat window dock side" options={positions} value={displayStore.sidebarPosition} onchange={displayStore.setSidebarPosition} compact />
		</div>
		<div class="setting-row opt-row">
			<div class="setting-info"><span class="setting-label">Text reveal</span><span class="setting-desc">How quickly replies appear. Off shows the full response immediately.</span></div>
			<SegmentedControl label="Text reveal speed" options={revealSpeeds} value={displayStore.textRevealSpeed} onchange={displayStore.setTextRevealSpeed} compact />
		</div>
	</SettingsSection>
	<div class="display-columns">
		<div class="display-column display-column--top-left">
			<SettingsSection title="Typing indicator">
				<div class="setting-row switch-row">
					<div class="setting-info"><span class="setting-label">Wait tone</span><span class="setting-desc">Soft audio ping while the typing indicator is visible.</span></div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.waitToneEnabled} aria-hidden="true">{displayStore.waitToneEnabled ? 'ON' : 'OFF'}</span>
						<Switch label="Wait tone" checked={displayStore.waitToneEnabled} onchange={displayStore.setWaitToneEnabled} />
					</span>
				</div>
				<div class="setting-row delay-row">
					<div class="setting-info"><span class="setting-label">Delay</span><span class="setting-desc">Wait before the typing dots appear.</span></div>
					<div class="delay-ctrl">
						<button class="btn btn-secondary btn-icon" aria-label="Decrease typing delay" onclick={() => stepDelay(-0.1)} disabled={displayStore.typingIndicatorDelayMs <= 0}>−</button>
						<input type="number" class="delay-input settings-field" aria-label="Typing indicator delay in seconds" min="0" max="10" step="0.1" value={(displayStore.typingIndicatorDelayMs / 1000).toFixed(1)} oninput={(e) => { const v = parseFloat(e.currentTarget.value); if (!Number.isNaN(v)) displayStore.setTypingIndicatorDelayMs(v * 1000); }} />
						<span class="delay-unit">s</span>
						<button class="btn btn-secondary btn-icon" aria-label="Increase typing delay" onclick={() => stepDelay(0.1)} disabled={displayStore.typingIndicatorDelayMs >= 10000}>+</button>
					</div>
				</div>
			</SettingsSection>
		</div>
		<div class="display-column display-column--right">
			<SettingsSection title="Behavior">
				<div class="setting-row switch-row">
					<div class="setting-info">
						<span class="setting-label">Keep screen awake</span>
						<span class="setting-desc">Keep the display on while Modora is visible. This can use more battery.</span>
						<span class="setting-desc" role="status">
							{#if wakeLockStore.status === 'unsupported'}Not supported in this browser or desktop webview.
							{:else if wakeLockStore.status === 'active'}Active. The display is staying awake.
							{:else if wakeLockStore.status === 'requesting'}Requesting permission to keep the display awake...
							{:else if displayStore.keepScreenAwake}Inactive. Your browser or device released or declined the request.
							{:else}Off. Your normal display timeout applies.{/if}
						</span>
					</div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.keepScreenAwake} aria-hidden="true">{displayStore.keepScreenAwake ? 'ON' : 'OFF'}</span>
						<Switch label="Keep screen awake" checked={displayStore.keepScreenAwake} onchange={displayStore.setKeepScreenAwake} disabled={wakeLockStore.status === 'unsupported' && !displayStore.keepScreenAwake} />
					</span>
				</div>
				{#if displayStore.keepScreenAwake && wakeLockStore.status === 'inactive'}<div class="btn-row"><Button variant="secondary" size="sm" onclick={() => wakeLockStore.retry()}>Try again</Button></div>{/if}
				<div class="setting-row switch-row">
					<div class="setting-info">
						<span class="setting-label">Mood expressions</span>
						<span class="setting-desc">Her face reflects her current mood. Turn this off if your model's expressions read too strong.</span>
					</div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.moodExpressions} aria-hidden="true">{displayStore.moodExpressions ? 'ON' : 'OFF'}</span>
						<Switch label="Mood expressions" checked={displayStore.moodExpressions} onchange={displayStore.setMoodExpressions} />
					</span>
				</div>
				<div class="setting-row switch-row range-row">
					<div class="setting-info">
						<label class="setting-label" for="mouth-movement">Mouth movement</label>
						<span class="setting-desc">How far her mouth opens when she talks. Lower it if your model's mouth opens too wide, raise it if it barely moves.</span>
					</div>
					<div class="range-line">
						<input
							id="mouth-movement"
							type="range" use:rangeProgress={displayStore.lipSyncIntensity}
							class="settings-range"
							min={LIPSYNC_INTENSITY_MIN}
							max={LIPSYNC_INTENSITY_MAX}
							step="0.05"
							value={displayStore.lipSyncIntensity}
							aria-valuetext={mouthLabel}
							oninput={(e) => displayStore.setLipSyncIntensity(parseFloat(e.currentTarget.value))}
						/>
						<span class="slider-val" aria-hidden="true">{mouthLabel}</span>
					</div>
				</div>
				<div class="setting-row switch-row">
					<div class="setting-info">
						<span class="setting-label">Personalized moments</span>
						<span class="setting-desc">Let her write anniversary and story moments from what you have shared, in your language. Off plays the built-in scenes.</span>
					</div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.generatedMoments} aria-hidden="true">{displayStore.generatedMoments ? 'ON' : 'OFF'}</span>
						<Switch label="Personalized moments" checked={displayStore.generatedMoments} onchange={displayStore.setGeneratedMoments} />
					</span>
				</div>
			</SettingsSection>
		</div>
		<div class="display-column display-column--bottom-left">
			{#if !sidebarActive}
				<SettingsSection title="Floating bar" full>
					{#snippet actions()}<span class="section-meta">IMMERSIVE ONLY</span>{/snippet}
					<div class="setting-row opt-row">
						<div class="setting-info"><span class="setting-label">Input bar alignment</span><span class="setting-desc">Where the input bar sits along the bottom edge.</span></div>
						<SegmentedControl label="Floating bar alignment" options={alignments} value={displayStore.chatBarAlignment} onchange={displayStore.setChatBarAlignment} compact />
					</div>
				</SettingsSection>
			{/if}
			<SettingsSection title="Overlay" description="Control the floating overlay window." full>
				<div class="setting-row switch-row">
					<div class="setting-info"><span class="setting-label">Auto-hide controls</span><span class="setting-desc">Hide the overlay controls while the overlay window does not have focus.</span></div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.autoHideControls} aria-hidden="true">{displayStore.autoHideControls ? 'ON' : 'OFF'}</span>
						<Switch label="Auto-hide controls" checked={displayStore.autoHideControls} onchange={displayStore.setAutoHideControls} />
					</span>
				</div>
				<div class="setting-row switch-row">
					<div class="setting-info"><span class="setting-label">Disable background blur</span><span class="setting-desc">Turn off the background blur behind the overlay window.</span></div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.disableBackgroundBlur} aria-hidden="true">{displayStore.disableBackgroundBlur ? 'ON' : 'OFF'}</span>
						<Switch label="Disable background blur" checked={displayStore.disableBackgroundBlur} onchange={(checked) => { displayStore.setDisableBackgroundBlur(checked); void setOverlayNoBlur(checked); }} />
					</span>
				</div>
				<div class="setting-row switch-row">
					<div class="setting-info"><span class="setting-label">Disable window border</span><span class="setting-desc">Turn off the window border that Hyprland draws around the overlay window.</span></div>
					<span class="switch-control">
						<span class="toggle-state" class:on={displayStore.disableWindowBorder} aria-hidden="true">{displayStore.disableWindowBorder ? 'ON' : 'OFF'}</span>
						<Switch label="Disable window border" checked={displayStore.disableWindowBorder} onchange={(checked) => { displayStore.setDisableWindowBorder(checked); void setOverlayNoBorder(checked); }} />
					</span>
				</div>
			</SettingsSection>
		</div>
	</div>
</div>

<style>
	.display-page.z-settings-detail .delay-ctrl button[aria-label='Decrease typing delay'] {
		margin-right: 12px;
	}
	.display-page.z-settings-detail .delay-ctrl button[aria-label='Decrease typing delay']:disabled {
		opacity: 1;
		box-shadow: var(--sh-btn);
	}
	:global(html.dark) .display-page.z-settings-detail .delay-ctrl .btn {
		border-color: var(--in-edge);
	}
	/* Reset to defaults renders inside SettingsSection's header and the Button component. */
	:global(html.dark) .display-page.z-settings-detail :global(.settings-section header .btn) {
		border-color: var(--in-edge);
	}
</style>
