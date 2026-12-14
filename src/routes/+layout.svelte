<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import {
		startClosePortfolio,
		startOpenPortfolio
	} from '#lib/features/portfolio-transition/transition.ts';
	import font from '#lib/fonts/google-sans-latin.woff2?url';
	import { prefersReducedMotion, springCSS } from '#lib/motion/physics.ts';
	import { isSafari, navigateUp, trackNavigationHistory } from '#lib/navigation/history.ts';
	import '../app.css';

	let { children } = $props();

	let main: HTMLElement | undefined;
	let isHome = $derived(!page.params.trip);
	let up = $derived(page.params.photo ? `/${page.params.trip}` : '/');

	trackNavigationHistory();

	function attachMain(node: HTMLElement) {
		main = node;
		return () => {
			if (main === node) main = undefined;
		};
	}

	function syncHomeClass(home: boolean) {
		return () => {
			document.documentElement.classList.toggle('home', home);
			return () => document.documentElement.classList.remove('home');
		};
	}

	function handleBackClick(event: MouseEvent) {
		if (
			isSafari() ||
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		) {
			return;
		}
		event.preventDefault();
		navigateUp(up, { reset: !page.params.photo });
	}

	// Moving between the home switcher and a portfolio runs a shared-element cover flight.
	// Within a trip, photos fly between the grid and the viewer instead (see the photo route).
	onNavigate(async (navigation) => {
		const fromTrip = navigation.from?.params?.trip;
		const toTrip = navigation.to?.params?.trip;
		const fromPhoto = navigation.from?.params?.photo;
		const toPhoto = navigation.to?.params?.photo;

		if (fromTrip === toTrip) return;
		if (prefersReducedMotion()) return;

		// Opening a portfolio from the home switcher: fly the focused cover into the hero banner.
		if (!fromTrip && toTrip && !toPhoto) {
			const flew = await startOpenPortfolio(toTrip);
			if (flew) return;
		}

		// Returning from a portfolio grid back to the home switcher: fly the hero banner back.
		if (fromTrip && !fromPhoto && !toTrip) {
			const flew = await startClosePortfolio(fromTrip);
			if (flew) return;
		}

		if (!main) return;
		const mainEl = main;

		// Fallback soft fade (e.g. returning when the hero banner is scrolled offscreen).
		const out = mainEl.animate(
			{ opacity: [1, 0] },
			{ duration: 120, easing: 'cubic-bezier(0.11, 0, 0.5, 0)', fill: 'forwards' }
		);
		await out.finished.catch(() => {});
		navigation.complete
			.then(
				() =>
					mainEl.animate(
						{ opacity: [0, 1] },
						{ duration: 240, easing: 'cubic-bezier(0.5, 1, 0.89, 1)' }
					).finished
			)
			.catch(() => {})
			.finally(() => out.cancel());
	});
</script>

<svelte:head>
	<!-- Fetched alongside the page's CSS rather than after it, so text usually renders in it from
	     the first paint instead of swapping in (and reflowing) later. -->
	<link rel="preload" href={font} as="font" type="font/woff2" crossorigin="anonymous" />
	<svelte:element this={'style'}>{springCSS}</svelte:element>
</svelte:head>

<!-- Firefox ignores -webkit-user-drag, so stop image and link drags here too. iOS Safari only
     shows :active (pressed buttons) when something listens for touches. -->
<svelte:document ondragstart={(e) => e.preventDefault()} ontouchstart={() => {}} />

<!-- One back button for every level: an open photo goes back to its trip, a trip to the catalogue. -->
{#if page.params.trip}
	<a
		class="round-button back"
		href={up}
		data-sveltekit-reset={page.params.photo ? 'false' : null}
		onclick={handleBackClick}
		aria-label={page.params.photo ? 'Close' : 'All trips'}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
	</a>
{/if}

<main
	{@attach attachMain}
	{@attach syncHomeClass(isHome)}
	class={{ home: isHome }}
>
	{@render children()}
</main>

<footer class={{ compact: isHome }} inert={Boolean(page.params.photo)}>
	<p>
		Photographs © {new Date().getFullYear()}
		<a href="https://jabourjailibilodeau.ca">Justin Abourjaili-Bilodeau</a>. All rights reserved.
	</p>
</footer>

<style>
	main {
		flex: 1;
		padding: 24px var(--gutter) 0;
	}

	main.home {
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding-top: calc(clamp(16px, 4.2vh, 52px) + env(safe-area-inset-top));
		padding-right: calc(var(--gutter) + env(safe-area-inset-right));
		padding-bottom: clamp(12px, 2.6vh, 30px);
		padding-left: calc(var(--gutter) + env(safe-area-inset-left));
		overflow: hidden;
	}

	.back {
		position: fixed;
		top: 16px;
		left: var(--gutter);
		z-index: 20; /* above the photo viewer */
		animation: pop-in var(--spring-pop-duration) var(--spring-pop);
	}

	@keyframes pop-in {
		from {
			opacity: 0;
			transform: scale(0.5);
		}
	}

	footer {
		flex-shrink: 0;
		padding: 96px var(--gutter) 32px;
		font-size: 13px;
		color: var(--muted);
	}

	footer.compact {
		padding: 8px var(--gutter) calc(14px + env(safe-area-inset-bottom));
		font-size: 12px;
		text-align: center;
		opacity: 0.72;
	}

	footer a {
		transition: color 150ms ease;
	}

	footer a:hover {
		color: var(--fg);
	}

	@media (max-width: 720px), (max-height: 480px) {
		main.home {
			overflow: visible;
			padding-top: calc(28px + env(safe-area-inset-top));
			padding-bottom: 24px;
		}

		footer.compact {
			padding: 28px var(--gutter) calc(24px + env(safe-area-inset-bottom));
		}
	}
</style>
