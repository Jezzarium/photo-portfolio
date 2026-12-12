const DARK_THEME_COLOR = '#0e0e0e';
const LIGHT_THEME_COLOR = '#edece9';
const DARK_THEME_META_SELECTOR = 'meta[name="theme-color"][media*="dark"]';
const LIGHT_THEME_META_SELECTOR = 'meta[name="theme-color"][media*="light"]';

/**
 * Keeps iOS Safari's floating address bar and top bar tint synchronized across live system
 * light/dark switches. Safari caches the old tint unless both the active `theme-color` meta tag
 * and the document body's background color are briefly nudged across an animation frame.
 *
 * Returns a cleanup callback that removes the media query listener.
 */
export function syncSafariThemeChrome(): () => void {
	const darkSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');

	const nudgeSafariChrome = () => {
		const isDark = darkSchemeQuery.matches;
		const themeColor = isDark ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
		const metaSelector = isDark ? DARK_THEME_META_SELECTOR : LIGHT_THEME_META_SELECTOR;
		const themeMeta = document.querySelector<HTMLMetaElement>(metaSelector);

		if (themeMeta) {
			themeMeta.setAttribute('content', '');
			requestAnimationFrame(() => themeMeta.setAttribute('content', themeColor));
		}

		document.body.style.backgroundColor = themeColor;
		requestAnimationFrame(() => {
			document.body.style.backgroundColor = '';
		});
	};

	darkSchemeQuery.addEventListener('change', nudgeSafariChrome);
	return () => darkSchemeQuery.removeEventListener('change', nudgeSafariChrome);
}
