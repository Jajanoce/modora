<script lang="ts">
	import { SITE_URL } from '$lib/config/site';
	import ScreenWakeLock from '$lib/components/display/ScreenWakeLock.svelte';
	import { onMount } from 'svelte';
	import { onNavigate } from '$app/navigation';
	import UpdateBanner from '$lib/components/updater/UpdateBanner.svelte';
	import { getPlatformWorkarounds } from '$lib/services/platform';
	import { shouldUseViewTransition } from '$lib/utils/view-transition';

	let { children } = $props();
	let viewportHeight = $state<number>();
	let webkitCompositing: boolean | undefined;

	// Resolve the cached environment flag as early as possible so onNavigate can
	// read it synchronously. Until it settles, the helper skips transitions:
	// a missing crossfade is harmless, while the WebKitGTK crash is not.
	void getPlatformWorkarounds().then(
		(workarounds) => {
			webkitCompositing = workarounds.webkitCompositing;
		},
		() => {
			webkitCompositing = true;
		}
	);
	onMount(() => {
		// Asks the browser not to evict saves under storage pressure (Safari drops
		// site data after a week without a visit otherwise)
		navigator.storage?.persist?.().then(
			(granted) => console.debug('[storage] persistent:', granted),
			() => {}
		);
		const viewport = window.visualViewport;
		const resize = () => { viewportHeight = viewport?.height ?? window.innerHeight; };
		resize();
		viewport?.addEventListener('resize', resize);
		window.addEventListener('resize', resize);
		return () => { viewport?.removeEventListener('resize', resize); window.removeEventListener('resize', resize); };
	});

	// Crossfade app-side navigations (app <-> settings) where supported, except
	// when the environment workaround flags WebKitGTK compositing (CachyOS or
	// Hyprland): snapshotting the WebGL page there crashes when Settings opens.
	onNavigate((navigation) => {
		if (
			!shouldUseViewTransition({
				supported: !!document.startViewTransition,
				webkitCompositing
			})
		)
			return;
		return new Promise((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<svelte:head>
	<meta name="robots" content="noindex, nofollow" />
	<!-- Shared app links still get a proper card -->
	<meta property="og:type" content="website" />
	<meta property="og:title" content="Modora" />
	<meta property="og:description" content="Open-source AI companion with 3D VRM avatars, voice chat, and memory." />
	<meta property="og:image" content={`${SITE_URL}/brand-assets/og-image.jpg`} />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:image" content={`${SITE_URL}/brand-assets/og-image.jpg`} />
</svelte:head>

<div class="app" style:height={viewportHeight ? `${viewportHeight}px` : undefined}>
	<ScreenWakeLock />
	{@render children()}
	<UpdateBanner />
</div>

<style>
	.app {
		height: 100dvh;
		width: 100vw;
		overflow: hidden;
	}
</style>
