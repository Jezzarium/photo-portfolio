import { waapi, type Spring, type WAAPIAnimation } from 'animejs';
import {
	findThumbnailElement,
	type OpenedPhotoHandoff
} from '#lib/features/gallery/handoff.svelte.ts';
import {
	computeTransformOntoBox,
	IDENTITY_TRANSFORM,
	readCurrentTransform,
	toTransformCss,
	type ElementTransform
} from '#lib/motion/dom-geometry.ts';
import { clamp, type Point } from '#lib/motion/math.ts';
import {
	createSpringEase,
	findSpringLandingMs,
	prefersReducedMotion,
	springs
} from '#lib/motion/physics.ts';
import { clampTransformToBounds, readZoomGeometry, ZOOM_ACTIVE_EPSILON } from './zoom.ts';

/** Downward release speed (px/s) that immediately dismisses the viewer on pull-down. */
export const DISMISS_FLICK_VELOCITY_PX_PER_SEC = 500;
/** Fraction of stage height dragged downward required to dismiss without a fast flick. */
export const DISMISS_DRAG_RATIO = 0.15;
/** Upward velocity threshold (px/s) beyond which a pull-to-dismiss is considered cancelled. */
export const DISMISS_CANCEL_UPWARD_VELOCITY = -100;

/** Clamp bounds for normalized initial spring velocity (fraction of flight distance per second). */
const FLIGHT_VELOCITY_MIN_NORMALIZED = -2;
const FLIGHT_VELOCITY_MAX_NORMALIZED = 6;
/** Below 1px² displacement, skip velocity projection to avoid dividing by near-zero distance. */
const FLIGHT_MIN_SQUARED_DISTANCE_PX = 1;

/** Visual response curves while pulling the photo away to dismiss. */
const PULL_MAX_SHRINK_FRACTION = 0.3;
const PULL_BACKDROP_FADE_RATIO = 0.6;
const PULL_CAPTION_FADE_RATIO = 0.25;

/** Fade-out timings (ms) for viewer chrome while the photo flies back to its grid thumbnail. */
const BACKDROP_CLOSE_FADE_MS = 250;
const CAPTION_CLOSE_FADE_MS = 120;

export interface PullToDismissState {
	photoElement?: HTMLElement;
	stageHeightPx: number;
	initialTransform: ElementTransform;
}

/**
 * Projects a release velocity (px/s) onto the straight flight path from `from` to `to`, expressed
 * as a normalized fraction of total flight distance per second for Anime.js spring eases.
 */
export function projectVelocityAlongFlight(
	from: ElementTransform,
	to: ElementTransform,
	velocityPxPerSec: Point
): number {
	const deltaX = to.x - from.x;
	const deltaY = to.y - from.y;
	const squaredDistance = deltaX * deltaX + deltaY * deltaY;
	if (squaredDistance <= FLIGHT_MIN_SQUARED_DISTANCE_PX) return 0;

	const dotProduct = velocityPxPerSec.x * deltaX + velocityPxPerSec.y * deltaY;
	return clamp(
		dotProduct / squaredDistance,
		FLIGHT_VELOCITY_MIN_NORMALIZED,
		FLIGHT_VELOCITY_MAX_NORMALIZED
	);
}

/** Builds a hero spring ease launched with `velocityPxPerSec` projected along `from → to`. */
function createDirectedHeroSpring(
	from: ElementTransform,
	to: ElementTransform,
	velocityPxPerSec: Point
): Spring {
	return createSpringEase('hero', projectVelocityAlongFlight(from, to, velocityPxPerSec));
}

/**
 * Computes the pre-scale `border-radius` CSS value on the viewer photo so that when scaled by
 * `transform` onto `thumbnailElement`, its screen-space corner radius matches the thumbnail.
 */
function computeScaledBorderRadiusCss(
	thumbnailElement: HTMLElement,
	transform: ElementTransform
): string {
	const thumbRadius = parseFloat(getComputedStyle(thumbnailElement).borderRadius) || 0;
	if (thumbRadius <= 0) return '0px';
	const startScale = Math.max(0.01, Math.min(transform.scaleX, transform.scaleY));
	return `${(thumbRadius / startScale).toFixed(2)}px`;
}

/** Instantly scrolls the window to `targetScrollY`, temporarily lifting locked root overflow if needed. */
function scrollWindowInstant(targetScrollY: number): void {
	window.scrollTo({ top: targetScrollY, behavior: 'instant' });
	if (Math.abs(window.scrollY - targetScrollY) > 2) {
		// Some WebKit / iOS Safari states ignore programmatic `window.scrollTo` while `overflow: hidden`
		// is active on the root. Temporarily lift overflow (with `scrollbar-gutter: stable` keeping
		// layout width fixed), flush layout, scroll, and restore it in the same turn.
		const rootElement = document.documentElement;
		const previousRootOverflow = rootElement.style.overflow;
		const previousBodyOverflow = document.body.style.overflow;
		rootElement.style.overflow = 'visible';
		document.body.style.overflow = 'visible';
		void rootElement.offsetHeight;
		window.scrollTo({ top: targetScrollY, behavior: 'instant' });
		rootElement.style.overflow = previousRootOverflow;
		document.body.style.overflow = previousBodyOverflow;
	}
}

/**
 * Scrolls the underlying gallery page so `photoId`'s thumbnail sits centered vertically in the
 * viewport (clamped to the document's natural height), ready for the closing flight to land on it.
 * Calls `onAfterScroll` to re-pin the absolutely positioned viewer so nothing on screen shifts.
 */
export function revealThumbnailInGrid(photoId: string, onAfterScroll?: () => void): void {
	const thumbnailElement = findThumbnailElement(photoId);
	if (!thumbnailElement) return;

	const thumbnailBox = thumbnailElement.getBoundingClientRect();
	const viewportHeight = window.innerHeight;
	const maxScrollY = Math.max(0, document.body.offsetHeight - viewportHeight);
	const desiredScrollY = Math.round(
		clamp(
			window.scrollY + thumbnailBox.top + thumbnailBox.height / 2 - viewportHeight / 2,
			0,
			maxScrollY
		)
	);
	if (desiredScrollY === Math.round(window.scrollY)) return;

	scrollWindowInstant(desiredScrollY);
	onAfterScroll?.();
}

/** Decides whether releasing a downward pull gesture should dismiss the viewer or spring back. */
export function shouldDismissPull(
	dragDistancePx: number,
	stageHeightPx: number,
	velocityYPxPerSec: number
): boolean {
	if (velocityYPxPerSec > DISMISS_FLICK_VELOCITY_PX_PER_SEC) return true;
	return (
		dragDistancePx > stageHeightPx * DISMISS_DRAG_RATIO &&
		velocityYPxPerSec > DISMISS_CANCEL_UPWARD_VELOCITY
	);
}

export interface HeroFlightControllerOptions {
	getStageElement: () => HTMLElement | undefined;
	getTrackElement: () => HTMLElement | undefined;
	getBackdropElement: () => HTMLElement | undefined;
	getAsideElement: () => HTMLElement | undefined;
	getCurrentPhotoId: () => string;
	setHiddenThumbId: (photoId: string | undefined) => void;
	setZoomedPhotoId: (photoId: string | undefined) => void;
	pinViewerToScroll: () => void;
	onDismissNavigate: () => void;
}

export interface HeroFlightController {
	readonly isLeavingOrClosing: boolean;
	getCurrentPhotoElement(): HTMLElement | undefined;
	clipStageIfOpening(): void;
	holdActiveAnimation(photoElement: HTMLElement): ElementTransform;
	runOpeningFlight(openedHandoff: OpenedPhotoHandoff | undefined, currentPhotoId: string): void;
	flyBackToThumbnail(): Promise<void> | undefined;
	startPullToDismiss(): PullToDismissState;
	updatePullToDismiss(
		pullState: PullToDismissState,
		deltaX: number,
		deltaY: number,
		distanceAwayPx: number
	): void;
	commitDismiss(releaseVelocity: Point): void;
	cancelPullToDismiss(photoElement?: HTMLElement): void;
	guardClosingScroll(): boolean;
	settlePhotoTransform(
		photoElement: HTMLElement,
		targetTransform: ElementTransform,
		releaseVelocity?: Point
	): void;
	unzoomPhoto(): void;
	reclampZoom(): void;
	destroy(): void;
}

/**
 * Coordinates all compositor-driven WAAPI photo animations in the viewer:
 * - Opening flight from the clicked grid thumbnail into the stage
 * - Closing flight from wherever the photo currently sits back onto its thumbnail
 * - Interactive pull-down-to-dismiss drag feedback and spring-back cancellation
 * - Zoom settling and unzooming transitions
 */
export function createHeroFlightController(
	options: HeroFlightControllerOptions
): HeroFlightController {
	/** Incremented on every flight so a superseded animation never cleans up a newer one. */
	let flightGeneration = 0;
	let openingFlight: { animation: WAAPIAnimation; generation: number } | undefined;
	let settlingAnimation: WAAPIAnimation | undefined;
	let dismissVelocity: Point = { x: 0, y: 0 };
	let isLeaving = false;
	let lockedClosingScrollY: number | undefined;
	let closingPromise: Promise<void> | undefined;
	let closingTimer: ReturnType<typeof setTimeout> | undefined;
	let closingAnims: WAAPIAnimation[] = [];
	let unclipTimer: ReturnType<typeof setTimeout> | undefined;
	let pullSnapbackEls:
		| { photo?: HTMLElement; backdrop?: HTMLElement; aside?: HTMLElement }
		| undefined;

	function getCurrentPhotoElement(): HTMLElement | undefined {
		return (
			options.getTrackElement()?.querySelector<HTMLElement>('[data-current] .shot') ?? undefined
		);
	}

	function clearPullSnapbackStyles(): void {
		clearTimeout(unclipTimer);
		unclipTimer = undefined;
		const els = pullSnapbackEls;
		pullSnapbackEls = undefined;
		if (!els) return;
		if (els.photo) els.photo.style.willChange = '';
		if (els.backdrop) els.backdrop.style.opacity = '';
		if (els.aside) els.aside.style.opacity = '';
		for (const element of [els.photo, els.backdrop, els.aside]) {
			if (element) element.style.transition = '';
		}
	}

	function finishPullSnapbackImmediately(): void {
		if (!pullSnapbackEls && unclipTimer === undefined) return;
		clearPullSnapbackStyles();
		endFlight();
	}

	/** Lets the photo leave the stage bounds and hides its underlying grid thumbnail. */
	function beginFlight(photoId: string): number {
		clearPullSnapbackStyles();
		options.setHiddenThumbId(photoId);
		options.getStageElement()?.classList.add('flying');
		return ++flightGeneration;
	}

	function endFlight(): void {
		options.setHiddenThumbId(undefined);
		options.getStageElement()?.classList.remove('flying');
	}

	/** Stops any in-flight opening, snapback, or zoom-settling animation on `photoElement` at its current pose. */
	function holdActiveAnimation(photoElement: HTMLElement): ElementTransform {
		const currentTransform = readCurrentTransform(photoElement);
		if (pullSnapbackEls) {
			const wasSnappingPhoto = pullSnapbackEls.photo === photoElement;
			finishPullSnapbackImmediately();
			if (wasSnappingPhoto) {
				photoElement.style.transform = toTransformCss(currentTransform);
			}
		}
		if (settlingAnimation?.targets[0] === photoElement) {
			settlingAnimation.cancel();
			settlingAnimation = undefined;
			photoElement.style.willChange = '';
		}
		if (openingFlight?.animation.targets[0] === photoElement) {
			openingFlight.animation.cancel();
			openingFlight = undefined;
			photoElement.style.willChange = '';
			photoElement.style.removeProperty('border-radius');
			endFlight();
		}
		return currentTransform;
	}

	function settlePhotoTransform(
		photoElement: HTMLElement,
		targetTransform: ElementTransform,
		releaseVelocity: Point = { x: 0, y: 0 }
	): void {
		const currentTransform = readCurrentTransform(photoElement);
		if (settlingAnimation?.targets[0] === photoElement) {
			settlingAnimation.cancel();
			settlingAnimation = undefined;
		}
		options.setZoomedPhotoId(
			targetTransform.scaleX > 1 ? options.getCurrentPhotoId() : undefined
		);

		photoElement.style.willChange = 'transform';
		const animation = waapi.animate(photoElement, {
			transform: [toTransformCss(currentTransform), toTransformCss(targetTransform)],
			ease: createDirectedHeroSpring(currentTransform, targetTransform, releaseVelocity)
		});
		settlingAnimation = animation;

		animation.then(() => {
			if (settlingAnimation !== animation) return;
			settlingAnimation = undefined;
			photoElement.style.willChange = '';
			// Back at resting pose: hand the transform property cleanly back to CSS.
			if (targetTransform === IDENTITY_TRANSFORM) {
				photoElement.style.removeProperty('transform');
			}
		});
	}

	return {
		get isLeavingOrClosing() {
			return isLeaving || Boolean(closingPromise);
		},

		getCurrentPhotoElement,

		clipStageIfOpening() {
			if (pullSnapbackEls) {
				finishPullSnapbackImmediately();
			}
			if (openingFlight?.generation === flightGeneration) {
				options.getStageElement()?.classList.remove('flying');
			}
		},

		holdActiveAnimation,

		runOpeningFlight(openedHandoff, currentPhotoId) {
			// Landed directly on a photo URL: align the grid beneath the backdrop for later closing.
			if (!openedHandoff) {
				revealThumbnailInGrid(currentPhotoId, options.pinViewerToScroll);
			}
			const thumbnailElement =
				openedHandoff && !prefersReducedMotion()
					? findThumbnailElement(openedHandoff.id)
					: undefined;
			const thumbnailBox = thumbnailElement?.getBoundingClientRect();
			const photoElement = getCurrentPhotoElement();
			if (!thumbnailElement || !thumbnailBox || !photoElement) return;

			const generation = beginFlight(currentPhotoId);
			const startTransform = computeTransformOntoBox(photoElement, thumbnailBox);
			const scaledRadiusCss = computeScaledBorderRadiusCss(thumbnailElement, startTransform);
			photoElement.style.willChange = 'transform';
			const animation = waapi.animate(photoElement, {
				transform: [toTransformCss(startTransform), 'none'],
				borderRadius: [scaledRadiusCss, '0px'],
				ease: createSpringEase('hero')
			});
			openingFlight = { animation, generation };

			animation.then(() => {
				if (openingFlight?.animation !== animation) return;
				animation.revert();
				photoElement.style.willChange = '';
				photoElement.style.removeProperty('border-radius');
				openingFlight = undefined;
				if (generation === flightGeneration) endFlight();
			});
		},

		flyBackToThumbnail() {
			if (closingPromise) return closingPromise;

			// If `history.back()` triggered native browser scroll restoration back to an older
			// grid offset, restore the aligned closing scroll position before measuring geometry.
			if (
				lockedClosingScrollY !== undefined &&
				Math.abs(window.scrollY - lockedClosingScrollY) > 1
			) {
				scrollWindowInstant(lockedClosingScrollY);
				options.pinViewerToScroll();
			}

			const photoId = options.getCurrentPhotoId();
			const photoElement = getCurrentPhotoElement();
			const thumbnailElement = findThumbnailElement(photoId);
			const backdropElement = options.getBackdropElement();
			const asideElement = options.getAsideElement();
			if (!photoElement || !thumbnailElement || !backdropElement || !asideElement) return;

			// Only scroll when the thumbnail is offscreen: scrolling beneath an active drag makes
			// iOS Safari's absolutely positioned viewer jump.
			let thumbnailBox = thumbnailElement.getBoundingClientRect();
			if (thumbnailBox.bottom < 0 || thumbnailBox.top > window.innerHeight) {
				revealThumbnailInGrid(photoId, options.pinViewerToScroll);
				thumbnailBox = thumbnailElement.getBoundingClientRect();
			} else {
				options.pinViewerToScroll();
			}
			lockedClosingScrollY = window.scrollY;

			// Capture live opacity before `holdActiveAnimation` clears any mid-snapback transitions.
			const backdropOpacityStr = getComputedStyle(backdropElement).opacity;
			const asideOpacityStr = getComputedStyle(asideElement).opacity;
			const backdropOpacity = Number.parseFloat(backdropOpacityStr) || 0;

			const startTransform = holdActiveAnimation(photoElement);
			const endTransform = computeTransformOntoBox(photoElement, thumbnailBox);
			const flightEase = createDirectedHeroSpring(startTransform, endTransform, dismissVelocity);
			const scaledRadiusCss = computeScaledBorderRadiusCss(thumbnailElement, endTransform);

			beginFlight(photoId);
			const rootElement = document.documentElement;
			rootElement.style.transition = '';
			rootElement.style.setProperty('--veil', '0');

			closingAnims = [
				waapi.animate(photoElement, {
					transform: [toTransformCss(startTransform), toTransformCss(endTransform)],
					borderRadius: ['0px', scaledRadiusCss],
					ease: flightEase
				}),
				waapi.animate(backdropElement, {
					opacity: [backdropOpacityStr, 0],
					duration: BACKDROP_CLOSE_FADE_MS,
					ease: 'out(2)'
				}),
				waapi.animate(asideElement, {
					opacity: [asideOpacityStr, 0],
					duration: CAPTION_CLOSE_FADE_MS,
					ease: 'out(2)'
				})
			];

			const springLandingMs = findSpringLandingMs(
				flightEase,
				photoElement,
				startTransform,
				endTransform
			);
			const closingDurationMs =
				backdropOpacity > 0.05
					? Math.max(springLandingMs, BACKDROP_CLOSE_FADE_MS)
					: springLandingMs;

			closingPromise = new Promise<void>((resolve) => {
				closingTimer = setTimeout(() => {
					closingTimer = undefined;
					options.setHiddenThumbId(undefined);
					resolve();
				}, closingDurationMs);
			});
			return closingPromise;
		},

		startPullToDismiss() {
			const photoElement = getCurrentPhotoElement();
			const initialTransform = photoElement
				? holdActiveAnimation(photoElement)
				: IDENTITY_TRANSFORM;
			beginFlight(options.getCurrentPhotoId());

			const elementsToDisableTransition = [
				photoElement,
				options.getBackdropElement(),
				options.getAsideElement()
			];
			for (const element of elementsToDisableTransition) {
				if (element) element.style.transition = 'none';
			}
			if (photoElement) photoElement.style.willChange = 'transform';

			return {
				photoElement,
				stageHeightPx: options.getStageElement()?.clientHeight ?? window.innerHeight,
				initialTransform
			};
		},

		updatePullToDismiss(pullState, deltaX, deltaY, distanceAwayPx) {
			const { photoElement, stageHeightPx, initialTransform } = pullState;
			const scaleFactor = 1 - Math.min(distanceAwayPx / stageHeightPx, 1) * PULL_MAX_SHRINK_FRACTION;

			if (photoElement) {
				photoElement.style.transform = toTransformCss({
					x: initialTransform.x + deltaX,
					y: initialTransform.y + deltaY,
					scaleX: initialTransform.scaleX * scaleFactor,
					scaleY: initialTransform.scaleY * scaleFactor
				});
			}

			// Fade the backdrop and root veil together to reveal the gallery grid underneath.
			const backdropOpacity = `${1 - Math.min(distanceAwayPx / (stageHeightPx * PULL_BACKDROP_FADE_RATIO), 1)}`;
			const backdropElement = options.getBackdropElement();
			if (backdropElement) backdropElement.style.opacity = backdropOpacity;
			document.documentElement.style.setProperty('--veil', backdropOpacity);

			const asideElement = options.getAsideElement();
			if (asideElement) {
				asideElement.style.opacity = `${1 - Math.min(distanceAwayPx / (stageHeightPx * PULL_CAPTION_FADE_RATIO), 1)}`;
			}
		},

		commitDismiss(releaseVelocity) {
			dismissVelocity = releaseVelocity;
			isLeaving = true;
			lockedClosingScrollY = window.scrollY;
			options.onDismissNavigate();
		},

		guardClosingScroll() {
			if (lockedClosingScrollY === undefined) return false;
			if (Math.abs(window.scrollY - lockedClosingScrollY) <= 1) return false;
			scrollWindowInstant(lockedClosingScrollY);
			options.pinViewerToScroll();
			return true;
		},

		cancelPullToDismiss(photoElement) {
			const backdropElement = options.getBackdropElement();
			const asideElement = options.getAsideElement();
			const rootElement = document.documentElement;
			const heroSpringCss = 'var(--spring-hero-duration) var(--spring-hero)';

			if (photoElement) photoElement.style.transition = `transform ${heroSpringCss}`;
			if (backdropElement) backdropElement.style.transition = `opacity ${heroSpringCss}`;
			if (asideElement) asideElement.style.transition = `opacity ${heroSpringCss}`;
			rootElement.style.removeProperty('--veil');

			for (const element of [photoElement, asideElement, backdropElement]) {
				if (element) {
					element.style.transform = '';
					element.style.opacity = '';
				}
			}

			clearTimeout(unclipTimer);
			pullSnapbackEls = { photo: photoElement, backdrop: backdropElement, aside: asideElement };
			unclipTimer = setTimeout(() => {
				finishPullSnapbackImmediately();
			}, springs.hero.duration);
		},

		settlePhotoTransform,

		unzoomPhoto() {
			const photoElement = getCurrentPhotoElement();
			if (!photoElement) return;
			holdActiveAnimation(photoElement);
			settlePhotoTransform(photoElement, IDENTITY_TRANSFORM);
		},

		reclampZoom() {
			if (isLeaving || Boolean(closingPromise)) return;
			const photoElement = getCurrentPhotoElement();
			if (!photoElement || !photoElement.offsetParent) return;
			const current = readCurrentTransform(photoElement);
			if (current.scaleX <= ZOOM_ACTIVE_EPSILON) return;
			if (settlingAnimation) {
				settlingAnimation.cancel();
				settlingAnimation = undefined;
				photoElement.style.willChange = '';
			}
			const geometry = readZoomGeometry(photoElement);
			const clamped = clampTransformToBounds(photoElement, current, 0, geometry);
			photoElement.style.transform = toTransformCss(clamped);
		},

		destroy() {
			clearPullSnapbackStyles();
			clearTimeout(closingTimer);
			closingTimer = undefined;
			openingFlight?.animation.cancel();
			openingFlight = undefined;
			settlingAnimation?.cancel();
			settlingAnimation = undefined;
			for (const animation of closingAnims) {
				animation.cancel();
			}
			closingAnims = [];
		}
	};
}
