import { toTransformCss, type ElementTransform } from '#lib/motion/dom-geometry.ts';
import { clamp, type Point } from '#lib/motion/math.ts';
import { VelocityTracker } from '#lib/motion/physics.ts';
import {
	DISMISS_CANCEL_UPWARD_VELOCITY,
	type HeroFlightController,
	type PullToDismissState
} from './hero-flight.ts';
import {
	FLICK_VELOCITY_PX_PER_SEC,
	rubberBandPagePosition,
	type ViewerPager
} from './pager.ts';
import {
	clampTransformToBounds,
	MAX_ZOOM_SCALE,
	readZoomGeometry,
	zoomAroundAnchor,
	type ZoomGeometry
} from './zoom.ts';

/** Pixel conversion factor for `WheelEvent.deltaMode === DOM_DELTA_LINE` (1). */
const WHEEL_LINE_HEIGHT_PX = 16;
/** Duration (ms) after the last wheel tick during which trailing trackpad inertia is suppressed. */
const TRACKPAD_MOMENTUM_WINDOW_MS = 200;
/** Multiplier + offset (px) above the decayed trough required to recognize a fresh swipe. */
const TRACKPAD_REBOUND_MULTIPLIER = 2;
const TRACKPAD_REBOUND_OFFSET_PX = 8;
/** Fraction of slide pitch scrolled horizontally that immediately commits a page turn. */
const TRACKPAD_SWIPE_COMMIT_RATIO = 0.25;
/** Idle timeout (ms) after which an incomplete horizontal swipe or vertical toss settles. */
const TRACKPAD_GESTURE_IDLE_MS = 120;
/** Exponential sensitivity divisor for `ctrl + wheel` trackpad pinch zoom. */
const CTRL_WHEEL_ZOOM_SENSITIVITY_DIVISOR = 100;
/** Fraction of stage height tossed vertically that immediately dismisses without waiting for idle. */
const TOSS_IMMEDIATE_DISMISS_RATIO = 0.4;
/** Fraction of stage height tossed vertically required to dismiss once the gesture goes idle. */
const TOSS_IDLE_DISMISS_RATIO = 0.15;

/**
 * Separates trailing macOS trackpad inertia from deliberate repeated swipes.
 *
 * After a horizontal trackpad swipe commits a page turn, macOS keeps emitting inertial wheel
 * events whose magnitudes peak and then decay monotonically toward zero. Suppressing events for
 * a sliding window prevents one flick from skipping multiple pages.
 *
 * However, if the user starts a second intentional swipe while inertia is still fading, the wheel
 * delta rebounds sharply above the lowest decayed magnitude (`lowestAfterPeak`). Detecting that
 * rebound clears suppression immediately so rapid back-to-back swipes stay responsive.
 */
export class TrackpadMomentumFilter {
	#ignoreUntilMs = 0;
	#peakDeltaAbs = 0;
	#lowestAfterPeak = Infinity;

	/** Whether we are currently inside an active momentum suppression window. */
	isSuppressing(timestampMs: number): boolean {
		return timestampMs < this.#ignoreUntilMs;
	}

	/** Starts suppressing trailing momentum events after a swipe commits a page turn. */
	suppress(timestampMs: number, currentDeltaAbs: number): void {
		this.#ignoreUntilMs = timestampMs + TRACKPAD_MOMENTUM_WINDOW_MS;
		this.#peakDeltaAbs = currentDeltaAbs;
		this.#lowestAfterPeak = Infinity;
	}

	/**
	 * Evaluates an incoming horizontal wheel event during suppression.
	 * Returns `true` if the event is still decaying inertia and should be ignored; returns `false`
	 * (and ends suppression) if the delta rebounded strongly enough to indicate a fresh swipe.
	 */
	shouldIgnoreEvent(timestampMs: number, deltaAbs: number): boolean {
		if (timestampMs >= this.#ignoreUntilMs) return false;

		if (deltaAbs < this.#peakDeltaAbs / 2) {
			this.#lowestAfterPeak = Math.min(this.#lowestAfterPeak, deltaAbs);
		}
		this.#peakDeltaAbs = Math.max(this.#peakDeltaAbs, deltaAbs);

		const isFreshSwipeRebound =
			deltaAbs > this.#lowestAfterPeak * TRACKPAD_REBOUND_MULTIPLIER + TRACKPAD_REBOUND_OFFSET_PX;
		if (isFreshSwipeRebound) {
			this.#ignoreUntilMs = 0;
			return false;
		}

		this.#ignoreUntilMs = timestampMs + TRACKPAD_MOMENTUM_WINDOW_MS;
		return true;
	}
}

interface ActiveHorizontalSwipe {
	startPage: number;
	grabHeading: number;
	accumulatedDeltaX: number;
	slidePitchPx: number;
	idleTimer?: ReturnType<typeof setTimeout>;
	velocityTracker: VelocityTracker;
}

interface ActiveVerticalToss {
	pullState: PullToDismissState;
	offsetX: number;
	offsetY: number;
	lastVelocity: Point;
	idleTimer?: ReturnType<typeof setTimeout>;
	velocityTracker: VelocityTracker;
}

export interface WheelGestureHandlerOptions {
	getLastPageIndex: () => number;
	getCurrentPhotoId: () => string;
	isZoomed: () => boolean;
	setZoomedPhotoId: (photoId: string | undefined) => void;
	isPointerGestureActive: () => boolean;
	isScrubbing?: () => boolean;
	pager: ViewerPager;
	heroFlight: HeroFlightController;
}

export interface WheelGestureHandler {
	handleWheel(event: WheelEvent): void;
	isAnyGestureActive(): boolean;
	isHorizontalSwipeActive(): boolean;
	isVerticalTossActive(): boolean;
	destroy(): void;
}

/**
 * Handles trackpad and mouse wheel gestures in the photo viewer:
 * - Horizontal two-finger swipe to page between photos (with momentum filtering)
 * - `ctrl + wheel` (trackpad pinch) to zoom smoothly around the cursor
 * - Two-finger pan while zoomed in
 * - Vertical two-finger toss up or down to pull the photo away and dismiss
 */
export function createWheelGestureHandler(
	options: WheelGestureHandlerOptions
): WheelGestureHandler {
	const { pager, heroFlight } = options;
	const momentumFilter = new TrackpadMomentumFilter();

	let activeHorizontalSwipe: ActiveHorizontalSwipe | null = null;
	let activeVerticalToss: ActiveVerticalToss | null = null;
	let cachedZoomSession: {
		photoElement: HTMLElement;
		geometry: ZoomGeometry;
		transform: ElementTransform;
		clearTimer?: ReturnType<typeof setTimeout>;
	} | null = null;

	function getZoomSession(photoElement: HTMLElement) {
		if (cachedZoomSession?.photoElement === photoElement) {
			clearTimeout(cachedZoomSession.clearTimer);
			cachedZoomSession.clearTimer = setTimeout(() => {
				if (cachedZoomSession) {
					cachedZoomSession.photoElement.style.willChange = '';
					cachedZoomSession = null;
				}
			}, TRACKPAD_GESTURE_IDLE_MS);
			return cachedZoomSession;
		}
		if (cachedZoomSession) {
			clearTimeout(cachedZoomSession.clearTimer);
			cachedZoomSession.photoElement.style.willChange = '';
		}
		const transform = heroFlight.holdActiveAnimation(photoElement);
		const geometry = readZoomGeometry(photoElement);
		photoElement.style.willChange = 'transform';
		const session = {
			photoElement,
			geometry,
			transform,
			clearTimer: setTimeout(() => {
				if (cachedZoomSession === session) {
					photoElement.style.willChange = '';
					cachedZoomSession = null;
				}
			}, TRACKPAD_GESTURE_IDLE_MS)
		};
		cachedZoomSession = session;
		return session;
	}

	function handleHorizontalPageWheel(event: WheelEvent, deltaX: number): void {
		const deltaAbs = Math.abs(deltaX);
		if (momentumFilter.shouldIgnoreEvent(event.timeStamp, deltaAbs)) return;

		if (!activeHorizontalSwipe) {
			heroFlight.clipStageIfOpening();
			const grabHeading = pager.grab();
			activeHorizontalSwipe = {
				startPage: pager.position,
				grabHeading,
				accumulatedDeltaX: 0,
				slidePitchPx: pager.getSlidePitchPx(),
				velocityTracker: new VelocityTracker()
			};
		}

		const swipe = activeHorizontalSwipe;
		clearTimeout(swipe.idleTimer);
		swipe.accumulatedDeltaX += deltaX;
		swipe.velocityTracker.add(event.timeStamp, -swipe.accumulatedDeltaX, 0);

		const lastPageIndex = options.getLastPageIndex();
		const rawPagePosition = swipe.startPage + swipe.accumulatedDeltaX / swipe.slidePitchPx;
		pager.setPosition(rubberBandPagePosition(rawPagePosition, swipe.startPage, lastPageIndex));

		const finishHorizontalSwipe = (releaseVelocityX: number) => {
			activeHorizontalSwipe = null;
			pager.releaseDrag(releaseVelocityX, swipe.slidePitchPx, swipe.grabHeading);
		};

		const isWithinBounds = pager.position >= 0 && pager.position <= lastPageIndex;
		if (
			isWithinBounds &&
			Math.abs(swipe.accumulatedDeltaX) > swipe.slidePitchPx * TRACKPAD_SWIPE_COMMIT_RATIO
		) {
			momentumFilter.suppress(event.timeStamp, deltaAbs);
			const trackedSpeedX = Math.abs(swipe.velocityTracker.getVelocity(event.timeStamp).x);
			const commitVelocityX =
				-Math.sign(swipe.accumulatedDeltaX) * Math.max(trackedSpeedX, FLICK_VELOCITY_PX_PER_SEC + 1);
			finishHorizontalSwipe(commitVelocityX);
		} else {
			swipe.idleTimer = setTimeout(() => finishHorizontalSwipe(0), TRACKPAD_GESTURE_IDLE_MS);
		}
	}

	function handlePinchZoomWheel(event: WheelEvent, deltaY: number): void {
		const photoElement = heroFlight.getCurrentPhotoElement();
		if (!photoElement) return;

		const session = getZoomSession(photoElement);
		const nextScale = clamp(
			session.transform.scaleX * Math.exp(-deltaY / CTRL_WHEEL_ZOOM_SENSITIVITY_DIVISOR),
			1,
			MAX_ZOOM_SCALE
		);

		if (nextScale <= 1) {
			session.transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
			photoElement.style.removeProperty('transform');
		} else {
			const zoomedTransform = clampTransformToBounds(
				photoElement,
				zoomAroundAnchor(
					photoElement,
					session.transform,
					nextScale,
					{ x: event.clientX, y: event.clientY },
					{ x: event.clientX, y: event.clientY },
					session.geometry
				),
				0,
				session.geometry
			);
			session.transform = zoomedTransform;
			photoElement.style.transform = toTransformCss(zoomedTransform);
		}
		options.setZoomedPhotoId(nextScale > 1 ? options.getCurrentPhotoId() : undefined);
	}

	function handleZoomedPanWheel(deltaX: number, deltaY: number): void {
		const photoElement = heroFlight.getCurrentPhotoElement();
		if (!photoElement) return;

		const session = getZoomSession(photoElement);
		const pannedTransform = clampTransformToBounds(
			photoElement,
			{
				...session.transform,
				x: session.transform.x - deltaX,
				y: session.transform.y - deltaY
			},
			0,
			session.geometry
		);
		session.transform = pannedTransform;
		photoElement.style.transform = toTransformCss(pannedTransform);
	}

	function handleVerticalTossWheel(event: WheelEvent, deltaX: number, deltaY: number): void {
		activeVerticalToss ??= {
			pullState: heroFlight.startPullToDismiss(),
			offsetX: 0,
			offsetY: 0,
			lastVelocity: { x: 0, y: 0 },
			velocityTracker: new VelocityTracker()
		};

		const toss = activeVerticalToss;
		clearTimeout(toss.idleTimer);
		// Natural scrolling moves content opposite to wheel deltas, matching finger direction.
		toss.offsetX -= deltaX;
		toss.offsetY -= deltaY;
		toss.velocityTracker.add(event.timeStamp, toss.offsetX, toss.offsetY);
		toss.lastVelocity = toss.velocityTracker.getVelocity(event.timeStamp);

		heroFlight.updatePullToDismiss(toss.pullState, toss.offsetX, toss.offsetY, Math.abs(toss.offsetY));

		const finishVerticalToss = (shouldDismiss: boolean) => {
			activeVerticalToss = null;
			if (shouldDismiss) heroFlight.commitDismiss(toss.lastVelocity);
			else heroFlight.cancelPullToDismiss(toss.pullState.photoElement);
		};

		if (Math.abs(toss.offsetY) > toss.pullState.stageHeightPx * TOSS_IMMEDIATE_DISMISS_RATIO) {
			finishVerticalToss(true);
		} else {
			toss.idleTimer = setTimeout(() => {
				const traveledFarEnough =
					Math.abs(toss.offsetY) > toss.pullState.stageHeightPx * TOSS_IDLE_DISMISS_RATIO;
				const notReversingHard =
					toss.lastVelocity.y * Math.sign(toss.offsetY) > DISMISS_CANCEL_UPWARD_VELOCITY;
				finishVerticalToss(traveledFarEnough && notReversingHard);
			}, TRACKPAD_GESTURE_IDLE_MS);
		}
	}

	function handleWheel(event: WheelEvent): void {
		if (options.isPointerGestureActive() || options.isScrubbing?.()) return;
		// Prevent browser back/forward swipe navigation and page pinch-zoom.
		event.preventDefault();
		if (heroFlight.isLeavingOrClosing) return;

		const pixelScale = event.deltaMode === 1 ? WHEEL_LINE_HEIGHT_PX : 1;
		const deltaX = event.deltaX * pixelScale;
		const deltaY = event.deltaY * pixelScale;

		if (event.ctrlKey) {
			if (!activeHorizontalSwipe && !activeVerticalToss) {
				handlePinchZoomWheel(event, deltaY);
			}
		} else if (options.isZoomed()) {
			handleZoomedPanWheel(deltaX, deltaY);
		} else if (activeVerticalToss) {
			handleVerticalTossWheel(event, deltaX, deltaY);
		} else if (Math.abs(deltaX) > Math.abs(deltaY)) {
			handleHorizontalPageWheel(event, deltaX);
		} else if (!activeHorizontalSwipe && !momentumFilter.isSuppressing(event.timeStamp)) {
			// Only start a vertical dismiss when no horizontal swipe or its inertia is active.
			handleVerticalTossWheel(event, deltaX, deltaY);
		}
	}

	return {
		handleWheel,
		isAnyGestureActive: () => Boolean(activeHorizontalSwipe || activeVerticalToss),
		isHorizontalSwipeActive: () => Boolean(activeHorizontalSwipe),
		isVerticalTossActive: () => Boolean(activeVerticalToss),
		destroy() {
			clearTimeout(activeHorizontalSwipe?.idleTimer);
			clearTimeout(activeVerticalToss?.idleTimer);
			if (cachedZoomSession) {
				clearTimeout(cachedZoomSession.clearTimer);
				cachedZoomSession.photoElement.style.willChange = '';
				cachedZoomSession = null;
			}
		}
	};
}
