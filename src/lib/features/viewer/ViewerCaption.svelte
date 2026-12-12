<script lang="ts">
	import { fade } from 'svelte/transition';
	import type { Photo } from '#lib/content/types.ts';
	import { prefersReducedMotion } from '#lib/motion/physics.ts';

	/** Horizontal drift distance (px) when transitioning captions between adjacent photos. */
	const CAPTION_DRIFT_X_PX = 12;
	/** Vertical rise distance (px) when the caption enters on initial viewer open. */
	const CAPTION_OPEN_DRIFT_Y_PX = 8;
	/** Outgoing caption fade duration (ms). */
	const CAPTION_FADE_OUT_MS = 120;

	let {
		photo,
		index,
		totalCount,
		prevHref,
		nextHref,
		driftDirection,
		isOpening = false,
		asideEl = $bindable<HTMLElement | undefined>()
	}: {
		photo: Photo;
		index: number;
		totalCount: number;
		prevHref: string | undefined;
		nextHref: string | undefined;
		driftDirection: number;
		isOpening?: boolean;
		asideEl?: HTMLElement;
	} = $props();

	function attachAside(element: HTMLElement) {
		asideEl = element;
		return () => {
			asideEl = undefined;
		};
	}
</script>

<aside class={{ opening: isOpening }} {@attach attachAside}>
	<div class="captions">
		{#key photo.id}
			<div
				class="caption"
				style:--dx="{driftDirection * CAPTION_DRIFT_X_PX}px"
				style:--dy="{driftDirection ? 0 : CAPTION_OPEN_DRIFT_Y_PX}px"
				out:fade={{ duration: prefersReducedMotion() ? 0 : CAPTION_FADE_OUT_MS }}
			>
				<h2>{photo.title}</h2>
				{#if photo.description}<p>{photo.description}</p>{/if}
			</div>
		{/key}
	</div>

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

	@keyframes caption-in {
		from {
			opacity: 0;
			transform: translate(var(--dx), var(--dy));
		}
	}

	h2 {
		font-size: 20px;
	}

	.caption p {
		margin-top: 10px;
		color: var(--muted);
		max-width: 36ch;
	}

	nav {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-top: 32px;
		font-size: 13px;
		color: var(--muted);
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
			padding: 0 var(--gutter) 24px;
		}

		nav {
			margin-top: 16px;
		}
	}
</style>
