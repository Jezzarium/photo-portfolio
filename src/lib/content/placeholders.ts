import type { Photo, Trip } from './types.ts';

const samplePhotos: Record<string, Photo> = {
	'harbour-at-dawn': {
		id: 'harbour-at-dawn',
		title: 'Harbour at dawn',
		description: 'Got there before the fishing boats left. The fog lifted about ten minutes later.',
		width: 1400,
		height: 933,
		color: '#d8dcd8',
		placeholder:
			'data:image/webp;base64,UklGRkAAAABXRUJQVlA4IDQAAADQAQCdASoMAAgABUB8JbACdAERFe0GwAD+miKZC67bfvgtRyx/wADmV/45xzfXlOIIcQAA',
		src: '/placeholders/harbour-at-dawn.jpg'
	},
	'temple-steps': {
		id: 'temple-steps',
		title: 'Temple steps',
		description: 'Counted 268 of them on the way up.',
		width: 933,
		height: 1400,
		color: '#584838',
		placeholder:
			'data:image/webp;base64,UklGRkQAAABXRUJQVlA4IDgAAADQAQCdASoIAAwABUB8JZQC7AEWTc1RwAD+zbgrgLT7GWUzAZfjBbOHgv++8AJ4blrjG/PyAwAAAA==',
		src: '/placeholders/temple-steps.jpg'
	},
	'night-market': {
		id: 'night-market',
		title: 'Night market',
		description: 'Steam, lanterns, and late-evening foot traffic.',
		width: 1400,
		height: 788,
		color: '#2c2927',
		placeholder:
			'data:image/webp;base64,UklGRiwAAABXRUJQVlA4ICAAAACwAQCdASoMAAcABUB8JaQAAuWuByoAAP7oDF/apoAAAA==',
		src: '/placeholders/night-market.jpg'
	},
	'window-seat': {
		id: 'window-seat',
		title: 'Window seat',
		description: 'Somewhere between two cities, nothing but quiet fields.',
		width: 1120,
		height: 1400,
		color: '#101828',
		placeholder:
			'data:image/webp;base64,UklGRkQAAABXRUJQVlA4IDgAAADQAQCdASoKAAwABUB8JQBOgCHhVpyAAAD8j5srT5SggP4KmPkvMrOf3lqXtTzUm0N6HhPIYQAAAA==',
		src: '/placeholders/window-seat.jpg'
	},
	'last-train': {
		id: 'last-train',
		title: 'Last train',
		description: 'Empty platforms right before midnight.',
		width: 1400,
		height: 1400,
		color: '#141414',
		placeholder:
			'data:image/webp;base64,UklGRkYAAABXRUJQVlA4IDoAAACwAQCdASoMAAwABUB8JZwAAe+ImIAAAP4W1w5MRAkij+LqjydiE0IPBPbVILKfJgXG8WEuZIKwFwgA',
		src: '/placeholders/last-train.jpg'
	}
};

function orderPhotos(ids: (keyof typeof samplePhotos)[]): Photo[] {
	return ids.map((id) => samplePhotos[id]);
}

/**
 * Placeholder portfolios appended after live R2 trips so the multi-portfolio switcher can be
 * explored and tuned while additional real portfolios are still being curated.
 */
export const placeholderTrips: Trip[] = [
	{
		slug: 'iceland-coast',
		name: 'Iceland Coast',
		year: 2025,
		tagline: 'Sea mist, quiet harbours, and pale morning light',
		cover: 'harbour-at-dawn',
		isPlaceholder: true,
		photos: orderPhotos(['harbour-at-dawn', 'window-seat', 'temple-steps', 'last-train', 'night-market'])
	},
	{
		slug: 'kyoto-trails',
		name: 'Kyoto Trails',
		year: 2025,
		tagline: 'Cedar staircases and stillness above the city',
		cover: 'temple-steps',
		isPlaceholder: true,
		photos: orderPhotos(['temple-steps', 'harbour-at-dawn', 'night-market', 'window-seat', 'last-train'])
	},
	{
		slug: 'after-hours',
		name: 'After Hours',
		year: 2024,
		tagline: 'Midnight platforms and sodium streetlights',
		cover: 'last-train',
		isPlaceholder: true,
		photos: orderPhotos(['last-train', 'night-market', 'window-seat', 'temple-steps', 'harbour-at-dawn'])
	},
	{
		slug: 'northern-rail',
		name: 'Northern Rail',
		year: 2024,
		tagline: 'Long passages watched through rain-flecked glass',
		cover: 'window-seat',
		isPlaceholder: true,
		photos: orderPhotos(['window-seat', 'last-train', 'harbour-at-dawn', 'temple-steps', 'night-market'])
	},
	{
		slug: 'lantern-district',
		name: 'Lantern District',
		year: 2023,
		tagline: 'Backstreets glowing long after dusk',
		cover: 'night-market',
		isPlaceholder: true,
		photos: orderPhotos(['night-market', 'last-train', 'temple-steps', 'harbour-at-dawn', 'window-seat'])
	}
];
