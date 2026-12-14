import { afterNavigate, goto } from '$app/navigation';

/**
 * In-memory stack of paths visited in this browser tab since page load.
 * Stepping "up" (closing a photo or leaving a trip) calls `history.back()` when the parent
 * route is the previous entry, keeping browser back/forward aligned with the site's back button.
 */
let pathHistory: string[] = [];
let currentIndex = -1;

/** Keeps the path stack synchronized with SvelteKit navigations. Call once in the root layout. */
export function trackNavigationHistory(): void {
	if (typeof history !== 'undefined' && 'scrollRestoration' in history) {
		history.scrollRestoration = 'manual';
	}

	afterNavigate((navigation) => {
		// WebKit scopes `history.scrollRestoration` per HistoryItem and initializes new `pushState`
		// entries to `'auto'`. Re-assert `'manual'` on every settled entry so `history.back()`
		// never snaps the gallery back to an older scroll offset while a photo is closing.
		if ('scrollRestoration' in history) {
			history.scrollRestoration = 'manual';
		}

		const { from, to } = navigation;
		if (!to) return;
		const destinationPath = to.url.pathname;

		if (navigation.type === 'popstate') {
			currentIndex += navigation.delta;
		} else if (
			from?.params?.photo &&
			to.params?.photo &&
			from.params.trip === to.params.trip
		) {
			// Paging between photos in the same trip replaces the current entry rather than pushing.
			pathHistory[currentIndex] = destinationPath;
		} else if (navigation.type !== 'enter' && destinationPath !== pathHistory[currentIndex]) {
			pathHistory = pathHistory.slice(0, ++currentIndex);
			pathHistory[currentIndex] = destinationPath;
		}

		// Lost track (initial load, or stepping back past the first entry after reload): reset here.
		if (pathHistory[currentIndex] !== destinationPath) {
			pathHistory = [destinationPath];
			currentIndex = 0;
		}
	});
}

/** Whether navigating up to `path` is equivalent to stepping back one history entry. */
export function cameFromPath(path: string): boolean {
	return pathHistory[currentIndex - 1] === path;
}

/** Navigates up to `path`, stepping back through browser history if that's where we came from. */
export function navigateUp(path: string): void {
	if (cameFromPath(path)) history.back();
	else goto(path, { reset: false });
}
