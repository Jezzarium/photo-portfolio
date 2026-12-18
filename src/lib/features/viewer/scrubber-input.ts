import { prefersReducedMotion, SpringValue, VelocityTracker } from '#lib/motion/physics.ts';
import type { ViewerPager } from './pager.ts';
import {
	SCRUBBER_PITCH_PX,
	applyScrubberThumbPose,
	computeScrubberLayout,
	findScrubberThumbAtOffset,
	type ScrubberThumbCache
} from './scrubber-layout.ts';

/** Horizontal movement (px) before a touch/press transitions from tap to continuous filmstrip scrub. */
const SCRUB_DRAG_THRESHOLD_PX = 5;
/** Window (ms) after pointer handling during which synthetic button clicks are suppressed. */
const CLICK_SUPPRESSION_MS = 280;
/** Snappy, nearly critically damped spring for opening/closing the centered thumbnail pocket. */
const POCKET_SPRING_RESPONSE_SECONDS = 0.24;
const POCKET_SPRING_DAMPING_FRACTION = 0.88;
/** Drag travel (px) per photo when scrubbing — matched closely to the packed thumbnail pitch for 1:1 tracking. */
const SCRUB_DRAG_PIXELS_PER_PHOTO = SCRUBBER_PITCH_PX;
/** Softens flick throw velocity on release so light releases land cleanly where aimed. */
const SCRUB_FLICK_DAMPING = 0.65;

export interface PhotoScrubberOptions {
	getInitialIndex: () => number;
	isBlocked?: () => boolean;
	onScrubStart?: () => void;
	onScrubbingChange: (scrubbing: boolean) => void;
}

export interface PhotoScrubberHandlers {
	/** Returns a Svelte `{@attach}` callback bound to the live `pager` and photo `count`. */
	attach: (pager: ViewerPager, count: number) => (root: HTMLElement) => () => void;
	/** Handles keyboard / assistive-tech activation on a thumbnail button. */
	onThumbClick: (event: MouseEvent, pager: ViewerPager, index: number) => void;
}

/**
 * Drives the iOS Photos–style mobile photo viewer filmstrip scrubber:
 * - Syncs continuously with `ViewerPager.subscribe()` at 60/120fps with zero Svelte re-renders.
 * - Tapping any thumbnail instantly switches the stage to that photo while the filmstrip glides.
 * - Dragging horizontally collapses the center pocket into a packed ribbon glued 1:1 to the thumb,
 *   scrubs across all trip photos with instant stage cuts (no swipe slide animation), and settles
 *   the filmstrip with velocity-based multi-photo flicks.
 */
export function createPhotoScrubber(options: PhotoScrubberOptions): PhotoScrubberHandlers {
	let suppressClickUntilMs = 0;

	function onThumbClick(event: MouseEvent, pager: ViewerPager, index: number): void {
		if (options.isBlocked?.() || performance.now() < suppressClickUntilMs) {
			event.preventDefault();
			return;
		}
		pager.jumpToPage(index);
	}

	function attach(pager: ViewerPager, count: number) {
		return (root: HTMLElement): (() => void) => {
			const thumbEls = Array.from(root.querySelectorAll<HTMLElement>('.scrubber-thumb'));
			const ringEls = thumbEls.map((el) => el.querySelector<HTMLElement>('.scrubber-ring'));
			const thumbCaches: ScrubberThumbCache[] = thumbEls.map(() => ({}));
			const tickEl = root.querySelector<HTMLElement>('.scrubber-tick');
			const itemCount = Math.min(count, thumbEls.length);

			let viewportWidth = root.clientWidth;
			let activePointerId: number | null = null;
			let pointerDownX = 0;
			let dragOriginX = 0;
			let dragOriginPosition = 0;
			let hasDragged = false;
			let velocityTracker = new VelocityTracker();
			let pendingScrubPosition: number | null = null;
			let scrubRafId = 0;

			function cancelPendingScrub(): void {
				if (scrubRafId) {
					cancelAnimationFrame(scrubRafId);
					scrubRafId = 0;
				}
				pendingScrubPosition = null;
			}

			function flushPendingScrub(): void {
				scrubRafId = 0;
				if (pendingScrubPosition === null) return;
				const nextPos = pendingScrubPosition;
				pendingScrubPosition = null;
				pager.scrubTo(nextPos);
			}

			function readPosition(): number {
				return Number.isFinite(pager.position) ? pager.position : options.getInitialIndex();
			}

			function render(): void {
				if (itemCount <= 0 || viewportWidth <= 0) return;

				const stripPosition = readPosition();
				const pocketOpen = pocketSpring.value;
				const poses = computeScrubberLayout(itemCount, stripPosition, pocketOpen, viewportWidth);

				for (let i = 0; i < itemCount; i++) {
					applyScrubberThumbPose(thumbEls[i], ringEls[i], poses[i], thumbCaches[i]);
				}

				if (tickEl) {
					const scrubVisibility = Math.max(0, 1 - pocketOpen);
					tickEl.style.opacity = (scrubVisibility * 0.55).toFixed(3);
					tickEl.style.transform = `translate3d(-50%, 0, 0) scale(${(0.5 + 0.5 * scrubVisibility).toFixed(3)})`;
				}
			}

			const pocketSpring = new SpringValue(
				1,
				POCKET_SPRING_RESPONSE_SECONDS,
				POCKET_SPRING_DAMPING_FRACTION,
				render
			);

			function setPocket(target: 0 | 1): void {
				if (prefersReducedMotion()) {
					pocketSpring.set(target);
				} else {
					pocketSpring.to(target);
				}
			}

			function attachWindowEndListeners(): void {
				window.addEventListener('pointerup', onPointerEnd);
				window.addEventListener('pointercancel', onPointerEnd);
			}

			function detachWindowEndListeners(): void {
				window.removeEventListener('pointerup', onPointerEnd);
				window.removeEventListener('pointercancel', onPointerEnd);
			}

			function onPointerDown(event: PointerEvent): void {
				if (
					event.button !== 0 ||
					!event.isPrimary ||
					activePointerId !== null ||
					itemCount <= 1 ||
					options.isBlocked?.()
				) {
					return;
				}

				activePointerId = event.pointerId;
				pointerDownX = event.clientX;
				dragOriginX = event.clientX;
				dragOriginPosition = pager.position;
				hasDragged = false;
				velocityTracker = new VelocityTracker();
				velocityTracker.add(performance.now(), event.clientX, event.clientY);
				attachWindowEndListeners();
			}

			function onPointerMove(event: PointerEvent): void {
				if (activePointerId !== event.pointerId) return;

				const nowMs = performance.now();
				velocityTracker.add(nowMs, event.clientX, event.clientY);

				if (!hasDragged) {
					if (options.isBlocked?.()) {
						activePointerId = null;
						detachWindowEndListeners();
						return;
					}
					if (Math.abs(event.clientX - pointerDownX) < SCRUB_DRAG_THRESHOLD_PX) return;
					hasDragged = true;
					pager.beginScrub();
					options.onScrubStart?.();
					dragOriginX = event.clientX;
					dragOriginPosition = pager.position;
					root.setPointerCapture(event.pointerId);
					options.onScrubbingChange(true);
					setPocket(0);
					return;
				}

				const deltaX = event.clientX - dragOriginX;
				pendingScrubPosition = dragOriginPosition - deltaX / SCRUB_DRAG_PIXELS_PER_PHOTO;
				if (!scrubRafId) {
					scrubRafId = requestAnimationFrame(flushPendingScrub);
				}
			}

			function onPointerEnd(event: PointerEvent): void {
				if (activePointerId !== event.pointerId) return;
				activePointerId = null;
				detachWindowEndListeners();

				if (root.hasPointerCapture(event.pointerId)) {
					root.releasePointerCapture(event.pointerId);
				}

				suppressClickUntilMs = performance.now() + CLICK_SUPPRESSION_MS;

				if (hasDragged) {
					if (pendingScrubPosition !== null) {
						const finalPos = pendingScrubPosition;
						cancelPendingScrub();
						pager.scrubTo(finalPos);
					} else {
						cancelPendingScrub();
					}
					const velocityPagesPerSec =
						event.type === 'pointercancel'
							? 0
							: (-velocityTracker.getVelocity(performance.now()).x /
									SCRUB_DRAG_PIXELS_PER_PHOTO) *
								SCRUB_FLICK_DAMPING;
					pager.releaseScrub(velocityPagesPerSec);
					setPocket(1);
					options.onScrubbingChange(false);
				} else if (event.type === 'pointerup' && itemCount > 0 && !options.isBlocked?.()) {
					const rect = root.getBoundingClientRect();
					const isInsideRoot =
						event.clientX >= rect.left &&
						event.clientX <= rect.right &&
						event.clientY >= rect.top &&
						event.clientY <= rect.bottom;
					if (isInsideRoot) {
						const localX = event.clientX - (rect.left + rect.width / 2);
						const hitIndex = findScrubberThumbAtOffset(
							localX,
							itemCount,
							pager.position,
							pocketSpring.value
						);
						if (hitIndex >= 0) {
							pager.jumpToPage(hitIndex);
						}
					}
				}

				hasDragged = false;
			}

			const resizeObserver = new ResizeObserver(() => {
				viewportWidth = root.clientWidth;
				if (viewportWidth > 0) {
					render();
				}
			});
			resizeObserver.observe(root);

			root.addEventListener('pointerdown', onPointerDown);
			root.addEventListener('pointermove', onPointerMove);
			root.addEventListener('pointerup', onPointerEnd);
			root.addEventListener('pointercancel', onPointerEnd);

			const unsubscribePager = pager.subscribe(render);
			render();

			return () => {
				cancelPendingScrub();
				detachWindowEndListeners();
				pocketSpring.stop();
				resizeObserver.disconnect();
				unsubscribePager();
				root.removeEventListener('pointerdown', onPointerDown);
				root.removeEventListener('pointermove', onPointerMove);
				root.removeEventListener('pointerup', onPointerEnd);
				root.removeEventListener('pointercancel', onPointerEnd);
				options.onScrubbingChange(false);
			};
		};
	}

	return {
		attach,
		onThumbClick
	};
}
