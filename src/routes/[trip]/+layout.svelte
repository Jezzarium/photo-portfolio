<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { onNavigate, preloadCode } from '$app/navigation';
	import { page } from '$app/state';
	import Photo from '#lib/Photo.svelte';
	import {
		finishOpenPortfolio,
		getPendingOpenSrc,
		hasPendingFlight
	} from '#lib/animations/portfolio-transition.ts';
	import { hero, opened, thumb } from '#lib/hero.svelte.ts';
	import { preload, ratio, sizes, srcset } from '#lib/images.ts';

	let { data, children } = $props();
	let trip = $derived(data.trip);
	let cover = $derived(trip.photos.find((p) => p.id === trip.cover) ?? trip.photos[0]);

	// Synchronously hold the banner/copy/grid before first paint when arriving from the switcher
	// so the empty hero frame never flashes behind the expanding cover portal.
	const initialFlight = untrack(() => hasPendingFlight('open', data.trip.slug));
	const initialPreview = untrack(() => getPendingOpenSrc(data.trip.slug));
	let awaitingBanner = $state(initialFlight);
	let awaitingEntrance = $state(initialFlight);
	let heroPreview = $state(initialPreview);

	let bannerEl = $state<HTMLElement>();
	let bannerCopyEl = $state<HTMLElement>();
	let gridEl = $state<HTMLUListElement>();

	// Opening a photo from the grid: tell the viewer to fly it in from its thumbnail.
	onNavigate(({ from, to }) => {
		const id = to?.params?.photo;
		if (!id || from?.params?.photo || to?.params?.trip !== trip.slug) return;
		const img = thumb(id)?.querySelector('img');
		opened.id = id;
		opened.preview = img?.complete && img.naturalWidth ? img.currentSrc : undefined;
	});

	// Run the shared-element cover expansion + staggered grid cascade whenever a portfolio mounts.
	$effect(() => {
		const slug = trip.slug;
		const banner = bannerEl;
		const copy = bannerCopyEl;
		const grid = gridEl;
		if (!banner || !copy || !grid) return;

		const arriving = hasPendingFlight('open', slug);
		if (arriving) {
			awaitingBanner = true;
			awaitingEntrance = true;
			heroPreview = getPendingOpenSrc(slug);
		}

		let alive = true;
		let cleanup: (() => void) | undefined;

		const gridItems = [...grid.querySelectorAll<HTMLElement>('li')];
		finishOpenPortfolio({
			slug,
			bannerEl: banner,
			bannerCopyEl: copy,
			gridItems,
			onFlightStart: () => {
				if (alive) awaitingEntrance = false;
			},
			onBannerReveal: () => {
				if (alive) awaitingBanner = false;
			}
		}).then((fn) => {
			if (!alive) {
				fn();
				return;
			}
			cleanup = fn;
		});

		return () => {
			alive = false;
			cleanup?.();
		};
	});

	// The viewer's code stays out of the page's first load, but is fetched once the page has
	// finished loading and the browser is idle, so opening a photo never waits on it.
	onMount(() => {
		const fetchViewer = () => preloadCode('/[trip]/[photo]');
		// Safari has no requestIdleCallback.
		let cancel: (() => void) | undefined;
		const idle = () => {
			if ('requestIdleCallback' in window) {
				const id = requestIdleCallback(fetchViewer);
				cancel = () => cancelIdleCallback(id);
			} else {
				const id = setTimeout(fetchViewer, 200);
				cancel = () => clearTimeout(id);
			}
		};
		if (document.readyState === 'complete') idle();
		else addEventListener('load', idle, { once: true });
		return () => {
			removeEventListener('load', idle);
			cancel?.();
			clearTimeout(intent);
		};
	});

	/* Hovering a thumbnail gets its full-size image ready for opening. With a mouse, only once the
	   pointer settles on it: running it over the grid shouldn't queue up a download for every photo
	   it crosses, while the thumbnails themselves are still loading. A touch goes straight ahead,
	   since it's about to open. */
	let intent: ReturnType<typeof setTimeout> | undefined;

	function hover(e: PointerEvent, photo: (typeof trip.photos)[number]) {
		clearTimeout(intent);
		const go = () => preload(srcset(trip, photo), sizes.viewer(photo));
		if (e.pointerType === 'mouse') intent = setTimeout(go, 80);
		else go();
	}
</script>

<svelte:head>
	<title>{trip.name} — Photographs</title>
</svelte:head>

<header
	class="hero-banner"
	class:flight-hidden={awaitingBanner}
	class:flight-entering={awaitingEntrance}
	bind:this={bannerEl}
>
	<div class="hero-banner-media">
		{#if cover}
			<Photo
				class="hero-cover"
				{trip}
				photo={cover}
				sizes="(max-width: 720px) 100vw, 92vw"
				preview={heroPreview}
				eager={true}
				fetchpriority="high"
				alt=""
			/>
		{/if}
		<div class="hero-scrim" aria-hidden="true"></div>
	</div>
	<div class="hero-copy" bind:this={bannerCopyEl}>
		<div class="hero-eyebrow">
			<span>{trip.year}</span>
			<span aria-hidden="true">·</span>
			<span>{trip.photos.length} {trip.photos.length === 1 ? 'photo' : 'photos'}</span>
			{#if trip.isPlaceholder}
				<span class="hero-badge">Placeholder</span>
			{/if}
		</div>
		<h1>{trip.name}</h1>
		{#if trip.tagline}
			<p class="hero-tagline">{trip.tagline}</p>
		{/if}
	</div>
</header>

<!-- The grid stays mounted while a photo is open, so closing it keeps the scroll position. The
     first few thumbnails load first, unless a photo is open over them (landing on its link). -->
<ul class="grid" class:flight-entering={awaitingEntrance} bind:this={gridEl}>
	{#each trip.photos as photo, i (photo.id)}
		{@const flying = hero.hidden === photo.id}
		<li style:--ar={ratio(photo)} style:--i={Math.min(i, 12)} data-thumb={photo.id}>
			<a
				href="/{trip.slug}/{photo.id}"
				data-sveltekit-reset="false"
				onpointerenter={(e) => hover(e, photo)}
				onpointerleave={() => clearTimeout(intent)}
			>
				<Photo
					class="thumb {flying ? 'flying' : ''}"
					{trip}
					photo={photo}
					sizes={sizes.thumb(photo)}
					eager={i < 6 || flying}
					fetchpriority={i < 4 && !page.params.photo ? 'high' : undefined}
				/>
				<span>{photo.title}</span>
			</a>
		</li>
	{/each}
</ul>

{@render children()}

<style>
	/* Editorial hero banner that receives the flying portfolio cover from the home switcher. */
	.hero-banner {
		position: relative;
		height: clamp(230px, 38svh, 420px);
		margin: 52px 0 36px;
		border-radius: 16px;
		overflow: hidden;
		background: color-mix(in oklab, var(--fg) 8%, var(--bg));
		box-shadow:
			0 24px 54px -26px rgb(0 0 0 / 0.28),
			0 0 0 0.5px color-mix(in oklab, var(--fg) 12%, transparent);
	}

	.hero-banner.flight-hidden {
		visibility: hidden;
	}

	.hero-banner.flight-hidden .hero-copy {
		visibility: visible;
	}

	.hero-banner.flight-entering .hero-copy,
	.grid.flight-entering li:nth-child(-n + 12) {
		opacity: 0;
	}

	.hero-banner-media {
		position: absolute;
		inset: 0;
	}

	.hero-banner-media :global(.hero-cover) {
		width: 100%;
		height: 100%;
	}

	.hero-scrim {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			to bottom,
			rgb(0 0 0 / 0.04) 0%,
			rgb(0 0 0 / 0.14) 48%,
			rgb(0 0 0 / 0.58) 100%
		);
		pointer-events: none;
	}

	.hero-copy {
		position: absolute;
		inset: auto 0 0;
		z-index: 16; /* sits cleanly above the z-15 expanding cover portal */
		padding: clamp(20px, 3vw, 36px);
		color: #fff;
		text-shadow: 0 2px 16px rgb(0 0 0 / 0.28);
	}

	.hero-eyebrow {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		letter-spacing: 0.02em;
		color: rgb(255 255 255 / 0.82);
		font-variant-numeric: tabular-nums;
	}

	.hero-badge {
		font-size: 10px;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgb(255 255 255 / 0.18);
		backdrop-filter: blur(8px);
		-webkit-backdrop-filter: blur(8px);
	}

	h1 {
		margin-top: 4px;
		font-size: clamp(28px, 4.4vw, 48px);
		line-height: 1.06;
		letter-spacing: -0.015em;
		width: fit-content;
	}

	.hero-tagline {
		margin-top: 6px;
		max-width: 54ch;
		font-size: clamp(14px, 1.5vw, 16px);
		color: rgb(255 255 255 / 0.84);
	}

	/* Justified rows: items grow in proportion to their aspect ratio, so every
	   photo in a row ends up the same height. Pure CSS, no layout script. */
	.grid {
		--row: 300px;
		display: flex;
		flex-wrap: wrap;
		gap: 32px 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.grid::after {
		content: '';
		flex: 999 1 0;
	}

	li {
		flex: var(--ar) 1 calc(var(--ar) * var(--row));
		min-width: 0;
	}

	.grid :global(.thumb) {
		aspect-ratio: var(--ar);
	}

	/* The photo itself is flying to or from here. */
	.grid :global(.thumb.flying) {
		visibility: hidden;
	}

	li span {
		display: block;
		margin-top: 8px;
		font-size: 13px;
		color: var(--muted);
		transition: color 150ms ease;
	}

	li a:hover span {
		color: var(--fg);
	}

	@media (max-width: 640px) {
		.hero-banner {
			height: clamp(210px, 34svh, 300px);
			margin: 56px 0 24px;
			border-radius: 14px;
		}

		.grid {
			--row: 180px;
			gap: 24px 8px;
		}
	}
</style>
