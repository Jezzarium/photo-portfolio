import { afterNavigate, goto } from '$app/navigation';

/** Keeps scroll restoration manual across SvelteKit navigations. Call once in the root layout. */
export function trackNavigationHistory(): void {
	if (typeof history !== 'undefined' && 'scrollRestoration' in history) {
		history.scrollRestoration = 'manual';
	}

	afterNavigate(() => {
		// WebKit scopes `history.scrollRestoration` per HistoryItem and initializes new `pushState`
		// entries to `'auto'`. Re-assert `'manual'` on every settled entry so native browser back
		// never snaps the gallery back to an older scroll offset while a photo is closing.
		if ('scrollRestoration' in history) {
			history.scrollRestoration = 'manual';
		}
	});
}

/**
 * Navigates up to `path` via normal SvelteKit navigation rather than `history.back()`, which
 * avoids corrupting iOS 26 Safari's Liquid Glass back/forward chrome.
 */
export function navigateUp(path: string): void {
	goto(path, { reset: false });
}
