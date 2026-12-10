<script lang="ts">
	import { goto } from '$app/navigation';
	import Photo from '#lib/Photo.svelte';
	import {
		getRememberedIndex,
		mountSwitcher,
		type SwitcherController
	} from '#lib/animations/switcher.ts';
	import { sizes } from '#lib/images.ts';

	let { data } = $props();

	let trips = $derived(data.trips);
	let activeIndex = $state(0);
	let isDragging = $state(false);

	let rootEl = $state<HTMLElement>();
	let stageEl = $state<HTMLElement>();
	let detailsEl = $state<HTMLElement>();
	let cardEls: HTMLElement[] = [];

	let controller: SwitcherController | undefined;

	let activeTrip = $derived(trips[activeIndex] ?? trips[0]);
	let activeCover = $derived(
		activeTrip
			? (activeTrip.photos.find((p) => p.id === activeTrip.cover) ?? activeTrip.photos[0])
			: undefined
	);

	function coverOf(trip: (typeof trips)[number]) {
		return trip.photos.find((p) => p.id === trip.cover) ?? trip.photos[0];
	}

	function formatCounter(index: number, total: number) {
		const a = String(index + 1).padStart(2, '0');
		const b = String(total).padStart(2, '0');
		return `${a} / ${b}`;
	}

	// Pointer drag state (kept non-reactive so pointermove never triggers Svelte re-renders).
	let pointerId: number | null = null;
	let dragStartX = 0;
	let dragStartY = 0;
	let dragStartPos = 0;
	let dragLocked: 'x' | 'y' | null = null;
	let dragMoved = false;
	let lastX = 0;
	let lastTime = 0;
	let velocityCardsPerSec = 0;
	let suppressClickUntil = 0;

	let wheelTimer: ReturnType<typeof setTimeout> | undefined;
	let wheelVelocity = 0;
	let lastWheelTime = 0;

	function stepPixels() {
		const w = cardEls[0]?.offsetWidth || 380;
		return Math.max(220, w * 0.96);
	}

	function onPointerDown(e: PointerEvent) {
		if (!controller || e.button !== 0) return;
		pointerId = e.pointerId;
		dragStartX = e.clientX;
		dragStartY = e.clientY;
		dragStartPos = controller.getPosition();
		dragLocked = null;
		dragMoved = false;
		lastX = e.clientX;
		lastTime = performance.now();
		velocityCardsPerSec = 0;
	}

	function onPointerMove(e: PointerEvent) {
		if (pointerId !== e.pointerId || !controller) return;
		const dx = e.clientX - dragStartX;
		const dy = e.clientY - dragStartY;

		if (!dragLocked) {
			if (Math.hypot(dx, dy) < 6) return;
			dragLocked = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
			if (dragLocked === 'x') {
				stageEl?.setPointerCapture(e.pointerId);
				isDragging = true;
				dragMoved = true;
			} else {
				pointerId = null;
				return;
			}
		}

		const now = performance.now();
		const dt = Math.max(4, now - lastTime);
		const px = stepPixels();
		const instantVel = -((e.clientX - lastX) / px) / (dt / 1000);
		velocityCardsPerSec = velocityCardsPerSec * 0.65 + instantVel * 0.35;
		lastX = e.clientX;
		lastTime = now;

		controller.scrub(dragStartPos - dx / px);
	}

	function finishPointer(e: PointerEvent) {
		if (pointerId !== e.pointerId) return;
		pointerId = null;
		if (stageEl?.hasPointerCapture(e.pointerId)) {
			stageEl.releasePointerCapture(e.pointerId);
		}
		if (dragMoved) {
			suppressClickUntil = performance.now() + 260;
			controller?.settle(velocityCardsPerSec);
		}
		isDragging = false;
		dragLocked = null;
		dragMoved = false;
	}

	function onCardClick(e: MouseEvent, index: number) {
		if (performance.now() < suppressClickUntil) {
			e.preventDefault();
			return;
		}
		if (index !== activeIndex) {
			e.preventDefault();
			controller?.goTo(index);
		}
	}

	function onKeyDown(e: KeyboardEvent) {
		if (!controller) return;
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const target = e.target as HTMLElement | null;
		if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
			return;
		}

		if (e.key === 'ArrowRight') {
			e.preventDefault();
			controller.step(1);
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			controller.step(-1);
		} else if (e.key === 'Home') {
			e.preventDefault();
			controller.goTo(0);
		} else if (e.key === 'End') {
			e.preventDefault();
			controller.goTo(trips.length - 1);
		} else if (e.key === 'Enter' && target === document.body && activeTrip) {
			e.preventDefault();
			goto(`/${activeTrip.slug}`);
		}
	}

	$effect(() => {
		const root = rootEl;
		const stage = stageEl;
		const details = detailsEl;
		if (!root || !stage || !details || trips.length === 0) return;

		const initial = getRememberedIndex(trips.length);
		activeIndex = initial;

		let alive = true;
		let ro: ResizeObserver | undefined;

		mountSwitcher({
			root,
			cards: cardEls.slice(0, trips.length),
			detailsEl: details,
			initialIndex: initial,
			onActiveChange: (i) => {
				activeIndex = i;
			}
		}).then((ctrl) => {
			if (!alive) {
				ctrl.destroy();
				return;
			}
			controller = ctrl;
			ro = new ResizeObserver(() => ctrl.measure());
			ro.observe(stage);
		});

		function onWheel(e: WheelEvent) {
			if (!controller || trips.length <= 1) return;
			// Ignore pinch-zoom gestures.
			if (e.ctrlKey) return;

			const rawX = e.deltaX;
			const rawY = e.deltaY;
			const unitScale = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? window.innerHeight * 0.8 : 1;
			const dominant = (Math.abs(rawX) >= Math.abs(rawY) ? rawX : rawY) * unitScale;
			if (Math.abs(dominant) < 0.5) return;

			e.preventDefault();

			const deltaCards = dominant / (stepPixels() * 1.15);
			const now = performance.now();
			const dt = Math.max(8, now - lastWheelTime);
			if (dt < 160) {
				const instant = deltaCards / (dt / 1000);
				wheelVelocity = wheelVelocity * 0.6 + instant * 0.4;
			} else {
				wheelVelocity = 0;
			}
			lastWheelTime = now;

			controller.scrub(controller.getPosition() + deltaCards);

			clearTimeout(wheelTimer);
			wheelTimer = setTimeout(() => {
				controller?.settle(wheelVelocity * 0.35);
				wheelVelocity = 0;
			}, 130);
		}

		root.addEventListener('wheel', onWheel, { passive: false });

		return () => {
			alive = false;
			clearTimeout(wheelTimer);
			root.removeEventListener('wheel', onWheel);
			ro?.disconnect();
			controller?.destroy();
			controller = undefined;
		};
	});
</script>

<svelte:head>
	<title>Photographs — Justin Abourjaili-Bilodeau</title>
</svelte:head>

<svelte:window onkeydown={onKeyDown} />

<section
	class="switcher"
	bind:this={rootEl}
	style:--ambient={activeCover?.color ?? 'transparent'}
	aria-label="Photography portfolios"
>
	<div class="ambient-wash" aria-hidden="true"></div>

	<header class="switcher-header">
		<div class="intro-copy">
			<h1>Hey there, I'm Justin</h1>
			<p>Here's a collection of photos I've taken. Feel free to explore each portfolio!</p>
		</div>
		{#if trips.length > 0}
			<div class="counter" aria-live="polite">
				<span class="counter-num">{formatCounter(activeIndex, trips.length)}</span>
			</div>
		{/if}
	</header>

	<div
		class="switcher-stage"
		class:dragging={isDragging}
		bind:this={stageEl}
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={finishPointer}
		onpointercancel={finishPointer}
		role="region"
		aria-roledescription="carousel"
		aria-label="Portfolio showcase"
	>
		<div class="track">
			{#each trips as trip, i (trip.slug)}
				{@const cover = coverOf(trip)}
				{@const isActive = i === activeIndex}
				<article
					class="card"
					class:active={isActive}
					bind:this={cardEls[i]}
					style:transform={i === 0
						? 'translate3d(0px, 0px, 0px) scale(1)'
						: `translate3d(${i * 365}px, 0px, -150px) rotateY(-9deg) scale(0.78)`}
					style:opacity={i === 0 ? 1 : i === 1 ? 0.54 : 0}
					style:filter={i === 0 ? undefined : 'blur(5.5px)'}
					style:z-index={100 - i * 20}
				>
					<a
						class="card-link"
						href="/{trip.slug}"
						aria-current={isActive ? 'true' : undefined}
						aria-label={isActive ? `Open ${trip.name} (${trip.year})` : `Focus ${trip.name} (${trip.year})`}
						onclick={(e) => onCardClick(e, i)}
						onmouseenter={(e) => {
							if (isActive && matchMedia('(hover: hover)').matches) {
								controller?.hoverCard(e.currentTarget.querySelector('.card-frame'), true);
							}
						}}
						onmouseleave={(e) => {
							controller?.hoverCard(e.currentTarget.querySelector('.card-frame'), false);
						}}
					>
						<div class="card-frame">
							<div class="card-media">
								<Photo
									class="frame"
									{trip}
									photo={cover}
									sizes={sizes.card(cover)}
									eager={true}
									fetchpriority={i < 2 ? 'high' : undefined}
									alt={trip.name}
								/>
							</div>
							{#if isActive}
								<span class="open-pill" aria-hidden="true">
									Explore
									<svg viewBox="0 0 16 16"><path d="M3.5 8h9m-3.5-3.5L12.5 8 9 11.5" /></svg>
								</span>
							{/if}
						</div>
					</a>
				</article>
			{/each}
		</div>
	</div>

	{#if activeTrip}
		<div class="switcher-footer">
			<div class="switcher-details" bind:this={detailsEl}>
				<div class="details-head">
					<h2>{activeTrip.name}</h2>
					<span class="dot" aria-hidden="true">·</span>
					<span class="details-meta">{activeTrip.year}</span>
					<span class="dot" aria-hidden="true">·</span>
					<span class="details-meta">{activeTrip.photos.length} photos</span>
					{#if activeTrip.isPlaceholder}
						<span class="placeholder-tag">Placeholder</span>
					{/if}
				</div>
				{#if activeTrip.tagline}
					<p class="tagline">{activeTrip.tagline}</p>
				{/if}
			</div>

			<nav class="switcher-rail" aria-label="Choose portfolio">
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
					{#each trips as trip, i (trip.slug)}
						<li>
							<button
								type="button"
								class="dot-btn"
								class:active={i === activeIndex}
								aria-label={`${trip.name} (${trip.year})`}
								aria-current={i === activeIndex ? 'true' : undefined}
								title={`${trip.name} · ${trip.year}`}
								onclick={() => controller?.goTo(i)}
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
		justify-content: space-between;
		gap: clamp(8px, 1.6vh, 18px);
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
		display: flex;
		justify-content: space-between;
		align-items: flex-end;
		gap: 24px;
		flex-shrink: 0;
	}

	h1 {
		font-size: clamp(26px, 3.6vw, 38px);
		line-height: 1.08;
		letter-spacing: -0.015em;
		text-wrap: balance;
	}

	.intro-copy p {
		max-width: 52ch;
		margin-top: 8px;
		color: var(--muted);
		font-size: clamp(14px, 1.5vw, 16px);
		text-wrap: pretty;
	}

	.counter {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		flex-shrink: 0;
	}

	.counter-num {
		font-size: 14px;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	/* Full-bleed horizontal focus stage extending edge-to-edge past --gutter. */
	.switcher-stage {
		position: relative;
		flex: 1;
		min-height: 220px;
		margin-inline: calc(var(--gutter) * -1);
		perspective: 1400px;
		perspective-origin: 50% 50%;
		touch-action: pan-y;
		cursor: grab;
		container-type: size;
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0%,
			#000 5%,
			#000 95%,
			transparent 100%
		);
		mask-image: linear-gradient(to right, transparent 0%, #000 5%, #000 95%, transparent 100%);
	}

	.switcher-stage.dragging {
		cursor: grabbing;
	}

	.track {
		position: relative;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
	}

	.card {
		--card-h: clamp(200px, 78cqh, 500px);
		--card-w: min(72cqw, calc(var(--card-h) * 0.82));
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

	.open-pill {
		position: absolute;
		top: 16px;
		right: 16px;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 7px 12px 7px 14px;
		border-radius: 999px;
		font-size: 13px;
		color: #fff;
		background: rgb(16 16 16 / 0.48);
		backdrop-filter: blur(14px) saturate(1.4);
		-webkit-backdrop-filter: blur(14px) saturate(1.4);
		box-shadow: 0 0 0 0.5px rgb(255 255 255 / 0.22);
		opacity: 0;
		transform: translateY(4px);
		transition:
			opacity 240ms ease,
			transform 260ms ease;
		pointer-events: none;
	}

	.open-pill svg {
		width: 14px;
		height: 14px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.75;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	@media (hover: hover) {
		.card.active .card-link:hover .open-pill {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.switcher-footer {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: clamp(10px, 1.8vh, 16px);
		padding-bottom: 4px;
		flex-shrink: 0;
	}

	.switcher-details {
		text-align: center;
		min-height: 46px;
	}

	.details-head {
		display: flex;
		align-items: baseline;
		justify-content: center;
		flex-wrap: wrap;
		gap: 8px;
	}

	.details-head h2 {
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
		align-items: center;
		gap: 14px;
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
		.switcher-header {
			flex-direction: column;
			align-items: flex-start;
			gap: 6px;
		}

		.counter {
			flex-direction: row;
			align-items: baseline;
			gap: 10px;
		}

		.open-pill {
			opacity: 1;
			transform: none;
		}

		.nav-btn {
			width: 40px;
			height: 40px;
		}

		.nav-btn svg {
			width: 18px;
			height: 18px;
		}
	}
</style>
