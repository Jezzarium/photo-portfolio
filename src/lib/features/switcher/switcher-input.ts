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
/** Minimum wheel delta (px) required to count as intentional input. */
const WHEEL_DEADZONE_PX = 0.5;

/**
 * Minimum single-axis pixel delta (`DOM_DELTA_PIXEL`) treated as an immediate discrete mouse
 * wheel tick (e.g. Chrome/Edge ±100/±120, Firefox Linux ~±53).
 */
const DISCRETE_WHEEL_MIN_PX = 48;
/** Classic Windows/Linux Chromium pixel wheel step (`>= 96px`, e.g. ±100 or ±120). */
const DISCRETE_CLASSIC_STEP_MIN_PX = 96;
/** Maximum delta (px) difference between consecutive ticks considered the same notched step. */
const DISCRETE_REPEAT_TOLERANCE_PX = 1;
/** Minimum gap (ms) between non-classic `DOM_DELTA_PIXEL` discrete wheel ticks. */
const DISCRETE_MIN_INTERVAL_MS = 32;
/** Gap (ms) in a discrete wheel session after which even a slower/smaller tick is clearly new. */
const DISCRETE_SLOWDOWN_INTERVAL_MS = 70;

/**
 * Minimum single-axis delta (px) for an isolated slow macOS notched mouse wheel tick (macOS
 * acceleration can emit 4-20px as a single isolated event with no stream following).
 */
const ISOLATED_TICK_MIN_PX = 4;
/**
 * Confirmation window (ms) before committing a small isolated single-axis event as a mouse tick.
 * Safely exceeds two 60Hz trackpad frames (~33ms) so trackpad streams cancel it immediately.
 */
const ISOLATED_TICK_CONFIRM_MS = 40;

/** Accumulated continuous trackpad delta (px) required to commit one portfolio step. */
const TRACKPAD_STEP_THRESHOLD_PX = 45;
/** Idle gap (ms) after which wheel gesture state resets back to idle. */
const WHEEL_GESTURE_IDLE_MS = 160;
/**
 * Sliding window (ms) during which trailing trackpad inertia events stay suppressed.
 * Refreshed on each inertia frame (~8-60ms apart) and expires quickly when fingers lift.
 */
const TRACKPAD_MOMENTUM_WINDOW_MS = 100;
/** Multiplier + offset (px) above the decayed trough required to recognize a fresh swipe. */
const TRACKPAD_REBOUND_MULTIPLIER = 2;
const TRACKPAD_REBOUND_OFFSET_PX = 8;
/** Minimum opposite-direction delta (px) required to break momentum suppression on reversal. */
const REVERSE_CANCEL_MIN_PX = 4;
/** Minimum off-axis delta (px) required to switch locked axis mid-gesture on a trackpad. */
const AXIS_SWITCH_MIN_PX = 8;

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

type WheelAxis = 'x' | 'y';
type WheelGestureMode = 'idle' | 'discrete' | 'continuous';

export interface WheelStepperOptions {
	onStep: (delta: -1 | 1) => void;
	now?: () => number;
}

export interface WheelEventLike {
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	wheelDelta?: number;
	wheelDeltaX?: number;
	wheelDeltaY?: number;
}

function hasNotchedWheelDelta(event: WheelEventLike): boolean {
	const wheelDelta =
		Math.abs(event.deltaX) >= Math.abs(event.deltaY)
			? (event.wheelDeltaX ?? event.wheelDelta)
			: (event.wheelDeltaY ?? event.wheelDelta);
	return typeof wheelDelta === 'number' && wheelDelta !== 0 && wheelDelta % 120 === 0;
}

/**
 * Translates both discrete notched mouse-wheel ticks and continuous trackpad / precision-touchpad
 * wheel streams into clean ±1 portfolio steps:
 * - Discrete mouse ticks (`DOM_DELTA_LINE`, `DOM_DELTA_PAGE`, Windows/Linux pixel notches, and
 *   isolated macOS mouse notches) fire 1-tick = 1-step immediately without fighting active glides.
 * - Continuous trackpad streams accumulate to a gesture threshold, commit 1 step, and suppress
 *   trailing OS inertia until either inertia stops, direction reverses, or a fresh swipe rebounds.
 */
export class WheelStepper {
	#onStep: (delta: -1 | 1) => void;
	#now: () => number;

	#gestureMode: WheelGestureMode = 'idle';
	#lockedAxis: WheelAxis | null = null;
	#lastEventTimeMs = -Infinity;
	#lastDeltaAbsPx = 0;
	#lastDirection = 0;
	#accumulatedPx = 0;

	#isolatedTickTimer: ReturnType<typeof setTimeout> | undefined;
	#pendingIsolatedDirection: -1 | 1 | 0 = 0;

	// Trailing trackpad inertia filter state.
	#ignoreUntilMs = -Infinity;
	#suppressedDirection = 0;
	#peakDeltaAbs = 0;
	#lowestAfterPeak = Infinity;

	constructor(options: WheelStepperOptions) {
		this.#onStep = options.onStep;
		this.#now = options.now ?? (() => performance.now());
	}

	/** Clears all gesture timers, accumulators, and momentum suppression state. */
	reset(): void {
		clearTimeout(this.#isolatedTickTimer);
		this.#isolatedTickTimer = undefined;
		this.#pendingIsolatedDirection = 0;
		this.#gestureMode = 'idle';
		this.#lockedAxis = null;
		this.#lastEventTimeMs = -Infinity;
		this.#lastDeltaAbsPx = 0;
		this.#lastDirection = 0;
		this.#accumulatedPx = 0;
		this.#clearMomentum();
	}

	#suppressMomentum(nowMs: number, deltaAbsPx: number, direction: -1 | 1): void {
		this.#ignoreUntilMs = nowMs + TRACKPAD_MOMENTUM_WINDOW_MS;
		this.#suppressedDirection = direction;
		this.#peakDeltaAbs = deltaAbsPx;
		this.#lowestAfterPeak = Infinity;
	}

	#clearMomentum(): void {
		this.#ignoreUntilMs = -Infinity;
		this.#suppressedDirection = 0;
		this.#peakDeltaAbs = 0;
		this.#lowestAfterPeak = Infinity;
	}

	#shouldIgnoreMomentum(nowMs: number, deltaAbsPx: number, direction: -1 | 1): boolean {
		if (nowMs >= this.#ignoreUntilMs) return false;

		if (direction !== this.#suppressedDirection) {
			// Opposite-direction swipe cancels trailing inertia; ignore sub-threshold sensor jitter.
			if (deltaAbsPx >= REVERSE_CANCEL_MIN_PX) {
				this.#clearMomentum();
				return false;
			}
			return true;
		}

		if (deltaAbsPx < this.#peakDeltaAbs / 2) {
			this.#lowestAfterPeak = Math.min(this.#lowestAfterPeak, deltaAbsPx);
		}
		this.#peakDeltaAbs = Math.max(this.#peakDeltaAbs, deltaAbsPx);

		const isFreshSwipeRebound =
			deltaAbsPx >
			this.#lowestAfterPeak * TRACKPAD_REBOUND_MULTIPLIER + TRACKPAD_REBOUND_OFFSET_PX;
		if (isFreshSwipeRebound) {
			this.#clearMomentum();
			return false;
		}

		this.#ignoreUntilMs = nowMs + TRACKPAD_MOMENTUM_WINDOW_MS;
		return true;
	}

	#isDiscreteRepeat(
		event: WheelEventLike,
		rawMinor: number,
		absDominantPx: number,
		direction: -1 | 1,
		elapsedMs: number
	): boolean {
		if (rawMinor !== 0) return false;

		const isSameStep =
			Math.abs(absDominantPx - this.#lastDeltaAbsPx) <= DISCRETE_REPEAT_TOLERANCE_PX;
		const largerDelta = Math.max(absDominantPx, this.#lastDeltaAbsPx);
		const smallerDelta = Math.min(absDominantPx, this.#lastDeltaAbsPx);
		const ratio = smallerDelta >= DISCRETE_WHEEL_MIN_PX ? largerDelta / smallerDelta : 0;
		const isMultipleOfStep = ratio >= 1.9 && Math.abs(ratio - Math.round(ratio)) < 0.05;

		// Classic Windows/Linux notched wheels (±100, ±120, or zoomed equivalents with wheelDelta % 120 === 0).
		const isClassicStep =
			absDominantPx >= DISCRETE_WHEEL_MIN_PX &&
			(isSameStep || isMultipleOfStep) &&
			(absDominantPx >= DISCRETE_CLASSIC_STEP_MIN_PX ||
				hasNotchedWheelDelta(event) ||
				elapsedMs >= DISCRETE_MIN_INTERVAL_MS);
		if (isClassicStep) return true;

		// Larger discrete ticks spaced above trackpad frame cadence (e.g. Firefox pixel mode or accelerated macOS ticks).
		if (
			elapsedMs >= DISCRETE_MIN_INTERVAL_MS &&
			absDominantPx >= DISCRETE_WHEEL_MIN_PX &&
			(isSameStep || isMultipleOfStep || absDominantPx >= this.#lastDeltaAbsPx)
		) {
			return true;
		}

		// Consecutive slow macOS notched mouse ticks spaced at human detent intervals.
		if (
			elapsedMs >= ISOLATED_TICK_CONFIRM_MS &&
			absDominantPx >= ISOLATED_TICK_MIN_PX &&
			(isSameStep ||
				direction !== this.#lastDirection ||
				absDominantPx >= this.#lastDeltaAbsPx ||
				elapsedMs >= DISCRETE_SLOWDOWN_INTERVAL_MS)
		) {
			return true;
		}

		return false;
	}

	/**
	 * Processes a wheel event and returns `true` if the event should be consumed (`preventDefault`).
	 */
	handleWheel(event: WheelEventLike): boolean {
		const isLineOrPageMode = event.deltaMode !== 0;
		const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
		const unitScale =
			event.deltaMode === 1
				? WHEEL_LINE_HEIGHT_PX
				: event.deltaMode === 2
					? viewportHeight * WHEEL_PAGE_VIEWPORT_RATIO
					: 1;

		const nowMs = this.#now();
		const elapsedMs = nowMs - this.#lastEventTimeMs;

		if (elapsedMs > WHEEL_GESTURE_IDLE_MS) {
			clearTimeout(this.#isolatedTickTimer);
			this.#isolatedTickTimer = undefined;
			this.#pendingIsolatedDirection = 0;
			this.#gestureMode = 'idle';
			this.#lockedAxis = null;
			this.#accumulatedPx = 0;
			this.#lastDeltaAbsPx = 0;
			this.#lastDirection = 0;
		}

		const absX = Math.abs(event.deltaX);
		const absY = Math.abs(event.deltaY);
		let axis: WheelAxis;

		if (this.#gestureMode === 'continuous' && this.#lockedAxis !== null) {
			const lockedRaw = this.#lockedAxis === 'x' ? absX : absY;
			const otherRaw = this.#lockedAxis === 'x' ? absY : absX;
			if (otherRaw > lockedRaw * 2 && otherRaw * unitScale >= AXIS_SWITCH_MIN_PX) {
				this.#lockedAxis = this.#lockedAxis === 'x' ? 'y' : 'x';
				this.#accumulatedPx = 0;
				this.#clearMomentum();
			}
			axis = this.#lockedAxis;
		} else {
			axis = absX >= absY ? 'x' : 'y';
		}

		const rawDominant = axis === 'x' ? event.deltaX : event.deltaY;
		const rawMinor = axis === 'x' ? event.deltaY : event.deltaX;
		const dominantPx = rawDominant * unitScale;
		const absDominantPx = Math.abs(dominantPx);

		if (absDominantPx < WHEEL_DEADZONE_PX) {
			return this.#gestureMode === 'continuous';
		}

		const direction: -1 | 1 = dominantPx > 0 ? 1 : -1;

		// Line/page delta modes only come from discrete wheel devices.
		if (isLineOrPageMode) {
			clearTimeout(this.#isolatedTickTimer);
			this.#isolatedTickTimer = undefined;
			this.#pendingIsolatedDirection = 0;
			this.#clearMomentum();
			this.#gestureMode = 'discrete';
			this.#lockedAxis = null;
			this.#accumulatedPx = 0;
			this.#lastEventTimeMs = nowMs;
			this.#lastDeltaAbsPx = absDominantPx;
			this.#lastDirection = direction;
			this.#onStep(direction);
			return true;
		}

		// Pixel-mode classification: recognize discrete mouse wheel ticks vs. continuous streams.
		if (this.#gestureMode === 'idle') {
			if (this.#isolatedTickTimer !== undefined) {
				// A follow-up event arrived within the confirmation window -> continuous stream.
				clearTimeout(this.#isolatedTickTimer);
				this.#isolatedTickTimer = undefined;
				this.#pendingIsolatedDirection = 0;
				this.#gestureMode = 'continuous';
				this.#lockedAxis = axis;
			} else if (rawMinor === 0 && absDominantPx >= DISCRETE_WHEEL_MIN_PX) {
				// Immediate discrete tick (also safely commits frame 1 of a very fast trackpad flick
				// while priming momentum suppression in case a 60-120Hz stream follows).
				this.#gestureMode = 'discrete';
				this.#accumulatedPx = 0;
				this.#lastEventTimeMs = nowMs;
				this.#lastDeltaAbsPx = absDominantPx;
				this.#lastDirection = direction;
				this.#suppressMomentum(nowMs, absDominantPx, direction);
				this.#onStep(direction);
				return true;
			} else if (rawMinor === 0 && absDominantPx >= ISOLATED_TICK_MIN_PX) {
				// Could be a slow macOS notched mouse tick OR frame 1 of a trackpad swipe.
				// Hold briefly; if no second stream frame arrives within 40ms, commit as 1 mouse tick.
				this.#accumulatedPx = dominantPx;
				this.#pendingIsolatedDirection = direction;
				this.#lastEventTimeMs = nowMs;
				this.#lastDeltaAbsPx = absDominantPx;
				this.#lastDirection = direction;
				this.#isolatedTickTimer = setTimeout(() => {
					const stepDirection = this.#pendingIsolatedDirection;
					this.#isolatedTickTimer = undefined;
					this.#pendingIsolatedDirection = 0;
					this.#accumulatedPx = 0;
					this.#gestureMode = 'discrete';
					if (stepDirection !== 0) {
						this.#onStep(stepDirection);
					}
				}, ISOLATED_TICK_CONFIRM_MS);
				return true;
			} else {
				this.#gestureMode = 'continuous';
				this.#lockedAxis = axis;
			}
		} else if (this.#gestureMode === 'discrete') {
			if (this.#isDiscreteRepeat(event, rawMinor, absDominantPx, direction, elapsedMs)) {
				this.#lastEventTimeMs = nowMs;
				this.#lastDeltaAbsPx = absDominantPx;
				this.#lastDirection = direction;
				this.#accumulatedPx = 0;
				this.#suppressMomentum(nowMs, absDominantPx, direction);
				this.#onStep(direction);
				return true;
			}

			// Stream characteristics (frame-rate varying deltas or dual-axis) -> reclassify as continuous.
			this.#gestureMode = 'continuous';
			this.#lockedAxis = axis;
		}

		// Continuous trackpad / precision-touchpad stream.
		this.#lastEventTimeMs = nowMs;
		this.#lastDeltaAbsPx = absDominantPx;
		this.#lastDirection = direction;

		if (this.#shouldIgnoreMomentum(nowMs, absDominantPx, direction)) {
			return true;
		}

		if (this.#accumulatedPx !== 0 && Math.sign(this.#accumulatedPx) !== direction) {
			this.#accumulatedPx = 0;
		}
		this.#accumulatedPx += dominantPx;

		if (Math.abs(this.#accumulatedPx) >= TRACKPAD_STEP_THRESHOLD_PX) {
			const stepDirection: -1 | 1 = this.#accumulatedPx > 0 ? 1 : -1;
			this.#accumulatedPx = 0;
			this.#suppressMomentum(nowMs, absDominantPx, stepDirection);
			this.#onStep(stepDirection);
		}

		return true;
	}
}

/**
 * Creates non-reactive pointer drag, step-based wheel navigation, click-to-focus, and keyboard
 * navigation handlers for the portfolio switcher stage.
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
	let cachedStepPixels = DEFAULT_CARD_WIDTH_PX * STEP_WIDTH_RATIO;
	let pendingScrubPosition: number | null = null;
	let scrubRafId = 0;
	let windowPointerListenersAttached = false;

	function attachWindowPointerEndListeners(): void {
		if (windowPointerListenersAttached || typeof window === 'undefined') return;
		windowPointerListenersAttached = true;
		window.addEventListener('pointerup', onPointerEnd);
		window.addEventListener('pointercancel', onPointerEnd);
	}

	function detachWindowPointerEndListeners(): void {
		if (!windowPointerListenersAttached || typeof window === 'undefined') return;
		windowPointerListenersAttached = false;
		window.removeEventListener('pointerup', onPointerEnd);
		window.removeEventListener('pointercancel', onPointerEnd);
	}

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
		const pos = pendingScrubPosition;
		pendingScrubPosition = null;
		options.getController()?.scrub(pos);
	}

	const wheelStepper = new WheelStepper({
		onStep: (delta) => {
			if (hasDraggedHorizontally || options.getCardCount() <= 1) return;
			options.getController()?.step(delta);
		}
	});

	function getStepPixels(): number {
		const cardWidth = options.getCardWidth() || DEFAULT_CARD_WIDTH_PX;
		return Math.max(MIN_STEP_PIXELS, cardWidth * STEP_WIDTH_RATIO);
	}

	function onPointerDown(event: PointerEvent): void {
		const controller = options.getController();
		if (!controller || event.button !== 0) return;
		if (activePointerId !== null || !event.isPrimary) return;

		activePointerId = event.pointerId;
		attachWindowPointerEndListeners();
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
				wheelStepper.reset();
				options.getStageElement()?.setPointerCapture(event.pointerId);
				cachedStepPixels = getStepPixels();
				dragStartX = event.clientX;
				dragStartPosition = controller.getPosition();
				lastPointerX = event.clientX;
				lastPointerTimeMs = performance.now();
				hasDraggedHorizontally = true;
				options.onDraggingChange(true);
				return;
			}
			activePointerId = null;
			detachWindowPointerEndListeners();
			return;
		}

		const nowMs = performance.now();
		const elapsedMs = Math.max(MIN_POINTER_DELTA_MS, nowMs - lastPointerTimeMs);
		const pixelsPerCard = cachedStepPixels;
		const instantVelocity = -((event.clientX - lastPointerX) / pixelsPerCard) / (elapsedMs / 1000);
		pointerVelocityCardsPerSec =
			pointerVelocityCardsPerSec * POINTER_VELOCITY_SMOOTHING +
			instantVelocity * (1 - POINTER_VELOCITY_SMOOTHING);
		lastPointerX = event.clientX;
		lastPointerTimeMs = nowMs;

		pendingScrubPosition = dragStartPosition - deltaX / pixelsPerCard;
		if (!scrubRafId) {
			scrubRafId = requestAnimationFrame(flushPendingScrub);
		}
	}

	function onPointerEnd(event: PointerEvent): void {
		if (activePointerId !== event.pointerId) return;
		activePointerId = null;
		detachWindowPointerEndListeners();

		const stageEl = options.getStageElement();
		if (stageEl?.hasPointerCapture(event.pointerId)) {
			stageEl.releasePointerCapture(event.pointerId);
		}
		if (hasDraggedHorizontally) {
			if (pendingScrubPosition !== null) {
				const finalPos = pendingScrubPosition;
				cancelPendingScrub();
				options.getController()?.scrub(finalPos);
			} else {
				cancelPendingScrub();
			}
			suppressClickUntilMs = performance.now() + CLICK_SUPPRESSION_MS;
			options.getController()?.settle(pointerVelocityCardsPerSec);
		} else {
			cancelPendingScrub();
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
			if (hasDraggedHorizontally) {
				event.preventDefault();
				return;
			}

			if (wheelStepper.handleWheel(event)) {
				event.preventDefault();
			}
		}

		rootEl.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			activePointerId = null;
			dragAxisLock = null;
			hasDraggedHorizontally = false;
			detachWindowPointerEndListeners();
			cancelPendingScrub();
			wheelStepper.reset();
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
