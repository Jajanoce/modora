<script lang="ts">
	import { onMount } from 'svelte';
	import {
		getKeepsakeImageUrl,
		listKeepsakes,
		type KeepsakeRecord
	} from '$lib/services/storage/keepsakes';

	interface Shot {
		id: string;
		url: string;
		note: string;
	}

	let shots = $state<Shot[]>([]);
	let alive = true;
	let running = false;
	let queued = false;

	// Same source-Photo predicate the photoboard uses to keep captures off the
	// "shown" wall, including captures saved before the kind field existed.
	function isPhoto(record: KeepsakeRecord): boolean {
		return record.kind === 'photo' || record.note === 'Photo mode';
	}

	async function load() {
		// listKeepsakes() is newest first; render only the newest three genuine
		// persisted captures. No stored photos means no strip at all.
		const records = (await listKeepsakes()).filter(isPhoto).slice(0, 3);
		const existing = new Map(shots.map((shot) => [shot.id, shot]));
		const next: Shot[] = [];
		const created: string[] = [];
		for (const record of records) {
			const kept = existing.get(record.id);
			if (kept) {
				next.push(kept);
				continue;
			}
			const url = await getKeepsakeImageUrl(record.id);
			// A missing blob is skipped without caching it as resolved, so the
			// next refresh retries instead of hiding a real photo permanently.
			if (url) {
				next.push({ id: record.id, url, note: record.note ?? '' });
				created.push(url);
			}
		}
		if (!alive) {
			created.forEach((url) => URL.revokeObjectURL(url));
			return;
		}
		const keep = new Set(next.map((shot) => shot.url));
		for (const shot of shots) {
			if (!keep.has(shot.url)) URL.revokeObjectURL(shot.url);
		}
		shots = next;
	}

	async function refresh() {
		if (!alive) return;
		if (running) {
			queued = true;
			return;
		}
		running = true;
		try {
			do {
				queued = false;
				try {
					await load();
				} catch {
					// A storage read failure leaves the current strip rather than inventing photos.
				}
			} while (queued && alive);
		} finally {
			running = false;
		}
	}

	onMount(() => {
		const onPhotoSaved = () => void refresh();
		window.addEventListener('modora:photo-saved', onPhotoSaved);
		void refresh();
		return () => {
			alive = false;
			window.removeEventListener('modora:photo-saved', onPhotoSaved);
			for (const shot of shots) URL.revokeObjectURL(shot.url);
		};
	});
</script>

{#if shots.length > 0}
	<div class="photo-strip">
		{#each shots as shot (shot.id)}
			<div class="ps-shot" title={shot.note}>
				<img src={shot.url} alt="" />
			</div>
		{/each}
	</div>
{/if}

<style>
	.photo-strip {
		position: absolute;
		right: 14px;
		top: 56px;
		z-index: 18;
		display: flex;
		flex-direction: column;
		gap: 8px;
		align-items: flex-end;
		pointer-events: none;
	}

	.ps-shot {
		width: 74px;
		height: 52px;
		border: 1px solid var(--ink);
		box-shadow: var(--sh-btn);
		background: var(--l2);
		display: flex;
		align-items: flex-end;
		justify-content: center;
		overflow: hidden;
	}

	.ps-shot img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
</style>
