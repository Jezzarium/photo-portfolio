let ready: Promise<unknown> | undefined;
let loaded = !import.meta.env.DEV;

/** Returns true once the dev editor has finished initializing (always true in production). */
export function isEditorReady(): boolean {
	return loaded;
}

/**
 * Ensures the Anime.js Editor has initialized before creating animations in dev mode,
 * so every named animation, setter, and timeline registers cleanly on first paint.
 * Stripped completely from production builds.
 */
export function ensureEditor(): Promise<unknown> {
	if (!import.meta.env.DEV) return Promise.resolve();
	return (ready ??= import('@animatorkit/editor').then((mod) => {
		loaded = true;
		return mod;
	}));
}
