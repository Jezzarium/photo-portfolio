import { clamp, rubberBand } from '#lib/motion/math.ts';
import { prefersReducedMotion, SpringValue } from '#lib/motion/physics.ts';

/** Horizontal gap (px) between adjacent slides on the pager track, beyond each slide's padding. */
export const SLIDE_GAP_PX = 24;
/** Horizontal release speed (px/s) above which a swipe counts as an intentional page flick. */
export const FLICK_VELOCITY_PX_PER_SEC = 400;
/** Upper speed limit (pages/s) when transferring a flick's velocity into the pager spring. */
export const MAX_PAGER_VELOCITY_PAGES_PER_SEC = 8;
/** Short momentum projection window (seconds) when releasing a filmstrip scrubber drag. */
const SCRUB_MOMENTUM_SECONDS = 0.16;
/** Overscroll resistance factor when scrubbing past the first or last photo in the filmstrip. */
const SCRUB_EDGE_RESISTANCE = 0.28;

/** Nearly critically damped spring: crisp settle with subtle give on hard flicks. */
const PAGER_SPRING_RESPONSE_SECONDS = 0.38;
const PAGER_SPRING_DAMPING_FRACTION = 0.88;

/** CSS `transform` placing the pager track at fractional `pagePosition`. */
export function trackTransformCss(pagePosition: number): string {
	return `translateX(calc(${-pagePosition} * (100% + ${SLIDE_GAP_PX}px)))`;
}

/** CSS `transform` placing slide `slideIndex` at its slot along the pager track. */
export function slideTransformCss(slideIndex: number): string {
	return `translateX(calc(${slideIndex} * (100% + ${SLIDE_GAP_PX}px)))`;
}

/**
 * Maps a raw dragged page position to a bounded track position: never more than one page away
 * from `dragStartPage`, and rubber-banding past the first (`0`) or last (`lastPageIndex`) photo.
 */
export function rubberBandPagePosition(
	rawPagePosition: number,
	dragStartPage: number,
	lastPageIndex: number
): number {
	const constrained = clamp(
		rawPagePosition,
		Math.floor(dragStartPage) - 1,
		Math.ceil(dragStartPage) + 1
	);
	if (constrained < 0) return -rubberBand(-constrained, 1);
	if (constrained > lastPageIndex) return lastPageIndex + rubberBand(constrained - lastPageIndex, 1);
	return constrained;
}

/**
 * Applies soft edge resistance when scrubbing across the full trip filmstrip past the first (`0`)
 * or last (`lastPageIndex`) photo.
 */
export function rubberBandScrubPosition(rawPagePosition: number, lastPageIndex: number): number {
	if (lastPageIndex <= 0) return 0;
	if (rawPagePosition < 0) return rawPagePosition * SCRUB_EDGE_RESISTANCE;
	if (rawPagePosition > lastPageIndex) {
		return lastPageIndex + (rawPagePosition - lastPageIndex) * SCRUB_EDGE_RESISTANCE;
	}
	return rawPagePosition;
}

/**
 * Resolves which page index to settle onto after releasing a horizontal drag or trackpad swipe.
 *
 * If the release speed exceeds `FLICK_VELOCITY_PX_PER_SEC`, advances in the flick direction.
 * When `grabHeading` matches the flick direction (i.e., the user caught a mid-flight settle and
 * flicked the same way again), advances one page past `targetPage` so rapid flicks chain cleanly.
 */
export function resolveFlickTargetPage(options: {
	currentPage: number;
	velocityXPxPerSec: number;
	targetPage: number;
	grabHeading: number;
	lastPageIndex: number;
}): number {
	const { currentPage, velocityXPxPerSec, targetPage, grabHeading, lastPageIndex } = options;
	let nextPage = Math.round(currentPage);

	if (Math.abs(velocityXPxPerSec) > FLICK_VELOCITY_PX_PER_SEC) {
		const flickDirection = velocityXPxPerSec < 0 ? 1 : -1;
		nextPage = flickDirection > 0 ? Math.floor(currentPage) + 1 : Math.ceil(currentPage) - 1;
		if (flickDirection === grabHeading) {
			nextPage =
				flickDirection > 0 ? Math.max(nextPage, targetPage + 1) : Math.min(nextPage, targetPage - 1);
		}
	}

	return clamp(nextPage, 0, lastPageIndex);
}

export interface ViewerPagerOptions {
	initialPage: number;
	getLastPageIndex: () => number;
	getStageElement: () => HTMLElement | undefined;
	getTrackElement: () => HTMLElement | undefined;
	onVisibleWindowChange: (startIndex: number, endIndex: number) => void;
	onTargetPageChange: (pageIndex: number) => void;
	onBeforePageChange: (pageIndex: number) => void;
	onSyncUrlToPage: (pageIndex: number) => void;
}

export interface ViewerPager {
	readonly position: number;
	readonly targetPage: number;
	getSlidePitchPx(): number;
	getVisibleSlideWindow(
		visibleStart: number,
		visibleEnd: number,
		targetPage: number
	): { startIndex: number; endIndex: number };
	setPosition(pagePosition: number): void;
	scrubTo(pagePosition: number): void;
	releaseScrub(velocityPagesPerSec: number): void;
	goToPage(pageIndex: number, launchVelocityPagesPerSec?: number): void;
	releaseDrag(velocityXPxPerSec: number, slidePitchPx: number, grabHeading: number): void;
	grab(): number;
	subscribe(listener: () => void): () => void;
	syncFromRoute(routePageIndex: number, isUserDraggingOrSwiping: boolean): void;
	stop(): void;
}

/**
 * Manages the horizontal spring-driven slide track, visible slide window, and URL synchronization
 * for the photo viewer. Writes `track.style.transform` directly per frame for zero-overhead motion.
 */
export function createViewerPager(options: ViewerPagerOptions): ViewerPager {
	let currentTargetPage = options.initialPage;
	let lastRequestedRoutePage = options.initialPage;
	const listeners = new Set<() => void>();

	function notifyListeners(): void {
		for (const listener of listeners) {
			listener();
		}
	}

	const spring = new SpringValue(
		options.initialPage,
		PAGER_SPRING_RESPONSE_SECONDS,
		PAGER_SPRING_DAMPING_FRACTION,
		(pagePosition) => {
			const trackElement = options.getTrackElement();
			if (trackElement) trackElement.style.transform = trackTransformCss(pagePosition);
			options.onVisibleWindowChange(Math.floor(pagePosition), Math.ceil(pagePosition));
			notifyListeners();
		}
	);

	function goToPage(pageIndex: number, launchVelocityPagesPerSec?: number): void {
		const clampedPage = clamp(pageIndex, 0, options.getLastPageIndex());
		options.onBeforePageChange(clampedPage);
		currentTargetPage = clampedPage;
		options.onTargetPageChange(clampedPage);

		if (prefersReducedMotion()) {
			spring.set(clampedPage);
		} else {
			if (launchVelocityPagesPerSec !== undefined) {
				spring.velocity = launchVelocityPagesPerSec;
			}
			spring.to(clampedPage);
		}

		if (clampedPage !== lastRequestedRoutePage) {
			lastRequestedRoutePage = clampedPage;
			options.onSyncUrlToPage(clampedPage);
		}
	}

	return {
		get position() {
			return spring.value;
		},

		get targetPage() {
			return currentTargetPage;
		},

		getSlidePitchPx() {
			return (options.getStageElement()?.clientWidth ?? 0) + SLIDE_GAP_PX;
		},

		getVisibleSlideWindow(visibleStart, visibleEnd, targetPage) {
			const lastPageIndex = options.getLastPageIndex();
			return {
				startIndex: Math.max(0, Math.min(visibleStart, targetPage) - 1),
				endIndex: Math.min(lastPageIndex, Math.max(visibleEnd, targetPage) + 1)
			};
		},

		setPosition(pagePosition) {
			spring.set(pagePosition);
		},

		scrubTo(rawPagePosition) {
			const lastPageIndex = options.getLastPageIndex();
			const boundedPosition = rubberBandScrubPosition(rawPagePosition, lastPageIndex);
			spring.set(boundedPosition);

			const nearestPage = clamp(Math.round(boundedPosition), 0, lastPageIndex);
			if (nearestPage !== currentTargetPage) {
				currentTargetPage = nearestPage;
				options.onTargetPageChange(nearestPage);
			}
		},

		releaseScrub(velocityPagesPerSec) {
			const lastPageIndex = options.getLastPageIndex();
			const maxThrow = Math.max(1, lastPageIndex);
			const momentumOffset = clamp(
				velocityPagesPerSec * SCRUB_MOMENTUM_SECONDS,
				-maxThrow,
				maxThrow
			);
			const nextPage = clamp(Math.round(spring.value + momentumOffset), 0, lastPageIndex);
			const launchVelocity = clamp(
				velocityPagesPerSec,
				-MAX_PAGER_VELOCITY_PAGES_PER_SEC,
				MAX_PAGER_VELOCITY_PAGES_PER_SEC
			);
			goToPage(nextPage, launchVelocity);
		},

		goToPage,

		releaseDrag(velocityXPxPerSec, slidePitchPx, grabHeading) {
			const nextPage = resolveFlickTargetPage({
				currentPage: spring.value,
				velocityXPxPerSec,
				targetPage: currentTargetPage,
				grabHeading,
				lastPageIndex: options.getLastPageIndex()
			});
			const launchVelocity = clamp(
				-velocityXPxPerSec / slidePitchPx,
				-MAX_PAGER_VELOCITY_PAGES_PER_SEC,
				MAX_PAGER_VELOCITY_PAGES_PER_SEC
			);
			goToPage(nextPage, launchVelocity);
		},

		grab() {
			const heading = spring.moving ? Math.sign(spring.target - spring.value) : 0;
			spring.stop();
			return heading;
		},

		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		syncFromRoute(routePageIndex, isUserDraggingOrSwiping) {
			// Ignore route updates triggered by our own swipes/key presses (including stale ones).
			if (routePageIndex === lastRequestedRoutePage) return;
			lastRequestedRoutePage = routePageIndex;
			if (!isUserDraggingOrSwiping) goToPage(routePageIndex);
		},

		stop() {
			spring.stop();
		}
	};
}
