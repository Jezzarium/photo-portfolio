import { ORIGIN } from '../media/images.ts';
import { placeholderTrips } from './placeholders.ts';
import type { Trip } from './types.ts';

export type { Photo, Trip } from './types.ts';

/** How long a server instance reuses the manifest before reading it again. */
const MANIFEST_TTL = 60_000;

let manifest: { at: number; trips: Promise<Trip[]> } | undefined;

function mergeWithPlaceholders(liveTrips: Trip[]): Trip[] {
	const liveSlugs = new Set(liveTrips.map((t) => t.slug));
	return [...liveTrips, ...placeholderTrips.filter((t) => !liveSlugs.has(t.slug))];
}

/** Every trip, newest first. Written to R2 by scripts/upload.ts. */
export function getTrips(): Promise<Trip[]> {
	if (!manifest || Date.now() - manifest.at > MANIFEST_TTL) {
		const trips = fetch(`${ORIGIN}/manifest.json`)
			.then(async (res) => {
				if (res.status === 404) return [];
				if (!res.ok) throw new Error(`Couldn't load the manifest (${res.status})`);
				return ((await res.json()) as { trips: Trip[] }).trips;
			})
			.catch(() => [] as Trip[])
			.then(mergeWithPlaceholders);
		manifest = { at: Date.now(), trips };
	}
	return manifest.trips;
}
