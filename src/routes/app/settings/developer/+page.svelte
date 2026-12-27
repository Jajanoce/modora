<script lang="ts">
	import { rangeProgress } from '$lib/utils/range-progress';
	import Select from '$lib/components/ui/Select.svelte';
	import { onDestroy } from 'svelte';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import VrmScene from '$lib/components/vrm/VrmScene.svelte';
	import { Icon } from '$lib/components/ui';
	import * as THREE from 'three';
	import localforage from 'localforage';
	import { modsDeveloperMode } from '$lib/stores/mods-developer-mode.svelte';
	import { STORAGE_INVENTORY } from '$lib/db/storage-inventory';
	import { debugEventsStore, testEvents } from '$lib/stores/debug-events.svelte';
	import { goto } from '$app/navigation';
	import { localPath } from '$lib/config/links';
	import { quickTestFace, type QuickTest } from '$lib/engine/expression-compose';

	// Material debug modes from @pixiv/three-vrm-materials-mtoon
	const materialDebugModes = [
		{ id: 'none', name: 'None (Normal Rendering)' },
		{ id: 'normal', name: 'Normals' },
		{ id: 'litShadeRate', name: 'Lit/Shade Rate' },
		{ id: 'uv', name: 'UV Coordinates' }
	];

	let currentDebugMode = $state('none');

	// Apply debug mode to all MToon materials in the VRM
	function setMaterialDebugMode(mode: string) {
		currentDebugMode = mode;
		const vrm = vrmStore.vrm;
		if (!vrm) return;

		vrm.scene.traverse((obj) => {
			if (obj instanceof THREE.Mesh && obj.material) {
				const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
				for (const mat of materials) {
					// Check if it's an MToon material (has debugMode property)
					if ('debugMode' in mat) {
						(mat as any).debugMode = mode;
						mat.needsUpdate = true;
					}
				}
			}
		});
	}

	// Expression categories for organization
	const expressionCategories = {
		eyes: [
			'eyeBlinkLeft',
			'eyeBlinkRight',
			'eyeLookDownLeft',
			'eyeLookDownRight',
			'eyeLookInLeft',
			'eyeLookInRight',
			'eyeLookOutLeft',
			'eyeLookOutRight',
			'eyeLookUpLeft',
			'eyeLookUpRight',
			'eyeSquintLeft',
			'eyeSquintRight',
			'eyeWideLeft',
			'eyeWideRight'
		],
		brows: [
			'browDownLeft',
			'browDownRight',
			'browInnerUp',
			'browOuterUpLeft',
			'browOuterUpRight'
		],
		mouth: [
			'jawForward',
			'jawLeft',
			'jawRight',
			'jawOpen',
			'mouthClose',
			'mouthFunnel',
			'mouthPucker',
			'mouthLeft',
			'mouthRight',
			'mouthSmileLeft',
			'mouthSmileRight',
			'mouthFrownLeft',
			'mouthFrownRight',
			'mouthDimpleLeft',
			'mouthDimpleRight',
			'mouthStretchLeft',
			'mouthStretchRight',
			'mouthRollLower',
			'mouthRollUpper',
			'mouthShrugLower',
			'mouthShrugUpper',
			'mouthPressLeft',
			'mouthPressRight',
			'mouthLowerDownLeft',
			'mouthLowerDownRight',
			'mouthUpperUpLeft',
			'mouthUpperUpRight'
		],
		other: [
			'cheekPuff',
			'cheekSquintLeft',
			'cheekSquintRight',
			'noseSneerLeft',
			'noseSneerRight',
			'tongueOut',
			'neutral',
			'happy',
			'angry',
			'sad',
			'relaxed',
			'surprised'
		]
	};

	// Track expression values
	let expressionValues = $state<Record<string, number>>({});

	// Use stored expressions (persists across navigation)
	let availableExpressions = $derived(vrmStore.availableExpressions);

	// Filter categories to only show available expressions
	function getAvailableInCategory(category: string[]): string[] {
		return category.filter((name) => availableExpressions.includes(name));
	}

	// Visible categories follow Available Expressions (08), numbered sequentially from 09.
	const visibleExpressionCategories = $derived(
		Object.entries(expressionCategories)
			.map(([category, expressions]) => ({ category, available: getAvailableInCategory(expressions) }))
			.filter(({ available }) => available.length > 0)
	);

	// Held through the manual layer so the mood, blink, and lip-sync layers
	// don't overwrite it on the next frame. Zero hands it back to them.
	function setExpression(name: string, value: number) {
		expressionValues[name] = value;
		if (value > 0) vrmStore.manualExpressions.set(name, value);
		else vrmStore.manualExpressions.delete(name);
		vrmStore.vrm?.expressionManager?.setValue(name, value);
	}

	function resetAll() {
		for (const name of availableExpressions) setExpression(name, 0);
		// A restored temp model can leave names the current one doesn't have
		vrmStore.manualExpressions.clear();
	}

	function runQuickTest(test: QuickTest, ms: number) {
		const face = quickTestFace(test, availableExpressions);
		for (const [name, value] of Object.entries(face)) setExpression(name, value);
		setTimeout(() => {
			for (const name of Object.keys(face)) setExpression(name, 0);
		}, ms);
	}

	const quickTests: { test: QuickTest; label: string; ms: number }[] = [
		{ test: 'blink', label: 'Test Blink', ms: 150 },
		{ test: 'smile', label: 'Test Smile', ms: 1000 },
		{ test: 'surprised', label: 'Test Surprised', ms: 1000 },
		{ test: 'sad', label: 'Test Sad', ms: 1000 },
		{ test: 'mouthOpen', label: 'Test Mouth Open', ms: 500 }
	];

	// ── Temporary VRM Upload ──
	let tempModelName = $state('');

	// If parsing the temporary model fails, restore the original avatar so the
	// expression list and viewport do not stay empty/corrupted.
	$effect(() => {
		if (vrmGalleryStore.tempModelLoadError) {
			vrmStore.restoreOriginalModel();
			tempModelName = '';
		}
	});

	function handleTempModelSelect(e: Event) {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || !/\.vrm$/i.test(file.name)) return;

		tempModelName = file.name;
		try {
			vrmStore.loadTempModel(file);
		} catch (err) {
			console.error('Failed to load temp model:', err);
			tempModelName = '';
		}
		input.value = ''; // reset so same file can be selected again
	}

	function restoreOriginalModel() {
		vrmStore.restoreOriginalModel();
		tempModelName = '';
	}

	// Restore original avatar when leaving the developer page
	onDestroy(() => {
		resetAll();
		vrmStore.restoreOriginalModel();
	});

	// Clear all VRM storage (IndexedDB)
	let clearingStorage = $state(false);
	async function clearVrmStorage() {
		clearingStorage = true;
		try {
			const vrmStorage = localforage.createInstance({ ...STORAGE_INVENTORY.localforage.vrm });
			await vrmStorage.clear();
			// Reload to reset state
			window.location.reload();
		} catch (e) {
			console.error('Failed to clear VRM storage:', e);
		}
		clearingStorage = false;
	}

	// Trigger a test event
	async function triggerEvent(event: typeof testEvents[0]) {
		debugEventsStore.trigger(event);
		// Navigate to home to show the event
		await goto(localPath('app'));
	}

	// Clear all character data
	async function clearCharacterData() {
		try {
			indexedDB.deleteDatabase(STORAGE_INVENTORY.indexedDb);
			window.location.reload();
		} catch (e) {
			console.error('Failed to clear character data:', e);
		}
	}
</script>

<div class="developer-settings z-settings-detail z-settings-developer">
	<div class="page-header">
		<div>
			<h2>Developer Tools</h2>
			<p >Test and debug VRM facial expressions and animations.</p>
		</div>
	</div>

	<div class="dev-split">
		<!-- Viewport -->
		<div class="dev-left">
			<section class="section-block">
				<div class="section-header-outside"><div class="section-title-group"><span class="section-index" aria-hidden="true">▸</span><h2 class="section-label">VRM PREVIEW</h2></div><span class="section-meta">{vrmGalleryStore.tempModelActive ? tempModelName || 'Temporary model' : (vrmGalleryStore.getActiveModel()?.name ?? 'VRM')}</span></div>
				<div class="flat-card">
					<div class="vrm-viewport">
						<VrmScene centered />
						<span class="vrm-badge">{vrmStore.currentAnimation ? (vrmStore.availableAnimations.find((anim) => anim.url === vrmStore.currentAnimation)?.name ?? 'Playing') : 'Idle'}</span>
					</div>
					<div class="btn-row">
				<button class="btn btn-sm btn-secondary" onclick={resetAll} title="Reset expressions">
					<Icon name="refresh-cw" size={16} />
					Reset
				</button>
			</div>
				</div>
			</section>
		</div>

		<!-- Controls Panel -->
		<div class="col controls-panel">
			<section class="section-block">
				<div class="section-header-outside"><div class="section-title-group"><span class="section-index">01</span><h2 class="section-label">MODS</h2></div></div>
				<div class="flat-card">
				<label class="sq-check">
					<input type="checkbox" checked={modsDeveloperMode.enabled}
						onchange={(event) => modsDeveloperMode.setEnabled(event.currentTarget.checked)} />
					<span class="box" aria-hidden="true"></span>
					<span class="ck-t">Enable Mods administration</span>
				</label>
				<p class="field-hint">Shows the experimental Mods settings for this profile.</p>
				</div>
			</section>
			<!-- Temporary VRM Model Upload -->
			<section class="section-block">
				<div class="section-header-outside"><div class="section-title-group"><span class="section-index">02</span><h2 class="section-label">TEMPORARY VRM MODEL</h2></div></div>
				<div class="flat-card">
				<p class="field-hint">
					Upload a .vrm file to preview it in the viewport. The model is loaded in memory only
					and is <strong>not saved</strong>. When you leave this page or click "Restore Original",
					the previously active avatar returns automatically.
				</p>
				{#if vrmGalleryStore.tempModelActive}
					<div class="temp-model-info">
						<span class="temp-model-name">{tempModelName || 'Temporary model'}</span>
						<button
							class="btn btn-sm btn-secondary"
							onclick={restoreOriginalModel}
							disabled={vrmGalleryStore.tempModelLoading}
						>
							<Icon name="rotate-ccw" size={14} />
							Restore Original
						</button>
					</div>
					<p class="field-hint">Temporary model preview. Not saved to your characters.</p>
				{:else}
					<label class="btn btn-sm btn-primary" class:disabled={vrmGalleryStore.tempModelLoading}>
						<Icon name="upload" size={14} />
						{vrmGalleryStore.tempModelLoading ? 'Loading…' : 'Upload VRM'}
						<input
							type="file"
							accept=".vrm,.VRM"
							onchange={handleTempModelSelect}
							disabled={vrmGalleryStore.tempModelLoading}
							class="sr-only"
						/>
					</label>
				{/if}
				</div>
			</section>

			<!-- Animation Selection -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">03</span><h2 class="section-label">ANIMATION</h2></div></div>
			<div class="flat-card">
			<p class="field-hint">Select an animation to play on the model.</p>
			<div class="field-group">
			<span class="field-label" aria-hidden="true">Animation</span>
			<div class="animation-select">
				<Select label="Animation" value={vrmStore.currentAnimation || 'none'} onchange={(value) => vrmStore.setCurrentAnimation(value === 'none' ? null : value)} options={[{ value: 'none', label: 'None (idle)' }, ...vrmStore.availableAnimations.map(anim => ({ value: anim.url, label: anim.name }))]} />
			</div>
			</div>
			</div>
		</section>

		<!-- Material Debug -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">04</span><h2 class="section-label">MATERIAL DEBUG</h2></div></div>
			<div class="flat-card">
				<p class="field-hint">Visualize different material properties (MToon).</p>
				<div class="field-group">
					<span class="field-label" aria-hidden="true">Material debug</span>
					<div class="animation-select">
						<Select label="Material debug" value={currentDebugMode} onchange={setMaterialDebugMode} options={materialDebugModes.map(mode => ({ value: mode.id, label: mode.name }))} />
					</div>
				</div>
			</div>
		</section>

		<!-- Quick Tests -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">05</span><h2 class="section-label">QUICK TESTS</h2></div></div>
			<div class="flat-card">
				<div class="quick-grid">
					{#each quickTests as { test, label, ms }}
						<button class="btn btn-secondary" onclick={() => runQuickTest(test, ms)}
							disabled={!Object.keys(quickTestFace(test, availableExpressions)).length}>{label}</button>
					{/each}
				</div>
				<div class="btn-row"><button class="btn btn-danger" onclick={resetAll}>Reset All</button></div>
			</div>
		</section>

		<!-- Event System -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">06</span><h2 class="section-label">EVENT SYSTEM</h2></div><span class="section-meta">PREVIEW</span></div>
			<div class="flat-card">
				<p class="field-hint">Trigger test events to preview the event modal styling.</p>
				<div class="btn-row">
					{#each testEvents as event}
						<button class="btn btn-secondary" onclick={() => triggerEvent(event)}>
							<Icon name={event.type === 'milestone' ? 'sparkles' : event.type === 'anniversary' ? 'calendar' : event.type === 'conditional' ? 'heart' : 'shuffle'} size={14} />
							{event.name}
						</button>
					{/each}
				</div>
			</div>
		</section>

		<!-- Storage -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">07</span><h2 class="section-label">STORAGE</h2></div></div>
			<div class="flat-card">
				<p class="field-hint">Clear cached data from browser storage.</p>
				<div class="btn-row">
					<button class="btn btn-danger" onclick={clearVrmStorage} disabled={clearingStorage}>
						{clearingStorage ? 'Clearing...' : 'Clear VRM Storage'}
					</button>
					<button class="btn btn-danger" onclick={clearCharacterData}>
						Reset Character Data
					</button>
				</div>
			</div>
		</section>

		<!-- Available Expressions -->
		<section class="section-block">
			<div class="section-header-outside"><div class="section-title-group"><span class="section-index">08</span><h2 class="section-label">AVAILABLE EXPRESSIONS ({availableExpressions.length})</h2></div></div>
			<div class="flat-card">
				<p class="field-hint">This model supports the following expressions:</p>
				<div class="tag-row">
					{#each availableExpressions as expr}
						<span class="tagchip">{expr}</span>
					{/each}
				</div>
			</div>
		</section>

		<!-- Expression Sliders by Category -->
		{#each visibleExpressionCategories as { category, available }, categoryIndex (category)}
			{@const index = String(categoryIndex + 9).padStart(2, '0')}
			<section class="section-block">
				<div class="section-header-outside"><div class="section-title-group"><span class="section-index">{index}</span><h2 class="section-label">{category.toUpperCase()}</h2></div><span class="section-meta">{available.length} {available.length === 1 ? 'EXPRESSION' : 'EXPRESSIONS'}</span></div>
				<div class="flat-card">
					<p class="field-hint">Blend weights for the model's {category} expressions.</p>
					<div class="expr-sliders">
						{#each available as expr}
							<div class="expr-item">
								<div class="et"><label for={expr}>{expr}</label><span class="ev">{(expressionValues[expr] || 0).toFixed(2)}</span></div>
								<input
									type="range" use:rangeProgress={expressionValues[expr] || 0} class="sq-range"
									id={expr}
									min="0"
									max="1"
									step="0.01"
									value={expressionValues[expr] || 0}
									oninput={(e) => setExpression(expr, parseFloat(e.currentTarget.value))}
								/>
							</div>
						{/each}
					</div>
				</div>
			</section>
		{/each}
		</div>
	</div>
</div>

<style>
	.developer-settings {
		max-width: 1400px;
		height: 100%;
		display: flex;
		flex-direction: column;
		overflow-y: auto;
		gap: 0;
	}
	.developer-settings .page-header h2 { margin: 0; }
	.developer-settings .page-header p { margin: 8px 0 26px; font: 400 13.5px/1.45 var(--font-ui); color: var(--ink-2); }

	.dev-split { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: 28px; align-items: start; flex-shrink: 0; }
	.dev-left { position: sticky; top: 12px; align-self: start; min-width: 0; }
	.vrm-viewport { position: relative; height: 430px; background: var(--l1); border: 1px solid var(--in-edge); overflow: visible; display: flex; align-items: flex-end; justify-content: center; background-image: linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px); background-size: 32px 32px; }
	.btn-row { display: flex; gap: 10px; flex-wrap: wrap; padding: 0 3px 3px 0; align-items: center; }
	.controls-panel { min-width: 0; }
	.col { display: flex; flex-direction: column; gap: 30px; min-width: 0; }
	.section-header-outside { display: flex; align-items: center; justify-content: space-between; min-height: 28px; margin-bottom: 12px; padding-right: var(--o-card); gap: 10px; flex-wrap: wrap; }
	.section-title-group { display: flex; align-items: baseline; gap: 9px; min-width: 0; }
	.section-index { flex: none; color: var(--color-signal-text); font: 700 11px/1.3 var(--font-display); letter-spacing: .08em; }
	.section-label { margin: 0; color: var(--ink); font: 700 12px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.section-meta { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; white-space: nowrap; }
	.flat-card { display: flex; flex-direction: column; gap: 16px; padding: 18px; background: var(--l2); border: 1px solid var(--edge); box-shadow: var(--sh-card); margin: 0 var(--o-card) var(--o-card) 0; }
	.flat-card > label.btn-primary { align-self: flex-start; }
	.field-hint { margin: 0; color: var(--ink-3); font: 400 12px/1.45 var(--font-ui); }
	.field-hint strong { color: var(--ink-2); font-weight: 600; }
	.field-group { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
	.field-label { display: block; color: var(--ink-3); font: 700 10px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.vrm-badge { position: absolute; left: 10px; top: 10px; z-index: 2; padding: 5px 9px; background: var(--signal); color: var(--on-signal); font: 700 10px/1.3 var(--font-display); letter-spacing: .12em; text-transform: uppercase; }
	.sq-check { position: relative; display: inline-flex; align-items: center; gap: 9px; min-width: 0; cursor: pointer; color: var(--ink-2); font: 400 13px/1.35 var(--font-ui); user-select: none; }
	.sq-check input { position: absolute; left: 0; top: 50%; width: 18px; height: 18px; margin: 0; transform: translateY(-50%); opacity: 0; cursor: pointer; z-index: 2; }
	/* V3.2 --in-edge is below 3:1 in Night; the ink token keeps the unchecked box border accessible. */
	.sq-check .box { position: relative; width: 18px; height: 18px; flex: none; display: inline-block; background: var(--l3); border: 1px solid var(--check-edge); transition: background .1s ease; }
	.sq-check input:disabled ~ .box { background: var(--l4); border-color: var(--in-edge); opacity: 1; }
	.sq-check input:disabled ~ .ck-t { color: var(--ink-2); }
	.sq-check:hover .box { background: var(--l4); }
	.sq-check input:checked + .box { background: var(--signal); border-color: var(--act-edge); }
	.sq-check input:checked + .box::after { content: ''; position: absolute; left: 5px; top: 1px; width: 5px; height: 10px; border-right: 2px solid var(--color-on-signal); border-bottom: 2px solid var(--color-on-signal); transform: rotate(45deg); }
	.sq-check input:focus-visible + .box { outline: 3px solid var(--color-focus); outline-offset: 2px; }
	.sq-check input:checked ~ .ck-t { color: var(--ink); }

	.temp-model-info { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
	.temp-model-name { color: var(--ink); font: 600 13px/1.35 var(--font-ui); overflow-wrap: anywhere; }

	.quick-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; padding: 0 3px 3px 0; }
	.quick-grid .btn-secondary { justify-content: center; padding: 0 8px; }
	.tag-row { display: flex; flex-wrap: wrap; gap: 7px; }
	.tagchip { display: inline-block; padding: 3px 7px; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink-2); font: 400 9.5px/1.2 var(--font-display); letter-spacing: .1em; text-transform: uppercase; white-space: nowrap; }
	.expr-sliders { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 20px; }
	.expr-item { display: flex; flex-direction: column; gap: 5px; }
	.expr-item .et { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: 400 10.5px/1.3 var(--font-display); color: var(--ink-2); }
	.expr-item .ev { color: var(--color-signal-text); font-weight: 700; }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range { -webkit-appearance: none; appearance: none; width: 100%; height: 20px; margin: 0; background: transparent; cursor: pointer; }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range::-webkit-slider-runnable-track { height: 4px; border-radius: 0; box-shadow: none; background: linear-gradient(to right, var(--signal) var(--settings-slider-progress, 0%), var(--l4) var(--settings-slider-progress, 0%)); }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range::-moz-range-track { height: 4px; border-radius: 0; background: var(--l4); }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range::-moz-range-progress { height: 4px; background: var(--signal); }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range::-webkit-slider-thumb { -webkit-appearance: none; width: 12px; height: 20px; margin-top: -8px; background: var(--signal); border: 1px solid var(--thumb-edge); border-radius: 0; box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range::-moz-range-thumb { width: 11px; height: 19px; background: var(--signal); border: 1px solid var(--thumb-edge); border-radius: 0; box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range:focus { outline: none; }
	:global(html:has(.app, .overlay-app)) .developer-settings .sq-range:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; box-shadow: 2px 2px 0 var(--thumb-sh); }

	@media (max-width: 1039px) {
		.dev-split { grid-template-columns: minmax(0, 1fr); }
		.dev-left { position: static; }
	}

	@media (max-width: 767px) {
		.quick-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
		.expr-sliders { grid-template-columns: minmax(0, 1fr); }
	}

</style>
