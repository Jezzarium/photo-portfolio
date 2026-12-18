<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { afterNavigate, onNavigate, preloadCode } from '$app/navigation';
	import { page } from '$app/state';
	import { getCoverPhoto } from '#lib/content/types.ts';
	import {
		findThumbnailElement,
		GalleryHandoff,
		setGalleryHandoff
	} from '#lib/features/gallery/handoff.svelte.ts';
	import PhotoGrid from '#lib/features/gallery/PhotoGrid.svelte';
	import TripHeroBanner from '#lib/features/gallery/TripHeroBanner.svelte';
	import {
		finishOpenPortfolio,
		getPendingOpenSrc,
		hasPendingFlight
	} from '#lib/features/portfolio-transition/transition.ts';

	/** Fallback delay (ms) to preload viewer code on browsers without `requestIdleCallback` (Safari). */
	const IDLE_PRELOAD_FALLBACK_MS = 200;

	let { data, children } = $props();
	let trip = $derived(data.trip);
	let cover = $derived(getCoverPhoto(trip));
	let isPhotoRouteOpen = $derived(Boolean(page.params.photo));

	const handoff = setGalleryHandoff(new GalleryHandoff());

	// Synchronously hold the banner/copy/grid before first paint when arriving from the switcher
	// so the empty hero frame never flashes behind the expanding cover portal. Writable $derived
	// resets automatically if navigating to a different trip while still letting transition callbacks clear them.
	let awaitingBanner = $derived(hasPendingFlight('open', trip.slug));
	let awaitingEntrance = $derived(hasPendingFlight('open', trip.slug));
	let heroPreview = $derived(getPendingOpenSrc(trip.slug));

	let bannerEl = $state<HTMLElement | undefined>();
	let bannerCopyEl = $state<HTMLElement | undefined>();
	let gridEl = $state<HTMLUListElement | undefined>();

	// Opening a photo from the grid: hand its loaded thumbnail to the viewer for the hero flight.
	onNavigate(({ from, to }) => {
		const targetPhotoId = to?.params?.photo;
		if (!targetPhotoId || from?.params?.photo || to?.params?.trip !== trip.slug) return;
		const thumbEl = findThumbnailElement(targetPhotoId);
		const thumbImg = thumbEl?.querySelector('img');
		const loadedPreviewSrc =
			thumbImg?.complete && thumbImg.naturalWidth ? thumbImg.currentSrc : undefined;
		const thumbLink = thumbEl?.closest('a');
		const fromKeyboard = Boolean(
			thumbLink &&
				document.activeElement === thumbLink &&
				thumbLink.matches(':focus-visible')
		);
		handoff.setOpenedPhoto(targetPhotoId, loadedPreviewSrc, fromKeyboard);
	});

	// Run the shared-element cover expansion + staggered grid cascade whenever a trip mounts or changes.
	let lastAnimatedSlug: string | undefined;
	let transitionGeneration = 0;
	let cleanupTransition: (() => void) | undefined;

	afterNavigate(() => {
		const slug = trip.slug;
		if (slug === lastAnimatedSlug || !bannerEl || !bannerCopyEl || !gridEl) return;

		lastAnimatedSlug = slug;
		cleanupTransition?.();
		cleanupTransition = undefined;

		const generation = ++transitionGeneration;
		const gridItems = [...gridEl.querySelectorAll<HTMLElement>('li')];

		finishOpenPortfolio({
			slug,
			bannerEl,
			bannerCopyEl,
			gridItems,
			onFlightStart: () => {
				if (generation === transitionGeneration) awaitingEntrance = false;
			},
			onBannerReveal: () => {
				if (generation === transitionGeneration) awaitingBanner = false;
			}
		}).then((cleanup) => {
			if (generation !== transitionGeneration) {
				cleanup();
				return;
			}
			cleanupTransition = cleanup;
		});
	});

	onDestroy(() => {
		transitionGeneration++;
		cleanupTransition?.();
		cleanupTransition = undefined;
	});

	// Keep the viewer's code out of initial load, then preload it once the browser is idle so
	// opening a photo never waits on network round-trips.
	onMount(() => {
		const preloadViewerRoute = () => preloadCode('/[trip]/[photo]');
		let cancelScheduledPreload: (() => void) | undefined;

		const scheduleWhenIdle = () => {
			if ('requestIdleCallback' in window) {
				const idleId = requestIdleCallback(preloadViewerRoute);
				cancelScheduledPreload = () => cancelIdleCallback(idleId);
			} else {
				const timeoutId = setTimeout(preloadViewerRoute, IDLE_PRELOAD_FALLBACK_MS);
				cancelScheduledPreload = () => clearTimeout(timeoutId);
			}
		};

		if (document.readyState === 'complete') scheduleWhenIdle();
		else addEventListener('load', scheduleWhenIdle, { once: true });

		return () => {
			removeEventListener('load', scheduleWhenIdle);
			cancelScheduledPreload?.();
		};
	});
</script>

<svelte:head>
	<title>{trip.name} — Photographs</title>
</svelte:head>

<div inert={isPhotoRouteOpen}>
	<TripHeroBanner
		{trip}
		{cover}
		{awaitingBanner}
		{awaitingEntrance}
		{heroPreview}
		bind:bannerEl
		bind:bannerCopyEl
	/>

	<PhotoGrid {trip} {awaitingEntrance} {isPhotoRouteOpen} bind:gridEl />
</div>

{@render children()}
