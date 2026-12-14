import { prefersReducedMotion, SpringValue, VelocityTracker } from '#lib/motion/physics.ts';
import {
	SCRUBBER_PITCH_PX,
	applyScrubberThumbPose,
	computeScrubberLayout,
	findScrubberThumbAtOffset
} from './scrubber-layout.ts';
import type { SwitcherController } from './switcher-animations.ts';

/** Horizontal movement (px) before a touch/press transitions from tap to continuous filmstrip scrub. */
const SCRUB_DRAG_THRESHOLD_PX = 5;
/** Window (ms) after pointer handling during which synthetic button clicks are suppressed. */
const CLICK_SUPPRESSION_MS = 280;
/** Snappy, nearly critically damped spring for opening/closing the centered thumbnail pocket. */
const POCKET_SPRING_RESPONSE_SECONDS = 0.26;
const POCKET_SPRING_DAMPING_FRACTION = 0.88;
/**
 * Drag travel (px) per portfolio when scrubbing — slightly wider than the visual pitch so thumb
 * scrubbing across a curated set of portfolios feels calm and deliberate rather than twitchy.
 */
const SCRUB_DRAG_PIXELS_PER_PORTFOLIO = Math.round(SCRUBBER_PITCH_PX * 1.35);
/** Softens flick throw velocity on release so light releases land cleanly where aimed. */
const SCRUB_FLICK_DAMPING = 0.65;

export interface ScrubberOptions {
	getInitialIndex: () => number;
	onScrubbingChange: (scrubbing: boolean) => void;
}

export interface ScrubberHandlers {
	/** Returns a Svelte `{@attach}` callback bound to the live `controller` and `count`. */
	attach: (controller: SwitcherController | undefined, count: number) => (root: HTMLElement) => () => void;
	/** Handles keyboard / assistive-tech activation on a thumbnail button. */
	onThumbClick: (event: MouseEvent, controller: SwitcherController | undefined, index: number) => void;
}

/**
 * Drives the iOS Photos–style mobile thumbnail scrubber:
 * - Syncs continuously with `SwitcherController.subscribe()` at 60/120fps with zero Svelte re-renders.
 * - Tapping any thumbnail glides straight to that portfolio using exact geometric hit-testing.
 * - Dragging horizontally collapses the center pocket into a uniform ribbon glued 1:1 to the thumb,
 *   scrubs across all portfolios in real time, and settles with velocity-based multi-portfolio flicks.
 */
export function createScrubber(options: ScrubberOptions): ScrubberHandlers {
	let suppressClickUntilMs = 0;

	function onThumbClick(
		event: MouseEvent,
		controller: SwitcherController | undefined,
		index: number
	): void {
		if (performance.now() < suppressClickUntilMs) {
			event.preventDefault();
			return;
		}
		controller?.goTo(index);
	}

	function attach(controller: SwitcherController | undefined, count: number) {
		return (root: HTMLElement): (() => void) => {
			const thumbEls = Array.from(root.querySelectorAll<HTMLElement>('.scrubber-thumb'));
			const ringEls = thumbEls.map((el) => el.querySelector<HTMLElement>('.scrubber-ring'));
			const tickEl = root.querySelector<HTMLElement>('.scrubber-tick');
			const itemCount = Math.min(count, thumbEls.length);

			let viewportWidth = root.clientWidth;
			let activePointerId: number | null = null;
			let pointerDownX = 0;
			let dragOriginX = 0;
			let dragOriginPosition = 0;
			let hasDragged = false;
			let velocityTracker = new VelocityTracker();

			function readPosition(): number {
				return controller?.getPosition() ?? options.getInitialIndex();
			}

			function render(): void {
				if (itemCount <= 0 || viewportWidth <= 0) return;

				const stripPosition = readPosition();
				const pocketOpen = pocketSpring.value;
				const poses = computeScrubberLayout(itemCount, stripPosition, pocketOpen, viewportWidth);

				for (let i = 0; i < itemCount; i++) {
					applyScrubberThumbPose(thumbEls[i], ringEls[i], poses[i]);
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

			function onPointerDown(event: PointerEvent): void {
				if (!controller || event.button !== 0 || itemCount <= 1) return;

				activePointerId = event.pointerId;
				pointerDownX = event.clientX;
				dragOriginX = event.clientX;
				dragOriginPosition = controller.getPosition();
				hasDragged = false;
				velocityTracker = new VelocityTracker();
				velocityTracker.add(performance.now(), event.clientX, event.clientY);
			}

			function onPointerMove(event: PointerEvent): void {
				if (activePointerId !== event.pointerId || !controller) return;

				const nowMs = performance.now();
				velocityTracker.add(nowMs, event.clientX, event.clientY);

				if (!hasDragged) {
					if (Math.abs(event.clientX - pointerDownX) < SCRUB_DRAG_THRESHOLD_PX) return;
					hasDragged = true;
					dragOriginX = event.clientX;
					dragOriginPosition = controller.getPosition();
					root.setPointerCapture(event.pointerId);
					options.onScrubbingChange(true);
					setPocket(0);
					return;
				}

				const deltaX = event.clientX - dragOriginX;
				controller.scrub(dragOriginPosition - deltaX / SCRUB_DRAG_PIXELS_PER_PORTFOLIO, {
					pinDetails: true
				});
			}

			function onPointerEnd(event: PointerEvent): void {
				if (activePointerId !== event.pointerId) return;
				activePointerId = null;

				if (root.hasPointerCapture(event.pointerId)) {
					root.releasePointerCapture(event.pointerId);
				}

				suppressClickUntilMs = performance.now() + CLICK_SUPPRESSION_MS;

				if (hasDragged) {
					const velocityCardsPerSec =
						event.type === 'pointercancel'
							? 0
							: (-velocityTracker.getVelocity(performance.now()).x /
									SCRUB_DRAG_PIXELS_PER_PORTFOLIO) *
								SCRUB_FLICK_DAMPING;
					controller?.settle(velocityCardsPerSec, {
						maxThrowCards: Math.max(1, itemCount - 1),
						pinDetails: true
					});
					setPocket(1);
					options.onScrubbingChange(false);
				} else if (event.type === 'pointerup' && controller && itemCount > 0) {
					const rect = root.getBoundingClientRect();
					const localX = event.clientX - (rect.left + rect.width / 2);
					const hitIndex = findScrubberThumbAtOffset(
						localX,
						itemCount,
						controller.getPosition(),
						pocketSpring.value
					);
					if (hitIndex >= 0) {
						controller.goTo(hitIndex);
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

			const unsubscribeController = controller?.subscribe(render);
			render();

			return () => {
				pocketSpring.stop();
				resizeObserver.disconnect();
				unsubscribeController?.();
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
