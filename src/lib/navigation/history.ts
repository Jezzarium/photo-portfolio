import { afterNavigate, goto } from '$app/navigation';
import { navigating } from '$app/state';

interface BrowserNavigationEntry {
	readonly url: string | null;
	readonly index: number;
}

interface BrowserNavigation {
	readonly currentEntry: BrowserNavigationEntry | null;
	readonly canGoBack: boolean;
	entries(): BrowserNavigationEntry[];
	back(): { committed?: Promise<unknown>; finished?: Promise<unknown> };
}

/** Safety timeout (ms) to release the back-step lock if a traversal is cancelled externally. */
const STEP_BACK_GUARD_TIMEOUT_MS = 1000;

/**
 * Fallback in-memory stack of paths visited in this browser tab since page load, used when the
 * Navigation API (`window.navigation`) is unavailable.
 */
let pathHistory: string[] = [];
let currentIndex = -1;
/** Path of an in-flight `replace: true` upward navigation so the fallback stack replaces in place. */
let pendingReplacePath: string | undefined;
/** Prevents rapid double-clicks / Escape taps from popping two history entries mid-transition. */
let isSteppingBack = false;
let stepBackResetTimer: ReturnType<typeof setTimeout> | undefined;

function getBrowserNavigation(): BrowserNavigation | undefined {
	if (typeof window === 'undefined') return undefined;
	const nav = (window as Window & { navigation?: BrowserNavigation }).navigation;
	return nav && typeof nav.entries === 'function' && typeof nav.back === 'function'
		? nav
		: undefined;
}

/**
 * Detects Safari on iOS, iPadOS (including desktop-mode UAs), and macOS.
 * Programmatic back traversal (`history.back()` / `navigation.back()`) corrupts iOS Safari's
 * Liquid Glass back/forward chrome, so Safari skips history back-stepping.
 */
export function isSafari(): boolean {
	if (typeof navigator === 'undefined') return false;
	const ua = navigator.userAgent;
	return (
		/Safari\//.test(ua) &&
		!/(Chrome|CriOS|Chromium|Edg|OPR|FxiOS|Firefox|Android|SamsungBrowser)/i.test(ua)
	);
}

function normalizePathname(path: string): string {
	return new URL(path, location.origin).pathname;
}

function clearStepBackGuard(): void {
	isSteppingBack = false;
	clearTimeout(stepBackResetTimer);
	stepBackResetTimer = undefined;
}

/**
 * Keeps scroll restoration manual and synchronizes the fallback tab history stack across
 * SvelteKit navigations. Call once in the root layout.
 */
export function trackNavigationHistory(): void {
	if (typeof history !== 'undefined' && 'scrollRestoration' in history) {
		history.scrollRestoration = 'manual';
	}

	afterNavigate((navigation) => {
		clearStepBackGuard();

		// WebKit scopes `history.scrollRestoration` per HistoryItem and initializes new `pushState`
		// entries to `'auto'`. Re-assert `'manual'` on every settled entry so native browser back
		// never snaps the gallery back to an older scroll offset while a photo is closing.
		if ('scrollRestoration' in history) {
			history.scrollRestoration = 'manual';
		}

		const { from, to } = navigation;
		if (!to) return;
		const destinationPath = to.url.pathname;

		if (navigation.type === 'popstate') {
			if (typeof navigation.delta === 'number') {
				currentIndex += navigation.delta;
			}
		} else if (
			pendingReplacePath === destinationPath ||
			(from?.params?.photo && to.params?.photo && from.params.trip === to.params.trip)
		) {
			// Paging between photos or replacing a deep-linked route updates the current slot in place.
			if (currentIndex >= 0) pathHistory[currentIndex] = destinationPath;
		} else if (navigation.type !== 'enter' && destinationPath !== pathHistory[currentIndex]) {
			pathHistory = pathHistory.slice(0, ++currentIndex);
			pathHistory[currentIndex] = destinationPath;
		}
		pendingReplacePath = undefined;

		// Lost track (initial load, or stepping back past the first entry after reload): reset here.
		if (pathHistory[currentIndex] !== destinationPath) {
			pathHistory = [destinationPath];
			currentIndex = 0;
		}
	});
}

/** Whether navigating up to `path` is equivalent to stepping back one browser history entry. */
export function cameFromPath(path: string): boolean {
	if (typeof window === 'undefined') return false;
	const targetPathname = normalizePathname(path);

	const nav = getBrowserNavigation();
	if (nav) {
		if (!nav.currentEntry || !nav.canGoBack) return false;
		const prevEntry = nav.entries()[nav.currentEntry.index - 1];
		if (!prevEntry?.url) return false;
		const prevUrl = new URL(prevEntry.url);
		return (
			prevUrl.origin === location.origin &&
			prevUrl.pathname === targetPathname &&
			prevUrl.search === '' &&
			prevUrl.hash === ''
		);
	}

	return pathHistory[currentIndex - 1] === targetPathname;
}

/**
 * Navigates up to `path`, stepping backward in browser history when `path` is the previous entry
 * so browser Back follows the site hierarchy instead of revisiting closed photos or trips.
 * Falls back to replacing the current entry when arriving via a deep link, and uses plain
 * SvelteKit navigation on Safari to avoid corrupting iOS Liquid Glass back/forward chrome.
 */
export function navigateUp(path: string, { reset = false }: { reset?: boolean } = {}): void {
	if (typeof window === 'undefined') return;
	if (isSafari()) {
		goto(path, { reset });
		return;
	}
	if (isSteppingBack || navigating.to) return;

	if (cameFromPath(path)) {
		isSteppingBack = true;
		clearTimeout(stepBackResetTimer);
		stepBackResetTimer = setTimeout(clearStepBackGuard, STEP_BACK_GUARD_TIMEOUT_MS);

		const nav = getBrowserNavigation();
		if (nav?.canGoBack) {
			const result = nav.back();
			result?.committed?.catch(() => clearStepBackGuard());
			result?.finished?.catch(() => clearStepBackGuard());
		} else {
			history.back();
		}
		return;
	}

	pendingReplacePath = normalizePathname(path);
	goto(path, { reset, replace: true });
}
