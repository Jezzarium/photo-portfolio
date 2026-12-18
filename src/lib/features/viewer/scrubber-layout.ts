import { clamp, lerp } from '#lib/motion/math.ts';

/** Geometry & visual constants for the iOS Photos–style mobile photo viewer scrubber filmstrip. */
export const SCRUBBER_LAYOUT = {
	/** Packed thumbnail width (px) — compact enough to scrub long trips smoothly with one thumb. */
	baseWidth: 26,
	/** Expanded thumbnail width (px) when centered and resting in its pocket. */
	activeWidth: 44,
	/** Full thumbnail height (px) at center focus. */
	activeHeight: 46,
	/** Compact thumbnail height (px) for inactive neighbors. */
	baseHeight: 38,
	/** Horizontal gap (px) between adjacent packed thumbnails. */
	baseGap: 4,
	/** Extra horizontal breathing room (px) on each side of the centered thumbnail at rest. */
	activeSideGap: 11,
	/** Corner radius (px) of compact inactive thumbnails. */
	baseRadius: 4,
	/** Corner radius (px) of the expanded active thumbnail. */
	activeRadius: 6,
	/** Resting opacity of inactive thumbnails. */
	inactiveOpacityRest: 0.78,
	/** Slightly dimmer inactive opacity while actively scrubbing so the centered thumb pops. */
	inactiveOpacityScrub: 0.64,
	/** Extra horizontal margin (px) beyond viewport edges before culling offscreen thumbnails. */
	cullPaddingPx: 80,
	/** Extra horizontal tap tolerance (px) around each thumbnail's visible bounds. */
	hitPaddingPx: 6
} as const;

/** Horizontal distance (px) between adjacent thumbnails in packed scrubbing mode. */
export const SCRUBBER_PITCH_PX = SCRUBBER_LAYOUT.baseWidth + SCRUBBER_LAYOUT.baseGap;

/** Computed compositor-friendly pose for a single scrubber thumbnail. */
export interface ScrubberThumbPose {
	visible: boolean;
	translateX: number;
	width: number;
	clipX: number;
	clipY: number;
	radius: number;
	opacity: number;
	ringOpacity: number;
	zIndex: number;
	focus: number;
}

/** Static SSR/initial-paint inline style values for a scrubber thumbnail before hydration. */
export interface InitialScrubberThumbStyle {
	transform: string;
	clipPath: string;
	opacity: number;
	zIndex: number;
	ringOpacity: number;
}

/**
 * Computes exact per-thumbnail positions, widths, clip insets, and opacities for the filmstrip.
 *
 * Uses a tent focus weight (`max(0, 1 - |i - clampedPosition|)`) so the sum of widths and pocket
 * gaps stays strictly invariant between any two adjacent photos — preventing outer-edge wobble
 * while smoothly opening the centered thumbnail's pocket at rest (`pocketOpen = 1`) and packing
 * into a uniform 1:1 ribbon while scrubbing (`pocketOpen = 0`).
 */
export function computeScrubberLayout(
	count: number,
	stripPosition: number,
	pocketOpen: number,
	viewportWidth = Infinity
): ScrubberThumbPose[] {
	if (count <= 0) return [];

	const clampedPocket = clamp(pocketOpen, 0, 1);
	const maxIndex = count - 1;
	const clampedPos = clamp(stripPosition, 0, maxIndex);

	const focuses = new Array<number>(count);
	const widths = new Array<number>(count);
	const centers = new Array<number>(count);

	let cursorX = 0;
	for (let i = 0; i < count; i++) {
		const focus = Math.max(0, 1 - Math.abs(i - clampedPos));
		const width = lerp(SCRUBBER_LAYOUT.baseWidth, SCRUBBER_LAYOUT.activeWidth, focus * clampedPocket);
		const sideGap = SCRUBBER_LAYOUT.activeSideGap * focus * clampedPocket;

		cursorX += sideGap;
		centers[i] = cursorX + width / 2;
		cursorX += width + sideGap + SCRUBBER_LAYOUT.baseGap;

		focuses[i] = focus;
		widths[i] = width;
	}

	let anchorCenter: number;
	if (count === 1) {
		anchorCenter = centers[0];
	} else if (stripPosition <= 0) {
		anchorCenter = centers[0] + stripPosition * SCRUBBER_PITCH_PX;
	} else if (stripPosition >= maxIndex) {
		anchorCenter = centers[maxIndex] + (stripPosition - maxIndex) * SCRUBBER_PITCH_PX;
	} else {
		const lo = Math.floor(stripPosition);
		const hi = Math.ceil(stripPosition);
		anchorCenter = lerp(centers[lo], centers[hi], stripPosition - lo);
	}

	const cullLimit =
		Number.isFinite(viewportWidth) && viewportWidth > 0
			? viewportWidth / 2 + SCRUBBER_LAYOUT.activeWidth + SCRUBBER_LAYOUT.cullPaddingPx
			: Infinity;

	const inactiveOpacity = lerp(
		SCRUBBER_LAYOUT.inactiveOpacityScrub,
		SCRUBBER_LAYOUT.inactiveOpacityRest,
		clampedPocket
	);
	const halfHeightTrim = (SCRUBBER_LAYOUT.activeHeight - SCRUBBER_LAYOUT.baseHeight) / 2;

	const poses = new Array<ScrubberThumbPose>(count);
	for (let i = 0; i < count; i++) {
		const focus = focuses[i];
		const width = widths[i];
		const translateX = centers[i] - anchorCenter;
		const visible = Math.abs(translateX) <= cullLimit;

		const clipX = Math.max(0, (SCRUBBER_LAYOUT.activeWidth - width) / 2);
		const clipY = Math.max(0, halfHeightTrim * (1 - focus));
		const radius = lerp(
			SCRUBBER_LAYOUT.baseRadius,
			SCRUBBER_LAYOUT.activeRadius,
			focus * (0.45 + 0.55 * clampedPocket)
		);
		const opacity = lerp(inactiveOpacity, 1, focus);
		const ringOpacity = focus * clampedPocket;
		const zIndex = Math.round(10 + focus * 10);

		poses[i] = {
			visible,
			translateX,
			width,
			clipX,
			clipY,
			radius,
			opacity,
			ringOpacity,
			zIndex,
			focus
		};
	}

	return poses;
}

/** Formats a `ScrubberThumbPose`'s compositor `clip-path` value. */
export function formatThumbClipPath(
	pose: Pick<ScrubberThumbPose, 'clipX' | 'clipY' | 'radius'>
): string {
	return `inset(${pose.clipY.toFixed(2)}px ${pose.clipX.toFixed(2)}px ${pose.clipY.toFixed(2)}px ${pose.clipX.toFixed(2)}px round ${pose.radius.toFixed(2)}px)`;
}

/** Cached per-thumbnail DOM style state so unchanged scrubber attributes aren't rewritten each frame. */
export interface ScrubberThumbCache {
	visible?: boolean;
	clipPath?: string;
	opacity?: string;
	zIndex?: number;
	ringOpacity?: string;
}

/** Applies a computed `ScrubberThumbPose` directly to the thumbnail DOM elements with dirty-checking. */
export function applyScrubberThumbPose(
	thumbEl: HTMLElement,
	ringEl: HTMLElement | null,
	pose: ScrubberThumbPose,
	cache?: ScrubberThumbCache
): void {
	if (!pose.visible) {
		if (!cache || cache.visible !== false) {
			thumbEl.style.visibility = 'hidden';
			thumbEl.style.opacity = '0';
			if (cache) {
				cache.visible = false;
				cache.opacity = '0';
			}
		}
		return;
	}

	if (!cache || cache.visible !== true) {
		thumbEl.style.visibility = 'visible';
		if (cache) cache.visible = true;
	}

	thumbEl.style.transform = `translate3d(${pose.translateX.toFixed(2)}px, 0px, 0px)`;

	const nextClipPath = formatThumbClipPath(pose);
	if (!cache || cache.clipPath !== nextClipPath) {
		thumbEl.style.clipPath = nextClipPath;
		if (cache) cache.clipPath = nextClipPath;
	}

	const nextOpacity = pose.opacity.toFixed(3);
	if (!cache || cache.opacity !== nextOpacity) {
		thumbEl.style.opacity = nextOpacity;
		if (cache) cache.opacity = nextOpacity;
	}

	if (!cache || cache.zIndex !== pose.zIndex) {
		thumbEl.style.zIndex = String(pose.zIndex);
		if (cache) cache.zIndex = pose.zIndex;
	}

	if (ringEl) {
		const nextRingOpacity = pose.ringOpacity.toFixed(3);
		if (!cache || cache.ringOpacity !== nextRingOpacity) {
			ringEl.style.opacity = nextRingOpacity;
			if (cache) cache.ringOpacity = nextRingOpacity;
		}
	}
}

/**
 * Computes static SSR/initial-paint styles so the mobile filmstrip renders in its exact centered
 * iOS Photos layout before client hydration.
 */
export function computeInitialScrubberThumbStyle(
	index: number,
	initialIndex: number,
	count: number
): InitialScrubberThumbStyle {
	const poses = computeScrubberLayout(count, initialIndex, 1);
	const pose = poses[index];
	if (!pose) {
		return {
			transform: 'translate3d(0px, 0px, 0px)',
			clipPath: 'inset(0px 0px 0px 0px round 5px)',
			opacity: 0,
			zIndex: 10,
			ringOpacity: 0
		};
	}

	return {
		transform: `translate3d(${pose.translateX.toFixed(2)}px, 0px, 0px)`,
		clipPath: formatThumbClipPath(pose),
		opacity: pose.opacity,
		zIndex: pose.zIndex,
		ringOpacity: pose.ringOpacity
	};
}

/**
 * Hit-tests a horizontal offset relative to the scrubber's center (`clientX - centerX`) against
 * each thumbnail's exact visible bounds, avoiding overlap ambiguity from unclipped DOM boxes.
 */
export function findScrubberThumbAtOffset(
	localX: number,
	count: number,
	stripPosition: number,
	pocketOpen: number
): number {
	const poses = computeScrubberLayout(count, stripPosition, pocketOpen);
	let bestIndex = -1;
	let bestDistance = Infinity;

	for (let i = 0; i < poses.length; i++) {
		const pose = poses[i];
		const distance = Math.abs(localX - pose.translateX);
		const hitHalfWidth = pose.width / 2 + SCRUBBER_LAYOUT.hitPaddingPx;
		if (distance <= hitHalfWidth && distance < bestDistance) {
			bestDistance = distance;
			bestIndex = i;
		}
	}

	return bestIndex;
}
