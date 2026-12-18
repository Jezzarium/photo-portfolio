import { createContext } from 'svelte';

/** Opening handoff passed from the grid thumbnail to the photo viewer on click. */
export interface OpenedPhotoHandoff {
	id: string;
	preview?: string;
	fromKeyboard?: boolean;
}

/**
 * Coordinates shared-element hero flights between a trip's thumbnail grid and the photo viewer.
 * Scoped to the `[trip]` layout via Svelte context so state never leaks across SSR requests.
 */
export class GalleryHandoff {
	/** Photo id whose grid thumbnail is currently hidden while its viewer copy is in flight. */
	hiddenThumbId = $state<string | undefined>(undefined);

	/** Non-reactive one-shot handoff populated on grid→viewer navigation and consumed on viewer mount. */
	#openedPhoto: OpenedPhotoHandoff | undefined;

	/** Records the clicked grid photo and its already-loaded thumbnail URL before navigation. */
	setOpenedPhoto(photoId: string, previewSrc?: string, fromKeyboard = false): void {
		this.#openedPhoto = { id: photoId, preview: previewSrc, fromKeyboard };
	}

	/** Consumes the opening handoff once if it matches `photoId`, clearing it either way. */
	takeOpenedPhoto(photoId: string): OpenedPhotoHandoff | undefined {
		const match =
			this.#openedPhoto?.id === photoId
				? {
						id: photoId,
						preview: this.#openedPhoto.preview,
						fromKeyboard: this.#openedPhoto.fromKeyboard
					}
				: undefined;
		this.#openedPhoto = undefined;
		return match;
	}
}

export const [getGalleryHandoff, setGalleryHandoff] = createContext<GalleryHandoff>();

/** Finds the mounted grid thumbnail element for `photoId`, if present in the DOM. */
export function findThumbnailElement(photoId: string): HTMLElement | undefined {
	return (
		document.querySelector<HTMLElement>(`[data-thumb="${CSS.escape(photoId)}"] .thumb`) ??
		undefined
	);
}
