export interface Photo {
	id: string;
	title: string;
	description?: string;
	/** Original pixel dimensions, used for layout before the image loads. */
	width: number;
	height: number;
	/** Dominant color, shown while the image loads. */
	color: string;
	/** Tiny (~12px) image as a data URI, shown blurred while the real one loads. */
	placeholder?: string;
	/** Has an HDR gain map, so it is served as gain-map JPEGs instead of AVIF. */
	hdr?: boolean;
	/** Optional direct URL for local placeholder photos (bypasses R2). */
	src?: string;
}

export interface Trip {
	slug: string;
	name: string;
	year: number;
	/** Id of the photo used on the catalogue card. */
	cover: string;
	photos: Photo[];
	/** Optional short editorial subtitle shown in the portfolio switcher. */
	tagline?: string;
	/** Marks local placeholder portfolios added for designing the multi-portfolio switcher. */
	isPlaceholder?: boolean;
}

/** Returns the trip's designated cover photo, falling back to its first photo if unset or missing. */
export function getCoverPhoto(trip: Trip): Photo | undefined {
	return trip.photos.find((photo) => photo.id === trip.cover) ?? trip.photos[0];
}

/** Returns up to `count` secondary non-cover photos used to render the stacked print deck behind a portfolio cover. */
export function getStackPhotos(trip: Trip, count = 2): Photo[] {
	const cover = getCoverPhoto(trip);
	if (!cover || count <= 0) return [];
	return trip.photos.filter((photo) => photo.id !== cover.id).slice(0, count);
}
