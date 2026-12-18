import {
	IDENTITY_TRANSFORM,
	toTransformCss,
	type ElementTransform
} from '#lib/motion/dom-geometry.ts';
import { midpoint, rubberBand, type Point } from '#lib/motion/math.ts';
import { VelocityTracker } from '#lib/motion/physics.ts';
import {
	shouldDismissPull,
	type HeroFlightController,
	type PullToDismissState
} from './hero-flight.ts';
import { rubberBandPagePosition, type ViewerPager } from './pager.ts';
import {
	clampTransformToBounds,
	computeZoomedReleaseTarget,
	DOUBLE_TAP_ZOOM_SCALE,
	MAX_ZOOM_SCALE,
	readZoomGeometry,
	ZOOM_ACTIVE_EPSILON,
	zoomAroundAnchor,
	type ZoomGeometry
} from './zoom.ts';

/** Movement (px) before a press locks into a drag gesture and picks an axis. */
export const DRAG_SLOP_PX = 8;
/** Maximum interval (ms) between two taps to trigger double-tap zoom. */
const DOUBLE_TAP_MAX_INTERVAL_MS = 300;
/** Maximum distance (px) between two taps to trigger double-tap zoom. */
const DOUBLE_TAP_MAX_DISTANCE_PX = 30;
/** Rubber-band range when pinching below 1x scale. */
const PINCH_MIN_OVERSCROLL_RANGE = 0.5;

type DragMode = 'horizontal-page' | 'vertical-dismiss' | 'zoomed-pan';

interface ActivePinch {
	photoElement: HTMLElement;
	geometry: ZoomGeometry;
	pointerIds: [number, number];
	initialDistancePx: number;
	initialMidpoint: Point;
	initialTransform: ElementTransform;
	currentTransform: ElementTransform;
	startedZoomed: boolean;
	highResRequested: boolean;
	velocityTracker: VelocityTracker;
}

interface ActiveDrag {
	pointerId: number;
	originX: number;
	originY: number;
	mode?: DragMode;
	startPage: number;
	grabHeading: number;
	slidePitchPx: number;
	stageHeightPx: number;
	pullState?: PullToDismissState;
	panState?: {
		photoElement: HTMLElement;
		geometry: ZoomGeometry;
		initialTransform: ElementTransform;
		currentTransform: ElementTransform;
	};
	velocityTracker: VelocityTracker;
}

export interface PointerGestureHandlerOptions {
	getStageElement: () => HTMLElement | undefined;
	getLastPageIndex: () => number;
	isZoomed: () => boolean;
	isWheelGestureActive: () => boolean;
	isScrubbing?: () => boolean;
	getCurrentPhotoId?: () => string;
	setZoomedPhotoId?: (photoId: string | undefined) => void;
	pager: ViewerPager;
	heroFlight: HeroFlightController;
}

export interface PointerGestureHandler {
	onPointerDown(event: PointerEvent): void;
	onPointerMove(event: PointerEvent): void;
	onPointerUp(event: PointerEvent): void;
	isActive(): boolean;
	isDragging(): boolean;
}

/**
 * Handles all touch and mouse pointer interactions on the photo viewer stage:
 * - Single-finger horizontal drag to page between photos
 * - Single-finger downward pull to dismiss back to the grid
 * - Single-finger pan when zoomed in
 * - Two-finger pinch-to-zoom (springs back on release for a quick closer look)
 * - Double-tap / double-click to toggle persistent zoom around the tapped point
 */
export function createPointerGestureHandler(
	options: PointerGestureHandlerOptions
): PointerGestureHandler {
	const { pager, heroFlight } = options;

	const activePointers = new Map<number, Point>();
	let activePinch: ActivePinch | null = null;
	let activeDrag: ActiveDrag | null = null;
	let lastTap = { timestampMs: 0, x: 0, y: 0 };

	function handleDoubleTapZoom(event: PointerEvent): void {
		const isDoubleTap =
			event.timeStamp - lastTap.timestampMs < DOUBLE_TAP_MAX_INTERVAL_MS &&
			Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <
				DOUBLE_TAP_MAX_DISTANCE_PX;

		lastTap = isDoubleTap
			? { timestampMs: 0, x: 0, y: 0 }
			: { timestampMs: event.timeStamp, x: event.clientX, y: event.clientY };

		const photoElement = heroFlight.getCurrentPhotoElement();
		if (!isDoubleTap || !photoElement) return;

		const currentTransform = heroFlight.holdActiveAnimation(photoElement);
		const geometry = readZoomGeometry(photoElement);
		const targetTransform =
			currentTransform.scaleX > ZOOM_ACTIVE_EPSILON
				? IDENTITY_TRANSFORM
				: clampTransformToBounds(
						photoElement,
						zoomAroundAnchor(
							photoElement,
							currentTransform,
							DOUBLE_TAP_ZOOM_SCALE,
							{ x: event.clientX, y: event.clientY },
							{ x: event.clientX, y: event.clientY },
							geometry
						),
						0,
						geometry
					);

		heroFlight.settlePhotoTransform(photoElement, targetTransform);
	}

	function startPinchGesture(): void {
		// Snap any in-progress horizontal swipe or settle onto its resting slot before measuring
		// `layoutCenter` so zoom anchor geometry matches the photo's real resting position.
		if (
			activeDrag?.mode === 'horizontal-page' ||
			activeDrag?.grabHeading ||
			Math.abs(pager.position - pager.targetPage) > 0.001
		) {
			pager.setPosition(pager.targetPage);
		}
		activeDrag = null;

		const photoElement = heroFlight.getCurrentPhotoElement();
		if (!photoElement) return;

		const [firstId, secondId] = [...activePointers.keys()];
		const firstPoint = activePointers.get(firstId)!;
		const secondPoint = activePointers.get(secondId)!;
		const initialTransform = heroFlight.holdActiveAnimation(photoElement);
		const geometry = readZoomGeometry(photoElement);
		const startedZoomed = options.isZoomed() || initialTransform.scaleX > ZOOM_ACTIVE_EPSILON;
		photoElement.style.willChange = 'transform';

		activePinch = {
			photoElement,
			geometry,
			pointerIds: [firstId, secondId],
			initialDistancePx: Math.hypot(secondPoint.x - firstPoint.x, secondPoint.y - firstPoint.y) || 1,
			initialMidpoint: midpoint(firstPoint, secondPoint),
			initialTransform,
			currentTransform: initialTransform,
			startedZoomed,
			highResRequested: options.isZoomed(),
			velocityTracker: new VelocityTracker()
		};
	}

	function updatePinchGesture(event: PointerEvent): void {
		if (!activePinch) return;
		const [firstId, secondId] = activePinch.pointerIds;
		const firstPoint = activePointers.get(firstId);
		const secondPoint = activePointers.get(secondId);
		if (!firstPoint || !secondPoint) return;
		const currentMidpoint = midpoint(firstPoint, secondPoint);
		const currentDistancePx = Math.hypot(
			secondPoint.x - firstPoint.x,
			secondPoint.y - firstPoint.y
		);

		let nextScale = (activePinch.initialTransform.scaleX * currentDistancePx) / activePinch.initialDistancePx;
		// Resist pinching past 1x (smaller than the stage) or past MAX_ZOOM_SCALE.
		if (nextScale < 1) {
			nextScale = 1 - rubberBand(1 - nextScale, PINCH_MIN_OVERSCROLL_RANGE);
		} else if (nextScale > MAX_ZOOM_SCALE) {
			nextScale = MAX_ZOOM_SCALE + rubberBand(nextScale - MAX_ZOOM_SCALE, MAX_ZOOM_SCALE);
		}

		if (
			!activePinch.highResRequested &&
			nextScale > ZOOM_ACTIVE_EPSILON &&
			options.getCurrentPhotoId &&
			options.setZoomedPhotoId
		) {
			activePinch.highResRequested = true;
			options.setZoomedPhotoId(options.getCurrentPhotoId());
		}

		activePinch.currentTransform = zoomAroundAnchor(
			activePinch.photoElement,
			activePinch.initialTransform,
			nextScale,
			activePinch.initialMidpoint,
			currentMidpoint,
			activePinch.geometry
		);
		activePinch.velocityTracker.add(event.timeStamp, currentMidpoint.x, currentMidpoint.y);
		activePinch.photoElement.style.transform = toTransformCss(activePinch.currentTransform);
	}

	function onPointerDown(event: PointerEvent): void {
		if (event.button !== 0 || heroFlight.isLeavingOrClosing || options.isScrubbing?.()) return;

		const stageElement = options.getStageElement();
		if (!stageElement) return;

		activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		stageElement.setPointerCapture(event.pointerId);

		const wheelBusy = options.isWheelGestureActive();
		if (
			activePointers.size === 2 &&
			!activePinch &&
			activeDrag?.mode !== 'vertical-dismiss' &&
			!wheelBusy
		) {
			startPinchGesture();
		}

		if (activeDrag || activePinch || wheelBusy || !event.isPrimary) return;

		const grabHeading = pager.grab();
		activeDrag = {
			pointerId: event.pointerId,
			originX: event.clientX,
			originY: event.clientY,
			startPage: pager.position,
			grabHeading,
			slidePitchPx: pager.getSlidePitchPx(),
			stageHeightPx: stageElement.clientHeight,
			velocityTracker: new VelocityTracker()
		};
	}

	function onPointerMove(event: PointerEvent): void {
		if (activePointers.has(event.pointerId)) {
			activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		}
		if (activePinch) {
			updatePinchGesture(event);
			return;
		}
		if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;

		let deltaX = event.clientX - activeDrag.originX;
		let deltaY = event.clientY - activeDrag.originY;

		if (!activeDrag.mode) {
			if (Math.hypot(deltaX, deltaY) < DRAG_SLOP_PX) return;

			// If the user caught the pager mid-flight, keep paging regardless of initial drag angle.
			if (options.isZoomed()) {
				activeDrag.mode = 'zoomed-pan';
			} else if (activeDrag.grabHeading !== 0 || Math.abs(deltaX) >= Math.abs(deltaY)) {
				activeDrag.mode = 'horizontal-page';
			} else {
				activeDrag.mode = 'vertical-dismiss';
			}

			// Re-anchor origin after clearing slop so the photo never jumps by DRAG_SLOP_PX.
			activeDrag.originX = event.clientX;
			activeDrag.originY = event.clientY;
			deltaX = 0;
			deltaY = 0;

			if (activeDrag.mode === 'vertical-dismiss') {
				activeDrag.pullState = heroFlight.startPullToDismiss();
			} else if (activeDrag.mode === 'zoomed-pan') {
				const photoElement = heroFlight.getCurrentPhotoElement();
				if (!photoElement) {
					activeDrag = null;
					return;
				}
				const initialTransform = heroFlight.holdActiveAnimation(photoElement);
				const geometry = readZoomGeometry(photoElement);
				photoElement.style.willChange = 'transform';
				activeDrag.panState = {
					photoElement,
					geometry,
					initialTransform,
					currentTransform: initialTransform
				};
			} else {
				heroFlight.clipStageIfOpening();
			}
		}

		activeDrag.velocityTracker.add(event.timeStamp, deltaX, deltaY);

		if (activeDrag.mode === 'horizontal-page') {
			const rawPagePosition = activeDrag.startPage - deltaX / activeDrag.slidePitchPx;
			pager.setPosition(
				rubberBandPagePosition(rawPagePosition, activeDrag.startPage, options.getLastPageIndex())
			);
		} else if (activeDrag.mode === 'zoomed-pan' && activeDrag.panState) {
			const { photoElement, geometry, initialTransform } = activeDrag.panState;
			const nextTransform = clampTransformToBounds(
				photoElement,
				{
					...initialTransform,
					x: initialTransform.x + deltaX,
					y: initialTransform.y + deltaY
				},
				activeDrag.slidePitchPx,
				geometry
			);
			activeDrag.panState.currentTransform = nextTransform;
			photoElement.style.transform = toTransformCss(nextTransform);
		} else if (activeDrag.pullState) {
			// Pulling down follows the finger 1:1; pulling upward resists smoothly.
			const resistedY = deltaY < 0 ? -rubberBand(-deltaY, activeDrag.stageHeightPx) : deltaY;
			heroFlight.updatePullToDismiss(activeDrag.pullState, deltaX, resistedY, Math.max(deltaY, 0));
		}
	}

	function onPointerUp(event: PointerEvent): void {
		activePointers.delete(event.pointerId);
		const isCancelled = event.type === 'pointercancel';

		// A touch pinch from 1x is a quick closer look that springs back on release;
		// pinching while already zoomed settles to the clamped zoomed pose (or 1x if pinched down).
		if (activePinch?.pointerIds.includes(event.pointerId)) {
			const finishedPinch = activePinch;
			activePinch = null;
			const releaseVelocity = isCancelled
				? { x: 0, y: 0 }
				: finishedPinch.velocityTracker.getVelocity(event.timeStamp);
			const targetTransform = finishedPinch.startedZoomed
				? computeZoomedReleaseTarget(
						finishedPinch.photoElement,
						finishedPinch.currentTransform,
						releaseVelocity,
						finishedPinch.geometry
					)
				: IDENTITY_TRANSFORM;
			heroFlight.settlePhotoTransform(
				finishedPinch.photoElement,
				targetTransform,
				releaseVelocity
			);
			return;
		}

		if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
		const finishedDrag = activeDrag;
		activeDrag = null;

		const releaseVelocity = isCancelled
			? { x: 0, y: 0 }
			: finishedDrag.velocityTracker.getVelocity(event.timeStamp);

		if (finishedDrag.mode === 'vertical-dismiss') {
			const verticalDistance = event.clientY - finishedDrag.originY;
			if (
				!isCancelled &&
				shouldDismissPull(verticalDistance, finishedDrag.stageHeightPx, releaseVelocity.y)
			) {
				heroFlight.commitDismiss(releaseVelocity);
			} else {
				heroFlight.cancelPullToDismiss(finishedDrag.pullState?.photoElement);
			}
		} else if (finishedDrag.mode === 'horizontal-page') {
			pager.releaseDrag(releaseVelocity.x, finishedDrag.slidePitchPx, finishedDrag.grabHeading);
		} else if (finishedDrag.mode === 'zoomed-pan' && finishedDrag.panState) {
			const settledTarget = computeZoomedReleaseTarget(
				finishedDrag.panState.photoElement,
				finishedDrag.panState.currentTransform,
				releaseVelocity,
				finishedDrag.panState.geometry
			);
			heroFlight.settlePhotoTransform(
				finishedDrag.panState.photoElement,
				settledTarget,
				releaseVelocity
			);
		} else if (finishedDrag.grabHeading !== 0) {
			// A tap that caught the pager mid-flight lets it continue to its destination.
			pager.goToPage(pager.targetPage);
		} else if (!isCancelled) {
			handleDoubleTapZoom(event);
		}
	}

	return {
		onPointerDown,
		onPointerMove,
		onPointerUp,
		isActive: () => Boolean(activeDrag || activePinch),
		isDragging: () => Boolean(activeDrag)
	};
}
