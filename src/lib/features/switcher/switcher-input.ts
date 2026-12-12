import { DEFAULT_CARD_WIDTH_PX } from './card-layout.ts';
import type { SwitcherController } from './switcher-animations.ts';

/** Ratio of card width that corresponds to dragging one full card slot. */
const STEP_WIDTH_RATIO = 0.96;
/** Minimum drag distance (px) for one card slot on narrow viewports. */
const MIN_STEP_PIXELS = 140;
/** Minimum pointer travel (px) before locking a gesture to horizontal drag vs. vertical scroll. */
const DRAG_LOCK_THRESHOLD_PX = 6;
/** Floor for pointer sample delta (ms) to prevent division spikes on coalesced events. */
const MIN_POINTER_DELTA_MS = 4;
/** Exponential smoothing weight applied to the previous pointer velocity estimate. */
const POINTER_VELOCITY_SMOOTHING = 0.65;
/** Window (ms) after a drag ends during which synthetic link clicks are ignored. */
const CLICK_SUPPRESSION_MS = 260;

/** Approximate pixel height of one line-mode wheel tick (`WheelEvent.DOM_DELTA_LINE`). */
const WHEEL_LINE_HEIGHT_PX = 28;
/** Fraction of viewport height representing one page-mode wheel tick (`DOM_DELTA_PAGE`). */
const WHEEL_PAGE_VIEWPORT_RATIO = 0.8;
/** Minimum wheel delta (px) required to engage scrubbing. */
const WHEEL_DEADZONE_PX = 0.5;
/** Wheel scrub sensitivity divisor relative to one card step. */
const WHEEL_STEP_MULTIPLIER = 1.15;
/** Floor for wheel event delta (ms) when estimating wheel velocity. */
const MIN_WHEEL_DELTA_MS = 8;
/** Maximum gap (ms) between wheel events considered part of the same continuous gesture. */
const WHEEL_CONTINUITY_WINDOW_MS = 160;
/** Exponential smoothing weight applied to the previous wheel velocity estimate. */
const WHEEL_VELOCITY_SMOOTHING = 0.6;
/** Idle timeout (ms) after the last wheel tick before gliding to the nearest card. */
const WHEEL_SETTLE_DELAY_MS = 130;
/** Scales wheel release velocity down so trackpad inertia settles crisply without overshooting. */
const WHEEL_SETTLE_VELOCITY_SCALE = 0.35;

export interface SwitcherInputOptions {
	getController: () => SwitcherController | undefined;
	getStageElement: () => HTMLElement | undefined;
	getCardWidth: () => number;
	getCardCount: () => number;
	getActiveIndex: () => number;
	onDraggingChange: (dragging: boolean) => void;
	onActivateCurrent: () => void;
}

export interface SwitcherInputHandlers {
	onPointerDown: (event: PointerEvent) => void;
	onPointerMove: (event: PointerEvent) => void;
	onPointerEnd: (event: PointerEvent) => void;
	onCardClick: (event: MouseEvent, cardIndex: number) => void;
	onKeyDown: (event: KeyboardEvent) => void;
	/** Svelte `{@attach}` callback that binds a non-passive wheel listener and cleans it up. */
	attachWheel: (rootEl: HTMLElement) => () => void;
}

function isEditableElement(target: HTMLElement | null): boolean {
	return (
		target !== null &&
		(target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
	);
}

/**
 * Creates non-reactive pointer drag, wheel scrubbing, click-to-focus, and keyboard navigation
 * handlers for the portfolio switcher stage.
 */
export function createSwitcherInput(options: SwitcherInputOptions): SwitcherInputHandlers {
	// Pointer drag state is kept outside Svelte state so pointermove never triggers re-renders.
	let activePointerId: number | null = null;
	let dragStartX = 0;
	let dragStartY = 0;
	let dragStartPosition = 0;
	let dragAxisLock: 'x' | 'y' | null = null;
	let hasDraggedHorizontally = false;
	let lastPointerX = 0;
	let lastPointerTimeMs = 0;
	let pointerVelocityCardsPerSec = 0;
	let suppressClickUntilMs = 0;

	let wheelSettleTimer: ReturnType<typeof setTimeout> | undefined;
	let wheelVelocityCardsPerSec = 0;
	let lastWheelTimeMs = 0;

	function getStepPixels(): number {
		const cardWidth = options.getCardWidth() || DEFAULT_CARD_WIDTH_PX;
		return Math.max(MIN_STEP_PIXELS, cardWidth * STEP_WIDTH_RATIO);
	}

	function onPointerDown(event: PointerEvent): void {
		const controller = options.getController();
		if (!controller || event.button !== 0) return;

		activePointerId = event.pointerId;
		dragStartX = event.clientX;
		dragStartY = event.clientY;
		dragStartPosition = controller.getPosition();
		dragAxisLock = null;
		hasDraggedHorizontally = false;
		lastPointerX = event.clientX;
		lastPointerTimeMs = performance.now();
		pointerVelocityCardsPerSec = 0;
	}

	function onPointerMove(event: PointerEvent): void {
		const controller = options.getController();
		if (activePointerId !== event.pointerId || !controller) return;

		const deltaX = event.clientX - dragStartX;
		const deltaY = event.clientY - dragStartY;

		if (!dragAxisLock) {
			if (Math.hypot(deltaX, deltaY) < DRAG_LOCK_THRESHOLD_PX) return;
			dragAxisLock = Math.abs(deltaX) >= Math.abs(deltaY) ? 'x' : 'y';
			if (dragAxisLock === 'x') {
				options.getStageElement()?.setPointerCapture(event.pointerId);
				dragStartX = event.clientX;
				dragStartPosition = controller.getPosition();
				lastPointerX = event.clientX;
				lastPointerTimeMs = performance.now();
				hasDraggedHorizontally = true;
				options.onDraggingChange(true);
				return;
			}
			activePointerId = null;
			return;
		}

		const nowMs = performance.now();
		const elapsedMs = Math.max(MIN_POINTER_DELTA_MS, nowMs - lastPointerTimeMs);
		const pixelsPerCard = getStepPixels();
		const instantVelocity = -((event.clientX - lastPointerX) / pixelsPerCard) / (elapsedMs / 1000);
		pointerVelocityCardsPerSec =
			pointerVelocityCardsPerSec * POINTER_VELOCITY_SMOOTHING +
			instantVelocity * (1 - POINTER_VELOCITY_SMOOTHING);
		lastPointerX = event.clientX;
		lastPointerTimeMs = nowMs;

		controller.scrub(dragStartPosition - deltaX / pixelsPerCard);
	}

	function onPointerEnd(event: PointerEvent): void {
		if (activePointerId !== event.pointerId) return;
		activePointerId = null;

		const stageEl = options.getStageElement();
		if (stageEl?.hasPointerCapture(event.pointerId)) {
			stageEl.releasePointerCapture(event.pointerId);
		}
		if (hasDraggedHorizontally) {
			suppressClickUntilMs = performance.now() + CLICK_SUPPRESSION_MS;
			options.getController()?.settle(pointerVelocityCardsPerSec);
		}

		options.onDraggingChange(false);
		dragAxisLock = null;
		hasDraggedHorizontally = false;
	}

	function onCardClick(event: MouseEvent, cardIndex: number): void {
		if (performance.now() < suppressClickUntilMs) {
			event.preventDefault();
			return;
		}
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

		const controller = options.getController();
		const activeIndex = options.getActiveIndex();
		const targetIndex = controller?.getTargetIndex() ?? activeIndex;
		if (cardIndex !== activeIndex || cardIndex !== targetIndex) {
			event.preventDefault();
			controller?.goTo(cardIndex);
		}
	}

	function onKeyDown(event: KeyboardEvent): void {
		const controller = options.getController();
		if (!controller) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		const target = event.target as HTMLElement | null;
		if (isEditableElement(target)) return;

		if (event.key === 'ArrowRight') {
			event.preventDefault();
			controller.step(1);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			controller.step(-1);
		} else if (event.key === 'Home') {
			event.preventDefault();
			controller.goTo(0);
		} else if (event.key === 'End') {
			event.preventDefault();
			controller.goTo(options.getCardCount() - 1);
		} else if (event.key === 'Enter' && target === document.body && options.getCardCount() > 0) {
			event.preventDefault();
			options.onActivateCurrent();
		}
	}

	function attachWheel(rootEl: HTMLElement): () => void {
		function onWheel(event: WheelEvent): void {
			const controller = options.getController();
			if (!controller || options.getCardCount() <= 1) return;
			// Ignore pinch-zoom gestures.
			if (event.ctrlKey) return;

			const unitScale =
				event.deltaMode === 1
					? WHEEL_LINE_HEIGHT_PX
					: event.deltaMode === 2
						? window.innerHeight * WHEEL_PAGE_VIEWPORT_RATIO
						: 1;
			const dominantDeltaPx =
				(Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY) *
				unitScale;
			if (Math.abs(dominantDeltaPx) < WHEEL_DEADZONE_PX) return;

			event.preventDefault();

			const deltaCards = dominantDeltaPx / (getStepPixels() * WHEEL_STEP_MULTIPLIER);
			const nowMs = performance.now();
			const elapsedMs = Math.max(MIN_WHEEL_DELTA_MS, nowMs - lastWheelTimeMs);
			if (elapsedMs < WHEEL_CONTINUITY_WINDOW_MS) {
				const instantVelocity = deltaCards / (elapsedMs / 1000);
				wheelVelocityCardsPerSec =
					wheelVelocityCardsPerSec * WHEEL_VELOCITY_SMOOTHING +
					instantVelocity * (1 - WHEEL_VELOCITY_SMOOTHING);
			} else {
				wheelVelocityCardsPerSec = 0;
			}
			lastWheelTimeMs = nowMs;

			controller.scrub(controller.getPosition() + deltaCards);

			clearTimeout(wheelSettleTimer);
			wheelSettleTimer = setTimeout(() => {
				options.getController()?.settle(wheelVelocityCardsPerSec * WHEEL_SETTLE_VELOCITY_SCALE);
				wheelVelocityCardsPerSec = 0;
			}, WHEEL_SETTLE_DELAY_MS);
		}

		rootEl.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			clearTimeout(wheelSettleTimer);
			rootEl.removeEventListener('wheel', onWheel);
		};
	}

	return {
		onPointerDown,
		onPointerMove,
		onPointerEnd,
		onCardClick,
		onKeyDown,
		attachWheel
	};
}
