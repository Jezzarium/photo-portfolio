import type { RoundedRect } from '#lib/motion/dom-geometry.ts';
import { computeCoverSize } from '#lib/motion/math.ts';

export type FlightRect = RoundedRect;

/** CSS positioning mode for the floating cover portal (`absolute` tracks document scroll). */
export type PortalPositioning = 'fixed' | 'absolute';

/** Center-anchored cover-fitted image dimensions in the flight's coordinate space. */
export interface ImageFrame {
	centerX: number;
	centerY: number;
	width: number;
	height: number;
	aspectRatio: number;
}

/** Fixed-position DOM layers that carry the cover image across a route change. */
export interface PortalElements {
	portal: HTMLElement;
	shadow: HTMLElement;
	image: HTMLImageElement;
	scrim: HTMLElement;
}

export interface PendingFlight extends PortalElements {
	direction: 'open' | 'close';
	slug: string;
	fromRect: FlightRect;
	fromImage: ImageFrame;
	src: string;
	color: string;
}

const PORTAL_SHADOW_Z_INDEX = '14';
const PORTAL_LAYER_Z_INDEX = '15';
const PORTAL_SHADOW_CSS = '0 16px 32px -18px rgb(0 0 0 / 0.24)';
const SCRIM_GRADIENT =
	'linear-gradient(to bottom, rgb(0 0 0 / 0.04) 0%, rgb(0 0 0 / 0.14) 48%, rgb(0 0 0 / 0.58) 100%)';

let pendingFlight: PendingFlight | undefined;
let activeFlightCanceller: (() => void) | undefined;

export function getPendingFlight(): PendingFlight | undefined {
	return pendingFlight;
}

export function setPendingFlight(flight: PendingFlight | undefined): void {
	pendingFlight = flight;
}

/**
 * Atomically returns and clears the pending flight if it matches `direction` (and optional `slug`).
 */
export function consumePendingFlight(
	direction: 'open' | 'close',
	slug?: string
): PendingFlight | undefined {
	if (!pendingFlight || pendingFlight.direction !== direction) return undefined;
	if (slug && pendingFlight.slug !== slug) return undefined;
	const flight = pendingFlight;
	pendingFlight = undefined;
	return flight;
}

export function hasPendingFlight(direction?: 'open' | 'close', slug?: string): boolean {
	if (!pendingFlight) return false;
	if (direction && pendingFlight.direction !== direction) return false;
	if (slug && pendingFlight.slug !== slug) return false;
	return true;
}

export function getPendingOpenSrc(slug: string): string | undefined {
	return pendingFlight?.direction === 'open' && pendingFlight.slug === slug
		? pendingFlight.src
		: undefined;
}

export function getPendingCloseSlug(): string | undefined {
	return pendingFlight?.direction === 'close' ? pendingFlight.slug : undefined;
}

export function getPendingCloseSrc(slug: string): string | undefined {
	return pendingFlight?.direction === 'close' && pendingFlight.slug === slug
		? pendingFlight.src
		: undefined;
}

/** Registers a callback invoked by `clearPendingFlight()` to cancel any in-progress flight tween. */
export function setActiveFlightCanceller(canceller: (() => void) | undefined): void {
	activeFlightCanceller = canceller;
}

export function clearPendingFlight(): void {
	activeFlightCanceller?.();
	activeFlightCanceller = undefined;
	if (pendingFlight) {
		removeFlightElements(pendingFlight);
		pendingFlight = undefined;
	}
}

/**
 * Returns the `(x, y)` offset to add to viewport coordinates (`getBoundingClientRect`)
 * so they map to CSS `left` / `top` for `position: absolute` portal layers on `document.body`.
 */
export function readAbsoluteOriginOffset(): { x: number; y: number } {
	for (const ancestor of [document.body, document.documentElement]) {
		if (getComputedStyle(ancestor).position !== 'static') {
			const rect = ancestor.getBoundingClientRect();
			return {
				x: -(rect.left + ancestor.clientLeft),
				y: -(rect.top + ancestor.clientTop)
			};
		}
	}
	return { x: window.scrollX, y: window.scrollY };
}

/** Shifts a `FlightRect` by `(dx, dy)` (e.g. from viewport space into document space). */
export function offsetFlightRect(rect: FlightRect, dx: number, dy: number): FlightRect {
	return {
		...rect,
		left: rect.left + dx,
		top: rect.top + dy
	};
}

/** Shifts an `ImageFrame` center by `(dx, dy)` (e.g. from viewport space into document space). */
export function offsetImageFrame(frame: ImageFrame, dx: number, dy: number): ImageFrame {
	return {
		...frame,
		centerX: frame.centerX + dx,
		centerY: frame.centerY + dy
	};
}

/**
 * Measures an `<img>` element's viewport box and resolves its `object-fit: cover` rendered frame.
 * Falls back to `fallbackAspectRatio` or the element's HTML `width`/`height` attributes when the
 * freshly mounted image has not yet decoded (`naturalWidth === 0`).
 */
export function readImageFrame(
	imageEl: HTMLImageElement,
	fallbackBox: FlightRect,
	fallbackAspectRatio?: number
): ImageFrame {
	const rect = imageEl.getBoundingClientRect();
	const boxWidth = rect.width > 0 ? rect.width : fallbackBox.width;
	const boxHeight = rect.height > 0 ? rect.height : fallbackBox.height;
	const left = rect.width > 0 ? rect.left : fallbackBox.left;
	const top = rect.height > 0 ? rect.top : fallbackBox.top;

	let aspectRatio: number;
	if (imageEl.naturalWidth > 0 && imageEl.naturalHeight > 0) {
		aspectRatio = imageEl.naturalWidth / imageEl.naturalHeight;
	} else if (fallbackAspectRatio && fallbackAspectRatio > 0) {
		aspectRatio = fallbackAspectRatio;
	} else {
		const attrWidth = Number(imageEl.getAttribute('width'));
		const attrHeight = Number(imageEl.getAttribute('height'));
		aspectRatio =
			attrWidth > 0 && attrHeight > 0
				? attrWidth / attrHeight
				: boxWidth / Math.max(1, boxHeight);
	}
	const cover = computeCoverSize(boxWidth, boxHeight, aspectRatio);

	return {
		centerX: left + boxWidth / 2,
		centerY: top + boxHeight / 2,
		width: cover.width,
		height: cover.height,
		aspectRatio
	};
}

/**
 * Mounts a fixed-position portal (clipping frame + cover image + scrim + drop shadow) onto
 * `document.body` aligned pixel-for-pixel over `fromRect`.
 */
export function createPortal(
	fromRect: FlightRect,
	fromImage: ImageFrame,
	src: string,
	color: string,
	initialScrimOpacity: number
): PortalElements {
	// Soft elevation shadow sits directly beneath the clipped portal (compositor-only transform).
	const shadow = document.createElement('div');
	shadow.setAttribute('data-portfolio-portal-shadow', '');
	Object.assign(shadow.style, {
		position: 'fixed',
		zIndex: PORTAL_SHADOW_Z_INDEX,
		left: `${fromRect.left.toFixed(2)}px`,
		top: `${fromRect.top.toFixed(2)}px`,
		width: `${fromRect.width.toFixed(2)}px`,
		height: `${fromRect.height.toFixed(2)}px`,
		borderRadius: `${fromRect.radius.toFixed(2)}px`,
		boxShadow: PORTAL_SHADOW_CSS,
		pointerEvents: 'none',
		transformOrigin: '0 0',
		willChange: 'transform, opacity'
	});

	const portal = document.createElement('div');
	portal.setAttribute('data-portfolio-portal', '');
	Object.assign(portal.style, {
		position: 'fixed',
		zIndex: PORTAL_LAYER_Z_INDEX,
		left: `${fromRect.left.toFixed(2)}px`,
		top: `${fromRect.top.toFixed(2)}px`,
		width: `${fromRect.width.toFixed(2)}px`,
		height: `${fromRect.height.toFixed(2)}px`,
		borderRadius: `${fromRect.radius.toFixed(2)}px`,
		overflow: 'hidden',
		pointerEvents: 'none',
		backgroundColor: color,
		contain: 'layout style paint'
	});

	const image = document.createElement('img');
	image.src = src;
	image.alt = '';
	image.decoding = 'async';
	const translateX = fromImage.centerX - fromRect.left - fromImage.width / 2;
	const translateY = fromImage.centerY - fromRect.top - fromImage.height / 2;
	Object.assign(image.style, {
		position: 'absolute',
		left: '0px',
		top: '0px',
		width: `${fromImage.width.toFixed(2)}px`,
		height: `${fromImage.height.toFixed(2)}px`,
		maxWidth: 'none',
		maxHeight: 'none',
		display: 'block',
		transformOrigin: '50% 50%',
		transform: `translate3d(${translateX.toFixed(2)}px, ${translateY.toFixed(2)}px, 0px)`,
		willChange: 'transform'
	});

	const scrim = document.createElement('div');
	Object.assign(scrim.style, {
		position: 'absolute',
		left: '0px',
		right: '0px',
		top: '0px',
		height: `${fromRect.height.toFixed(2)}px`,
		background: SCRIM_GRADIENT,
		opacity: String(initialScrimOpacity),
		pointerEvents: 'none',
		willChange: 'transform, opacity'
	});

	portal.appendChild(image);
	portal.appendChild(scrim);
	document.body.appendChild(shadow);
	document.body.appendChild(portal);

	return { portal, shadow, image, scrim };
}

export function removeFlightElements(elements: Pick<PortalElements, 'portal' | 'shadow'>): void {
	elements.portal.remove();
	elements.shadow.remove();
}
