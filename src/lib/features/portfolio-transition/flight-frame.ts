import { clamp01, lerp } from '#lib/motion/math.ts';
import {
	offsetFlightRect,
	offsetImageFrame,
	type FlightRect,
	type ImageFrame,
	type PortalElements,
	type PortalPositioning
} from './flight-portal.ts';

/** Minimum box dimension (px) to guard against divide-by-zero on degenerate boxes. */
const MIN_BOX_DIMENSION_PX = 1;
/** Minimum image aspect ratio floor when computing reference height. */
const MIN_ASPECT_RATIO = 0.01;
/** Minimum normalized scrim fade window span to guard against zero-length windows. */
const MIN_SCRIM_WINDOW_SPAN = 0.001;
/** Minimum parallax delta (px) required to trigger a redundant frame re-apply. */
const PARALLAX_EPSILON_PX = 0.05;
/** Local z-index of the shadow layer once reparented inside its receiving switcher card. */
const ATTACHED_SHADOW_Z_INDEX = '1';
/** Local z-index of the portal layer once reparented inside its receiving switcher card. */
const ATTACHED_PORTAL_Z_INDEX = '2';

/** Axis-aligned bounding box spanning both the start and end rectangles of a flight. */
export interface UnionBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

/** Static geometry precomputed once before a cover flight begins. */
export interface FlightGeometry {
	fromRect: FlightRect;
	toRect: FlightRect;
	fromRight: number;
	fromBottom: number;
	toRight: number;
	toBottom: number;
	fromImage: ImageFrame;
	toImage: ImageFrame;
	unionBox: UnionBox;
	/** Fixed image raster size (larger of start/end cover sizes) so it always downscales crisply. */
	referenceWidth: number;
	referenceHeight: number;
	startImageScale: number;
	endImageScale: number;
	scrimHeight: number;
	scrimStartOpacity: number;
	scrimEndOpacity: number;
	scrimWindowStart: number;
	scrimWindowSpan: number;
}

/** Pure per-frame values applied to the portal layers without any layout reads. */
export interface FlightFrame {
	frameLeft: number;
	frameTop: number;
	frameRight: number;
	frameBottom: number;
	clipTop: number;
	clipRight: number;
	clipBottom: number;
	clipLeft: number;
	borderRadius: number;
	imageTranslateX: number;
	imageTranslateY: number;
	imageScale: number;
	scrimTranslateY: number;
	scrimOpacity: number;
	shadowTranslateX: number;
	shadowTranslateY: number;
	shadowScaleX: number;
	shadowScaleY: number;
}

export interface FlightDriverOptions {
	elements: PortalElements;
	fromRect: FlightRect;
	fromImage: ImageFrame;
	toRect: FlightRect;
	toImage: ImageFrame;
	/** Use `'absolute'` to scroll natively with the document, or `'fixed'` for viewport-locked flights. */
	positioning?: PortalPositioning;
	scrimStart: number;
	scrimEnd: number;
	scrimWindow: [number, number];
	/** Optional pure notification invoked whenever a frame is applied (avoid layout reads). */
	onFrame?: (frame: FlightFrame) => void;
}

export interface FlightProgressProxy {
	progress: number;
}

export interface AdaptiveFlightDriver {
	/** Plain accessor target (`progress` only) passed directly to Anime.js `animate()`. */
	proxy: FlightProgressProxy;
	/**
	 * Reparents the portal & shadow from `document.body` (`fixed`) into `containerEl` (`absolute`),
	 * shifting coordinates into `containerEl`'s local frame (`toRect` anchored at `(0, 0)`) so the
	 * flight inherits the card's live 3D transform, opacity, blur, and z-index order.
	 */
	attachToContainer(containerEl: HTMLElement): void;
	/** Updates the horizontal target image offset (px, e.g. card parallax) and re-applies the frame. */
	setTargetImageOffsetX(offsetX: number): void;
	/** Returns the latest computed frame in the driver's current coordinate space. */
	getLastFrame(): FlightFrame;
	/** Returns true once the portal has been reparented into its card container. */
	isAttached(): boolean;
}

function buildFlightGeometry(options: FlightDriverOptions): FlightGeometry {
	const { fromRect, fromImage, toRect, toImage, scrimStart, scrimEnd, scrimWindow } = options;

	const fromRight = fromRect.left + fromRect.width;
	const fromBottom = fromRect.top + fromRect.height;
	const toRight = toRect.left + toRect.width;
	const toBottom = toRect.top + toRect.height;

	const unionLeft = Math.min(fromRect.left, toRect.left);
	const unionTop = Math.min(fromRect.top, toRect.top);
	const unionRight = Math.max(fromRight, toRight);
	const unionBottom = Math.max(fromBottom, toBottom);

	const unionBox: UnionBox = {
		left: unionLeft,
		top: unionTop,
		right: unionRight,
		bottom: unionBottom,
		width: Math.max(MIN_BOX_DIMENSION_PX, unionRight - unionLeft),
		height: Math.max(MIN_BOX_DIMENSION_PX, unionBottom - unionTop)
	};

	const referenceWidth = Math.max(fromImage.width, toImage.width);
	const referenceHeight = referenceWidth / Math.max(MIN_ASPECT_RATIO, fromImage.aspectRatio);
	const startImageScale = fromImage.width / referenceWidth;
	const endImageScale = toImage.width / referenceWidth;

	// Match the scrim's height to whichever endpoint is the hero banner.
	const scrimHeight = scrimEnd > scrimStart ? toRect.height : fromRect.height;
	const [scrimWindowStart, scrimWindowEnd] = scrimWindow;
	const scrimWindowSpan = Math.max(MIN_SCRIM_WINDOW_SPAN, scrimWindowEnd - scrimWindowStart);

	return {
		fromRect,
		toRect,
		fromRight,
		fromBottom,
		toRight,
		toBottom,
		fromImage,
		toImage,
		unionBox,
		referenceWidth,
		referenceHeight,
		startImageScale,
		endImageScale,
		scrimHeight,
		scrimStartOpacity: scrimStart,
		scrimEndOpacity: scrimEnd,
		scrimWindowStart,
		scrimWindowSpan
	};
}

/**
 * Pure per-frame calculation for the union-box clip-path, cover-fit image transform, bottom-anchored
 * scrim fade, and background shadow transform at normalized flight `progress` (`0` to `1`).
 */
export function computeFlightFrame(
	geometry: FlightGeometry,
	progress: number,
	toImageOffsetX = 0
): FlightFrame {
	const { fromRect, toRect, fromImage, toImage, unionBox } = geometry;

	// 1. Interpolate the visible rounded frame in the flight's coordinate space.
	const frameLeft = lerp(fromRect.left, toRect.left, progress);
	const frameTop = lerp(fromRect.top, toRect.top, progress);
	const frameRight = lerp(geometry.fromRight, geometry.toRight, progress);
	const frameBottom = lerp(geometry.fromBottom, geometry.toBottom, progress);
	const frameWidth = Math.max(MIN_BOX_DIMENSION_PX, frameRight - frameLeft);
	const frameHeight = Math.max(MIN_BOX_DIMENSION_PX, frameBottom - frameTop);
	const borderRadius = lerp(fromRect.radius, toRect.radius, progress);

	// 2. Express the visible frame as `clip-path: inset(...)` relative to the fixed union box.
	const clipTop = Math.max(0, frameTop - unionBox.top);
	const clipRight = Math.max(0, unionBox.right - frameRight);
	const clipBottom = Math.max(0, unionBox.bottom - frameBottom);
	const clipLeft = Math.max(0, frameLeft - unionBox.left);

	// 3. Glide & scale the photo, enforcing minimum cover scale at every intermediate aspect ratio.
	const imageCenterX = lerp(fromImage.centerX, toImage.centerX + toImageOffsetX, progress);
	const imageCenterY = lerp(fromImage.centerY, toImage.centerY, progress);
	const frameCenterX = (frameLeft + frameRight) / 2;
	const frameCenterY = (frameTop + frameBottom) / 2;

	const requiredWidth = frameWidth + 2 * Math.abs(imageCenterX - frameCenterX);
	const requiredHeight = frameHeight + 2 * Math.abs(imageCenterY - frameCenterY);
	const minimumCoverScale = Math.max(
		requiredWidth / geometry.referenceWidth,
		requiredHeight / geometry.referenceHeight
	);
	const imageScale = Math.max(
		lerp(geometry.startImageScale, geometry.endImageScale, progress),
		minimumCoverScale
	);
	const imageTranslateX = imageCenterX - unionBox.left - geometry.referenceWidth / 2;
	const imageTranslateY = imageCenterY - unionBox.top - geometry.referenceHeight / 2;

	// 4. Keep the gradient scrim anchored to the bottom edge of the visible frame as it fades.
	const scrimTranslateY = frameBottom - unionBox.top - geometry.scrimHeight;
	const scrimProgress = clamp01((progress - geometry.scrimWindowStart) / geometry.scrimWindowSpan);
	const scrimOpacity = lerp(geometry.scrimStartOpacity, geometry.scrimEndOpacity, scrimProgress);

	// 5. Transform the background drop shadow relative to `toRect` without triggering layout.
	const shadowTranslateX = frameLeft - toRect.left;
	const shadowTranslateY = frameTop - toRect.top;
	const shadowScaleX = frameWidth / Math.max(MIN_BOX_DIMENSION_PX, toRect.width);
	const shadowScaleY = frameHeight / Math.max(MIN_BOX_DIMENSION_PX, toRect.height);

	return {
		frameLeft,
		frameTop,
		frameRight,
		frameBottom,
		clipTop,
		clipRight,
		clipBottom,
		clipLeft,
		borderRadius,
		imageTranslateX,
		imageTranslateY,
		imageScale,
		scrimTranslateY,
		scrimOpacity,
		shadowTranslateX,
		shadowTranslateY,
		shadowScaleX,
		shadowScaleY
	};
}

/** Applies a computed `FlightFrame` to the portal DOM elements (compositor-only writes). */
export function applyFlightFrame(elements: PortalElements, frame: FlightFrame): void {
	elements.portal.style.clipPath = `inset(${frame.clipTop.toFixed(2)}px ${frame.clipRight.toFixed(2)}px ${frame.clipBottom.toFixed(2)}px ${frame.clipLeft.toFixed(2)}px round ${frame.borderRadius.toFixed(2)}px)`;
	elements.image.style.transform = `translate3d(${frame.imageTranslateX.toFixed(2)}px, ${frame.imageTranslateY.toFixed(2)}px, 0px) scale(${frame.imageScale.toFixed(4)})`;
	elements.scrim.style.transform = `translate3d(0px, ${frame.scrimTranslateY.toFixed(2)}px, 0px)`;
	elements.scrim.style.opacity = frame.scrimOpacity.toFixed(3);
	elements.shadow.style.transform = `translate3d(${frame.shadowTranslateX.toFixed(2)}px, ${frame.shadowTranslateY.toFixed(2)}px, 0px) scale(${frame.shadowScaleX.toFixed(4)}, ${frame.shadowScaleY.toFixed(4)})`;
}

/**
 * Configures the portal onto the union bounding box of `fromRect` and `toRect` so the entire flight
 * runs with zero layout reflows, returning both an Anime.js accessor proxy and controls to reparent
 * into a moving card container or track live horizontal image parallax mid-flight.
 */
export function createAdaptiveFlightDriver(options: FlightDriverOptions): AdaptiveFlightDriver {
	let geometry = buildFlightGeometry(options);
	const { portal, shadow, image, scrim } = options.elements;
	const { unionBox, toRect } = geometry;
	const position: PortalPositioning = options.positioning ?? 'fixed';

	Object.assign(portal.style, {
		position,
		left: `${unionBox.left.toFixed(2)}px`,
		top: `${unionBox.top.toFixed(2)}px`,
		width: `${unionBox.width.toFixed(2)}px`,
		height: `${unionBox.height.toFixed(2)}px`,
		borderRadius: '0px'
	});

	Object.assign(image.style, {
		width: `${geometry.referenceWidth.toFixed(2)}px`,
		height: `${geometry.referenceHeight.toFixed(2)}px`
	});

	scrim.style.height = `${geometry.scrimHeight.toFixed(2)}px`;

	// Base the shadow element on `toRect` so it lands at exact `scale(1, 1)` with crisp target radius.
	Object.assign(shadow.style, {
		position,
		left: `${toRect.left.toFixed(2)}px`,
		top: `${toRect.top.toFixed(2)}px`,
		width: `${toRect.width.toFixed(2)}px`,
		height: `${toRect.height.toFixed(2)}px`,
		borderRadius: `${toRect.radius.toFixed(2)}px`
	});

	let currentProgress = 0;
	let toImageOffsetX = 0;
	let attached = false;
	let lastFrame = computeFlightFrame(geometry, 0, 0);

	function applyCurrentFrame(): void {
		lastFrame = computeFlightFrame(geometry, currentProgress, toImageOffsetX);
		applyFlightFrame(options.elements, lastFrame);
		options.onFrame?.(lastFrame);
	}

	const proxy: FlightProgressProxy = {
		get progress() {
			return currentProgress;
		},
		set progress(value: number) {
			currentProgress = value;
			applyCurrentFrame();
		}
	};

	function attachToContainer(containerEl: HTMLElement): void {
		if (attached) return;
		attached = true;

		const anchorX = geometry.toRect.left;
		const anchorY = geometry.toRect.top;
		geometry = buildFlightGeometry({
			...options,
			fromRect: offsetFlightRect(geometry.fromRect, -anchorX, -anchorY),
			toRect: offsetFlightRect(geometry.toRect, -anchorX, -anchorY),
			fromImage: offsetImageFrame(geometry.fromImage, -anchorX, -anchorY),
			toImage: offsetImageFrame(geometry.toImage, -anchorX, -anchorY),
			positioning: 'absolute'
		});

		Object.assign(portal.style, {
			position: 'absolute',
			left: `${geometry.unionBox.left.toFixed(2)}px`,
			top: `${geometry.unionBox.top.toFixed(2)}px`,
			zIndex: ATTACHED_PORTAL_Z_INDEX
		});

		Object.assign(shadow.style, {
			position: 'absolute',
			left: `${geometry.toRect.left.toFixed(2)}px`,
			top: `${geometry.toRect.top.toFixed(2)}px`,
			zIndex: ATTACHED_SHADOW_Z_INDEX
		});

		containerEl.append(shadow, portal);
		applyCurrentFrame();
	}

	function setTargetImageOffsetX(offsetX: number): void {
		if (Math.abs(offsetX - toImageOffsetX) < PARALLAX_EPSILON_PX) return;
		toImageOffsetX = offsetX;
		applyCurrentFrame();
	}

	proxy.progress = 0;

	return {
		proxy,
		attachToContainer,
		setTargetImageOffsetX,
		getLastFrame: () => lastFrame,
		isAttached: () => attached
	};
}

/**
 * Configures the portal onto the union bounding box of `fromRect` and `toRect` so the entire flight
 * runs with zero layout reflows, returning an accessor proxy driven by Anime.js.
 */
export function createFlightDriver(options: FlightDriverOptions): FlightProgressProxy {
	return createAdaptiveFlightDriver(options).proxy;
}
