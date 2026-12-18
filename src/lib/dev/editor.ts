import { isSafari } from '#lib/navigation/history.ts';

const enabled = import.meta.env.DEV && !isSafari();
let ready: Promise<unknown> | undefined;
let loaded = !enabled;

/** Returns true once the dev editor has finished initializing (always true in production and Safari). */
export function isEditorReady(): boolean {
	return loaded;
}

/**
 * Ensures the Anime.js Editor has initialized before creating animations in dev mode,
 * so every named animation, setter, and timeline registers cleanly on first paint.
 * Stripped completely from production builds.
 */
export function ensureEditor(): Promise<unknown> {
	if (!enabled) return Promise.resolve();
	return (ready ??= import('@animatorkit/editor').then((mod) => {
		loaded = true;
		return mod;
	}));
}
