import {
	IDENTITY_TRANSFORM,
	readLayoutCenter,
	type ElementTransform
} from '#lib/motion/dom-geometry.ts';
import { clamp, rubberBand, type Point, type Rect } from '#lib/motion/math.ts';

/** Maximum magnification a user can pinch or zoom into. */
export const MAX_ZOOM_SCALE = 4;
/** Target magnification when double-tapping or double-clicking a photo. */
export const DOUBLE_TAP_ZOOM_SCALE = 2.5;
/** Below this scale on pan/zoom release, snap cleanly back to unzoomed rest. */
export const ZOOM_SETTLE_MIN_SCALE = 1.05;
/** Threshold above 1x used to distinguish an already-zoomed photo on double-tap. */
export const ZOOM_ACTIVE_EPSILON = 1.01;
/** Coast duration (seconds) used to project pan release velocity before clamping. */
const ZOOM_RELEASE_COAST_SECONDS = 0.3;

export interface PanBounds {
	x: [number, number];
	y: [number, number];
}

/** Pre-measured slide and photo geometry cached once per gesture to avoid per-frame layout reads. */
export interface ZoomGeometry {
	layoutCenter: Point;
	paddedFrame: Rect;
	width: number;
	height: number;
}

/** Measures a photo's layout center, dimensions, and padded slide frame in a single read pass. */
export function readZoomGeometry(photoElement: HTMLElement): ZoomGeometry {
	return {
		layoutCenter: readLayoutCenter(photoElement),
		paddedFrame: readPaddedSlideFrame(photoElement),
		width: photoElement.offsetWidth,
		height: photoElement.offsetHeight
	};
}

/**
 * Returns the viewport rectangle inside a photo's slide container after subtracting its CSS padding.
 * A zoomed photo is clipped to and panned within this padded frame.
 */
export function readPaddedSlideFrame(photoElement: HTMLElement): Rect {
	const slideElement = photoElement.offsetParent as HTMLElement;
	const slideRect = slideElement.getBoundingClientRect();
	const computedStyle = getComputedStyle(slideElement);
	const paddingTop = parseFloat(computedStyle.paddingTop);
	const paddingRight = parseFloat(computedStyle.paddingRight);
	const paddingBottom = parseFloat(computedStyle.paddingBottom);
	const paddingLeft = parseFloat(computedStyle.paddingLeft);

	return {
		left: slideRect.left + paddingLeft,
		top: slideRect.top + paddingTop,
		width: slideRect.width - paddingLeft - paddingRight,
		height: slideRect.height - paddingTop - paddingBottom
	};
}

/**
 * Computes the horizontal and vertical translation limits `[min, max]` for `photoElement` at `scale`:
 * - Along any axis where the scaled photo overflows its padded slide frame, the photo may pan up
 *   to its own edges so the frame stays completely filled.
 * - Along any axis where the scaled photo still fits inside the frame, it cannot pan freely;
 *   instead it glides smoothly from its resting layout position toward the frame's center as it grows.
 */
export function computePanBounds(
	photoElement: HTMLElement,
	scale: number,
	geometry?: ZoomGeometry
): PanBounds {
	const paddedFrame = geometry ? geometry.paddedFrame : readPaddedSlideFrame(photoElement);
	const layoutCenter = geometry ? geometry.layoutCenter : readLayoutCenter(photoElement);
	const elementWidth = geometry ? geometry.width : photoElement.offsetWidth;
	const elementHeight = geometry ? geometry.height : photoElement.offsetHeight;

	const computeAxisBounds = (
		offsetToFrameCenter: number,
		elementSize: number,
		frameSize: number
	): [number, number] => {
		const overflowHalf = (scale * elementSize - frameSize) / 2;
		if (overflowHalf > 0) {
			return [offsetToFrameCenter - overflowHalf, offsetToFrameCenter + overflowHalf];
		}

		// Photo still fits inside the frame on this axis: interpolate toward the frame center
		// proportionally to how much of the remaining slack the current zoom has consumed.
		const slack = frameSize - elementSize;
		const lockedOffset =
			slack > 0
				? offsetToFrameCenter * clamp(((scale - 1) * elementSize) / slack, 0, 1)
				: offsetToFrameCenter;
		return [lockedOffset, lockedOffset];
	};

	const frameCenterX = paddedFrame.left + paddedFrame.width / 2;
	const frameCenterY = paddedFrame.top + paddedFrame.height / 2;

	return {
		x: computeAxisBounds(frameCenterX - layoutCenter.x, elementWidth, paddedFrame.width),
		y: computeAxisBounds(frameCenterY - layoutCenter.y, elementHeight, paddedFrame.height)
	};
}

/**
 * Keeps `transform` within `photoElement`'s pan bounds. When `rubberBandRangePx > 0`, pulling
 * past an edge resists smoothly like iOS rubber-banding instead of hitting a hard wall.
 */
export function clampTransformToBounds(
	photoElement: HTMLElement,
	transform: ElementTransform,
	rubberBandRangePx = 0,
	geometry?: ZoomGeometry
): ElementTransform {
	const bounds = computePanBounds(photoElement, transform.scaleX, geometry);

	const clampAxis = (offset: number, [minOffset, maxOffset]: [number, number]): number => {
		if (offset < minOffset) {
			return minOffset - (rubberBandRangePx ? rubberBand(minOffset - offset, rubberBandRangePx) : 0);
		}
		if (offset > maxOffset) {
			return maxOffset + (rubberBandRangePx ? rubberBand(offset - maxOffset, rubberBandRangePx) : 0);
		}
		return offset;
	};

	return {
		...transform,
		x: clampAxis(transform.x, bounds.x),
		y: clampAxis(transform.y, bounds.y)
	};
}

/**
 * Computes the transform that scales `photoElement` from `currentTransform` to `targetScale`
 * while keeping the image feature under `anchorPoint` anchored at `destinationPoint`.
 *
 * Focal-point invariance derivation:
 * - Before zooming, the image feature under `anchorPoint` sits at offset
 *   `(anchorPoint - layoutCenter - currentTransform.translation)` from the transformed photo center.
 * - After scaling by `scaleRatio = targetScale / currentTransform.scaleX`, that same image feature
 *   lies `scaleRatio` times farther from the new transformed photo center.
 * - Setting the new feature position equal to `destinationPoint` gives:
 *   `newTranslation = (destinationPoint - layoutCenter) - scaleRatio * (anchorPoint - layoutCenter - oldTranslation)`.
 */
export function zoomAroundAnchor(
	photoElement: HTMLElement,
	currentTransform: ElementTransform,
	targetScale: number,
	anchorPoint: Point,
	destinationPoint: Point = anchorPoint,
	geometry?: ZoomGeometry
): ElementTransform {
	const layoutCenter = geometry ? geometry.layoutCenter : readLayoutCenter(photoElement);
	const scaleRatio = targetScale / currentTransform.scaleX;

	return {
		x: destinationPoint.x - layoutCenter.x - scaleRatio * (anchorPoint.x - layoutCenter.x - currentTransform.x),
		y: destinationPoint.y - layoutCenter.y - scaleRatio * (anchorPoint.y - layoutCenter.y - currentTransform.y),
		scaleX: targetScale,
		scaleY: targetScale
	};
}

/**
 * Computes the settled transform after releasing a zoomed pan gesture at `releaseVelocity` (px/s):
 * returns to unzoomed rest if scale is nearly 1x, otherwise coasts slightly and clamps to bounds.
 */
export function computeZoomedReleaseTarget(
	photoElement: HTMLElement,
	currentTransform: ElementTransform,
	releaseVelocity: Point,
	geometry?: ZoomGeometry
): ElementTransform {
	const clampedScale = clamp(currentTransform.scaleX, 1, MAX_ZOOM_SCALE);
	if (clampedScale < ZOOM_SETTLE_MIN_SCALE) return IDENTITY_TRANSFORM;

	const scaleCorrection = clampedScale / currentTransform.scaleX;
	const projectedTransform: ElementTransform = {
		x: currentTransform.x * scaleCorrection + releaseVelocity.x * ZOOM_RELEASE_COAST_SECONDS,
		y: currentTransform.y * scaleCorrection + releaseVelocity.y * ZOOM_RELEASE_COAST_SECONDS,
		scaleX: clampedScale,
		scaleY: clampedScale
	};

	return clampTransformToBounds(photoElement, projectedTransform, 0, geometry);
}
