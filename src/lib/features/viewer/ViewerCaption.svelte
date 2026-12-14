<script lang="ts">
	import { fade } from 'svelte/transition';
	import type { Photo, Trip } from '#lib/content/types.ts';
	import { prefersReducedMotion } from '#lib/motion/physics.ts';
	import type { ViewerPager } from './pager.ts';
	import PhotoScrubber from './PhotoScrubber.svelte';

	/** Horizontal drift distance (px) when transitioning captions between adjacent photos. */
	const CAPTION_DRIFT_X_PX = 12;
	/** Vertical rise distance (px) when the caption enters on initial viewer open. */
	const CAPTION_OPEN_DRIFT_Y_PX = 8;
	/** Outgoing caption fade duration (ms). */
	const CAPTION_FADE_OUT_MS = 120;

	let {
		trip,
		photo,
		index,
		initialIndex,
		totalCount,
		prevHref,
		nextHref,
		driftDirection,
		pager,
		isOpening = false,
		isScrubbing = false,
		onScrubStart,
		onScrubbingChange,
		asideEl = $bindable<HTMLElement | undefined>()
	}: {
		trip: Trip;
		photo: Photo;
		index: number;
		initialIndex: number;
		totalCount: number;
		prevHref: string | undefined;
		nextHref: string | undefined;
		driftDirection: number;
		pager: ViewerPager;
		isOpening?: boolean;
		isScrubbing?: boolean;
		onScrubStart?: () => void;
		onScrubbingChange?: (scrubbing: boolean) => void;
		asideEl?: HTMLElement;
	} = $props();

	/** Breakpoint matching the CSS mobile layout where the filmstrip scrubber is shown. */
	const MOBILE_SCRUBBER_MEDIA_QUERY = '(max-width: 899px)';

	let showMobileScrubber = $state(false);

	function attachAside(element: HTMLElement) {
		asideEl = element;
		const query = window.matchMedia(MOBILE_SCRUBBER_MEDIA_QUERY);
		const sync = () => {
			showMobileScrubber = query.matches;
		};
		sync();
		query.addEventListener('change', sync);
		return () => {
			query.removeEventListener('change', sync);
			asideEl = undefined;
		};
	}
</script>

<aside class={{ opening: isOpening, 'has-scrubber': totalCount > 1 }} {@attach attachAside}>
	<div class="captions">
		{#key photo.id}
			<div
				class={['caption', { scrubbing: isScrubbing }]}
				style:--dx="{driftDirection * CAPTION_DRIFT_X_PX}px"
				style:--dy="{driftDirection ? 0 : CAPTION_OPEN_DRIFT_Y_PX}px"
				out:fade={{ duration: prefersReducedMotion() || isScrubbing ? 0 : CAPTION_FADE_OUT_MS }}
			>
				<div class="caption-head">
					<h2>{photo.title}</h2>
					<span class="mobile-count">{index + 1} / {totalCount}</span>
				</div>
				{#if photo.description}<p>{photo.description}</p>{/if}
			</div>
		{/key}
	</div>

	{#if totalCount > 1 && showMobileScrubber}
		<div class="mobile-scrubber" style:--scrubber-tint={photo.color}>
			<PhotoScrubber
				{trip}
				activeIndex={index}
				{initialIndex}
				{pager}
				{onScrubStart}
				{onScrubbingChange}
			/>
		</div>
	{/if}

	<nav>
		<span class="count">{index + 1} / {totalCount}</span>
		<span class="arrows">
			{#if prevHref}
				<a
					href={prevHref}
					data-sveltekit-reset="false"
					data-sveltekit-replacestate
					aria-label="Previous photo"
				>
					←
				</a>
			{:else}
				<span aria-hidden="true">←</span>
			{/if}
			{#if nextHref}
				<a
					href={nextHref}
					data-sveltekit-reset="false"
					data-sveltekit-replacestate
					aria-label="Next photo"
				>
					→
				</a>
			{:else}
				<span aria-hidden="true">→</span>
			{/if}
		</span>
	</nav>
</aside>

<style>
	aside {
		display: flex;
		flex-direction: column;
		padding: 40px 40px 40px 0;
	}

	aside.opening {
		animation: fade-in 250ms 100ms cubic-bezier(0.33, 1, 0.68, 1) backwards;
	}

	@keyframes fade-in {
		from {
			opacity: 0;
		}
	}

	/* The outgoing caption fades out in the same spot the new one drifts into. */
	.captions {
		display: grid;
		margin-top: auto;
	}

	.caption {
		grid-area: 1 / 1;
		align-self: end;
		animation: caption-in var(--spring-ui-duration) var(--spring-ui) backwards;
	}

	.caption.scrubbing {
		animation: none;
	}

	@keyframes caption-in {
		from {
			opacity: 0;
			transform: translate(var(--dx), var(--dy));
		}
	}

	.caption-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
	}

	.mobile-count {
		display: none;
		flex-shrink: 0;
		font-size: 13px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}

	h2 {
		font-size: 20px;
	}

	.caption p {
		margin-top: 10px;
		color: var(--muted);
		max-width: 36ch;
	}

	.mobile-scrubber {
		display: none;
		margin-top: 12px;
	}

	nav {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-top: 32px;
		font-size: 13px;
		color: var(--muted);
	}

	.count {
		font-variant-numeric: tabular-nums;
	}

	.arrows {
		display: flex;
		gap: 4px;
	}

	.arrows > * {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		font-size: 18px;
	}

	.arrows span {
		opacity: 0.3;
	}

	.arrows a {
		color: var(--fg);
	}

	@media (max-width: 899px) {
		aside {
			padding: 0 var(--gutter) calc(14px + env(safe-area-inset-bottom));
		}

		.caption p {
			margin-top: 4px;
		}

		aside.has-scrubber .mobile-count {
			display: inline;
		}

		aside.has-scrubber .mobile-scrubber {
			display: block;
		}

		aside.has-scrubber nav {
			display: none;
		}

		nav {
			margin-top: 16px;
		}
	}
</style>
