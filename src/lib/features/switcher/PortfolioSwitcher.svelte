<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { getCoverPhoto, type Trip } from '#lib/content/types.ts';
	import {
		clearPendingFlight,
		finishClosePortfolio,
		getPendingCloseSlug,
		hasPendingFlight
	} from '#lib/features/portfolio-transition/transition.ts';
	import Photo from '#lib/media/Photo.svelte';
	import { sizes } from '#lib/media/images.ts';
	import PortfolioScrubber from './PortfolioScrubber.svelte';
	import { computeInitialCardStyle, computeInitialDetailsStyle } from './card-layout.ts';
	import {
		getRememberedIndex,
		mountSwitcher,
		setRememberedIndex,
		type SwitcherController
	} from './switcher-animations.ts';
	import { createSwitcherInput } from './switcher-input.ts';

	let { trips }: { trips: Trip[] } = $props();

	function resolveInitialIndex(list: Trip[]): number {
		const returningSlug = getPendingCloseSlug();
		if (returningSlug) {
			const matchIndex = list.findIndex((trip) => trip.slug === returningSlug);
			if (matchIndex >= 0) {
				setRememberedIndex(matchIndex);
				return matchIndex;
			}
		}
		return getRememberedIndex(list.length);
	}

	const initialIndex = untrack(() => resolveInitialIndex(trips));
	let activeIndex = $state(initialIndex);
	let isDragging = $state(false);

	let stageEl: HTMLElement | undefined;
	const cardEls: HTMLElement[] = [];

	let controller = $state.raw<SwitcherController | undefined>(undefined);

	let activeTrip = $derived(trips[activeIndex] ?? trips[0]);
	let activeCover = $derived(activeTrip ? getCoverPhoto(activeTrip) : undefined);

	function registerCard(index: number) {
		return (node: HTMLElement) => {
			cardEls[index] = node;
			return () => {
				if (cardEls[index] === node) delete cardEls[index];
			};
		};
	}

	function attachStage(node: HTMLElement) {
		stageEl = node;
		return () => {
			if (stageEl === node) stageEl = undefined;
		};
	}

	const input = createSwitcherInput({
		getController: () => controller,
		getStageElement: () => stageEl,
		getCardWidth: () => cardEls[0]?.offsetWidth ?? 0,
		getCardCount: () => trips.length,
		getActiveIndex: () => activeIndex,
		onDraggingChange: (dragging) => {
			isDragging = dragging;
		},
		onActivateCurrent: () => {
			if (activeTrip) goto(`/${activeTrip.slug}`);
		}
	});

	function attachSwitcher(cardCount: number) {
		return (root: HTMLElement) => {
			if (cardCount === 0) return;

			const stage = root.querySelector<HTMLElement>('.switcher-stage');
			const detailsSlot = root.querySelector<HTMLElement>('.switcher-details-slot');
			const detailItems = Array.from(root.querySelectorAll<HTMLElement>('.switcher-details'));
			const cards = Array.from(root.querySelectorAll<HTMLElement>('.card'));
			if (!stage || !detailsSlot || cards.length === 0) return;

			const returning = hasPendingFlight('close');
			const startIndex = untrack(() => activeIndex);
			const hiddenFrame = returning
				? cards[startIndex]?.querySelector<HTMLElement>('.card-frame')
				: undefined;

			if (hiddenFrame) hiddenFrame.style.visibility = 'hidden';

			let alive = true;
			let resizeObserver: ResizeObserver | undefined;
			let cleanupClose: (() => void) | undefined;

			mountSwitcher({
				root,
				cards,
				detailsSlotEl: detailsSlot,
				detailItems,
				initialIndex: startIndex,
				skipIntro: returning,
				onActiveChange: (index) => {
					activeIndex = index;
				}
			}).then((ctrl) => {
				if (!alive) {
					ctrl.destroy();
					return;
				}
				controller = ctrl;
				resizeObserver = new ResizeObserver(() => ctrl.measure());
				resizeObserver.observe(stage);

				if (returning) {
					finishClosePortfolio({
						rootEl: root,
						activeCardEl: cards[startIndex],
						activeCardIndex: startIndex,
						switcher: ctrl
					}).then((cleanup) => {
						if (!alive) {
							cleanup();
							return;
						}
						cleanupClose = cleanup;
					});
				}
			});

			return () => {
				alive = false;
				cleanupClose?.();
				cleanupClose = undefined;
				if (returning && hasPendingFlight('close')) {
					clearPendingFlight();
					if (hiddenFrame) hiddenFrame.style.visibility = '';
				}
				resizeObserver?.disconnect();
				controller?.destroy();
				controller = undefined;
			};
		};
	}
</script>

<svelte:window onkeydown={input.onKeyDown} />

<section
	class="switcher"
	{@attach attachSwitcher(trips.length)}
	{@attach input.attachWheel}
	style:--ambient={activeCover?.color ?? 'transparent'}
	aria-label="Photography portfolios"
>
	<div class="ambient-wash" aria-hidden="true"></div>

	<header class="switcher-header">
		<h1>Justin Abourjaili-Bilodeau</h1>
	</header>

	<div
		class={['switcher-stage', { dragging: isDragging }]}
		{@attach attachStage}
		onpointerdown={input.onPointerDown}
		onpointermove={input.onPointerMove}
		onpointerup={input.onPointerEnd}
		onpointercancel={input.onPointerEnd}
		role="region"
		aria-roledescription="carousel"
		aria-label="Portfolio showcase"
	>
		<div class="track">
			{#each trips as trip, index (trip.slug)}
				{@const cover = getCoverPhoto(trip)}
				{@const isActive = index === activeIndex}
				{@const initialStyle = computeInitialCardStyle(index, initialIndex)}
				<article
					class={['card', { active: isActive }]}
					{@attach registerCard(index)}
					style:transform={initialStyle.transform}
					style:opacity={initialStyle.opacity}
					style:filter={initialStyle.filter}
					style:z-index={initialStyle.zIndex}
				>
					<a
						class="card-link"
						href="/{trip.slug}"
						aria-current={isActive ? 'true' : undefined}
						aria-label={isActive
							? `Open ${trip.name} (${trip.year})`
							: `Focus ${trip.name} (${trip.year})`}
						onclick={(event) => input.onCardClick(event, index)}
						onmouseenter={(event) => {
							if (isActive && matchMedia('(hover: hover)').matches) {
								controller?.hoverCard(event.currentTarget.querySelector('.card-frame'), true);
							}
						}}
						onmouseleave={(event) => {
							controller?.hoverCard(event.currentTarget.querySelector('.card-frame'), false);
						}}
					>
						<div class="card-frame">
							<div class="card-media">
								{#if cover}
									<Photo
										class="frame"
										{trip}
										photo={cover}
										sizes={sizes.card(cover)}
										eager={true}
										fetchpriority={index < 2 ? 'high' : undefined}
										alt={trip.name}
									/>
								{/if}
							</div>
						</div>
					</a>
				</article>
			{/each}
		</div>
	</div>

	{#if activeTrip}
		<div class="switcher-footer">
			<!-- Each portfolio's title & description sits in the same grid cell (reserving the
			     tallest item's height) and slides horizontally 1:1 with its cover card above. -->
			<div class="switcher-details-slot">
				{#each trips as trip, index (trip.slug)}
					{@const isActive = index === activeIndex}
					{@const initialDetails = computeInitialDetailsStyle(index, initialIndex)}
					<div
						class="switcher-details"
						aria-hidden={isActive ? undefined : 'true'}
						style:transform={initialDetails.transform}
						style:opacity={initialDetails.opacity}
						style:visibility={initialDetails.visibility}
					>
						<div class="details-head">
							<h2 class="details-title">{trip.name}</h2>
							<span class="dot" aria-hidden="true">·</span>
							<span class="details-meta">{trip.year}</span>
							<span class="dot" aria-hidden="true">·</span>
							<span class="details-meta">{trip.photos.length} photos</span>
							{#if trip.isPlaceholder}
								<span class="placeholder-tag">Placeholder</span>
							{/if}
						</div>
						{#if trip.tagline}
							<p class="tagline">{trip.tagline}</p>
						{/if}
					</div>
				{/each}
			</div>

			<nav class="switcher-rail" aria-label="Choose portfolio">
				<div class="rail-desktop">
					<button
						type="button"
						class="round-button nav-btn"
						disabled={activeIndex <= 0}
						onclick={() => controller?.step(-1)}
						aria-label="Previous portfolio"
					>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
					</button>

					<ol class="dots">
						{#each trips as trip, index (trip.slug)}
							<li>
								<button
									type="button"
									class={['dot-btn', { active: index === activeIndex }]}
									aria-label={`${trip.name} (${trip.year})`}
									aria-current={index === activeIndex ? 'true' : undefined}
									title={`${trip.name} · ${trip.year}`}
									onclick={() => controller?.goTo(index)}
								>
									<span class="dot-bar"></span>
								</button>
							</li>
						{/each}
					</ol>

					<button
						type="button"
						class="round-button nav-btn"
						disabled={activeIndex >= trips.length - 1}
						onclick={() => controller?.step(1)}
						aria-label="Next portfolio"
					>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
					</button>
				</div>

				<div class="rail-mobile">
					<PortfolioScrubber {trips} {activeIndex} {initialIndex} {controller} />
				</div>
			</nav>
		</div>
	{/if}
</section>

<style>
	.switcher {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		container-type: size;
	}

	/* Soft room-tint wash echoing the focused portfolio's dominant tone.
	   Kept non-fixed so iOS Safari's floating bar samples body's solid --bg cleanly. */
	.ambient-wash {
		position: absolute;
		inset: 0 calc(var(--gutter) * -1);
		z-index: -1;
		pointer-events: none;
		background: radial-gradient(
			ellipse 75% 60% at 50% 48%,
			color-mix(in oklab, var(--ambient, transparent) 16%, transparent),
			transparent 74%
		);
		transition: background 650ms ease;
	}

	.switcher-header {
		position: relative;
		z-index: 2;
		display: flex;
		justify-content: center;
		align-items: center;
		text-align: center;
		flex-shrink: 0;
	}

	h1 {
		font-size: clamp(22px, 3.4vw, 36px);
		line-height: 1.08;
		letter-spacing: -0.015em;
		text-wrap: balance;
	}

	/* Full-bleed horizontal focus stage extending edge-to-edge past --gutter.
	   --stage-gap controls the visual breathing room between the card and header/footer;
	   --stage-pad-y extends the masked box vertically so drop shadows and hover lift never clip,
	   while negative margin-block keeps the tight visual rhythm. */
	.switcher-stage {
		--stage-chrome: 168px;
		--stage-gap: clamp(16px, 3.4cqh, 34px);
		--stage-pad-y: max(var(--stage-gap), 48px);
		--stage-bleed: calc(var(--stage-pad-y) - var(--stage-gap));
		--card-h: clamp(
			140px,
			min(calc(100cqh - var(--stage-chrome) - var(--stage-gap) * 2), calc(82cqw / 0.73)),
			620px
		);
		--card-w: min(82cqw, calc(var(--card-h) * 0.82));
		position: relative;
		z-index: 1;
		flex: 0 0 auto;
		height: calc(var(--card-h) + var(--stage-pad-y) * 2);
		margin-block: calc(var(--stage-bleed) * -1);
		margin-inline: calc(var(--gutter) * -1);
		touch-action: pan-y;
		cursor: grab;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			#000 5%,
			#000 95%,
			transparent 100%
		);
		mask-image: linear-gradient(to right, transparent 0%, #000 5%, #000 95%, transparent 100%);
	}

	.switcher-stage.dragging,
	.switcher-stage.dragging .card-link {
		cursor: grabbing;
	}

	/* Perspective lives on .track (without preserve-3d) so side cards translated to negative Z
	   stay in normal 2D z-index hit-testing order instead of falling behind .track's z=0 plane. */
	.track {
		position: relative;
		width: 100%;
		height: 100%;
		perspective: 1400px;
		perspective-origin: 50% 50%;
	}

	.card {
		position: absolute;
		top: 50%;
		left: 50%;
		width: var(--card-w);
		height: var(--card-h);
		margin-left: calc(var(--card-w) / -2);
		margin-top: calc(var(--card-h) / -2);
		transform-origin: 50% 50%;
		will-change: transform, opacity, filter;
	}

	.card-link {
		display: block;
		width: 100%;
		height: 100%;
		color: #fff;
		outline: none;
	}

	.card-frame {
		position: relative;
		width: 100%;
		height: 100%;
		overflow: hidden;
		border-radius: 14px;
		background: color-mix(in oklab, var(--fg) 8%, var(--bg));
		box-shadow:
			0 20px 44px -20px rgb(0 0 0 / 0.26),
			0 0 0 0.5px color-mix(in oklab, var(--fg) 10%, transparent);
		transition: box-shadow 350ms ease;
	}

	.card.active .card-frame {
		box-shadow:
			0 24px 54px -20px rgb(0 0 0 / 0.34),
			0 0 0 0.5px color-mix(in oklab, var(--fg) 14%, transparent);
	}

	.card-link:focus-visible .card-frame {
		box-shadow:
			0 0 0 2px var(--bg),
			0 0 0 4px var(--fg);
	}

	.card-media {
		width: 100%;
		height: 100%;
		will-change: transform;
	}

	.card-media :global(.frame) {
		width: 100%;
		height: 100%;
	}

	.switcher-footer {
		position: relative;
		z-index: 2;
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: clamp(10px, 1.5vh, 14px);
		flex-shrink: 0;
	}

	.switcher-details-slot {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-items: start;
		justify-items: center;
		width: calc(100% + var(--gutter) * 2);
		margin-inline: calc(var(--gutter) * -1);
		padding-inline: var(--gutter);
		box-sizing: border-box;
		overflow: hidden;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			#000 6%,
			#000 94%,
			transparent 100%
		);
		mask-image: linear-gradient(to right, transparent 0%, #000 6%, #000 94%, transparent 100%);
	}

	.switcher-details {
		grid-area: 1 / 1;
		width: 100%;
		max-width: min(100%, 34rem);
		text-align: center;
		will-change: transform, opacity;
	}

	.details-head {
		display: flex;
		align-items: baseline;
		justify-content: center;
		flex-wrap: wrap;
		gap: 8px;
	}

	.details-title {
		font-size: clamp(20px, 2.4vw, 26px);
		letter-spacing: -0.01em;
	}

	.dot,
	.details-meta {
		font-size: 14px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}

	.placeholder-tag {
		font-size: 11px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
		padding: 2px 8px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--fg) 7%, transparent);
		align-self: center;
	}

	.tagline {
		margin-top: 4px;
		font-size: 15px;
		color: var(--muted);
	}

	.switcher-rail {
		display: flex;
		justify-content: center;
		width: 100%;
	}

	.rail-desktop {
		display: flex;
		align-items: center;
		gap: 14px;
	}

	.rail-mobile {
		display: none;
		width: 100%;
	}

	.nav-btn {
		border: 0;
		padding: 0;
		cursor: pointer;
	}

	.nav-btn:disabled {
		opacity: 0.34;
		cursor: default;
		pointer-events: none;
	}

	.dots {
		display: flex;
		align-items: center;
		gap: 6px;
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.dot-btn {
		display: grid;
		place-items: center;
		padding: 10px 3px;
		border: 0;
		background: transparent;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.dot-bar {
		display: block;
		width: 8px;
		height: 4px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--fg) 26%, transparent);
		transition:
			width 320ms cubic-bezier(0.22, 1, 0.36, 1),
			background-color 240ms ease;
	}

	.dot-btn:hover .dot-bar {
		background: color-mix(in oklab, var(--fg) 56%, transparent);
	}

	.dot-btn.active .dot-bar {
		width: 28px;
		background: var(--fg);
	}

	@media (max-width: 720px) {
		.switcher-stage {
			--stage-chrome: 220px;
		}

		.switcher-footer {
			gap: clamp(8px, 1.4vh, 12px);
		}

		.rail-desktop {
			display: none;
		}

		.rail-mobile {
			display: block;
		}
	}
</style>
