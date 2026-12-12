<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import font from '#lib/fonts/google-sans-latin.woff2?url';
	import {
		startClosePortfolio,
		startOpenPortfolio
	} from '#lib/animations/portfolio-transition.ts';
	import { cameFrom, trackHistory } from '#lib/history.ts';
	import { reducedMotion, springCSS } from '#lib/springs.ts';
	import '../app.css';

	let { children } = $props();

	let main: HTMLElement;
	let isHome = $derived(!page.params.trip);
	let up = $derived(page.params.photo ? `/${page.params.trip}` : '/');

	trackHistory();

	$effect(() => {
		document.documentElement.classList.toggle('home', isHome);
		return () => document.documentElement.classList.remove('home');
	});

	// iOS Safari caches the floating address bar & top bar tint across live light/dark
	// switches unless we nudge both the active theme-color meta tag and body's background.
	$effect(() => {
		const mq = window.matchMedia('(prefers-color-scheme: dark)');
		const syncSafariChrome = () => {
			const color = mq.matches ? '#0e0e0e' : '#edece9';
			const selector = mq.matches
				? 'meta[name="theme-color"][media*="dark"]'
				: 'meta[name="theme-color"][media*="light"]';
			const meta = document.querySelector<HTMLMetaElement>(selector);
			if (meta) {
				meta.setAttribute('content', '');
				requestAnimationFrame(() => meta.setAttribute('content', color));
			}
			document.body.style.backgroundColor = color;
			requestAnimationFrame(() => {
				document.body.style.backgroundColor = '';
			});
		};
		mq.addEventListener('change', syncSafariChrome);
		return () => mq.removeEventListener('change', syncSafariChrome);
	});

	// Moving between the home switcher and a portfolio runs a shared-element cover flight.
	// Within a trip, photos fly between the grid and the viewer instead (see the photo route).
	onNavigate(async (navigation) => {
		const fromTrip = navigation.from?.params?.trip;
		const toTrip = navigation.to?.params?.trip;
		const fromPhoto = navigation.from?.params?.photo;
		const toPhoto = navigation.to?.params?.photo;

		if (fromTrip === toTrip) return;
		if (reducedMotion()) return;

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

		// Fallback soft fade (e.g. returning when the hero banner is scrolled offscreen).
		const out = main.animate(
			{ opacity: [1, 0] },
			{ duration: 120, easing: 'cubic-bezier(0.11, 0, 0.5, 0)', fill: 'forwards' }
		);
		await out.finished.catch(() => {});
		navigation.complete
			.then(
				() =>
					main.animate(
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
	{@html `<style>${springCSS}</style>`}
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
		onclick={(e) => {
			// Step back rather than adding an entry, so the browser's back doesn't reopen this page.
			if (!cameFrom(up)) return;
			e.preventDefault();
			history.back();
		}}
		aria-label={page.params.photo ? 'Close' : 'All trips'}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
	</a>
{/if}

<main bind:this={main} class:home={isHome}>
	{@render children()}
</main>

<footer class:compact={isHome}>
	<p>Photographs © {new Date().getFullYear()} <a href="https://jabourjailibilodeau.ca">Justin Abourjaili-Bilodeau</a>. All rights reserved.</p>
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
		padding-top: calc(clamp(16px, 2.4vh, 28px) + env(safe-area-inset-top));
		padding-right: calc(var(--gutter) + env(safe-area-inset-right));
		padding-bottom: 0;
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
</style>
