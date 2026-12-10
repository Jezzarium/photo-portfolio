let ready: Promise<unknown> | undefined;

/**
 * Ensures the Anime.js Editor has initialized before creating animations in dev mode,
 * so every named animation, setter, and timeline registers cleanly on first paint.
 * Stripped completely from production builds.
 */
export function ensureEditor(): Promise<unknown> {
	if (!import.meta.env.DEV) return Promise.resolve();
	return (ready ??= import('@animatorkit/editor'));
}
