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
}

/** Initial inline style values applied during SSR before the JS controller measures the stage. */
export interface InitialCardStyle {
	transform: string;
	opacity: number;
	filter: string | undefined;
	zIndex: number;
	focus: number;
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
	maxParallaxCards: 1.4,
	/** Slight overscale on `.card-media` so horizontal parallax never exposes frame edges. */
	mediaZoomScale: 1.1,
	/** Overscroll damping past the first or last card during drag/wheel scrubbing. */
	edgeResistanceFactor: 0.28
} as const;

/** Default initial SSR pose constants matching the resting `Switcher stage feel` values. */
const INITIAL_CARD_STEP_PX = 422;
const INITIAL_SIDE_DEPTH_PX = 150;
const INITIAL_SIDE_TILT_DEG = 9;
const INITIAL_SIDE_SCALE = 0.78;
const INITIAL_SIDE_OPACITY = 0.54;
const INITIAL_SIDE_BLUR_PX = 5.5;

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
			mediaParallaxX: 0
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
	const mediaParallaxX =
		clamp(offsetFromCenter, -CARD_FALLOFF.maxParallaxCards, CARD_FALLOFF.maxParallaxCards) *
		-feel.parallax;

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
		mediaParallaxX
	};
}

/** Applies a computed `CardPose` directly to the card element and its `.card-media` container. */
export function applyCardPose(
	cardEl: HTMLElement,
	mediaEl: HTMLElement | null,
	pose: CardPose
): void {
	if (!pose.visible) {
		cardEl.style.opacity = '0';
		cardEl.style.visibility = 'hidden';
		cardEl.style.pointerEvents = 'none';
		cardEl.style.setProperty('--card-focus', '0');
		return;
	}

	cardEl.style.visibility = 'visible';
	cardEl.style.pointerEvents = '';
	cardEl.style.transform = `translate3d(${pose.translateX.toFixed(2)}px, 0px, ${pose.translateZ.toFixed(2)}px) rotateY(${pose.rotateY.toFixed(2)}deg) scale(${pose.scale.toFixed(4)})`;
	cardEl.style.opacity = pose.opacity.toFixed(3);
	cardEl.style.filter =
		pose.blur < CARD_FALLOFF.blurClearThreshold ? '' : `blur(${pose.blur.toFixed(2)}px)`;
	cardEl.style.zIndex = String(pose.zIndex);
	cardEl.style.setProperty('--card-focus', pose.focus.toFixed(3));

	if (mediaEl) {
		mediaEl.style.transform = `translate3d(${pose.mediaParallaxX.toFixed(2)}px, 0px, 0px) scale(${CARD_FALLOFF.mediaZoomScale})`;
	}
}

/** Clears all inline desktop carousel styles so responsive vertical feed CSS takes over cleanly. */
export function clearCardPose(cardEl: HTMLElement, mediaEl: HTMLElement | null): void {
	cardEl.style.visibility = '';
	cardEl.style.pointerEvents = '';
	cardEl.style.transform = '';
	cardEl.style.opacity = '';
	cardEl.style.filter = '';
	cardEl.style.zIndex = '';
	cardEl.style.removeProperty('--card-focus');

	if (mediaEl) {
		mediaEl.style.transform = '';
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

	return {
		transform: isCentered
			? 'translate3d(0px, 0px, 0px) scale(1)'
			: `translate3d(${offset * INITIAL_CARD_STEP_PX}px, 0px, -${INITIAL_SIDE_DEPTH_PX}px) rotateY(${offset > 0 ? -INITIAL_SIDE_TILT_DEG : INITIAL_SIDE_TILT_DEG}deg) scale(${INITIAL_SIDE_SCALE})`,
		opacity: isCentered ? 1 : distance === 1 ? INITIAL_SIDE_OPACITY : 0,
		filter: isCentered ? undefined : `blur(${INITIAL_SIDE_BLUR_PX}px)`,
		zIndex: CARD_FALLOFF.baseZIndex - distance * CARD_FALLOFF.zIndexStep,
		focus: isCentered ? 1 : 0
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

/** Applies a computed `DetailsPose` directly to a `.switcher-details` element without reflow. */
export function applyDetailsPose(detailsEl: HTMLElement, pose: DetailsPose): void {
	if (!pose.visible) {
		detailsEl.style.opacity = '0';
		detailsEl.style.visibility = 'hidden';
		detailsEl.style.pointerEvents = 'none';
		return;
	}

	detailsEl.style.visibility = 'visible';
	detailsEl.style.pointerEvents = '';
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
