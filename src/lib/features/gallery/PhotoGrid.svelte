<script lang="ts">
	import type { Photo as PhotoData, Trip } from '#lib/content/types.ts';
	import { preload, ratio, sizes, srcset } from '#lib/media/images.ts';
	import Photo from '#lib/media/Photo.svelte';
	import { getGalleryHandoff } from './handoff.svelte.ts';

	/** Delay before a resting mouse pointer triggers speculative full-res preloading. */
	const HOVER_PRELOAD_DELAY_MS = 80;
	/** Number of leading thumbnails loaded eagerly on initial render. */
	const EAGER_THUMBNAIL_COUNT = 6;
	/** Number of leading thumbnails prioritized when no lightbox is open over the grid. */
	const HIGH_PRIORITY_THUMBNAIL_COUNT = 4;
	/** Cap on CSS stagger index (`--i`) so offscreen rows do not accumulate long delays. */
	const MAX_STAGGER_INDEX = 12;

	let {
		trip,
		awaitingEntrance = false,
		isPhotoRouteOpen = false,
		gridEl = $bindable<HTMLUListElement | undefined>()
	}: {
		trip: Trip;
		awaitingEntrance?: boolean;
		isPhotoRouteOpen?: boolean;
		gridEl?: HTMLUListElement;
	} = $props();

	const handoff = getGalleryHandoff();

	/* Hovering a thumbnail gets its full-size image ready for opening. Only on mouse pointers, and
	   only once the pointer settles on it: sweeping across the grid or scrolling on touch shouldn't
	   queue up full-res downloads for every thumbnail crossed. */
	let hoverPreloadTimer: ReturnType<typeof setTimeout> | undefined;

	function attachGrid(element: HTMLUListElement) {
		gridEl = element;
		return () => {
			clearTimeout(hoverPreloadTimer);
			gridEl = undefined;
		};
	}

	function handleThumbnailPointerEnter(event: PointerEvent, photo: PhotoData) {
		clearTimeout(hoverPreloadTimer);
		if (event.pointerType !== 'mouse') return;
		hoverPreloadTimer = setTimeout(
			() => preload(srcset(trip, photo), sizes.viewer(photo)),
			HOVER_PRELOAD_DELAY_MS
		);
	}

	function cancelThumbnailPreload() {
		clearTimeout(hoverPreloadTimer);
	}
</script>

<!-- The grid stays mounted while a photo is open, so closing it preserves scroll position. The
     first few thumbnails load first, unless a photo is open over them (deep-link landing). -->
<ul class={['grid', { 'flight-entering': awaitingEntrance }]} {@attach attachGrid}>
	{#each trip.photos as photo, photoIndex (photo.id)}
		{@const isFlying = handoff.hiddenThumbId === photo.id}
		<li
			style:--ar={ratio(photo)}
			style:--i={Math.min(photoIndex, MAX_STAGGER_INDEX)}
			data-thumb={photo.id}
		>
			<a
				href="/{trip.slug}/{photo.id}"
				data-sveltekit-reset="false"
				onpointerenter={(event) => handleThumbnailPointerEnter(event, photo)}
				onpointerleave={cancelThumbnailPreload}
			>
				<Photo
					class={isFlying ? 'thumb flying' : 'thumb'}
					{trip}
					{photo}
					sizes={sizes.thumb(photo)}
					eager={photoIndex < EAGER_THUMBNAIL_COUNT || isFlying}
					fetchpriority={photoIndex < HIGH_PRIORITY_THUMBNAIL_COUNT && !isPhotoRouteOpen
						? 'high'
						: undefined}
				/>
				<span>{photo.title}</span>
			</a>
		</li>
	{/each}
</ul>

<style>
	.grid.flight-entering li:nth-child(-n + 12) {
		opacity: 0;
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
		flex: 99999 1 0;
	}

	li {
		/* Multiply flex-grow by 100 so a single portrait photo (--ar < 1) on a narrow row still has
		   sum(flex-grow) >= 1 and expands to 100% of the row width instead of leaving a right gap. */
		flex: calc(var(--ar) * 100) 1 calc(var(--ar) * var(--row));
		min-width: 0;
	}

	.grid :global(.thumb) {
		aspect-ratio: var(--ar);
		border-radius: 16px;
	}

	/* The photo itself is flying to or from here. */
	.grid :global(.thumb.flying) {
		visibility: hidden;
	}

	li a {
		display: block;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}

	li a:focus-visible :global(.thumb) {
		box-shadow:
			0 0 0 2px var(--bg),
			0 0 0 4px var(--fg);
	}

	li span {
		display: block;
		margin-top: 8px;
		font-size: 13px;
		color: var(--muted);
		text-align: center;
		transition: color 150ms ease;
	}

	li a:focus-visible span {
		color: var(--fg);
	}

	/* Only devices that can truly hover: on touch, tapping to scroll fires :hover and leaves the
	   title stuck lit while every other title stays muted. */
	@media (hover: hover) {
		li a:hover span {
			color: var(--fg);
		}
	}

	@media (max-width: 640px) {
		.grid {
			--row: 180px;
			gap: 24px 8px;
		}

		.grid::after {
			display: none;
		}

		.grid :global(.thumb) {
			border-radius: 14px;
		}
	}

	@media (max-height: 500px) and (orientation: landscape) {
		.grid {
			--row: 170px;
			gap: 20px 10px;
		}

		.grid :global(.thumb) {
			border-radius: 14px;
		}
	}
</style>
