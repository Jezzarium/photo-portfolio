<script lang="ts">
	import { getCoverPhoto, type Trip } from '#lib/content/types.ts';
	import Photo from '#lib/media/Photo.svelte';
	import { sizes } from '#lib/media/images.ts';
	import { createScrubber } from './scrubber-input.ts';
	import { SCRUBBER_LAYOUT, computeInitialScrubberThumbStyle } from './scrubber-layout.ts';
	import type { SwitcherController } from './switcher-animations.ts';

	let {
		trips,
		activeIndex,
		initialIndex,
		controller
	}: {
		trips: Trip[];
		activeIndex: number;
		initialIndex: number;
		controller: SwitcherController | undefined;
	} = $props();

	let isScrubbing = $state(false);

	const scrubber = createScrubber({
		getInitialIndex: () => initialIndex,
		onScrubbingChange: (scrubbing) => {
			isScrubbing = scrubbing;
		}
	});
</script>

<div
	class={['scrubber', { scrubbing: isScrubbing }]}
	{@attach scrubber.attach(controller, trips.length)}
	style:--thumb-w={`${SCRUBBER_LAYOUT.activeWidth}px`}
	style:--thumb-h={`${SCRUBBER_LAYOUT.activeHeight}px`}
	role="region"
	aria-label="Portfolio filmstrip scrubber"
>
	<ol class="scrubber-strip">
		{#each trips as trip, index (trip.slug)}
			{@const cover = getCoverPhoto(trip)}
			{@const isActive = index === activeIndex}
			{@const initialStyle = computeInitialScrubberThumbStyle(index, initialIndex, trips.length)}
			<li
				class={['scrubber-thumb', { active: isActive }]}
				style:transform={initialStyle.transform}
				style:clip-path={initialStyle.clipPath}
				style:opacity={initialStyle.opacity}
				style:z-index={initialStyle.zIndex}
			>
				<button
					type="button"
					class="scrubber-btn"
					aria-label={`${trip.name} (${trip.year})`}
					aria-current={isActive ? 'true' : undefined}
					onclick={(event) => scrubber.onThumbClick(event, controller, index)}
				>
					{#if cover}
						<Photo
							class="scrubber-photo"
							{trip}
							photo={cover}
							sizes={sizes.scrubber()}
							eager={true}
							alt=""
						/>
					{/if}
					<span
						class="scrubber-ring"
						style:opacity={initialStyle.ringOpacity}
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
		position: relative;
		width: calc(100% + var(--gutter) * 2);
		height: 66px;
		margin-inline: calc(var(--gutter) * -1);
		touch-action: none;
		cursor: grab;
		-webkit-tap-highlight-color: transparent;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			#000 8%,
			#000 92%,
			transparent 100%
		);
		mask-image: linear-gradient(to right, transparent 0%, #000 8%, #000 92%, transparent 100%);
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
		will-change: transform, clip-path, opacity;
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
		border-radius: 7px;
		pointer-events: none;
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--fg) 22%, transparent);
	}

	.scrubber-btn:focus-visible .scrubber-ring {
		opacity: 1 !important;
		box-shadow: inset 0 0 0 2px var(--fg);
	}

	.scrubber-tick {
		position: absolute;
		bottom: 2px;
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
