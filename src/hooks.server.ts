import { dev } from '$app/env';
import type { Handle } from '@sveltejs/kit/hooks';

/** Matches Safari on macOS and iOS/iPadOS (same UA check as `isSafari` in history.ts). */
function isSafariUserAgent(userAgent: string | null): boolean {
	return (
		!!userAgent &&
		/Safari\//.test(userAgent) &&
		!/(Chrome|CriOS|Chromium|Edg|OPR|FxiOS|Firefox|Android|SamsungBrowser)/i.test(userAgent)
	);
}

// SvelteKit renders HTML on the server and does not invoke Vite's `transformIndexHtml` hook,
// so in dev mode we inject the Anime.js Editor's docked boot script and module entry here.
// The editor is not loaded in Safari. Production builds never emit these tags.
export const handle: Handle = async ({ event, resolve }) => {
	const safari = isSafariUserAgent(event.request.headers.get('user-agent'));
	return resolve(event, {
		transformPageChunk:
			dev && !safari
				? ({ html }) =>
						html.replace(
							'</head>',
							`<script src="/__docked__/iframe.js"></script><script type="module" src="/src/lib/dev/editor-boot.ts"></script></head>`
						)
				: undefined
	});
};
