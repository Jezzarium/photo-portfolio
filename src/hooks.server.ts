import { dev } from '$app/env';
import type { Handle } from '@sveltejs/kit/hooks';

// SvelteKit renders HTML on the server and does not invoke Vite's `transformIndexHtml` hook,
// so in dev mode we inject the Anime.js Editor's docked boot script and module entry here.
// Production builds never emit these tags.
export const handle: Handle = async ({ event, resolve }) => {
	return resolve(event, {
		transformPageChunk: dev
			? ({ html }) =>
					html.replace(
						'</head>',
						`<script src="/__docked__/iframe.js"></script><script type="module" src="/src/lib/dev/editor-boot.ts"></script></head>`
					)
			: undefined
	});
};
