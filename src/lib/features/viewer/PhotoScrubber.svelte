<script lang="ts">
	import { untrack } from 'svelte';
	import type { Trip } from '#lib/content/types.ts';
	import { sizes } from '#lib/media/images.ts';
	import Photo from '#lib/media/Photo.svelte';
	import type { ViewerPager } from './pager.ts';
	import { createPhotoScrubber } from './scrubber-input.ts';
	import {
	SCRUBBER_LAYOUT,
	computeScrubberLayout,
	formatThumbClipPath
} from './scrubber-layout.ts';

	let {
		trip,
		activeIndex,
		initialIndex,
		pager,
		onScrubStart,
		onScrubbingChange
	}: {
		trip: Trip;
		activeIndex: number;
		initialIndex: number;
		pager: ViewerPager;
		onScrubStart?: () => void;
		onScrubbingChange?: (scrubbing: boolean) => void;
	} = $props();

	let isScrubbing = $state(false);
	let lastSettledCenter = untrack(() => initialIndex);
	const eagerCenter = $derived.by(() => {
		if (!isScrubbing) lastSettledCenter = activeIndex;
		return lastSettledCenter;
	});

	// Compute all initial poses once (O(N)) rather than re-running layout per thumbnail (O(N^2)).
	const initialPoses = $derived(computeScrubberLayout(trip.photos.length, initialIndex, 1));

	const scrubber = createPhotoScrubber({
		getInitialIndex: () => initialIndex,
		onScrubStart: () => onScrubStart?.(),
		onScrubbingChange: (scrubbing) => {
			isScrubbing = scrubbing;
			onScrubbingChange?.(scrubbing);
		}
	});
</script>

<div
	class={['scrubber', { scrubbing: isScrubbing }]}
	{@attach scrubber.attach(pager, trip.photos.length)}
	style:--thumb-w={`${SCRUBBER_LAYOUT.activeWidth}px`}
	style:--thumb-h={`${SCRUBBER_LAYOUT.activeHeight}px`}
	role="region"
	aria-label="Photo filmstrip scrubber"
>
	<ol class="scrubber-strip">
		{#each trip.photos as item, index (item.id)}
			{@const isActive = index === activeIndex}
			{@const pose = initialPoses[index]}
			<li
				class={['scrubber-thumb', { active: isActive }]}
				style:transform={pose ? `translate3d(${pose.translateX.toFixed(2)}px, 0px, 0px)` : 'translate3d(0px, 0px, 0px)'}
				style:clip-path={pose ? formatThumbClipPath(pose) : 'inset(0px 0px 0px 0px round 5px)'}
				style:opacity={pose ? pose.opacity : 0}
				style:z-index={pose ? pose.zIndex : 10}
			>
				<button
					type="button"
					class="scrubber-btn"
					aria-label={`${item.title} (${index + 1} of ${trip.photos.length})`}
					aria-current={isActive ? 'true' : undefined}
					onclick={(event) => scrubber.onThumbClick(event, pager, index)}
				>
					<Photo
						class="scrubber-photo"
						{trip}
						photo={item}
						sizes={sizes.scrubber()}
						eager={Math.abs(index - eagerCenter) <= 10}
						sweep={false}
						alt=""
					/>
					<span
						class="scrubber-ring"
						style:opacity={pose ? pose.ringOpacity : 0}
						aria-hidden="true"
					></span>
				</button>
			</li>
		{/each}
	</ol>
	<span class="scrubber-tick" aria-hidden="true"></span>
</div>

<style>
	.scrubber {
		--scrubber-edge: color-mix(in oklab, var(--scrubber-tint, transparent) 14%, var(--bg));
		position: relative;
		width: calc(100% + var(--gutter) * 2);
		height: 60px;
		margin-inline: calc(var(--gutter) * -1);
		overflow: hidden;
		touch-action: none;
		cursor: grab;
		-webkit-tap-highlight-color: transparent;
	}

	.scrubber::before,
	.scrubber::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		width: 8%;
		z-index: 30;
		pointer-events: none;
	}

	.scrubber::before {
		left: 0;
		background: linear-gradient(to right, var(--scrubber-edge), transparent);
	}

	.scrubber::after {
		right: 0;
		background: linear-gradient(to left, var(--scrubber-edge), transparent);
	}

	.scrubber.scrubbing {
		cursor: grabbing;
	}

	.scrubber-strip {
		position: relative;
		width: 100%;
		height: 100%;
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.scrubber-thumb {
		position: absolute;
		top: 50%;
		left: 50%;
		width: var(--thumb-w);
		height: var(--thumb-h);
		margin-left: calc(var(--thumb-w) / -2);
		margin-top: calc(var(--thumb-h) / -2 - 2px);
		background: color-mix(in oklab, var(--fg) 10%, var(--bg));
	}

	.scrubber-btn {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: inherit;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}

	.scrubber-btn :global(.scrubber-photo) {
		width: 100%;
		height: 100%;
		pointer-events: none;
	}

	.scrubber-ring {
		position: absolute;
		inset: 0;
		border-radius: 6px;
		pointer-events: none;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--fg) 24%, transparent);
	}

	.scrubber-btn:focus-visible .scrubber-ring {
		opacity: 1 !important;
		box-shadow: inset 0 0 0 2px var(--fg);
	}

	.scrubber-tick {
		position: absolute;
		bottom: 1px;
		left: 50%;
		width: 4px;
		height: 4px;
		border-radius: 999px;
		background: var(--fg);
		opacity: 0;
		transform: translate3d(-50%, 0, 0) scale(0.5);
		pointer-events: none;
		will-change: transform, opacity;
	}
</style>
