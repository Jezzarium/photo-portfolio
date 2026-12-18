import { spring as animeSpring, type Spring } from 'animejs';
import type { ElementTransform } from './dom-geometry.ts';
import type { Point } from './math.ts';

/** Stop sampling a CSS spring once its decay envelope falls within 0.2% of the target. */
const SETTLE_THRESHOLD = 0.002;
/** Number of segments used to approximate the analytical spring curve as CSS `linear()`. */
const CURVE_SAMPLES = 60;

/** Step size (seconds) when scanning backward to find when a spring flight visually lands. */
const LANDING_STEP_SECONDS = 0.01;
/** Distance (px) below which a spring flight is visually indistinguishable from its target. */
const LANDING_PIXEL_THRESHOLD = 0.5;

/** Sliding time window (ms) over which pointer velocity is estimated. */
const SAMPLE_WINDOW_MS = 100;
/** If the pointer stopped moving for longer than this before release, treat velocity as zero. */
const STALE_HOLD_MS = 50;
const MIN_SAMPLE_SPAN_MS = 1;

/** Fixed integration substep (seconds) to keep the real-time spring numerically stable. */
const SUBSTEP_SECONDS = 0.004;
/** Maximum frame delta (ms) integrated in one tick so background-tab stalls don't explode. */
const MAX_FRAME_MS = 64;
/** Snap to target once both remaining distance and velocity fall below these tolerances. */
const POSITION_EPSILON = 5e-4;
const VELOCITY_EPSILON = 0.01;

/**
 * Bakes analytical spring physics into a CSS `linear()` easing curve so transitions run on the
 * compositor (zero JS per frame) while preserving spring feel.
 *
 * Parameters follow SwiftUI's `.spring(response:dampingFraction:)`:
 * - `responseSeconds`: natural oscillation period in seconds (smaller = snappier)
 * - `dampingFraction`: damping ratio (`1` = critically damped, `~0.7` = gentle overshoot)
 */
export function generateCssSpring(
	responseSeconds: number,
	dampingFraction: number
): { easing: string; duration: number } {
	const angularFrequency = (2 * Math.PI) / responseSeconds;

	const evaluateAt = (timeSeconds: number): number => {
		if (dampingFraction < 1) {
			// Underdamped oscillator: decays exponentially while oscillating lightly past 1.
			const dampedFrequency = angularFrequency * Math.sqrt(1 - dampingFraction * dampingFraction);
			const decay = Math.exp(-dampingFraction * angularFrequency * timeSeconds);
			const oscillation =
				Math.cos(dampedFrequency * timeSeconds) +
				((dampingFraction * angularFrequency) / dampedFrequency) *
					Math.sin(dampedFrequency * timeSeconds);
			return 1 - decay * oscillation;
		}
		// Critically damped oscillator: fastest approach to 1 without overshooting.
		return 1 - Math.exp(-angularFrequency * timeSeconds) * (1 + angularFrequency * timeSeconds);
	};

	// Solve exp(-damping * angularFrequency * t) = SETTLE_THRESHOLD for the settling duration.
	const settleDurationSeconds =
		-Math.log(SETTLE_THRESHOLD) / (Math.min(dampingFraction, 1) * angularFrequency);

	const curvePoints = Array.from(
		{ length: CURVE_SAMPLES + 1 },
		(_, index) => +evaluateAt((settleDurationSeconds * index) / CURVE_SAMPLES).toFixed(4)
	);
	curvePoints[CURVE_SAMPLES] = 1;

	return {
		easing: `linear(${curvePoints.join(', ')})`,
		duration: Math.round(settleDurationSeconds * 1000)
	};
}

/** `[responseSeconds, dampingFraction]` presets for every named spring in the app. */
export const SPRING_PRESETS = {
	/** Photos flying between views. ~1% overshoot. */
	hero: [0.38, 0.82],
	/** Small UI movements: hovers, presses, captions, grid entrance. ~2% overshoot. */
	ui: [0.3, 0.78],
	/** Small elements popping into view, like the back button. ~10% overshoot. */
	pop: [0.24, 0.62]
} as const;

export type SpringPresetName = keyof typeof SPRING_PRESETS;

export const springs = Object.fromEntries(
	Object.entries(SPRING_PRESETS).map(([name, [responseSeconds, dampingFraction]]) => [
		name,
		generateCssSpring(responseSeconds, dampingFraction)
	])
) as Record<SpringPresetName, { easing: string; duration: number }>;

/** CSS custom properties for all presets, e.g. `var(--spring-hero)` and `var(--spring-hero-duration)`. */
export const springCSS = `:root{${Object.entries(springs)
	.map(
		([name, preset]) =>
			`--spring-${name}:${preset.easing};--spring-${name}-duration:${preset.duration}ms;`
	)
	.join('')}}`;

/** Whether the user has enabled reduced motion at the OS/browser level. */
export function prefersReducedMotion(): boolean {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Creates an Anime.js spring ease matching a named preset, launched at normalized `velocity`
 * (the fraction of total distance covered per second, positive toward the target).
 * Anime.js uses SwiftUI's model where `duration` is `response` in ms and `bounce` is `1 - damping`.
 */
export function createSpringEase(name: SpringPresetName, velocity = 0): Spring {
	const [responseSeconds, dampingFraction] = SPRING_PRESETS[name];
	const ease = animeSpring({ duration: responseSeconds * 1000, bounce: 1 - dampingFraction });
	ease.velocity = velocity;
	return ease;
}

/**
 * Estimates when a spring flight from `from` to `to` gets within half a pixel of landing for good,
 * in milliseconds. Accounts for both translation and width/height scaling on `element`.
 */
export function findSpringLandingMs(
	ease: Spring,
	element: HTMLElement,
	from: ElementTransform,
	to: ElementTransform
): number {
	const translationDistance = Math.hypot(to.x - from.x, to.y - from.y);
	const scaleWidthDelta = Math.abs(to.scaleX - from.scaleX) * element.offsetWidth;
	const scaleHeightDelta = Math.abs(to.scaleY - from.scaleY) * element.offsetHeight;
	const totalPixelDistance = translationDistance + scaleWidthDelta + scaleHeightDelta;

	// Scan backward from the full solver duration until the remaining displacement exceeds 0.5px.
	let timeSeconds = ease.solverDuration;
	while (
		timeSeconds > 0 &&
		Math.abs(1 - ease.solve(timeSeconds)) * totalPixelDistance < LANDING_PIXEL_THRESHOLD
	) {
		timeSeconds -= LANDING_STEP_SECONDS;
	}
	return (timeSeconds + LANDING_STEP_SECONDS) * 1000;
}

/** Tracks recent pointer positions to estimate release velocity (in px/s) over the last ~100ms. */
export class VelocityTracker {
	#samples: { timestampMs: number; x: number; y: number }[] = [];

	add(timestampMs: number, x: number, y: number): void {
		this.#samples.push({ timestampMs, x, y });
		while (
			this.#samples.length > 2 &&
			this.#samples[0].timestampMs < timestampMs - SAMPLE_WINDOW_MS
		) {
			this.#samples.shift();
		}
	}

	getVelocity(nowMs: number): Point {
		const recentSamples = this.#samples.filter(
			(sample) => sample.timestampMs >= nowMs - SAMPLE_WINDOW_MS
		);
		const oldest = recentSamples[0];
		const newest = recentSamples.at(-1);
		// Pointer was held still before release, or too few samples exist: no flick velocity.
		if (
			!oldest ||
			!newest ||
			newest.timestampMs - oldest.timestampMs < MIN_SAMPLE_SPAN_MS ||
			nowMs - newest.timestampMs > STALE_HOLD_MS
		) {
			return { x: 0, y: 0 };
		}
		const elapsedSeconds = (newest.timestampMs - oldest.timestampMs) / 1000;
		return {
			x: (newest.x - oldest.x) / elapsedSeconds,
			y: (newest.y - oldest.y) / elapsedSeconds
		};
	}
}

/**
 * A real-time 1D spring integrated once per animation frame. Unlike a CSS transition, it preserves
 * momentum when retargeted or interrupted mid-flight so rapid swipes and key presses chain
 * smoothly instead of restarting from rest.
 */
export class SpringValue {
	value: number;
	velocity = 0;
	target: number;
	#stiffness: number;
	#dampingCoeff: number;
	#onChange: (value: number) => void;
	#onRest?: (value: number) => void;
	#frameId = 0;
	#lastFrameMs = 0;

	constructor(
		initialValue: number,
		responseSeconds: number,
		dampingFraction: number,
		onChange: (value: number) => void,
		onRest?: (value: number) => void
	) {
		// Convert SwiftUI-style (response, dampingFraction) into unit-mass Hooke's law coefficients.
		const angularFrequency = (2 * Math.PI) / responseSeconds;
		this.value = this.target = initialValue;
		this.#stiffness = angularFrequency * angularFrequency;
		this.#dampingCoeff = 2 * dampingFraction * angularFrequency;
		this.#onChange = onChange;
		this.#onRest = onRest;
	}

	get moving(): boolean {
		return this.#frameId !== 0;
	}

	/** Jumps immediately to `value` (e.g. while following a finger) and halts spring motion. */
	set(value: number): void {
		this.stop();
		this.value = this.target = value;
		this.velocity = 0;
		this.#onChange(value);
	}

	/** Springs toward `target` from the current position, preserving existing velocity. */
	to(target: number): void {
		this.target = target;
		if (this.#frameId) return;
		this.#lastFrameMs = performance.now();
		this.#frameId = requestAnimationFrame(this.#tick);
	}

	stop(): void {
		cancelAnimationFrame(this.#frameId);
		this.#frameId = 0;
	}

	#tick = (nowMs: number): void => {
		// Cap large frame gaps (e.g. tab switch) and integrate in fixed substeps for stability.
		const frameDeltaSeconds = Math.min(Math.max(nowMs - this.#lastFrameMs, 0), MAX_FRAME_MS) / 1000;
		this.#lastFrameMs = nowMs;

		const substeps = Math.ceil(frameDeltaSeconds / SUBSTEP_SECONDS);
		for (let step = 0; step < substeps; step++) {
			const acceleration =
				-this.#stiffness * (this.value - this.target) - this.#dampingCoeff * this.velocity;
			this.velocity += (acceleration * frameDeltaSeconds) / substeps;
			this.value += (this.velocity * frameDeltaSeconds) / substeps;
		}

		let settled = false;
		if (
			Math.abs(this.value - this.target) < POSITION_EPSILON &&
			Math.abs(this.velocity) < VELOCITY_EPSILON
		) {
			this.value = this.target;
			this.velocity = 0;
			this.#frameId = 0;
			settled = true;
		} else {
			this.#frameId = requestAnimationFrame(this.#tick);
		}
		this.#onChange(this.value);
		if (settled) {
			this.#onRest?.(this.value);
		}
	};
}
