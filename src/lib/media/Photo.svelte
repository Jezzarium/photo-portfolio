<script lang="ts">
	import type { HTMLImgAttributes } from 'svelte/elements';
	import type { Photo, Trip } from '../content/types.ts';
	import { blurred, fallback, srcset } from './images.ts';

	/**
	 * A photo that shows its blurred placeholder (with a soft light sweep) until the
	 * real image has loaded, then fades the image in over it. The wrapper is the box:
	 * size it from the parent with `class`, and the image fills it. `preview` is an image that has
	 * already loaded (like the grid thumbnail of a photo being opened) to show instead of the blur.
	 *
	 * Loading is tracked in CSS, not component state: a listener in app.html sets `data-loaded` on
	 * every image as it arrives, so each one fades in by itself, even before the page's script has
	 * started, and a grid of them loading never makes Svelte do any work.
	 */
	let {
		trip,
		photo,
		sizes,
		class: className = '',
		style = '',
		eager = false,
		sweep = true,
		preview,
		...rest
	}: {
		trip: Trip;
		photo: Photo;
		sizes: string;
		class?: string;
		style?: string;
		eager?: boolean;
		sweep?: boolean;
		preview?: string;
	} & Omit<HTMLImgAttributes, 'src' | 'srcset' | 'sizes' | 'class' | 'style'> = $props();

	let placeholderBackground = $derived(preview ? `url("${preview}")` : blurred(photo));

	let previousPhotoKey: string | undefined;

	// In case an image somehow finished before the global load listener could see it, and clear
	// stale `data-loaded` if this `<Photo>` instance is reused for a different image.
	function markLoadedIfComplete(tripSlug: string, photoId: string) {
		const photoKey = `${tripSlug}/${photoId}`;
		return (img: HTMLImageElement) => {
			const swapped = previousPhotoKey !== undefined && previousPhotoKey !== photoKey;
			previousPhotoKey = photoKey;

			if (swapped || !img.complete || !img.naturalWidth) {
				img.removeAttribute('data-loaded');
			}

			let active = true;
			const revealWhenDecoded = () => {
				if (!active || !img.complete || !img.naturalWidth || img.hasAttribute('data-loaded')) {
					return;
				}
				const markLoaded = () => {
					if (active && img.complete && img.naturalWidth) {
						img.setAttribute('data-loaded', '');
					}
				};
				if (typeof img.decode === 'function') {
					img.decode().then(markLoaded, markLoaded);
				} else {
					markLoaded();
				}
			};

			if (swapped) {
				// Let the browser's srcset-selection microtask settle before checking `complete`.
				queueMicrotask(revealWhenDecoded);
			} else {
				revealWhenDecoded();
			}

			return () => {
				active = false;
			};
		};
	}
</script>

<span class={['photo', className]} {style} style:background-color={photo.color}>
	<img
		{@attach markLoadedIfComplete(trip.slug, photo.id)}
		src={fallback(trip, photo)}
		srcset={srcset(trip, photo)}
		{sizes}
		width={photo.width}
		height={photo.height}
		loading={eager ? 'eager' : 'lazy'}
		decoding="async"
		draggable="false"
		alt={photo.title}
		{...rest}
	/>
	{#if placeholderBackground}
		<span
			class="placeholder"
			style:background-image={placeholderBackground}
			aria-hidden="true"
		></span>
	{/if}
	{#if !preview && sweep && eager}
		<span class="sweep" aria-hidden="true"></span>
	{/if}
</span>

<style>
	.photo {
		position: relative;
		display: block;
		overflow: hidden;
		isolation: isolate;
	}

	img {
		position: relative;
		z-index: 1;
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		transition: opacity 500ms ease;
	}

	.placeholder {
		position: absolute;
		inset: 0;
		z-index: 0;
		background-size: cover;
		background-position: center;
		pointer-events: none;
	}

	/* Without JS the image is simply shown; with JS it waits to fade in over the placeholder. */
	:global(.js) img:not([data-loaded]) {
		opacity: 0;
	}

	/* Drop the placeholder completely once the image finishes fading in so zooming/transforming
	   never re-rasterises a hidden layer behind the opaque photo. */
	img[data-loaded] ~ .placeholder {
		display: none;
		transition: display 500ms allow-discrete;
	}

	/* A soft band of light drifting across the placeholder while an eager image loads. Only
	   `transform` animates, so it stays on the compositor. Staggered by the grid's --i. */
	.sweep {
		position: absolute;
		inset: 0;
		z-index: 2;
		background: linear-gradient(
			100deg,
			transparent 30%,
			rgb(255 255 255 / 0.16) 50%,
			transparent 70%
		);
		transform: translateX(-100%);
		animation: sweep 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite;
		animation-delay: calc(var(--i, 0) * 70ms);
		pointer-events: none;
	}

	/* Once the image is in, the sweep fades out and then goes for good (display: none stops its
	   animation and drops its layer). Without JS there's no fade-in to wait for, so no sweep. */
	img[data-loaded] ~ .sweep {
		opacity: 0;
		display: none;
		transition:
			opacity 300ms ease,
			display 300ms allow-discrete;
	}

	:global(html:not(.js)) .sweep,
	:global(html:not(.js)) .placeholder {
		display: none;
	}

	@keyframes sweep {
		to {
			transform: translateX(100%);
		}
	}
</style>
