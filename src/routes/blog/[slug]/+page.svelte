<script lang="ts">
	import { marketingImage } from '$lib/utils/marketing-images';
	import '$lib/styles/prose.css';
	import { formatDate } from '$lib/utils/format-date';
	import { SITE_URL } from '$lib/config/site';
	import { addCodeCopyButtons } from '$lib/utils/add-code-copy-buttons';
	import { browser } from '$app/environment';
	import type { PageData } from './$types';
	import PostCard from '$lib/components/marketing/PostCard.svelte';

	let { data }: { data: PageData } = $props();

	let articleEl = $state<HTMLElement | null>(null);
	let toc = $state<Array<{ id: string; text: string; level: number }>>([]);
	let activeId = $state('');

	function scrollToHeading(e: MouseEvent, id: string) {
		e.preventDefault();
		const el = document.getElementById(id);
		if (!el) return;
		el.scrollIntoView({ behavior: 'smooth', block: 'start' });
		history.replaceState(null, '', `#${id}`);
		activeId = id;
	}

	// Build the "On this page" list from the post's headings and scroll-spy them.
	$effect(() => {
		void data.content;
		if (!browser || !articleEl) return;

		let observer: IntersectionObserver | null = null;
		const raf = requestAnimationFrame(() => {
			addCodeCopyButtons('.blog-post');

			const headings = Array.from(articleEl!.querySelectorAll<HTMLElement>('h2[id], h3[id]'));
			toc = headings.map((h) => ({
				id: h.id,
				text: h.textContent ?? '',
				level: h.tagName === 'H3' ? 3 : 2
			}));
			activeId = headings[0]?.id ?? '';

			if (!headings.length) return;
			observer = new IntersectionObserver(
				(entries) => {
					for (const entry of entries) {
						if (entry.isIntersecting) activeId = (entry.target as HTMLElement).id;
					}
				},
				{ rootMargin: '0px 0px -75% 0px', threshold: 0 }
			);
			headings.forEach((h) => observer!.observe(h));
		});

		return () => {
			cancelAnimationFrame(raf);
			observer?.disconnect();
		};
	});
</script>

<svelte:head>
	<title>{data.metadata?.title || 'Blog'} - Modora</title>
	{#if data.metadata?.description}
		<meta name="description" content={data.metadata.description} />
	{/if}
	<meta property="og:type" content="article" />
	<meta property="og:title" content={data.metadata?.title || 'Blog'} />
	{#if data.metadata?.description}
		<meta property="og:description" content={data.metadata.description} />
	{/if}
	<meta property="og:image" content={data.metadata?.image ? `${SITE_URL}${data.metadata.image}` : `${SITE_URL}/brand-assets/thumbnail.jpg`} />
	<meta property="og:url" content={`${SITE_URL}/blog/${data.slug}`} />
	<meta property="og:site_name" content="Modora" />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={data.metadata?.title || 'Blog'} />
	{#if data.metadata?.description}
		<meta name="twitter:description" content={data.metadata.description} />
	{/if}
	<meta name="twitter:image" content={data.metadata?.image ? `${SITE_URL}${data.metadata.image}` : `${SITE_URL}/brand-assets/thumbnail.jpg`} />
	<link rel="canonical" href={`${SITE_URL}/blog/${data.slug}`} />
	{@html `<script type="application/ld+json">${JSON.stringify({
		'@context': 'https://schema.org',
		'@type': 'BlogPosting',
		headline: data.metadata?.title,
		description: data.metadata?.description,
		image: data.metadata?.image ? `${SITE_URL}${data.metadata.image}` : `${SITE_URL}/brand-assets/thumbnail.jpg`,
		datePublished: data.metadata?.date,
		url: `${SITE_URL}/blog/${data.slug}`,
		author: {
			'@type': 'Organization',
			name: 'Modora',
			url: SITE_URL
		},
		publisher: {
			'@type': 'Organization',
			name: 'Modora',
			url: SITE_URL
		}
	})}</script>`}
	{@html '<style>html { scroll-padding-top: 6rem; }</style>'}
</svelte:head>

<div class="post-page">
	<header class="post-head">
		<p class="post-meta">
			{#if data.metadata?.date}
				<time datetime={String(data.metadata.date)}>{formatDate(data.metadata.date)}</time>
			{/if}
			{#if data.metadata?.tag}
				<span>{data.metadata.tag}</span>
			{/if}
			<span>Charles J. (CJ) Dyas</span>
		</p>

		{#if data.metadata?.title}
			<h1 class="post-title">{data.metadata.title}</h1>
		{/if}

		{#if data.metadata?.description}
			<p class="post-lead">{data.metadata.description}</p>
		{/if}
	</header>

	{#if data.metadata?.image}
		<div class="post-banner">
			<img
				{...marketingImage(data.metadata.image, '(max-width: 1000px) calc(100vw - 36px), 960px')}
				fetchpriority="high"
				alt=""
			/>
		</div>
	{/if}

	<div class="post-layout" class:has-toc={toc.length > 0}>
		{#if toc.length}
			<aside class="toc" aria-label="Table of contents">
				<p class="toc-title">On this page</p>
				<ul class="toc-list">
					{#each toc as heading}
						<li class:sub={heading.level === 3}>
							<a
								href={`#${heading.id}`}
								class:active={activeId === heading.id}
								onclick={(e) => scrollToHeading(e, heading.id)}
							>
								{heading.text}
							</a>
						</li>
					{/each}
				</ul>
			</aside>
		{/if}

		<article class="blog-post prose" bind:this={articleEl}>
			<data.content />
		</article>
	</div>
</div>

{#if data.more.length}
	<section class="more" aria-labelledby="more-title">
		<h2 id="more-title" class="more-title">Keep reading</h2>
		<div class="more-grid">
			{#each data.more as post (post.slug)}
				<PostCard {post} />
			{/each}
		</div>
	</section>
{/if}
