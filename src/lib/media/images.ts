import type { Photo, Trip } from '../content/types.ts';

/** Generated widths for every photo. The upload script (scripts/upload.ts) produces this same set. */
export const WIDTHS = [480, 960, 1600, 2400];

/** Base URL for uploaded photo assets and manifest in Cloudflare R2. */
export const ORIGIN = 'https://r2.jabourjailibilodeau.ca/photos';

const FALLBACK_MAX_WIDTH = 960;
/** Catalogue cards use a 4:5 (0.8) aspect ratio frame with `object-fit: cover`. */
const CARD_FRAME_ASPECT_RATIO = 0.8;
const CARD_MAX_COLUMN_PX = 520;
const THUMB_ROW_MOBILE_PX = 260;
const THUMB_ROW_DESKTOP_PX = 440;
/** Gaussian blur radius as a fraction of the photo's longer side, matching the ~12px placeholder. */
const PLACEHOLDER_BLUR_DIVISOR = 24;

/** The widths that exist for a photo: none wider than the original, but always at least one. */
export function widths(photo: Pick<Photo, 'width'>): number[] {
	const fittingWidths = WIDTHS.filter((width) => width <= photo.width);
	return fittingWidths.length ? fittingWidths : [WIDTHS[0]];
}

/** A photo's file name at one width: AVIF, or a gain-map JPEG for HDR photos. */
export function file(photo: Pick<Photo, 'id' | 'hdr'>, width: number): string {
	return `${photo.id}-${width}.${photo.hdr ? 'jpg' : 'avif'}`;
}

/** Full R2 URL for a single photo at a specific pixel width. */
export function src(trip: Trip, photo: Photo, width: number): string {
	return `${ORIGIN}/${trip.slug}/${file(photo, width)}`;
}

/** The plain `src` fallback: 960px wide, or the largest available width below that. */
export function fallback(trip: Trip, photo: Photo): string {
	if (photo.src) return photo.src;
	const fallbackWidth = widths(photo)
		.filter((width) => width <= FALLBACK_MAX_WIDTH)
		.at(-1)!;
	return src(trip, photo, fallbackWidth);
}

/** Responsive `srcset` attribute listing every generated width for `photo`. */
export function srcset(trip: Trip, photo: Photo): string {
	if (photo.src) return `${photo.src} ${photo.width}w`;
	return widths(photo)
		.map((width) => `${src(trip, photo, width)} ${width}w`)
		.join(', ');
}

/** Natural aspect ratio (`width / height`) of a photo. */
export function ratio(photo: Photo): number {
	return photo.width / photo.height;
}

/** `sizes` descriptors for each layout where a photo appears. Keep in sync with CSS layouts. */
export const sizes = {
	/**
	 * Catalogue card: 4:5 frame with `object-fit: cover`, so landscape photos need extra horizontal
	 * pixels to avoid upscaling when cropped. One column below ~740px, two below 1100px, then 3+
	 * columns capped at 432px each.
	 */
	card(photo: Photo): string {
		const coverScaleFactor = Math.max(1, ratio(photo) / CARD_FRAME_ASPECT_RATIO).toFixed(2);
		return `(max-width: 740px) calc(100vw * ${coverScaleFactor}), (max-width: 1100px) calc(50vw * ${coverScaleFactor}), calc(${CARD_MAX_COLUMN_PX}px * ${coverScaleFactor})`;
	},

	/** Trip grid: justified rows sized by `--row` in the trip layout. */
	thumb(photo: Photo): string {
		const aspectRatio = ratio(photo);
		const mobileWidthPx = Math.round(aspectRatio * THUMB_ROW_MOBILE_PX);
		const desktopWidthPx = Math.round(aspectRatio * THUMB_ROW_DESKTOP_PX);
		return `(max-width: 640px) min(100vw, ${mobileWidthPx}px), ${desktopWidthPx}px`;
	},

	/**
	 * Photo viewer: fills the stage width unless viewport height constrains it first (tall photos
	 * on wide screens). Stage dimensions subtract the desktop caption column and slide padding.
	 */
	viewer(photo: Photo): string {
		const aspectRatio = ratio(photo).toFixed(3);
		return `(min-width: 900px) min(calc(100vw - 440px), calc((100vh - 80px) * ${aspectRatio})), min(100vw, calc((100vh - 92px) * ${aspectRatio}))`;
	},

	/** Mobile photo viewer scrubber filmstrip thumbnail (at most ~48px wide, so always pick smallest width). */
	scrubber(): string {
		return '64px';
	},

	/** Partially tucked secondary print peeking behind a portfolio cover stack. */
	stack(): string {
		return '(max-width: 720px) 78vw, 420px';
	}
};

/**
 * The placeholder as a CSS background: the tiny image blurred by an SVG filter. The browser
 * rasterises it once at the element's size, so the blur costs nothing per frame.
 */
export function blurred(photo: Photo): string | undefined {
	if (!photo.placeholder) return undefined;
	const blurStdDev = Math.max(photo.width, photo.height) / PLACEHOLDER_BLUR_DIVISOR;
	const svg =
		`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${photo.width} ${photo.height}' preserveAspectRatio='none'>` +
		`<filter id='b' color-interpolation-filters='sRGB'><feGaussianBlur stdDeviation='${blurStdDev}'/>` +
		`<feComponentTransfer><feFuncA type='discrete' tableValues='1 1'/></feComponentTransfer></filter>` +
		`<image width='100%' height='100%' preserveAspectRatio='none' filter='url(%23b)' href='${photo.placeholder}'/></svg>`;
	return `url("data:image/svg+xml;charset=utf-8,${svg}")`;
}

const preloadCache = new Map<string, Promise<void>>();

/**
 * Loads and decodes an image ahead of time so it is ready when shown. Uses low fetch priority
 * because it's speculative and should not delay anything already visible on screen.
 */
export function preload(imageSrcset: string, imageSizes: string): Promise<void> {
	const cacheKey = `${imageSizes}|${imageSrcset}`;
	let pendingDecode = preloadCache.get(cacheKey);
	if (!pendingDecode) {
		const image = new Image();
		image.fetchPriority = 'low';
		image.sizes = imageSizes;
		image.srcset = imageSrcset;
		pendingDecode = image.decode().catch(() => {
			preloadCache.delete(cacheKey);
		});
		preloadCache.set(cacheKey, pendingDecode);
	}
	return pendingDecode;
}
