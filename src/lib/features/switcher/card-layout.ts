import { clamp } from '#lib/motion/math.ts';

/**
 * Editable visual depth & spacing parameters for the portfolio switcher carousel.
 * Driven live by `utils.set(stageFeel, ...)` in `switcher-animations.ts`.
 */
export interface StageFeel {
	sideScale: number;
	sideBlur: number;
	sideOpacity: number;
	sideDepth: number;
	sideTilt: number;
	parallax: number;
	spacing: number;
}

/** Computed visual pose for a single switcher card and its inner parallax image. */
export interface CardPose {
	visible: boolean;
	focus: number;
	translateX: number;
	translateZ: number;
	rotateY: number;
	scale: number;
	opacity: number;
	blur: number;
	zIndex: number;
	mediaParallaxX: number;
	mediaScale: number;
}

/** Cached DOM style state for a switcher card so unchanged properties are never rewritten. */
export interface CardStyleCache {
	visible?: boolean;
	zIndex?: number;
	hasFilter?: boolean;
	focus?: number;
	shadowOpacity?: string;
}

/** Cached DOM style state for a portfolio's sliding metadata block. */
export interface DetailsStyleCache {
	visible?: boolean;
}

/** Cached child elements of a switcher card queried once on mount. */
export interface CardElementRefs {
	card: HTMLElement;
	media: HTMLElement | null;
	frame: HTMLElement | null;
	shadow: HTMLElement | null;
	veil: HTMLElement | null;
	stackSlot1: HTMLElement | null;
	stackSlot2: HTMLElement | null;
	leftSheet: HTMLElement | null;
	rightSheet: HTMLElement | null;
}

/** Initial inline style values applied during SSR before the JS controller measures the stage. */
export interface InitialCardStyle {
	transform: string;
	veilOpacity: number;
	shadowOpacity: number;
	visibility: 'visible' | 'hidden';
	filter: string | undefined;
	zIndex: number;
}

/** Computed horizontal slide pose for a portfolio's attached title & tagline block. */
export interface DetailsPose {
	visible: boolean;
	translateX: number;
	opacity: number;
}

/** Initial inline style values applied to each details block during SSR before hydration. */
export interface InitialDetailsStyle {
	transform: string;
	opacity: number;
	visibility: 'visible' | 'hidden';
}

/** Default card width (px) used before the first DOM measurement completes. */
export const DEFAULT_CARD_WIDTH_PX = 440;

/** Falloff constants governing how attached portfolio metadata fades as it slides away from center. */
export const DETAILS_FALLOFF = {
	/** Distance (in card slots) over which a portfolio's title & tagline fade smoothly to 0. */
	fadeSpan: 0.82,
	/** Curve exponent for smooth crossfade without collisions between adjacent taglines. */
	fadeExponent: 1.4,
	/** Opacity below which a details item is hidden while keeping its grid row height reserved. */
	visibilityThreshold: 0.004
} as const;

/**
 * Falloff curves governing how cards recede beyond the immediate neighbors (`|offset| > 1`).
 */
export const CARD_FALLOFF = {
	/** Number of outer card steps over which opacity fades smoothly to 0. */
	outerFadeSpan: 1.9,
	/** Curve exponent for outer opacity decay so edge cards never pop in or out. */
	outerFadeExponent: 1.6,
	/** Opacity below which a card is hidden (`visibility: hidden`, `pointer-events: none`). */
	visibilityThreshold: 0.004,
	/** Maximum number of outer card slots beyond the immediate neighbor that accumulate transforms. */
	maxOuterCards: 1.5,
	/** Horizontal spacing multiplier for outer cards relative to the primary neighbor step. */
	outerSpacingFactor: 0.8,
	/** Minimum scale floor so distant cards never collapse too small. */
	minScale: 0.55,
	/** Additional scale reduction per outer card slot. */
	outerScaleStep: 0.08,
	/** Additional Z-depth multiplier per outer card slot. */
	outerDepthFactor: 0.45,
	/** Maximum distance (in card slots) over which Y-axis tilt accumulates. */
	maxTiltCards: 1.35,
	/** Additional blur multiplier per outer card slot. */
	outerBlurFactor: 0.55,
	/** Blur (px) below which the CSS filter is cleared completely for crisp center rendering. */
	blurClearThreshold: 0.05,
	/** Stacking z-index of the centered card and decrement per card slot away from center. */
	baseZIndex: 100,
	zIndexStep: 20,
	/** Maximum offset (in card slots) that drives inner image horizontal parallax. */
	maxParallaxCards: 1.1,
	/** Minimum overscale on `.card-media` so horizontal parallax never exposes frame edges. */
	mediaZoomScale: 1.1,
	/** Overscroll damping past the first or last card during drag/wheel scrubbing. */
	edgeResistanceFactor: 0.28
} as const;

/** Default initial SSR pose constants matching the resting `Switcher stage feel` values. */
const INITIAL_CARD_STEP_PX = 422;
const INITIAL_SIDE_DEPTH_PX = 0;
const INITIAL_SIDE_TILT_DEG = 0;
const INITIAL_SIDE_SCALE = 0.72;
const INITIAL_SIDE_OPACITY = 0.54;
const INITIAL_SIDE_BLUR_PX = 0;

/**
 * Applies soft rubber-band resistance when scrubbing past the first (`0`) or last (`cardCount - 1`)
 * card in the strip.
 */
export function rubberBandStripPosition(position: number, cardCount: number): number {
	if (cardCount <= 1) return 0;
	const maxIndex = cardCount - 1;
	if (position < 0) return position * CARD_FALLOFF.edgeResistanceFactor;
	if (position > maxIndex) {
		return maxIndex + (position - maxIndex) * CARD_FALLOFF.edgeResistanceFactor;
	}
	return position;
}

/**
 * Pure layout math: computes the 3D position, blur, opacity, stacking order, and inner image
 * parallax for a card at `offsetFromCenter` (`cardIndex - stripPosition`).
 */
export function computeCardPose(
	offsetFromCenter: number,
	cardWidth: number,
	feel: StageFeel
): CardPose {
	const distanceFromCenter = Math.abs(offsetFromCenter);
	const primaryProgress = Math.min(distanceFromCenter, 1);
	const outerDistance = Math.max(0, distanceFromCenter - 1);

	// Smoothly fade all the way to 0 before hiding so cards never pop at the edges.
	const outerFade =
		outerDistance <= 0 ? 1 : Math.max(0, 1 - outerDistance / CARD_FALLOFF.outerFadeSpan);
	const opacity =
		outerDistance <= 0
			? 1 - (1 - feel.sideOpacity) * primaryProgress
			: feel.sideOpacity * Math.pow(outerFade, CARD_FALLOFF.outerFadeExponent);

	if (opacity <= CARD_FALLOFF.visibilityThreshold) {
		return {
			visible: false,
			focus: 0,
			translateX: 0,
			translateZ: 0,
			rotateY: 0,
			scale: CARD_FALLOFF.minScale,
			opacity: 0,
			blur: 0,
			zIndex: Math.round(CARD_FALLOFF.baseZIndex - distanceFromCenter * CARD_FALLOFF.zIndexStep),
			mediaParallaxX: 0,
			mediaScale: CARD_FALLOFF.mediaZoomScale
		};
	}

	const focus = Math.max(0, 1 - distanceFromCenter);
	const stepPx = cardWidth * feel.spacing;
	const clampedOuter = Math.min(outerDistance, CARD_FALLOFF.maxOuterCards);
	const direction = Math.sign(offsetFromCenter);

	const translateX =
		direction * (primaryProgress * stepPx + clampedOuter * stepPx * CARD_FALLOFF.outerSpacingFactor);
	const scale = Math.max(
		CARD_FALLOFF.minScale,
		1 - (1 - feel.sideScale) * primaryProgress - clampedOuter * CARD_FALLOFF.outerScaleStep
	);
	const translateZ =
		-feel.sideDepth * primaryProgress -
		clampedOuter * feel.sideDepth * CARD_FALLOFF.outerDepthFactor;
	const rotateY =
		-direction * feel.sideTilt * Math.min(distanceFromCenter, CARD_FALLOFF.maxTiltCards);
	const blur =
		feel.sideBlur * primaryProgress + clampedOuter * feel.sideBlur * CARD_FALLOFF.outerBlurFactor;
	const zIndex = Math.round(CARD_FALLOFF.baseZIndex - distanceFromCenter * CARD_FALLOFF.zIndexStep);
	// Guarantee `.card-media` overscale always covers maximum horizontal parallax travel + 2px
	// subpixel margin at any card width so frame edges can never show through.
	const maxParallaxTravelPx = CARD_FALLOFF.maxParallaxCards * Math.abs(feel.parallax);
	const mediaScale = Math.max(
		CARD_FALLOFF.mediaZoomScale,
		cardWidth > 0 ? 1 + (2 * (maxParallaxTravelPx + 2)) / cardWidth : CARD_FALLOFF.mediaZoomScale
	);
	const maxSafeParallaxX = Math.max(0, (cardWidth * (mediaScale - 1)) / 2 - 1);
	const mediaParallaxX = clamp(
		clamp(offsetFromCenter, -CARD_FALLOFF.maxParallaxCards, CARD_FALLOFF.maxParallaxCards) *
			-feel.parallax,
		-maxSafeParallaxX,
		maxSafeParallaxX
	);

	return {
		visible: true,
		focus,
		translateX,
		translateZ,
		rotateY,
		scale,
		opacity,
		blur,
		zIndex,
		mediaParallaxX,
		mediaScale
	};
}

/** Minimum focus change required before rewriting stacked-sheet transforms. */
const STACK_FOCUS_EPSILON = 0.002;

/**
 * Applies a computed `CardPose` directly to the card element and its children with dirty-checking.
 *
 * Keeps `.card` at `opacity: 1` and fades side cards into `--bg` via a leaf `.card-veil` overlay
 * plus leaf `.card-shadow` / `.stack-slot` opacities. This produces the exact same alpha blend
 * over `--bg` without forcing Chromium/WebKit to allocate an offscreen group RenderPass per card.
 */
export function applyCardPose(
	refs: CardElementRefs,
	pose: CardPose,
	cache: CardStyleCache
): void {
	const { card: cardEl, media: mediaEl, shadow, veil, stackSlot1, stackSlot2 } = refs;

	if (!pose.visible) {
		if (cache.visible !== false) {
			cardEl.style.visibility = 'hidden';
			cardEl.style.pointerEvents = 'none';
			cardEl.style.willChange = '';
			if (mediaEl) mediaEl.style.willChange = '';
			if (stackSlot1) stackSlot1.style.willChange = '';
			if (stackSlot2) stackSlot2.style.willChange = '';
			if (cache.hasFilter) {
				cardEl.style.filter = '';
				cache.hasFilter = false;
			}
			cache.visible = false;
		}
		return;
	}

	if (cache.visible !== true) {
		cardEl.style.visibility = 'visible';
		cardEl.style.pointerEvents = '';
		cardEl.style.opacity = '';
		cardEl.style.willChange = 'transform';
		if (mediaEl) mediaEl.style.willChange = 'transform';
		if (stackSlot1) stackSlot1.style.willChange = 'transform, opacity';
		if (stackSlot2) stackSlot2.style.willChange = 'transform, opacity';
		cache.visible = true;
	}

	const has3d = Math.abs(pose.rotateY) >= 0.01 || Math.abs(pose.translateZ) >= 0.01;
	cardEl.style.transform = has3d
		? `translate3d(${pose.translateX.toFixed(2)}px, 0px, ${pose.translateZ.toFixed(2)}px) rotateY(${pose.rotateY.toFixed(2)}deg) scale(${pose.scale.toFixed(4)})`
		: `translate3d(${pose.translateX.toFixed(2)}px, 0px, 0px) scale(${pose.scale.toFixed(4)})`;

	const veilOpacity = (1 - pose.opacity).toFixed(3);
	const shadowOpacity = pose.opacity.toFixed(3);
	if (veil) veil.style.opacity = veilOpacity;
	if (shadow && cache.shadowOpacity !== shadowOpacity) {
		shadow.style.opacity = shadowOpacity;
		cache.shadowOpacity = shadowOpacity;
	}

	const needsFilter = pose.blur >= CARD_FALLOFF.blurClearThreshold;
	if (needsFilter) {
		cardEl.style.filter = `blur(${pose.blur.toFixed(2)}px)`;
		cache.hasFilter = true;
	} else if (cache.hasFilter) {
		cardEl.style.filter = '';
		cache.hasFilter = false;
	}

	if (cache.zIndex !== pose.zIndex) {
		cardEl.style.zIndex = String(pose.zIndex);
		cache.zIndex = pose.zIndex;
	}

	// Update stacked print fan & leaf opacity directly on the two slot nodes instead of an
	// inherited CSS variable, avoiding full-subtree style invalidation on every animation frame.
	if (cache.focus === undefined || Math.abs(pose.focus - cache.focus) >= STACK_FOCUS_EPSILON) {
		cache.focus = pose.focus;
		const f = pose.focus;
		if (stackSlot1) {
			stackSlot1.style.transform = `translate3d(${(-5 - f * 10).toFixed(2)}px, ${(-2 - f * 3).toFixed(2)}px, 0px) rotate(${(-1.4 - f * 2.2).toFixed(2)}deg) scale(${(0.935 + f * 0.01).toFixed(4)})`;
		}
		if (stackSlot2) {
			stackSlot2.style.transform = `translate3d(${(6 + f * 11).toFixed(2)}px, ${(-1 - f * 2).toFixed(2)}px, 0px) rotate(${(1.6 + f * 2.4).toFixed(2)}deg) scale(${(0.915 + f * 0.01).toFixed(4)})`;
		}
	}

	const stack1Opacity = (pose.opacity * (0.55 + pose.focus * 0.45)).toFixed(3);
	const stack2Opacity = (pose.opacity * (0.42 + pose.focus * 0.52)).toFixed(3);
	if (stackSlot1) stackSlot1.style.opacity = stack1Opacity;
	if (stackSlot2) stackSlot2.style.opacity = stack2Opacity;

	if (mediaEl) {
		mediaEl.style.transform = `translate3d(${pose.mediaParallaxX.toFixed(2)}px, 0px, 0px) scale(${pose.mediaScale.toFixed(4)})`;
	}
}

/** Clears all inline desktop carousel styles so responsive vertical feed CSS takes over cleanly. */
export function clearCardPose(refs: CardElementRefs): void {
	const { card: cardEl, media: mediaEl, shadow, veil, stackSlot1, stackSlot2 } = refs;
	cardEl.style.visibility = '';
	cardEl.style.pointerEvents = '';
	cardEl.style.transform = '';
	cardEl.style.opacity = '';
	cardEl.style.filter = '';
	cardEl.style.zIndex = '';
	cardEl.style.willChange = '';

	if (mediaEl) {
		mediaEl.style.transform = '';
		mediaEl.style.willChange = '';
	}
	if (shadow) shadow.style.opacity = '';
	if (veil) veil.style.opacity = '';
	if (stackSlot1) {
		stackSlot1.style.transform = '';
		stackSlot1.style.opacity = '';
		stackSlot1.style.willChange = '';
	}
	if (stackSlot2) {
		stackSlot2.style.transform = '';
		stackSlot2.style.opacity = '';
		stackSlot2.style.willChange = '';
	}
}

/**
 * Computes static SSR/initial-paint styles for each card so the switcher renders cleanly before
 * client hydration and DOM measurement.
 */
export function computeInitialCardStyle(index: number, initialIndex: number): InitialCardStyle {
	const offset = index - initialIndex;
	const distance = Math.abs(offset);
	const isCentered = offset === 0;
	const opacity = isCentered ? 1 : distance === 1 ? INITIAL_SIDE_OPACITY : 0;
	const has3d = INITIAL_SIDE_DEPTH_PX !== 0 || INITIAL_SIDE_TILT_DEG !== 0;

	return {
		transform: isCentered
			? 'translate3d(0px, 0px, 0px) scale(1)'
			: has3d
				? `translate3d(${offset * INITIAL_CARD_STEP_PX}px, 0px, -${INITIAL_SIDE_DEPTH_PX}px) rotateY(${offset > 0 ? -INITIAL_SIDE_TILT_DEG : INITIAL_SIDE_TILT_DEG}deg) scale(${INITIAL_SIDE_SCALE})`
				: `translate3d(${offset * INITIAL_CARD_STEP_PX}px, 0px, 0px) scale(${INITIAL_SIDE_SCALE})`,
		veilOpacity: 1 - opacity,
		shadowOpacity: opacity,
		visibility: distance <= 1 ? 'visible' : 'hidden',
		filter:
			isCentered || INITIAL_SIDE_BLUR_PX < CARD_FALLOFF.blurClearThreshold
				? undefined
				: `blur(${INITIAL_SIDE_BLUR_PX}px)`,
		zIndex: CARD_FALLOFF.baseZIndex - distance * CARD_FALLOFF.zIndexStep
	};
}

/**
 * Computes the horizontal slide offset and opacity for a portfolio's title & description block so
 * it moves 1:1 with its card above (`offsetFromCenter * cardWidth * feel.spacing`).
 */
export function computeDetailsPose(
	offsetFromCenter: number,
	cardWidth: number,
	feel: StageFeel
): DetailsPose {
	const distance = Math.abs(offsetFromCenter);
	const fade = Math.max(0, 1 - distance / DETAILS_FALLOFF.fadeSpan);
	const opacity = Math.pow(fade, DETAILS_FALLOFF.fadeExponent);

	if (opacity <= DETAILS_FALLOFF.visibilityThreshold) {
		return {
			visible: false,
			translateX: offsetFromCenter * cardWidth * feel.spacing,
			opacity: 0
		};
	}

	return {
		visible: true,
		translateX: offsetFromCenter * cardWidth * feel.spacing,
		opacity
	};
}

/** Applies a computed `DetailsPose` directly to a `.switcher-details` element with dirty-checking. */
export function applyDetailsPose(
	detailsEl: HTMLElement,
	pose: DetailsPose,
	cache: DetailsStyleCache
): void {
	if (!pose.visible) {
		if (cache.visible !== false) {
			detailsEl.style.opacity = '0';
			detailsEl.style.visibility = 'hidden';
			detailsEl.style.pointerEvents = 'none';
			detailsEl.style.willChange = '';
			cache.visible = false;
		}
		return;
	}

	if (cache.visible !== true) {
		detailsEl.style.visibility = 'visible';
		detailsEl.style.pointerEvents = '';
		detailsEl.style.willChange = 'transform, opacity';
		cache.visible = true;
	}
	detailsEl.style.transform = `translate3d(${pose.translateX.toFixed(2)}px, 0px, 0px)`;
	detailsEl.style.opacity = pose.opacity.toFixed(3);
}

/** Computes static SSR/initial-paint styles for each portfolio's sliding metadata block. */
export function computeInitialDetailsStyle(index: number, initialIndex: number): InitialDetailsStyle {
	const offset = index - initialIndex;
	const isCentered = offset === 0;
	return {
		transform: isCentered
			? 'translate3d(0px, 0px, 0px)'
			: `translate3d(${offset * INITIAL_CARD_STEP_PX}px, 0px, 0px)`,
		opacity: isCentered ? 1 : 0,
		visibility: isCentered ? 'visible' : 'hidden'
	};
}
