<script lang="ts">
	import type { Photo as PhotoData, Trip } from '#lib/content/types.ts';
	import Photo from '#lib/media/Photo.svelte';

	let {
		trip,
		cover,
		awaitingBanner = false,
		awaitingEntrance = false,
		heroPreview,
		bannerEl = $bindable<HTMLElement | undefined>(),
		bannerCopyEl = $bindable<HTMLElement | undefined>()
	}: {
		trip: Trip;
		cover: PhotoData | undefined;
		awaitingBanner?: boolean;
		awaitingEntrance?: boolean;
		heroPreview?: string;
		bannerEl?: HTMLElement;
		bannerCopyEl?: HTMLElement;
	} = $props();

	function attachBanner(element: HTMLElement) {
		bannerEl = element;
		return () => {
			bannerEl = undefined;
		};
	}

	function attachBannerCopy(element: HTMLElement) {
		bannerCopyEl = element;
		return () => {
			bannerCopyEl = undefined;
		};
	}
</script>

<header
	class={[
		'hero-banner',
		{ 'flight-hidden': awaitingBanner, 'flight-entering': awaitingEntrance }
	]}
	{@attach attachBanner}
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
	<div class="hero-copy" {@attach attachBannerCopy}>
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

	.hero-banner.flight-entering .hero-copy {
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

	@media (max-width: 640px) {
		.hero-banner {
			height: clamp(210px, 34svh, 300px);
			margin: 56px 0 24px;
			border-radius: 14px;
		}
	}
</style>
