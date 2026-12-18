import type { Point, Rect } from './math.ts';

export interface ElementTransform {
	x: number;
	y: number;
	scaleX: number;
	scaleY: number;
}

/** No translation and 1:1 scale — the element's resting layout pose. */
export const IDENTITY_TRANSFORM: ElementTransform = {
	x: 0,
	y: 0,
	scaleX: 1,
	scaleY: 1
};

export interface RoundedRect extends Rect {
	radius: number;
}

/**
 * Returns the screen-space center of `element`'s layout box, ignoring any CSS transform
 * currently applied to `element` itself.
 */
export function readLayoutCenter(element: HTMLElement): Point {
	const parentRect = (element.offsetParent as HTMLElement).getBoundingClientRect();
	return {
		x: parentRect.left + element.offsetLeft + element.offsetWidth / 2,
		y: parentRect.top + element.offsetTop + element.offsetHeight / 2
	};
}

/**
 * Computes the center-origin transform that aligns `element` directly over `targetBox`.
 */
export function computeTransformOntoBox(
	element: HTMLElement,
	targetBox: DOMRect
): ElementTransform {
	const layoutCenter = readLayoutCenter(element);
	return {
		x: targetBox.left + targetBox.width / 2 - layoutCenter.x,
		y: targetBox.top + targetBox.height / 2 - layoutCenter.y,
		scaleX: targetBox.width / element.offsetWidth,
		scaleY: targetBox.height / element.offsetHeight
	};
}

/**
 * Reads `element`'s active computed transform, including mid-animation or mid-drag values.
 */
export function readCurrentTransform(element: HTMLElement): ElementTransform {
	// In a 2D affine DOMMatrix: `a` and `d` hold X/Y scale; `e` and `f` hold X/Y translation in px.
	const matrix = new DOMMatrix(getComputedStyle(element).transform);
	return { x: matrix.e, y: matrix.f, scaleX: matrix.a, scaleY: matrix.d };
}

/** Serializes an `ElementTransform` into a CSS `transform` string. */
export function toTransformCss(transform: ElementTransform): string {
	return `translate(${transform.x}px, ${transform.y}px) scale(${transform.scaleX}, ${transform.scaleY})`;
}

/** Measures an element's viewport bounding box along with its computed border radius. */
export function readElementRectWithRadius(
	element: HTMLElement,
	fallbackRadius = 14
): RoundedRect {
	const rect = element.getBoundingClientRect();
	const radius = parseFloat(getComputedStyle(element).borderRadius) || fallbackRadius;
	return {
		left: rect.left,
		top: rect.top,
		width: rect.width,
		height: rect.height,
		radius
	};
}

/**
 * Computes an element's layout `(left, top)` in document coordinates by walking `offsetParent`,
 * avoiding stale viewport coordinates that iOS Safari can return from `getBoundingClientRect()`
 * immediately after programmatic `window.scrollTo()`.
 */
export function readDocumentPosition(element: HTMLElement): { left: number; top: number } {
	let left = 0;
	let top = 0;
	let node: HTMLElement | null = element;
	while (node) {
		left += node.offsetLeft;
		top += node.offsetTop;
		const parent = node.offsetParent as HTMLElement | null;
		if (parent) {
			left += parent.clientLeft;
			top += parent.clientTop;
			if (parent !== document.body && parent !== document.documentElement) {
				left -= parent.scrollLeft;
				top -= parent.scrollTop;
			}
		}
		node = parent;
	}
	return { left, top };
}
