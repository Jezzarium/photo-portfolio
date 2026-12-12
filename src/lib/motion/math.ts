export interface Point {
	x: number;
	y: number;
}

export interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Constrains `value` to the inclusive range `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** Constrains `value` to the unit interval `[0, 1]`. */
export function clamp01(value: number): number {
	return clamp(value, 0, 1);
}

/** Linearly interpolates from `start` to `end` by fraction `t`. */
export function lerp(start: number, end: number, t: number): number {
	return start + (end - start) * t;
}

/** Returns the point halfway between `a` and `b`. */
export function midpoint(a: Point, b: Point): Point {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * iOS-style rubber-band resistance past a scroll or drag boundary.
 * As `overscroll` grows, displacement asymptotically approaches `maxRange` without ever reaching it.
 */
export function rubberBand(overscroll: number, maxRange: number, resistance = 0.55): number {
	return (1 - 1 / ((overscroll * resistance) / maxRange + 1)) * maxRange;
}

/**
 * Computes the smallest dimensions with `aspectRatio` that completely cover a box of
 * `boxWidth × boxHeight` (matching CSS `object-fit: cover`).
 */
export function computeCoverSize(
	boxWidth: number,
	boxHeight: number,
	aspectRatio: number
): { width: number; height: number } {
	if (boxWidth <= 0 || boxHeight <= 0) {
		return { width: Math.max(1, boxWidth), height: Math.max(1, boxHeight) };
	}
	const safeRatio =
		aspectRatio > 0 && Number.isFinite(aspectRatio) ? aspectRatio : boxWidth / boxHeight;
	if (boxWidth / boxHeight > safeRatio) {
		return { width: boxWidth, height: boxWidth / safeRatio };
	}
	return { width: boxHeight * safeRatio, height: boxHeight };
}
