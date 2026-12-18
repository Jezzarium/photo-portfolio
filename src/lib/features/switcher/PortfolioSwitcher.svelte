<script lang="ts">
	import { untrack } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { getCoverPhoto, getStackPhotos, type Trip } from '#lib/content/types.ts';
	import {
		clearPendingFlight,
		finishClosePortfolio,
		getPendingCloseSlug,
		getPendingCloseSrc,
		hasPendingFlight
	} from '#lib/features/portfolio-transition/transition.ts';
	import Photo from '#lib/media/Photo.svelte';
	import { sizes } from '#lib/media/images.ts';
	import { computeInitialCardStyle, computeInitialDetailsStyle } from './card-layout.ts';
	import {
		getRememberedIndex,
		mountSwitcher,
		setRememberedIndex,
		type SwitcherController
	} from './switcher-animations.ts';
	import { createSwitcherInput } from './switcher-input.ts';

	const MOBILE_MEDIA_QUERY = '(max-width: 720px), (max-height: 480px)';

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
	const initialTripSlug = untrack(() => trips[initialIndex]?.slug);
	const returningCoverPreview = untrack(() =>
		initialTripSlug ? getPendingCloseSrc(initialTripSlug) : undefined
	);
	let activeIndex = $state(initialIndex);
	let isDragging = $state(false);
	let hoveredCardIndex = $state<number | null>(null);

	let stageEl: HTMLElement | undefined;
	const cardEls: HTMLElement[] = [];
	let navigationSettled = false;
	let pendingReturnStarter: (() => void) | undefined;

	afterNavigate(() => {
		navigationSettled = true;
		const startReturn = pendingReturnStarter;
		pendingReturnStarter = undefined;
		startReturn?.();
	});

	let controller = $state.raw<SwitcherController | undefined>(undefined);

	let activeTrip = $derived(trips[activeIndex] ?? trips[0]);
	let activeCover = $derived(activeTrip ? getCoverPhoto(activeTrip) : undefined);
	let activeAmbient = $derived(activeCover?.color ?? 'transparent');

	// Two stacked ambient-wash layers alternate on color change so transitions run via
	// compositor-only `opacity` instead of repainting a full-viewport radial gradient per frame.
	let ambientLayerA = $state(untrack(() => activeAmbient));
	let ambientLayerB = $state(untrack(() => activeAmbient));
	let ambientShowB = $state(false);
	let lastAmbientColor = untrack(() => activeAmbient);

	function syncAmbientWash(color: string) {
		return () => {
			if (color === lastAmbientColor) return;
			lastAmbientColor = color;
			if (ambientShowB) {
				ambientLayerA = color;
				ambientShowB = false;
			} else {
				ambientLayerB = color;
				ambientShowB = true;
			}
		};
	}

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

	function setCardHover(index: number, entering: boolean) {
		if (!controller || !matchMedia('(hover: hover)').matches) return;
		if (entering) {
			if (index !== activeIndex || isDragging) return;
			hoveredCardIndex = index;
			controller.hoverCard(cardEls[index] ?? null, true);
		} else {
			if (hoveredCardIndex === index) hoveredCardIndex = null;
			controller.hoverCard(cardEls[index] ?? null, false);
		}
	}

	function handleCardClick(event: MouseEvent, index: number) {
		if (!controller) {
			activeIndex = index;
			setRememberedIndex(index);
			return;
		}
		input.onCardClick(event, index);
	}

	const input = createSwitcherInput({
		getController: () => controller,
		getStageElement: () => stageEl,
		getCardWidth: () => cardEls[0]?.offsetWidth ?? 0,
		getCardCount: () => trips.length,
		getActiveIndex: () => activeIndex,
		onDraggingChange: (dragging) => {
			isDragging = dragging;
			if (dragging) hoveredCardIndex = null;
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
			// Ensure `html.home` is active before measuring `.switcher-stage` (child `{@attach}`
			// runs before the parent layout's `syncHomeClass` when returning from `/[trip]`).
			document.documentElement.classList.add('home');
			const startIndex = untrack(() => activeIndex);
			const hiddenFrame = returning
				? cards[startIndex]?.querySelector<HTMLElement>('.card-frame')
				: undefined;

			if (hiddenFrame) hiddenFrame.style.visibility = 'hidden';

			let alive = true;
			let mountGeneration = 0;
			let hasMountedDesktopOnce = false;
			let handledReturn = false;
			let desktopController: SwitcherController | undefined;
			let resizeObserver: ResizeObserver | undefined;
			let cleanupClose: (() => void) | undefined;

			const mobileQuery = window.matchMedia(MOBILE_MEDIA_QUERY);

			function teardownDesktop() {
				resizeObserver?.disconnect();
				resizeObserver = undefined;
				desktopController?.destroy();
				desktopController = undefined;
				controller = undefined;
				hoveredCardIndex = null;
				isDragging = false;
			}

			function runReturnFlight(ctrl?: SwitcherController) {
				if (!returning || handledReturn) return;
				if (!navigationSettled) {
					// Wait for `afterNavigate` so SvelteKit finishes restoring scroll position on mobile
					// before measuring the receiving card frame.
					pendingReturnStarter = () => runReturnFlight(desktopController);
					return;
				}
				handledReturn = true;
				pendingReturnStarter = undefined;
				// Re-measure after navigation settles so card width & media overscale match the
				// final laid-out frame before measuring the receiving image box.
				ctrl?.measure();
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

			function syncResponsiveMode() {
				const generation = ++mountGeneration;
				if (mobileQuery.matches) {
					teardownDesktop();
					runReturnFlight(undefined);
					return;
				}

				if (desktopController) return;
				const currentIndex = untrack(() => activeIndex);
				const skipIntro = returning || hasMountedDesktopOnce;
				hasMountedDesktopOnce = true;

				mountSwitcher({
					root,
					cards,
					detailsSlotEl: detailsSlot!,
					detailItems,
					initialIndex: currentIndex,
					skipIntro,
					onActiveChange: (index) => {
						activeIndex = index;
						hoveredCardIndex = null;
					}
				}).then((ctrl) => {
					if (!alive || generation !== mountGeneration || mobileQuery.matches) {
						ctrl.destroy();
						return;
					}
					desktopController = ctrl;
					controller = ctrl;
					resizeObserver = new ResizeObserver(() => ctrl.measure());
					resizeObserver.observe(stage!);
					runReturnFlight(ctrl);
				});
			}

			untrack(syncResponsiveMode);
			mobileQuery.addEventListener('change', syncResponsiveMode);

			return () => {
				alive = false;
				mountGeneration++;
				pendingReturnStarter = undefined;
				mobileQuery.removeEventListener('change', syncResponsiveMode);
				cleanupClose?.();
				cleanupClose = undefined;
				if (returning && hasPendingFlight('close')) {
					clearPendingFlight();
					if (hiddenFrame) hiddenFrame.style.visibility = '';
				}
				teardownDesktop();
			};
		};
	}
</script>

<svelte:window onkeydown={input.onKeyDown} />

<section
	class="switcher"
	{@attach attachSwitcher(trips.length)}
	{@attach input.attachWheel}
	{@attach syncAmbientWash(activeAmbient)}
	aria-label="Photography portfolios"
>
	<div
		class={['ambient-wash', { hidden: ambientShowB }]}
		style:--ambient={ambientLayerA}
		aria-hidden="true"
	></div>
	<div
		class={['ambient-wash', { hidden: !ambientShowB }]}
		style:--ambient={ambientLayerB}
		aria-hidden="true"
	></div>

	<header class="switcher-header">
		<h1>Justin Abourjaili-Bilodeau</h1>
		<p class="switcher-eyebrow">
			{trips.length} {trips.length === 1 ? 'portfolio' : 'portfolios'}
		</p>
	</header>

	<div
		class={['switcher-stage', { dragging: isDragging }]}
		{@attach attachStage}
		onpointerdown={input.onPointerDown}
		onpointermove={input.onPointerMove}
		onpointerup={input.onPointerEnd}
		onpointercancel={input.onPointerEnd}
		role="region"
		aria-label="Portfolio showcase"
	>
		<div class="track">
			{#each trips as trip, index (trip.slug)}
				{@const cover = getCoverPhoto(trip)}
				{@const stackPhotos = getStackPhotos(trip, 2)}
				{@const isActive = index === activeIndex}
				{@const initialStyle = computeInitialCardStyle(index, initialIndex)}
				<article
					class={['card', { active: isActive, hovered: isActive && hoveredCardIndex === index }]}
					data-trip={trip.slug}
					{@attach registerCard(index)}
					style:--init-transform={initialStyle.transform}
					style:--init-visibility={initialStyle.visibility}
					style:--init-filter={initialStyle.filter ?? 'none'}
					style:--init-z={initialStyle.zIndex}
				>
					<a
						class="card-link"
						href="/{trip.slug}"
						aria-current={isActive && controller ? 'true' : undefined}
						aria-label={isActive || !controller
							? `Open ${trip.name} (${trip.year}, ${trip.photos.length} ${trip.photos.length === 1 ? 'photo' : 'photos'})`
							: `Focus ${trip.name} (${trip.year})`}
						onclick={(event) => handleCardClick(event, index)}
						onmouseenter={() => setCardHover(index, true)}
						onmouseleave={() => setCardHover(index, false)}
					>
						<div class="card-visual">
							{#if stackPhotos.length > 0}
								<div class="card-stack" aria-hidden="true">
									{#if stackPhotos[1]}
										<div class="stack-slot stack-slot-2">
											<div class="stack-sheet">
												<Photo
													class="stack-photo"
													{trip}
													photo={stackPhotos[1]}
													sizes={sizes.stack()}
													eager={index < 2}
													sweep={false}
													alt=""
												/>
											</div>
										</div>
									{/if}
									{#if stackPhotos[0]}
										<div class="stack-slot stack-slot-1">
											<div class="stack-sheet">
												<Photo
													class="stack-photo"
													{trip}
													photo={stackPhotos[0]}
													sizes={sizes.stack()}
													eager={index < 2}
													sweep={false}
													alt=""
												/>
											</div>
										</div>
									{/if}
								</div>
							{/if}

							<div
								class="card-shadow"
								style:opacity={initialStyle.shadowOpacity}
								aria-hidden="true"
							></div>
							<div class="card-frame">
								<div class="card-media">
									{#if cover}
										<Photo
											class="frame"
											{trip}
											photo={cover}
											sizes={sizes.card(cover)}
											preview={index === initialIndex ? returningCoverPreview : undefined}
											eager={Math.abs(index - initialIndex) <= 2}
											fetchpriority={index === initialIndex || index < 2 ? 'high' : undefined}
											alt={trip.name}
										/>
									{/if}
								</div>
								<div
									class="card-veil"
									style:opacity={initialStyle.veilOpacity}
									aria-hidden="true"
								></div>
							</div>
						</div>

						<div class="card-mobile-caption">
							<div class="mobile-caption-copy">
								<div class="mobile-caption-head">
									<h2 class="mobile-caption-title">{trip.name}</h2>
								</div>
								<p class="mobile-caption-meta">
									<span>{trip.year}</span>
									<span aria-hidden="true">·</span>
									<span>{trip.photos.length} {trip.photos.length === 1 ? 'photo' : 'photos'}</span>
								</p>
								{#if trip.tagline}
									<p class="mobile-caption-tagline">{trip.tagline}</p>
								{/if}
							</div>
							<span class="round-button mobile-open-btn" aria-hidden="true">
								<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
							</span>
						</div>
					</a>
				</article>
			{/each}
		</div>
	</div>

	{#if activeTrip}
		<div class="switcher-footer">
			<!-- Each portfolio's title, tagline & CTA sits in the same grid cell (reserving the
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
						</div>
						{#if trip.tagline}
							<p class="tagline">{trip.tagline}</p>
						{/if}
						<a
							class={['open-cta', { hovered: isActive && hoveredCardIndex === index }]}
							href="/{trip.slug}"
							tabindex={isActive ? 0 : -1}
							onmouseenter={() => setCardHover(index, true)}
							onmouseleave={() => setCardHover(index, false)}
						>
							<span
								>View {trip.photos.length}
								{trip.photos.length === 1 ? 'photo' : 'photos'}</span
							>
							<svg viewBox="0 0 24 24" aria-hidden="true">
								<path d="M5 12h14M13 6l6 6-6 6" />
							</svg>
						</a>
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
	   Two layers crossfade via compositor-only `opacity` (zero per-frame gradient repaints). */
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
		transition: opacity 650ms ease;
	}

	.ambient-wash.hidden {
		opacity: 0;
	}

	.switcher-header {
		position: relative;
		z-index: 2;
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: center;
		gap: 4px;
		text-align: center;
		flex-shrink: 0;
	}

	h1 {
		font-size: clamp(22px, 3.4vw, 36px);
		line-height: 1.08;
		letter-spacing: -0.015em;
		text-wrap: balance;
	}

	.switcher-eyebrow {
		font-size: 13px;
		letter-spacing: 0.03em;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}

	/* Full-bleed horizontal focus stage extending edge-to-edge past --gutter.
	   --stage-gap controls the visual breathing room between the card and header/footer;
	   --stage-pad-y extends the masked box vertically so drop shadows, fanned prints, and hover lift
	   never clip, while negative margin-block keeps the tight visual rhythm. */
	.switcher-stage {
		--stage-chrome: 228px;
		--stage-gap: clamp(16px, 3.2cqh, 32px);
		--stage-pad-y: max(var(--stage-gap), 52px);
		--stage-bleed: calc(var(--stage-pad-y) - var(--stage-gap));
		--card-h: clamp(
			140px,
			min(calc(100cqh - var(--stage-chrome) - var(--stage-gap) * 2), calc(82cqw / 0.73)),
			580px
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
	}

	/* Soft edge fades via static overlays instead of `mask-image`, avoiding a full-stage
	   offscreen mask render pass on every animation frame. */
	.switcher-stage::before,
	.switcher-stage::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		width: 5%;
		z-index: 200;
		pointer-events: none;
	}

	.switcher-stage::before {
		left: 0;
		background: linear-gradient(to right, var(--bg), transparent);
	}

	.switcher-stage::after {
		right: 0;
		background: linear-gradient(to left, var(--bg), transparent);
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
	}

	/* Apply SSR initial 3D poses only before the desktop controller mounts, so clearing inline
	   `filter` on centered cards never falls back to a card's initial side-card blur. */
	@media (min-width: 721px) and (min-height: 481px) {
		.switcher:not(:global(.switcher-ready)) .card {
			transform: var(--init-transform);
			visibility: var(--init-visibility);
			filter: var(--init-filter);
			z-index: var(--init-z);
		}
	}

	.card-link {
		display: block;
		width: 100%;
		height: 100%;
		color: inherit;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}

	.card-visual {
		position: relative;
		width: 100%;
		height: 100%;
	}

	/* Secondary photos stacked behind the cover print so each card reads immediately as a collection. */
	.card-stack {
		position: absolute;
		inset: 0;
		z-index: 0;
		pointer-events: none;
	}

	.stack-slot {
		position: absolute;
		inset: 0;
		transform-origin: 50% 62%;
	}

	.stack-slot-1 {
		z-index: 1;
		transform: translate3d(-15px, -5px, 0) rotate(-3.6deg) scale(0.945);
	}

	.stack-slot-2 {
		z-index: 0;
		transform: translate3d(17px, -3px, 0) rotate(4deg) scale(0.925);
	}

	.stack-sheet {
		width: 100%;
		height: 100%;
		border-radius: 14px;
		overflow: hidden;
		background: color-mix(in oklab, var(--fg) 14%, var(--bg));
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--bg) 62%, var(--fg) 14%);
	}

	.stack-sheet :global(.stack-photo) {
		width: 100%;
		height: 100%;
		opacity: 0.88;
	}

	@media (prefers-color-scheme: dark) {
		.stack-sheet :global(.stack-photo) {
			opacity: 0.72;
		}
	}

	.card-shadow {
		position: absolute;
		inset: 0;
		z-index: 1;
		border-radius: 14px;
		box-shadow:
			0 22px 48px -20px rgb(0 0 0 / 0.3),
			0 0 0 0.5px color-mix(in oklab, var(--fg) 12%, transparent);
		pointer-events: none;
	}

	.card-frame {
		position: relative;
		z-index: 2;
		width: 100%;
		height: 100%;
		overflow: hidden;
		border-radius: 14px;
		background: color-mix(in oklab, var(--fg) 8%, var(--bg));
	}

	.card-veil {
		position: absolute;
		inset: 0;
		z-index: 3;
		background: var(--bg);
		pointer-events: none;
	}

	.card-link:focus-visible .card-frame {
		box-shadow:
			0 0 0 2px var(--bg),
			0 0 0 4px var(--fg);
	}

	.card-media {
		width: 100%;
		height: 100%;
	}

	.card-media :global(.frame) {
		width: 100%;
		height: 100%;
	}

	.card-mobile-caption {
		display: none;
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
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-items: start;
		justify-items: center;
		width: calc(100% + var(--gutter) * 2);
		margin-inline: calc(var(--gutter) * -1);
		padding-inline: var(--gutter);
		box-sizing: border-box;
		overflow: hidden;
	}

	.switcher-details-slot::before,
	.switcher-details-slot::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		width: 6%;
		z-index: 2;
		pointer-events: none;
	}

	.switcher-details-slot::before {
		left: 0;
		background: linear-gradient(to right, var(--bg), transparent);
	}

	.switcher-details-slot::after {
		right: 0;
		background: linear-gradient(to left, var(--bg), transparent);
	}

	.switcher-details {
		grid-area: 1 / 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		max-width: min(100%, 34rem);
		text-align: center;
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

	.tagline {
		margin-top: 4px;
		font-size: 15px;
		color: var(--muted);
	}

	.open-cta {
		margin-top: 12px;
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 7px 14px 7px 16px;
		border-radius: 999px;
		font-size: 13.5px;
		line-height: 1.2;
		color: var(--fg);
		background: color-mix(in oklab, var(--button) 84%, var(--bg));
		box-shadow:
			0 0 0 0.5px color-mix(in oklab, var(--fg) 16%, transparent),
			0 10px 22px -16px rgb(0 0 0 / 0.3);
		font-variant-numeric: tabular-nums;
		transition:
			transform var(--spring-pop-duration) var(--spring-pop),
			background-color 200ms ease;
	}

	.open-cta svg {
		width: 15px;
		height: 15px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.9;
		stroke-linecap: round;
		stroke-linejoin: round;
		transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	@media (hover: hover) {
		.open-cta:hover,
		.open-cta.hovered {
			transform: scale(1.03);
			background: color-mix(in oklab, var(--button) 96%, var(--bg));
		}

		.open-cta:hover svg,
		.open-cta.hovered svg {
			transform: translateX(3px);
		}
	}

	.open-cta:active {
		transform: scale(0.95);
		transition-duration: 70ms;
		transition-timing-function: ease-out;
	}

	.open-cta:focus-visible {
		outline: none;
		box-shadow:
			0 0 0 2px var(--bg),
			0 0 0 4px var(--fg);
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

	.nav-btn {
		border: 0;
		padding: 0;
		cursor: pointer;
		background: color-mix(in oklab, var(--button) 84%, var(--bg));
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
	}

	.nav-btn:disabled {
		opacity: 0.34;
		cursor: default;
		pointer-events: none;
	}

	.dots {
		display: flex;
		align-items: center;
		gap: 2px;
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.dot-btn {
		display: grid;
		place-items: center;
		padding: 10px 0;
		border: 0;
		background: transparent;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.dot-bar {
		display: block;
		width: 24px;
		height: 4px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--fg) 26%, transparent);
		transform: scaleX(0.35);
		transition:
			transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
			background-color 240ms ease;
	}

	.dot-btn:hover .dot-bar {
		background: color-mix(in oklab, var(--fg) 56%, transparent);
	}

	.dot-btn.active .dot-bar {
		transform: scaleX(1);
		background: var(--fg);
	}

	/* Mobile & short landscape viewports: vertical editorial feed of stacked portfolio cards
	   (the filmstrip scrubber lives in PhotoViewer). */
	@media (max-width: 720px), (max-height: 480px) {
		.switcher {
			justify-content: flex-start;
			container-type: normal;
		}

		.ambient-wash {
			inset: -28px calc(var(--gutter) * -1) auto;
			height: 440px;
			background: radial-gradient(
				ellipse 90% 70% at 50% 24%,
				color-mix(in oklab, var(--ambient, transparent) 16%, transparent),
				transparent 74%
			);
		}

		.switcher-header {
			align-items: flex-start;
			text-align: left;
		}

		h1 {
			font-size: clamp(24px, 6.4vw, 28px);
		}

		.switcher-stage {
			height: auto;
			margin: 26px 0 0;
			touch-action: auto;
			cursor: auto;
		}

		.switcher-stage::before,
		.switcher-stage::after {
			display: none;
		}

		.track {
			display: flex;
			flex-direction: column;
			gap: 42px;
			max-width: 520px;
			margin-inline: auto;
			perspective: none;
		}

		.card {
			position: relative;
			top: auto;
			left: auto;
			width: 100%;
			height: auto;
			margin: 0;
			transform: none;
			opacity: 1;
			filter: none;
			z-index: auto;
			will-change: auto;
		}

		.card-link {
			height: auto;
		}

		.card-visual {
			width: calc(100% - 22px);
			margin: 8px auto 0;
			aspect-ratio: 4 / 3.9;
		}

		.stack-slot-1 {
			transform: translate3d(-10px, -6px, 0) rotate(-3deg) scale(0.95);
			opacity: 0.96;
		}

		.stack-slot-2 {
			transform: translate3d(11px, -4px, 0) rotate(3.4deg) scale(0.93);
			opacity: 0.9;
		}

		.card-shadow,
		.card-veil {
			display: none;
		}

		.card-frame {
			box-shadow:
				0 18px 40px -20px rgb(0 0 0 / 0.3),
				0 0 0 0.5px color-mix(in oklab, var(--fg) 14%, transparent);
			transition: transform 160ms ease-out;
		}

		.card-stack {
			transition: transform 160ms ease-out;
		}

		.card-link:active .card-frame {
			transform: scale(0.982);
		}

		.card-link:active .card-stack {
			transform: scale(0.968);
		}

		.card-mobile-caption {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 16px;
			margin-top: 14px;
			padding-inline: 2px;
		}

		.mobile-caption-copy {
			min-width: 0;
			flex: 1;
		}

		.mobile-caption-head {
			display: flex;
			align-items: center;
			flex-wrap: wrap;
			gap: 8px;
		}

		.mobile-caption-title {
			font-size: 21px;
			line-height: 1.18;
			letter-spacing: -0.01em;
		}

		.mobile-caption-meta {
			margin-top: 3px;
			display: flex;
			align-items: center;
			gap: 6px;
			font-size: 13.5px;
			color: var(--muted);
			font-variant-numeric: tabular-nums;
		}

		.mobile-caption-tagline {
			margin-top: 5px;
			font-size: 14.5px;
			line-height: 1.38;
			color: var(--muted);
		}

		.mobile-open-btn {
			flex-shrink: 0;
			width: 42px;
			height: 42px;
			background: color-mix(in oklab, var(--button) 84%, var(--bg));
			backdrop-filter: none;
			-webkit-backdrop-filter: none;
		}

		.mobile-open-btn svg {
			width: 18px;
			height: 18px;
		}

		.card-link:active .mobile-open-btn {
			transform: scale(0.86);
			background-color: color-mix(in oklab, var(--button) 64%, var(--fg) 12%);
			transition-duration: 70ms;
		}

		.switcher-footer {
			display: none;
		}
	}

	/* Phones held sideways (short landscape): the portrait feed above is taller than the viewport,
	   so only the top of the first cover sits above the fold. Keep the same feed, but lay each card
	   out as a compact cover + caption row and size the cover from the short viewport height rather
	   than its width, so a whole card fits with the header. */
	@media (max-height: 480px) and (orientation: landscape) {
		.switcher-header {
			flex-direction: row;
			align-items: baseline;
			justify-content: center;
			gap: 10px;
			text-align: center;
		}

		h1 {
			font-size: clamp(17px, 5vh, 21px);
		}

		.switcher-eyebrow {
			font-size: 12px;
		}

		.switcher-stage {
			margin-top: 12px;
		}

		.track {
			max-width: min(100%, 680px);
			gap: 26px;
		}

		.card-link {
			display: flex;
			align-items: center;
			justify-content: center;
			gap: clamp(16px, 3vw, 28px);
		}

		.card-visual {
			/* Height-led so the card can never outgrow the viewport; the width follows its 4:3.9
			   ratio (see aspect-ratio above). */
			--short-card-h: clamp(140px, calc(100svh - 150px), 300px);
			flex: 0 0 auto;
			width: calc(var(--short-card-h) * 1.026);
			height: var(--short-card-h);
			margin: 4px 0 0;
		}

		.card-mobile-caption {
			flex: 0 1 auto;
			max-width: 320px;
			margin-top: 0;
			gap: 14px;
		}

		.mobile-caption-title {
			font-size: 20px;
		}

		.mobile-caption-tagline {
			font-size: 13.5px;
			line-height: 1.35;
		}

		.mobile-open-btn {
			width: 40px;
			height: 40px;
		}

		.mobile-open-btn svg {
			width: 17px;
			height: 17px;
		}
	}
</style>
