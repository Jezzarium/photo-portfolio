<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { afterNavigate, goto, onNavigate } from '$app/navigation';
	import type { Photo as PhotoData, Trip } from '#lib/content/types.ts';
	import { findThumbnailElement, getGalleryHandoff } from '#lib/features/gallery/handoff.svelte.ts';
	import { preload, ratio, sizes, srcset } from '#lib/media/images.ts';
	import Photo from '#lib/media/Photo.svelte';
	import { prefersReducedMotion } from '#lib/motion/physics.ts';
	import { navigateUp } from '#lib/navigation/history.ts';
	import { createHeroFlightController, revealThumbnailInGrid } from './hero-flight.ts';
	import { createViewerPager, slideTransformCss, trackTransformCss } from './pager.ts';
	import { createPointerGestureHandler } from './pointer-gestures.ts';
	import ViewerCaption from './ViewerCaption.svelte';
	import { createWheelGestureHandler } from './wheel-gestures.ts';

	let {
		trip,
		photo,
		index,
		prev,
		next
	}: {
		trip: Trip;
		photo: PhotoData;
		index: number;
		prev: PhotoData | undefined;
		next: PhotoData | undefined;
	} = $props();

	const handoff = getGalleryHandoff();
	const closeHref = $derived(`/${trip.slug}`);
	const photoHref = (photoId: string) => `/${trip.slug}/${photoId}`;
	const lastPageIndex = $derived(trip.photos.length - 1);

	let viewerEl: HTMLElement | undefined;
	let stageEl: HTMLElement | undefined;
	let trackEl: HTMLElement | undefined;
	let backdropEl: HTMLElement | undefined;
	let asideEl = $state<HTMLElement | undefined>();

	// Where the underlying gallery is scrolled to. The page is locked while the viewer is open,
	// so this only shifts when revealing an offscreen thumbnail before closing.
	const initialScrollTop = typeof scrollY === 'number' ? scrollY : 0;
	const pinViewerToScroll = () => {
		const nextTop = `${scrollY}px`;
		if (viewerEl && viewerEl.style.top !== nextTop) viewerEl.style.top = nextTop;
	};
	const handleWindowScroll = () => {
		if (heroFlight.guardClosingScroll()) return;
		pinViewerToScroll();
	};
	const handleWindowResize = () => {
		pinViewerToScroll();
		heroFlight.reclampZoom();
	};

	// Opened from the grid (rather than deep-linked): fly in from its thumbnail.
	const openedFromGrid = untrack(() => handoff.takeOpenedPhoto(photo.id));
	const initialIndex = untrack(() => index);
	// Only restore focus back to the grid thumbnail on close when the user navigated via keyboard,
	// so pointer/touch dismissals don't leave a browser focus ring on the returning photo.
	let restoreFocusOnClose = openedFromGrid?.fromKeyboard ?? false;

	let targetPage = $state(initialIndex);
	let visibleStartPage = $state(initialIndex);
	let visibleEndPage = $state(initialIndex);
	/** Photo id currently zoomed in; its slide requests the highest resolution image available. */
	let zoomedPhotoId = $state<string | undefined>(undefined);
	let isScrubbing = $state(false);
	let isInstantStage = $state(false);

	const activePhoto = $derived(trip.photos[targetPage] ?? photo);
	const activePrev = $derived(targetPage === index ? prev : trip.photos[targetPage - 1]);
	const activeNext = $derived(targetPage === index ? next : trip.photos[targetPage + 1]);

	// Two stacked backdrop tint layers crossfade via compositor-only `opacity` instead of
	// repainting a full-viewport `background-color` transition on the main thread every frame.
	let tintLayerA = $state(untrack(() => activePhoto.color));
	let tintLayerB = $state(untrack(() => activePhoto.color));
	let tintShowB = $state(false);
	let lastTintColor = untrack(() => activePhoto.color);

	function syncBackdropTint(color: string) {
		return () => {
			if (color === lastTintColor) return;
			lastTintColor = color;
			if (tintShowB) {
				tintLayerA = color;
				tintShowB = false;
			} else {
				tintLayerB = color;
				tintShowB = true;
			}
		};
	}

	const heroFlight = createHeroFlightController({
		getStageElement: () => stageEl,
		getTrackElement: () => trackEl,
		getBackdropElement: () => backdropEl,
		getAsideElement: () => asideEl,
		getCurrentPhotoId: () => trip.photos[targetPage].id,
		setHiddenThumbId: (photoId) => {
			handoff.hiddenThumbId = photoId;
		},
		setZoomedPhotoId: (photoId) => {
			zoomedPhotoId = photoId;
		},
		pinViewerToScroll,
		onDismissNavigate: () => navigateUp(closeHref)
	});

	const pager = createViewerPager({
		initialPage: initialIndex,
		getLastPageIndex: () => lastPageIndex,
		getStageElement: () => stageEl,
		getTrackElement: () => trackEl,
		onVisibleWindowChange: (startPage, endPage) => {
			visibleStartPage = startPage;
			visibleEndPage = endPage;
		},
		onTargetPageChange: (pageIndex) => {
			targetPage = pageIndex;
		},
		onBeforePageChange: () => {
			heroFlight.clipStageIfOpening();
			if (zoomedPhotoId) heroFlight.unzoomPhoto();
		},
		onInstantStageChange: (instant) => {
			isInstantStage = instant;
		},
		onSettle: (pageIndex) => {
			revealThumbnailInGrid(trip.photos[pageIndex].id, pinViewerToScroll);
		},
		onSyncUrlToPage: (pageIndex) => {
			goto(photoHref(trip.photos[pageIndex].id), { reset: false, replace: true });
		}
	});

	const pointerGestures = createPointerGestureHandler({
		getStageElement: () => stageEl,
		getLastPageIndex: () => lastPageIndex,
		getCurrentPhotoId: () => trip.photos[targetPage].id,
		isZoomed: () => Boolean(zoomedPhotoId),
		setZoomedPhotoId: (photoId) => {
			zoomedPhotoId = photoId;
		},
		isWheelGestureActive: () => wheelGestures.isAnyGestureActive(),
		isScrubbing: () => isScrubbing,
		pager,
		heroFlight
	});

	const wheelGestures = createWheelGestureHandler({
		getLastPageIndex: () => lastPageIndex,
		getCurrentPhotoId: () => trip.photos[targetPage].id,
		isZoomed: () => Boolean(zoomedPhotoId),
		setZoomedPhotoId: (photoId) => {
			zoomedPhotoId = photoId;
		},
		isPointerGestureActive: () => pointerGestures.isActive(),
		isScrubbing: () => isScrubbing,
		pager,
		heroFlight
	});

	// Keep the currently visible span, target page, and one neighbor on each side mounted.
	const visibleSlides = $derived.by(() => {
		const { startIndex, endIndex } = pager.getVisibleSlideWindow(
			visibleStartPage,
			visibleEndPage,
			targetPage
		);
		return trip.photos
			.slice(startIndex, endIndex + 1)
			.map((slidePhoto, offset) => ({ photo: slidePhoto, index: startIndex + offset }));
	});

	// Direction the caption drifts in: along the swipe direction when paging, upward on open.
	let previousIndex = initialIndex;
	const captionDriftDirection = $derived.by(() => {
		const direction = Math.sign(targetPage - previousIndex);
		previousIndex = targetPage;
		return direction;
	});

	function handleScrubStart() {
		heroFlight.clipStageIfOpening();
		if (zoomedPhotoId) heroFlight.unzoomPhoto();
	}

	function attachViewer(element: HTMLElement) {
		viewerEl = element;
		const rootElement = document.documentElement;
		rootElement.classList.add('locked');
		element.addEventListener('wheel', wheelGestures.handleWheel, { passive: false });
		// Move keyboard focus into the modal dialog so Tab stays inside the viewer instead of
		// leaking into the background gallery.
		element.focus({ preventScroll: true });

		return () => {
			const focusedInsideViewer =
				document.activeElement === element ||
				element.contains(document.activeElement) ||
				document.activeElement === document.body;
			const returnPhotoId = trip.photos[targetPage]?.id;

			viewerEl = undefined;
			element.removeEventListener('wheel', wheelGestures.handleWheel);
			heroFlight.destroy();
			wheelGestures.destroy();
			pager.stop();
			rootElement.classList.remove('locked');
			rootElement.style.removeProperty('--tint');
			rootElement.style.removeProperty('--veil');
			rootElement.style.transition = '';
			handoff.hiddenThumbId = undefined;

			if (restoreFocusOnClose && focusedInsideViewer && returnPhotoId) {
				// Restore focus after Svelte removes `inert` from the underlying gallery wrapper.
				queueMicrotask(() => {
					findThumbnailElement(returnPhotoId)?.closest('a')?.focus({ preventScroll: true });
				});
			}
		};
	}

	function attachBackdrop(element: HTMLElement) {
		backdropEl = element;
		return () => {
			backdropEl = undefined;
		};
	}

	// The root paints the scrollbar gutter, so keep its tint aligned with the backdrop.
	function syncRootTint(color: string) {
		return () => {
			document.documentElement.style.setProperty('--tint', color);
		};
	}

	function attachStage(element: HTMLElement) {
		stageEl = element;
		return () => {
			stageEl = undefined;
		};
	}

	function attachTrack(element: HTMLElement) {
		trackEl = element;
		return () => {
			trackEl = undefined;
		};
	}

	// Decode neighboring slides ahead of time so they never pop in mid-swipe.
	function preloadAdjacentSlides(currentTrip: Trip, currentPage: number) {
		return () => {
			for (const neighbor of [
				currentTrip.photos[currentPage - 1],
				currentTrip.photos[currentPage + 1]
			]) {
				if (neighbor) preload(srcset(currentTrip, neighbor), sizes.viewer(neighbor));
			}
		};
	}

	// Run the opening hero flight once after the viewer and its slide DOM are mounted.
	onMount(() => {
		heroFlight.runOpeningFlight(openedFromGrid, photo.id);
	});

	// Sync external route changes (prev/next links or browser history) into the pager.
	afterNavigate(() => {
		pager.syncFromRoute(
			index,
			pointerGestures.isDragging() || wheelGestures.isHorizontalSwipeActive() || isScrubbing
		);
	});

	// Hold closing navigation until the photo lands back on its grid thumbnail.
	onNavigate(({ to }) => {
		if (to?.params?.photo || to?.params?.trip !== trip.slug || prefersReducedMotion()) return;
		pager.stop();
		return heroFlight.flyBackToThumbnail();
	});

	function handleWindowPointerDown() {
		restoreFocusOnClose = false;
	}

	function handleKeyDown(event: KeyboardEvent) {
		if (
			event.key === 'Tab' ||
			event.key === 'Escape' ||
			event.key === 'ArrowLeft' ||
			event.key === 'ArrowRight' ||
			event.key === 'Enter' ||
			event.key === ' '
		) {
			restoreFocusOnClose = true;
		}
		if (pointerGestures.isActive() || wheelGestures.isVerticalTossActive() || isScrubbing) return;
		if (event.key === 'Escape') {
			if (zoomedPhotoId) heroFlight.unzoomPhoto();
			else navigateUp(closeHref);
		} else if (event.key === 'ArrowLeft' && targetPage > 0) pager.goToPage(targetPage - 1);
		else if (event.key === 'ArrowRight' && targetPage < lastPageIndex) {
			pager.goToPage(targetPage + 1);
		}
	}
</script>

<svelte:window
	onkeydown={handleKeyDown}
	onpointerdown={handleWindowPointerDown}
	onscroll={handleWindowScroll}
	onresize={handleWindowResize}
/>

<div
	class={['viewer', { opening: Boolean(openedFromGrid) }]}
	style:top="{initialScrollTop}px"
	role="dialog"
	aria-modal="true"
	aria-label={activePhoto.title}
	tabindex="-1"
	{@attach attachViewer}
	{@attach preloadAdjacentSlides(trip, targetPage)}
>
	<div
		class="backdrop"
		{@attach attachBackdrop}
		{@attach syncBackdropTint(activePhoto.color)}
		{@attach syncRootTint(activePhoto.color)}
	>
		<div class={['backdrop-tint', { hidden: tintShowB }]} style:--tint={tintLayerA}></div>
		<div class={['backdrop-tint', { hidden: !tintShowB }]} style:--tint={tintLayerB}></div>
	</div>

	<!-- Drag sideways to page and down to close, pinch or double-tap to zoom; the buttons and arrow
	     keys cover paging and closing. -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class={['stage', { zoomed: Boolean(zoomedPhotoId) }]}
		{@attach attachStage}
		onpointerdown={pointerGestures.onPointerDown}
		onpointermove={pointerGestures.onPointerMove}
		onpointerup={pointerGestures.onPointerUp}
		onpointercancel={pointerGestures.onPointerUp}
	>
		<div class="track" style:transform={trackTransformCss(initialIndex)} {@attach attachTrack}>
			{#each visibleSlides as { photo: slidePhoto, index: slideIndex } (slidePhoto.id)}
				{@const isCurrent = slideIndex === targetPage}
				<div
					class="slide"
					style:transform={slideTransformCss(slideIndex)}
					data-current={isCurrent || null}
					aria-hidden={!isCurrent || null}
				>
					<Photo
						class="shot"
						{trip}
						photo={slidePhoto}
						sizes={slidePhoto.id === zoomedPhotoId ? '400vw' : sizes.viewer(slidePhoto)}
						eager
						fetchpriority={isCurrent ? 'high' : 'low'}
						preview={slidePhoto.id === openedFromGrid?.id ? openedFromGrid.preview : undefined}
						style="--ar: {ratio(slidePhoto)}"
					/>
				</div>
			{/each}
		</div>
	</div>

	<ViewerCaption
		{trip}
		photo={activePhoto}
		index={targetPage}
		{initialIndex}
		totalCount={trip.photos.length}
		prevHref={activePrev ? photoHref(activePrev.id) : undefined}
		nextHref={activeNext ? photoHref(activeNext.id) : undefined}
		driftDirection={captionDriftDirection}
		{pager}
		isOpening={Boolean(openedFromGrid)}
		isScrubbing={isScrubbing || isInstantStage}
		isScrubberBlocked={() => heroFlight.isLeavingOrClosing || pointerGestures.isActive()}
		onScrubStart={handleScrubStart}
		onScrubbingChange={(scrubbing) => {
			isScrubbing = scrubbing;
		}}
		bind:asideEl
	/>
</div>

<style>
	/* Covers the screen where the page is scrolled to (it's locked while open), absolutely
	   positioned rather than fixed: Safari fills its see-through toolbars with a solid colour
	   while a fixed element covers the screen edges, and only swaps that colour once things have
	   settled, so they'd snap after every open and close. */
	.viewer {
		position: absolute;
		top: 0;
		left: 0;
		width: 100vw; /* also cover the scrollbar gutter */
		height: 100dvh;
		z-index: 18; /* above the trip hero copy (16) and transition portal (15), below .back (20) */
		display: grid;
		grid-template-columns: 1fr 360px;
		overscroll-behavior: none;
		touch-action: none; /* nothing scrolls the page out from under it */
	}

	.viewer:focus {
		outline: none;
	}

	/* Its own layer so swiping down (which sets its opacity) can fade it to reveal the grid
	   underneath. Two tint overlays crossfade via compositor-only `opacity` when changing photos
	   so nothing repaints the viewport on the main thread during horizontal paging. */
	.backdrop {
		position: absolute;
		inset: -120px 0;
		z-index: -1;
		background-color: var(--bg);
	}

	.backdrop-tint {
		position: absolute;
		inset: 0;
		background-color: color-mix(in oklab, var(--tint) 14%, var(--bg));
		transition: opacity 280ms ease;
	}

	.backdrop-tint.hidden {
		opacity: 0;
	}

	/* Opened from the grid: the backdrop fades in around the photo flying in. In CSS
	   rather than a script animation, so it can't override a drag that starts meanwhile. */
	.opening .backdrop {
		animation: fade-in 250ms cubic-bezier(0.33, 1, 0.68, 1) backwards;
	}

	@keyframes fade-in {
		from {
			opacity: 0;
		}
	}

	/* Above the aside, so a photo dragged down to close isn't hidden behind the caption. */
	.stage {
		position: relative;
		z-index: 1;
		overflow-x: clip;
		touch-action: none;
	}

	/* Zoomed in, the photo stays inside its slide's padding, clear of the caption and the edges
	   (until it flies off to close). */
	.stage.zoomed {
		cursor: grab;
	}

	.stage.zoomed:not(:global(.flying)) .slide[data-current] {
		clip-path: inset(var(--pad));
	}

	/* While opening, closing or dragging down to close, the photo may leave the stage; its
	   neighbours stay put. */
	.stage:global(.flying) {
		overflow: visible;
	}

	.stage:global(.flying) .slide:not([data-current]) {
		visibility: hidden;
	}

	.track {
		position: absolute;
		inset: 0;
		will-change: transform;
	}

	.slide {
		position: absolute;
		inset: 0;
		container-type: size;
		display: grid;
		place-items: center;
		--pad: 40px;
		padding: var(--pad);
	}

	/* Size the image box to the photo itself (not a letterboxed frame), so it
	   flies between the real photo edges. */
	.slide :global(.shot) {
		width: min(100cqw, 100cqh * var(--ar));
		aspect-ratio: var(--ar);
	}

	@media (max-width: 899px) {
		.viewer {
			grid-template-columns: 1fr;
			grid-template-rows: 1fr auto;
		}

		/* Clear of the back button, including the top safe-area inset (Dynamic Island). */
		.slide {
			--pad: calc(76px + env(safe-area-inset-top)) 0 16px;
		}
	}

	/* Short landscape (phones turned sideways, short browser windows): the stacked layout above
	   spends most of the height on the caption, the filmstrip and the back button's clearance,
	   leaving the photo a stamp in the middle. Go side-by-side like desktop instead, with a
	   narrower caption column and tight padding so the photo keeps nearly the full height. */
	@media (max-height: 500px) and (orientation: landscape) {
		.viewer {
			grid-template-columns: 1fr clamp(240px, 32vw, 320px);
			grid-template-rows: 1fr;
		}

		/* Keep a clean left gutter for the 44px back button + left safe area so it never overlaps
		   landscape photos (the caption column covers the right safe area). */
		.slide {
			--pad: calc(12px + env(safe-area-inset-top)) 16px
				calc(12px + env(safe-area-inset-bottom)) calc(68px + env(safe-area-inset-left));
		}
	}
</style>
