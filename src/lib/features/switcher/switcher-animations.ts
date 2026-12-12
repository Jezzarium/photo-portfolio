import { animate, createTimeline, cubicBezier, utils, type JSAnimation, type Timeline } from 'animejs';
import { ensureEditor, isEditorReady } from '#lib/dev/editor.ts';
import { clamp } from '#lib/motion/math.ts';
import { prefersReducedMotion } from '#lib/motion/physics.ts';
import {
	DEFAULT_CARD_WIDTH_PX,
	applyCardPose,
	computeCardPose,
	rubberBandStripPosition,
	type CardPose,
	type StageFeel
} from './card-layout.ts';

/** Distance threshold below which gliding snaps straight to the target slot. */
const SNAP_EPSILON = 0.001;
/** Short momentum projection window (seconds) on pointer drag release. */
const MOMENTUM_THROW_SECONDS = 0.18;
/** Cap on momentum projection (in cards) so throws land cleanly at most one neighbor away. */
const MAX_MOMENTUM_THROW_CARDS = 0.85;

export interface SwitcherController {
	/** Jump or glide to a portfolio index. */
	goTo(index: number, immediate?: boolean): void;
	/** Step relative to the current target index (e.g. -1 or +1). */
	step(delta: number): void;
	/** Directly scrub the continuous position during pointer drag input. */
	scrub(nextPosition: number): void;
	/** Release pointer drag with optional velocity (in cards/sec) and glide to the target index. */
	settle(velocityCardsPerSec?: number): void;
	/** Current continuous position along the strip. */
	getPosition(): number;
	/** Currently active (nearest) integer index. */
	getActiveIndex(): number;
	/** Target index the strip is resting on or gliding toward. */
	getTargetIndex(): number;
	/** Latest computed visual pose for a card index (no layout reads). */
	getCardPose(index: number): CardPose | undefined;
	/** Subscribe to strip movement and pose updates; returns an unsubscribe function. */
	subscribe(listener: () => void): () => void;
	/** Hover lift / rest animations for the focused card's frame. */
	hoverCard(frame: HTMLElement | null, entering: boolean): void;
	/** Remeasure card width after layout resize. */
	measure(): void;
	/** Clean up animations and listeners on unmount or HMR. */
	destroy(): void;
}

export interface MountSwitcherOptions {
	root: HTMLElement;
	cards: HTMLElement[];
	detailsEl: HTMLElement;
	initialIndex: number;
	/** Skip the initial entrance timeline when arriving from a shared-element return flight. */
	skipIntro?: boolean;
	onActiveChange: (index: number) => void;
	onPositionChange?: (position: number) => void;
}

/** Remembers which portfolio was focused when navigating into a trip and back. */
let rememberedIndex = 0;

export function setRememberedIndex(index: number): void {
	rememberedIndex = Math.max(0, index);
}

export function getRememberedIndex(count: number): number {
	if (count <= 0) return 0;
	return clamp(rememberedIndex, 0, count - 1);
}

export async function mountSwitcher(options: MountSwitcherOptions): Promise<SwitcherController> {
	if (!isEditorReady()) await ensureEditor();

	const { root, cards, detailsEl, onActiveChange, onPositionChange } = options;
	const cardCount = cards.length;
	const cardMediaEls = cards.map((card) => card.querySelector<HTMLElement>('.card-media'));

	// Tunable stage depth & focus parameters exposed directly in the Anime.js Editor.
	let sideScale = 0.78;
	let sideBlur = 5.5;
	let sideOpacity = 0.54;
	let sideDepth = 150;
	let sideTilt = 9;
	let parallax = 42;
	let spacing = 0.96;

	let cardWidth = DEFAULT_CARD_WIDTH_PX;
	let currentPosition = clamp(options.initialIndex, 0, Math.max(0, cardCount - 1));
	let targetIndex = Math.round(currentPosition);
	let activeIndex = targetIndex;
	let destroyed = false;

	const cardPoses: CardPose[] = [];
	const listeners = new Set<() => void>();

	let glideAnim: JSAnimation | undefined;
	let detailsAnim: JSAnimation | undefined;
	let hoverAnim: JSAnimation | undefined;
	let introTimeline: Timeline | undefined;

	function notifyListeners(): void {
		for (const listener of listeners) {
			listener();
		}
	}

	function clampIndex(index: number): number {
		return clamp(index, 0, Math.max(0, cardCount - 1));
	}

	function measure(): void {
		const firstCard = cards[0];
		if (!firstCard) return;
		const measuredWidth = firstCard.offsetWidth;
		if (measuredWidth > 0) cardWidth = measuredWidth;
		renderCards();
	}

	function renderCards(): void {
		if (destroyed || cardCount === 0) return;

		const feel: StageFeel = {
			sideScale,
			sideBlur,
			sideOpacity,
			sideDepth,
			sideTilt,
			parallax,
			spacing
		};

		for (let index = 0; index < cardCount; index++) {
			const pose = computeCardPose(index - currentPosition, cardWidth, feel);
			cardPoses[index] = pose;
			applyCardPose(cards[index], cardMediaEls[index], pose);
		}

		onPositionChange?.(currentPosition);
		notifyListeners();

		const nearestIndex = clampIndex(Math.round(currentPosition));
		if (nearestIndex !== activeIndex) {
			activeIndex = nearestIndex;
			rememberedIndex = nearestIndex;
			onActiveChange(nearestIndex);
			animateDetailsSwap();
		}
	}

	// Plain accessor target so edits in the Anime.js Editor update the stage live immediately.
	const stageFeel = {
		get sideScale() {
			return sideScale;
		},
		set sideScale(value: number) {
			sideScale = value;
			renderCards();
		},
		get sideBlur() {
			return sideBlur;
		},
		set sideBlur(value: number) {
			sideBlur = value;
			renderCards();
		},
		get sideOpacity() {
			return sideOpacity;
		},
		set sideOpacity(value: number) {
			sideOpacity = value;
			renderCards();
		},
		get sideDepth() {
			return sideDepth;
		},
		set sideDepth(value: number) {
			sideDepth = value;
			renderCards();
		},
		get sideTilt() {
			return sideTilt;
		},
		set sideTilt(value: number) {
			sideTilt = value;
			renderCards();
		},
		get parallax() {
			return parallax;
		},
		set parallax(value: number) {
			parallax = value;
			renderCards();
		},
		get spacing() {
			return spacing;
		},
		set spacing(value: number) {
			spacing = value;
			renderCards();
		}
	};

	const feelSetter = utils.set(stageFeel, {
		id: 'Switcher stage feel',
		sideScale: 0.78,
		sideBlur: 5.5,
		sideOpacity: 0.54,
		sideDepth: 150,
		sideTilt: 9,
		parallax: 42,
		spacing: 0.96
	});

	// Plain accessor target for smooth portfolio gliding (editable duration & bezier curve).
	const trackProxy = {
		get position() {
			return currentPosition;
		},
		set position(value: number) {
			currentPosition = value;
			renderCards();
		}
	};

	function animateDetailsSwap(): void {
		if (destroyed || prefersReducedMotion()) return;
		detailsAnim?.cancel();
		detailsAnim = animate(detailsEl, {
			id: 'Active details swap',
			y: { from: 12, to: 0 },
			opacity: { from: 0, to: 1 },
			duration: 440,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		});
	}

	function goTo(index: number, immediate = false): void {
		if (destroyed || cardCount === 0) return;
		const clampedIndex = clampIndex(index);
		if (
			!immediate &&
			clampedIndex === targetIndex &&
			glideAnim &&
			!glideAnim.completed &&
			!glideAnim.cancelled &&
			!glideAnim.paused
		) {
			return;
		}
		targetIndex = clampedIndex;
		rememberedIndex = clampedIndex;
		glideAnim?.cancel();

		if (
			immediate ||
			prefersReducedMotion() ||
			Math.abs(currentPosition - clampedIndex) < SNAP_EPSILON
		) {
			currentPosition = clampedIndex;
			renderCards();
			return;
		}

		glideAnim = animate(trackProxy, {
			id: 'Portfolio focus glide',
			position: clampedIndex,
			duration: 680,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		});
		notifyListeners();
	}

	function step(delta: number): void {
		goTo(targetIndex + delta);
	}

	function scrub(nextPosition: number): void {
		if (destroyed || cardCount === 0) return;
		glideAnim?.cancel();
		currentPosition = rubberBandStripPosition(nextPosition, cardCount);
		targetIndex = clampIndex(Math.round(currentPosition));
		renderCards();
	}

	function settle(velocityCardsPerSec = 0): void {
		if (destroyed || cardCount === 0) return;
		const momentumOffset = clamp(
			velocityCardsPerSec * MOMENTUM_THROW_SECONDS,
			-MAX_MOMENTUM_THROW_CARDS,
			MAX_MOMENTUM_THROW_CARDS
		);
		goTo(Math.round(currentPosition + momentumOffset));
	}

	function hoverCard(frame: HTMLElement | null, entering: boolean): void {
		if (destroyed || !frame || prefersReducedMotion()) return;
		hoverAnim?.cancel();
		if (entering) {
			hoverAnim = animate(frame, {
				id: 'Focused card hover',
				scale: 1.022,
				duration: 380,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			});
		} else {
			hoverAnim = animate(frame, {
				id: 'Focused card rest',
				scale: 1,
				duration: 420,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			});
		}
	}

	measure();

	// Entrance choreography timeline (scrubbable & savable in the Anime.js Editor).
	if (!prefersReducedMotion() && !options.skipIntro) {
		const headerEl = root.querySelector<HTMLElement>('.switcher-header');
		const stageEl = root.querySelector<HTMLElement>('.switcher-stage');
		const railEl = root.querySelector<HTMLElement>('.switcher-rail');

		introTimeline = createTimeline({
			id: 'Switcher intro',
			autoplay: true
		});

		if (headerEl) {
			introTimeline.add(
				headerEl,
				{
					id: 'Header reveal',
					y: { from: 18, to: 0 },
					opacity: { from: 0, to: 1 },
					duration: 640,
					ease: cubicBezier(0.22, 1, 0.36, 1)
				},
				0
			);
		}

		if (stageEl) {
			introTimeline.add(
				stageEl,
				{
					id: 'Stage rise',
					y: { from: 26, to: 0 },
					scale: { from: 0.965, to: 1 },
					opacity: { from: 0, to: 1 },
					duration: 800,
					ease: cubicBezier(0.22, 1, 0.36, 1)
				},
				80
			);
		}

		introTimeline.label('Details in', 220);

		introTimeline.add(
			detailsEl,
			{
				id: 'Details reveal',
				y: { from: 14, to: 0 },
				opacity: { from: 0, to: 1 },
				duration: 540,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			'Details in'
		);

		if (railEl) {
			introTimeline.add(
				railEl,
				{
					id: 'Rail reveal',
					y: { from: 10, to: 0 },
					opacity: { from: 0, to: 1 },
					duration: 480,
					ease: cubicBezier(0.22, 1, 0.36, 1)
				},
				'Details in+=90'
			);
		}

		introTimeline.init();
	}

	return {
		goTo,
		step,
		scrub,
		settle,
		getPosition: () => currentPosition,
		getActiveIndex: () => activeIndex,
		getTargetIndex: () => targetIndex,
		getCardPose: (index) => cardPoses[index],
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		hoverCard,
		measure,
		destroy() {
			destroyed = true;
			listeners.clear();
			glideAnim?.cancel();
			detailsAnim?.cancel();
			hoverAnim?.cancel();
			introTimeline?.revert();
			feelSetter?.revert();
		}
	};
}
