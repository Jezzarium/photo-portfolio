import {
	animate,
	createTimeline,
	cubicBezier,
	stagger,
	type JSAnimation,
	type Timeline
} from 'animejs';
import { ensureEditor, isEditorReady } from '#lib/dev/editor.ts';
import { readDocumentPosition, readElementRectWithRadius } from '#lib/motion/dom-geometry.ts';
import { computeCoverSize } from '#lib/motion/math.ts';
import { prefersReducedMotion } from '#lib/motion/physics.ts';
import { createAdaptiveFlightDriver, createFlightDriver, type FlightFrame } from './flight-frame.ts';
import {
	clearPendingFlight,
	consumePendingFlight,
	createPortal,
	getPendingCloseSlug,
	getPendingCloseSrc,
	getPendingOpenSrc,
	hasPendingFlight,
	offsetFlightRect,
	offsetImageFrame,
	readAbsoluteOriginOffset,
	readImageFrame,
	removeFlightElements,
	setActiveFlightCanceller,
	setPendingFlight,
	type ImageFrame
} from './flight-portal.ts';

export {
	clearPendingFlight,
	getPendingCloseSlug,
	getPendingCloseSrc,
	getPendingOpenSrc,
	hasPendingFlight
};

/** Cap the entry stagger cascade to the first 12 grid tiles so offscreen rows aren't delayed. */
const MAX_CASCADED_GRID_ITEMS = 12;
/** Minimum visible height (px) inside the viewport required to fly the hero banner back. */
const MIN_VISIBLE_BANNER_PX = 60;
/** Upper height guard (px) for document-space union boxes when restoring a deep scroll position. */
const MAX_DOCUMENT_FLIGHT_SPAN_PX = 2400;
/** Matches `.card-media`'s resting parallax overscale when estimating an unmeasured return target. */
const CARD_MEDIA_ZOOM_SCALE = 1.1;
/** Timeline delay (ms) before switcher chrome and side cards begin revealing on return. */
const RETURN_SETTLE_DELAY_MS = 160;
/** Minimum strip position delta (in cards) treated as active switcher movement during close flight. */
const SWITCHER_MOVE_EPSILON = 0.0005;
/** Matches `.switcher-stage`'s horizontal edge mask gradient fade band (5% on each side). */
const STAGE_MASK_EDGE_RATIO = 0.05;

export interface CloseFlightCardPose {
	visible: boolean;
	translateX: number;
	scale: number;
	mediaParallaxX: number;
}

export interface CloseFlightSwitcher {
	getPosition(): number;
	getTargetIndex(): number;
	getCardPose(index: number): CloseFlightCardPose | undefined;
	subscribe(listener: () => void): () => void;
}

let activeFlightAnim: JSAnimation | undefined;
let activeTimeline: Timeline | undefined;

function trackActiveFlight(animation: JSAnimation, onCancel: () => void): void {
	activeFlightAnim = animation;
	setActiveFlightCanceller(() => {
		onCancel();
		if (activeFlightAnim === animation) activeFlightAnim = undefined;
	});
}

function untrackActiveFlight(animation: JSAnimation): void {
	if (activeFlightAnim === animation) {
		activeFlightAnim = undefined;
		setActiveFlightCanceller(undefined);
	}
}

function clearActiveTimeline(): void {
	activeTimeline?.revert();
	activeTimeline = undefined;
}

/**
 * Called during `onNavigate` when leaving `/` for `/[trip]`.
 * Captures the focused portfolio card into a fixed portal (matching its exact zoomed crop) and
 * briskly clears the switcher chrome so the cover expansion can launch with zero dead pause.
 */
export async function startOpenPortfolio(slug: string): Promise<boolean> {
	if (prefersReducedMotion()) return false;
	if (!isEditorReady()) await ensureEditor();
	clearPendingFlight();
	clearActiveTimeline();

	const activeCard =
		document.querySelector<HTMLElement>(`.card[data-trip="${CSS.escape(slug)}"]`) ??
		document.querySelector<HTMLElement>('.card.active');
	const activeFrame = activeCard?.querySelector<HTMLElement>('.card-frame');
	const imgEl = activeFrame?.querySelector<HTMLImageElement>('img');
	if (!activeFrame || !imgEl) return false;

	const src = imgEl.currentSrc || imgEl.src;
	if (!src) return false;

	const fromRect = readElementRectWithRadius(activeFrame);
	const fromImage = readImageFrame(imgEl, fromRect);
	const photoEl = activeFrame.querySelector<HTMLElement>('.photo');
	const color = photoEl ? getComputedStyle(photoEl).backgroundColor : 'transparent';

	const portalElements = createPortal(fromRect, fromImage, src, color, 0);
	activeFrame.style.visibility = 'hidden';

	setPendingFlight({
		direction: 'open',
		slug,
		fromRect,
		fromImage,
		src,
		color,
		...portalElements
	});

	// Only fade elements that belong to the home switcher (never the shared layout footer).
	const trackEl = document.querySelector<HTMLElement>('.switcher-stage .track');
	const chrome = [
		document.querySelector<HTMLElement>('.switcher-header'),
		document.querySelector<HTMLElement>('.switcher-footer')
	].filter((el): el is HTMLElement => !!el);

	const exitTl = createTimeline({
		id: 'Portfolio switcher exit',
		autoplay: true
	});

	if (chrome.length) {
		exitTl.add(
			chrome,
			{
				id: 'Switcher chrome out',
				opacity: { from: 1, to: 0 },
				y: { from: 0, to: -8 },
				duration: 90,
				ease: cubicBezier(0.4, 0, 1, 1)
			},
			0
		);
	}

	if (trackEl) {
		exitTl.add(
			trackEl,
			{
				id: 'Side cards clear',
				opacity: { from: 1, to: 0 },
				scale: { from: 1, to: 0.96 },
				duration: 90,
				ease: cubicBezier(0.4, 0, 1, 1)
			},
			0
		);
	}

	exitTl.init();
	await exitTl.then(() => {}).catch(() => {});
	return true;
}

/**
 * Called on `/[trip]` mount.
 * If arriving from the switcher, expands the floating cover portal into the hero banner with
 * compositor-only `clip-path` + `transform` while revealing the title above the darkening scrim
 * and cascading the photo grid smoothly below.
 */
export async function finishOpenPortfolio(opts: {
	slug: string;
	bannerEl: HTMLElement;
	bannerCopyEl: HTMLElement;
	gridItems: HTMLElement[];
	onFlightStart?: () => void;
	onBannerReveal?: () => void;
}): Promise<() => void> {
	if (!isEditorReady()) await ensureEditor();
	const { slug, bannerEl, bannerCopyEl, gridItems, onFlightStart, onBannerReveal } = opts;

	const visibleItems = gridItems.slice(0, MAX_CASCADED_GRID_ITEMS);

	if (prefersReducedMotion()) {
		clearPendingFlight();
		onFlightStart?.();
		onBannerReveal?.();
		return () => {};
	}

	clearActiveTimeline();

	const flight = consumePendingFlight('open', slug);

	if (flight) {
		// Anchor the opening morph in document coordinates (`position: absolute`) so any immediate
		// scroll moves the expanding cover, scrim, shadow, and hero copy together on the compositor
		// without viewport-pinning or snapping on handoff.
		const toViewportRect = readElementRectWithRadius(bannerEl);
		const origin = readAbsoluteOriginOffset();
		const fromRect = offsetFlightRect(flight.fromRect, origin.x, origin.y);
		const fromImage = offsetImageFrame(flight.fromImage, origin.x, origin.y);
		const toRect = offsetFlightRect(toViewportRect, origin.x, origin.y);

		const unionHeight =
			Math.max(fromRect.top + fromRect.height, toRect.top + toRect.height) -
			Math.min(fromRect.top, toRect.top);
		const maxFlightSpan = Math.max(window.innerHeight * 2.5, MAX_DOCUMENT_FLIGHT_SPAN_PX);
		const bannerOffscreen =
			toViewportRect.top + toViewportRect.height < MIN_VISIBLE_BANNER_PX ||
			toViewportRect.top > window.innerHeight - MIN_VISIBLE_BANNER_PX;
		if (bannerOffscreen && unionHeight > maxFlightSpan) {
			removeFlightElements(flight);
			onFlightStart?.();
			onBannerReveal?.();
			return () => {};
		}

		const toCover = computeCoverSize(toRect.width, toRect.height, fromImage.aspectRatio);
		const toImage: ImageFrame = {
			centerX: toRect.left + toRect.width / 2,
			centerY: toRect.top + toRect.height / 2,
			width: toCover.width,
			height: toCover.height,
			aspectRatio: fromImage.aspectRatio
		};

		const flightProxy = createFlightDriver({
			elements: flight,
			fromRect,
			fromImage,
			toRect,
			toImage,
			positioning: 'absolute',
			scrimStart: 0,
			scrimEnd: 1,
			scrimWindow: [0.45, 1]
		});

		let bannerRevealed = false;
		const revealBanner = () => {
			if (bannerRevealed) return;
			bannerRevealed = true;
			onBannerReveal?.();
			removeFlightElements(flight);
		};

		const flightAnim = animate(flightProxy, {
			id: 'Portfolio cover expand',
			progress: { from: 0, to: 1 },
			duration: 580,
			ease: cubicBezier(0.32, 0.12, 0.16, 1),
			autoplay: false,
			onComplete: () => {
				revealBanner();
				untrackActiveFlight(flightAnim);
			}
		});

		const animatedEls = [...visibleItems, bannerCopyEl];
		const clearAnimatedWillChange = () => {
			for (const el of animatedEls) el.style.willChange = '';
		};
		for (const el of animatedEls) el.style.willChange = 'transform, opacity';

		const enterTl = createTimeline({
			id: 'Portfolio gallery enter',
			autoplay: false,
			onComplete: clearAnimatedWillChange
		});

		if (visibleItems.length) {
			enterTl.add(
				visibleItems,
				{
					id: 'Grid photos cascade',
					opacity: { from: 0, to: 1 },
					y: { from: 20, to: 0 },
					duration: 440,
					delay: stagger(32),
					ease: cubicBezier(0.22, 1, 0.36, 1)
				},
				240
			);
		}

		enterTl.add(
			bannerCopyEl,
			{
				id: 'Banner copy reveal',
				opacity: { from: 0, to: 1 },
				y: { from: 12, to: 0 },
				duration: 360,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			380
		);

		enterTl.init();
		// Anime.js has now written initial opacity/transform onto copy & grid items, so clear CSS hold.
		onFlightStart?.();
		activeTimeline = enterTl;

		// Launch playback on the first clean frame after the new route's mount/layout paint commits,
		// so the opening frames of the morph are never eaten by route-mount work.
		let raf1 = 0;
		let raf2 = 0;
		let cancelled = false;
		let cleanedUp = false;

		const cleanup = () => {
			if (cleanedUp) return;
			cleanedUp = true;
			cancelled = true;
			cancelAnimationFrame(raf1);
			cancelAnimationFrame(raf2);
			flightAnim.cancel();
			untrackActiveFlight(flightAnim);
			revealBanner();
			clearAnimatedWillChange();
			enterTl.revert();
			if (activeTimeline === enterTl) activeTimeline = undefined;
		};

		trackActiveFlight(flightAnim, cleanup);

		raf1 = requestAnimationFrame(() => {
			raf2 = requestAnimationFrame(() => {
				if (cancelled) return;
				flightAnim.play();
				enterTl.play();
			});
		});

		return cleanup;
	}

	clearPendingFlight();
	onFlightStart?.();
	onBannerReveal?.();

	// Direct page load or deep link into `/[trip]` (not arriving from switcher).
	const directTl = createTimeline({
		id: 'Portfolio direct enter',
		autoplay: true
	});

	directTl.add(
		bannerEl,
		{
			id: 'Direct banner reveal',
			opacity: { from: 0, to: 1 },
			y: { from: 16, to: 0 },
			scale: { from: 0.985, to: 1 },
			duration: 560,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		},
		0
	);

	directTl.add(
		bannerCopyEl,
		{
			id: 'Direct copy reveal',
			opacity: { from: 0, to: 1 },
			y: { from: 12, to: 0 },
			duration: 440,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		},
		120
	);

	if (visibleItems.length) {
		directTl.add(
			visibleItems,
			{
				id: 'Direct grid cascade',
				opacity: { from: 0, to: 1 },
				y: { from: 22, to: 0 },
				duration: 500,
				delay: stagger(32),
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	directTl.init();
	activeTimeline = directTl;

	return () => {
		directTl.revert();
		if (activeTimeline === directTl) activeTimeline = undefined;
	};
}

/**
 * Called during `onNavigate` when returning from `/[trip]` back to `/`.
 * If the hero banner is visible in the viewport, lifts it into a fixed portal (preserving its
 * scrim) and briskly fades the title + grid away so it can fly seamlessly back into the switcher.
 */
export async function startClosePortfolio(slug: string): Promise<boolean> {
	if (prefersReducedMotion()) return false;
	if (!isEditorReady()) await ensureEditor();
	clearPendingFlight();
	clearActiveTimeline();

	const bannerEl = document.querySelector<HTMLElement>('.hero-banner');
	const bannerMediaEl = bannerEl?.querySelector<HTMLElement>('.hero-banner-media');
	const imgEl = bannerMediaEl?.querySelector<HTMLImageElement>('img');
	if (!bannerEl || !bannerMediaEl || !imgEl) return false;

	const fromRect = readElementRectWithRadius(bannerEl);
	// If the user scrolled far past the hero banner, fall back to a clean crossfade instead of flying from offscreen.
	if (
		fromRect.top + fromRect.height < MIN_VISIBLE_BANNER_PX ||
		fromRect.top > window.innerHeight - MIN_VISIBLE_BANNER_PX
	) {
		return false;
	}

	const src = imgEl.currentSrc || imgEl.src;
	if (!src) return false;

	const fromImage = readImageFrame(imgEl, fromRect);
	const photoEl = bannerMediaEl.querySelector<HTMLElement>('.photo');
	const color = photoEl ? getComputedStyle(photoEl).backgroundColor : 'transparent';

	const portalElements = createPortal(fromRect, fromImage, src, color, 1);
	bannerEl.style.visibility = 'hidden';

	const bannerCopyEl = bannerEl.querySelector<HTMLElement>('.hero-copy');
	if (bannerCopyEl) bannerCopyEl.style.visibility = 'visible';

	setPendingFlight({
		direction: 'close',
		slug,
		fromRect,
		fromImage,
		src,
		color,
		...portalElements
	});

	const gridEl = document.querySelector<HTMLElement>('.grid');
	const targets = [bannerCopyEl, gridEl].filter((el): el is HTMLElement => !!el);

	if (targets.length) {
		const outAnim = animate(targets, {
			id: 'Portfolio gallery exit',
			opacity: { from: 1, to: 0 },
			y: { from: 0, to: 10 },
			duration: 120,
			ease: cubicBezier(0.4, 0, 1, 1)
		});
		await outAnim.then(() => {}).catch(() => {});
	}

	return true;
}

/**
 * Called on `/` mount when returning from `/[trip]`.
 * Contracts the floating hero portal smoothly back into the active switcher card while the
 * blurred side cards and switcher chrome settle back into place. If the user immediately scrolls,
 * drags, or steps the switcher mid-flight, the portal reparents into the returning card's local
 * coordinate space so it tracks the card's live 3D motion, scale, opacity, blur, parallax, and
 * z-ordering without lingering in the center of the screen.
 */
export async function finishClosePortfolio(opts: {
	rootEl: HTMLElement;
	activeCardEl: HTMLElement | undefined;
	activeCardIndex?: number;
	switcher?: CloseFlightSwitcher;
}): Promise<() => void> {
	const flight = consumePendingFlight('close');
	if (!flight) return () => {};

	if (!isEditorReady()) await ensureEditor();
	clearActiveTimeline();

	const activeCardEl = opts.activeCardEl;
	const activeFrame = activeCardEl?.querySelector<HTMLElement>('.card-frame');
	const activeImgEl = activeFrame?.querySelector<HTMLImageElement>('img');
	if (!activeCardEl || !activeFrame || prefersReducedMotion()) {
		if (activeFrame) activeFrame.style.visibility = '';
		removeFlightElements(flight);
		return () => {};
	}

	const attachToCardLocal = !opts.switcher;
	const cardVisualEl = activeFrame.parentElement as HTMLElement | null;
	const stageEl = opts.rootEl.querySelector<HTMLElement>('.switcher-stage');

	let fromRect = flight.fromRect;
	let fromImage = flight.fromImage;
	let toRect: ReturnType<typeof readElementRectWithRadius>;
	let toImage: ImageFrame;
	let stageLocalTop = -Infinity;
	let stageLocalBottom = Infinity;
	let stageLocalLeft = -Infinity;
	let stageLocalRight = Infinity;
	let stageMaskMarginX = 0;

	if (attachToCardLocal && cardVisualEl) {
		// On mobile's scrollable vertical feed, anchor the returning portal directly inside the
		// receiving card's `.card-visual` at local `(0, 0)` using `offsetParent` document geometry.
		// This avoids iOS Safari's stale `getBoundingClientRect()` right after `window.scrollTo()`
		// and guarantees a 0px-error landing even if the user scrolls mid-flight.
		let docPos = readDocumentPosition(activeFrame);
		const frameWidth = activeFrame.offsetWidth;
		const frameHeight = activeFrame.offsetHeight;
		const approxTop = docPos.top - window.scrollY;
		const approxBottom = approxTop + frameHeight;

		if (
			approxBottom < MIN_VISIBLE_BANNER_PX ||
			approxTop > window.innerHeight - MIN_VISIBLE_BANNER_PX
		) {
			activeCardEl.scrollIntoView({ block: 'center', behavior: 'instant' });
			docPos = readDocumentPosition(activeFrame);
		}

		const radius = parseFloat(getComputedStyle(activeFrame).borderRadius) || 14;
		const localOffsetX = window.scrollX - docPos.left;
		const localOffsetY = window.scrollY - docPos.top;

		fromRect = offsetFlightRect(flight.fromRect, localOffsetX, localOffsetY);
		fromImage = offsetImageFrame(flight.fromImage, localOffsetX, localOffsetY);
		toRect = {
			left: 0,
			top: 0,
			width: frameWidth,
			height: frameHeight,
			radius
		};
		const toCover = computeCoverSize(frameWidth, frameHeight, flight.fromImage.aspectRatio);
		toImage = {
			centerX: frameWidth / 2,
			centerY: frameHeight / 2,
			width: toCover.width,
			height: toCover.height,
			aspectRatio: flight.fromImage.aspectRatio
		};

		cardVisualEl.append(flight.shadow, flight.portal);
		activeCardEl.style.zIndex = '15';
		if (stageEl) stageEl.style.zIndex = '15';
	} else {
		toRect = readElementRectWithRadius(activeFrame);
		toImage = activeImgEl
			? readImageFrame(activeImgEl, toRect, flight.fromImage.aspectRatio)
			: {
					centerX: toRect.left + toRect.width / 2,
					centerY: toRect.top + toRect.height / 2,
					...computeCoverSize(
						toRect.width * CARD_MEDIA_ZOOM_SCALE,
						toRect.height * CARD_MEDIA_ZOOM_SCALE,
						flight.fromImage.aspectRatio
					),
					aspectRatio: flight.fromImage.aspectRatio
				};

		const stageRect = stageEl?.getBoundingClientRect();
		stageLocalTop = stageRect ? stageRect.top - toRect.top : -Infinity;
		stageLocalBottom = stageRect ? stageRect.bottom - toRect.top : Infinity;
		stageLocalLeft = stageRect ? stageRect.left - toRect.left : -Infinity;
		stageLocalRight = stageRect ? stageRect.right - toRect.left : Infinity;
		stageMaskMarginX = stageRect ? stageRect.width * STAGE_MASK_EDGE_RATIO : 0;
	}

	activeFrame.style.visibility = 'hidden';

	let attachedToCard = false;
	let stageMaskLifted = false;

	const restoreStageMask = () => {
		if (!stageMaskLifted || !stageEl) return;
		stageMaskLifted = false;
		stageEl.style.maskImage = '';
		stageEl.style.webkitMaskImage = '';
	};

	const syncStageMask = (frame: FlightFrame) => {
		if (!stageEl || !attachedToCard) return;
		const pose =
			opts.switcher && opts.activeCardIndex !== undefined
				? opts.switcher.getCardPose(opts.activeCardIndex)
				: undefined;
		if (pose && !pose.visible) {
			restoreStageMask();
			return;
		}
		const scale = pose?.scale ?? 1;
		const translateX = pose?.translateX ?? 0;
		const halfW = toRect.width / 2;
		const halfH = toRect.height / 2;
		const scaledTop = halfH + (frame.frameTop - halfH) * scale;
		const scaledBottom = halfH + (frame.frameBottom - halfH) * scale;
		const overflowsY = scaledTop < stageLocalTop || scaledBottom > stageLocalBottom;

		if (!stageMaskLifted) {
			if (overflowsY) {
				stageMaskLifted = true;
				stageEl.style.maskImage = 'none';
				stageEl.style.webkitMaskImage = 'none';
			}
		} else if (!overflowsY) {
			const scaledLeft = halfW + translateX + (frame.frameLeft - halfW) * scale;
			const scaledRight = halfW + translateX + (frame.frameRight - halfW) * scale;
			const insideMaskX =
				scaledLeft >= stageLocalLeft + stageMaskMarginX &&
				scaledRight <= stageLocalRight - stageMaskMarginX;
			if (insideMaskX) {
				restoreStageMask();
			}
		}
	};

	const returnDriver = createAdaptiveFlightDriver({
		elements: flight,
		fromRect,
		fromImage,
		toRect,
		toImage,
		positioning: attachToCardLocal && cardVisualEl ? 'absolute' : 'fixed',
		scrimStart: 1,
		scrimEnd: 0,
		scrimWindow: [0, 0.55],
		onFrame: syncStageMask
	});

	let cardRevealed = false;
	let unsubscribeSwitcher: (() => void) | undefined;

	const revealCard = () => {
		if (cardRevealed) return;
		cardRevealed = true;
		unsubscribeSwitcher?.();
		unsubscribeSwitcher = undefined;
		restoreStageMask();
		if (attachToCardLocal) {
			activeCardEl.style.zIndex = '';
			if (stageEl) stageEl.style.zIndex = '';
		}
		activeFrame.style.visibility = '';
		removeFlightElements(flight);
	};

	const returnAnim = animate(returnDriver.proxy, {
		id: 'Portfolio cover return',
		progress: { from: 0, to: 1 },
		duration: 540,
		ease: cubicBezier(0.32, 0.12, 0.16, 1),
		autoplay: false,
		onComplete: () => {
			revealCard();
			untrackActiveFlight(returnAnim);
		}
	});

	const headerEl = opts.rootEl.querySelector<HTMLElement>('.switcher-header');
	const footerWrapEl = opts.rootEl.querySelector<HTMLElement>('.switcher-footer');
	// Animate only visible side cards' inner `.card-link` wrappers so hidden offscreen cards aren't
	// promoted and the returning card's container stays at opacity 1 / scale 1 on reparenting.
	const sideCardLinks = Array.from(opts.rootEl.querySelectorAll<HTMLElement>('.card'))
		.filter((card) => card !== activeCardEl && card.style.visibility !== 'hidden')
		.map((card) => card.querySelector<HTMLElement>('.card-link'))
		.filter((el): el is HTMLElement => !!el);
	const returningCardExtras = [
		activeCardEl.querySelector<HTMLElement>('.card-stack'),
		activeCardEl.querySelector<HTMLElement>('.card-shadow'),
		activeCardEl.querySelector<HTMLElement>('.card-mobile-caption')
	].filter((el): el is HTMLElement => !!el);

	const settleTl = createTimeline({
		id: 'Switcher return settle',
		autoplay: false
	});

	if (headerEl) {
		settleTl.add(
			headerEl,
			{
				id: 'Return header reveal',
				opacity: { from: 0, to: 1 },
				y: { from: -10, to: 0 },
				duration: 400,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	if (footerWrapEl) {
		settleTl.add(
			footerWrapEl,
			{
				id: 'Return footer reveal',
				opacity: { from: 0, to: 1 },
				y: { from: 12, to: 0 },
				duration: 420,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			180
		);
	}

	if (sideCardLinks.length) {
		settleTl.add(
			sideCardLinks,
			{
				id: 'Return side cards',
				opacity: { from: 0, to: 1 },
				scale: { from: 0.96, to: 1 },
				duration: 440,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	if (returningCardExtras.length) {
		settleTl.add(
			returningCardExtras,
			{
				id: 'Return active card details',
				opacity: { from: 0, to: 1 },
				duration: 420,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			180
		);
	}

	settleTl.init();
	activeTimeline = settleTl;

	let raf1 = 0;
	let raf2 = 0;
	let cancelled = false;
	let cleanedUp = false;
	let playbackStarted = false;

	const startPlayback = () => {
		if (playbackStarted || cancelled || activeFlightAnim !== returnAnim) return;
		playbackStarted = true;
		cancelAnimationFrame(raf1);
		cancelAnimationFrame(raf2);
		returnAnim.play();
		settleTl.play();
	};

	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		cancelled = true;
		cancelAnimationFrame(raf1);
		cancelAnimationFrame(raf2);
		returnAnim.cancel();
		untrackActiveFlight(returnAnim);
		revealCard();
		settleTl.revert();
		if (activeTimeline === settleTl) activeTimeline = undefined;
	};

	trackActiveFlight(returnAnim, cleanup);

	const syncSwitcherMotion = () => {
		if (cardRevealed || cancelled || !opts.switcher || opts.activeCardIndex === undefined) return;
		const cardIndex = opts.activeCardIndex;
		const moved =
			Math.abs(opts.switcher.getPosition() - cardIndex) > SWITCHER_MOVE_EPSILON ||
			opts.switcher.getTargetIndex() !== cardIndex;

		if (moved && !attachedToCard) {
			attachedToCard = true;
			returnDriver.attachToContainer(activeCardEl);
			startPlayback();
			if (settleTl.currentTime < RETURN_SETTLE_DELAY_MS) {
				settleTl.seek(RETURN_SETTLE_DELAY_MS);
			}
		}

		if (attachedToCard) {
			const pose = opts.switcher.getCardPose(cardIndex);
			if (pose) {
				returnDriver.setTargetImageOffsetX(pose.mediaParallaxX);
			}
			syncStageMask(returnDriver.getLastFrame());
		}
	};

	if (opts.switcher && opts.activeCardIndex !== undefined) {
		unsubscribeSwitcher = opts.switcher.subscribe(syncSwitcherMotion);
		syncSwitcherMotion();
	}

	if (!playbackStarted) {
		raf1 = requestAnimationFrame(() => {
			raf2 = requestAnimationFrame(() => {
				startPlayback();
			});
		});
	}
	return cleanup;
}
