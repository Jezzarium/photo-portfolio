import { animate, createTimeline, cubicBezier, utils, type JSAnimation, type Timeline } from 'animejs';
import { ensureEditor, isEditorReady } from '#lib/dev/editor.ts';
import { clamp } from '#lib/motion/math.ts';
import { prefersReducedMotion } from '#lib/motion/physics.ts';
import {
	DEFAULT_CARD_WIDTH_PX,
	applyCardPose,
	applyDetailsPose,
	clearCardPose,
	computeCardPose,
	computeDetailsPose,
	rubberBandStripPosition,
	type CardElementRefs,
	type CardPose,
	type CardStyleCache,
	type DetailsStyleCache,
	type StageFeel
} from './card-layout.ts';

/** Distance threshold below which gliding snaps straight to the target slot. */
const SNAP_EPSILON = 0.001;
/** Short momentum projection window (seconds) on pointer drag release. */
const MOMENTUM_THROW_SECONDS = 0.18;
/** Cap on momentum projection (in cards) so single-card stage swipes land at most one neighbor away. */
const MAX_MOMENTUM_THROW_CARDS = 0.85;
/** Minimum release speed (cards/sec) on a single-card stage swipe to guarantee advancing 1 card. */
const STAGE_FLICK_VELOCITY_CARDS_PER_SEC = 1.15;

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
	/** Hover lift and stacked-print fan animations for the focused portfolio card. */
	hoverCard(cardEl: HTMLElement | null, entering: boolean): void;
	/** Remeasure card width after layout resize. */
	measure(): void;
	/** Clean up animations, listeners, and inline carousel styles on unmount or responsive switch. */
	destroy(): void;
}

export interface MountSwitcherOptions {
	root: HTMLElement;
	cards: HTMLElement[];
	detailsSlotEl: HTMLElement;
	detailItems: HTMLElement[];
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

	const { root, cards, detailsSlotEl, detailItems, onActiveChange, onPositionChange } = options;
	const trackEl = root.querySelector<HTMLElement>('.track');
	const cardCount = cards.length;
	const cardRefs: CardElementRefs[] = cards.map((card) => ({
		card,
		media: card.querySelector<HTMLElement>('.card-media'),
		frame: card.querySelector<HTMLElement>('.card-frame'),
		shadow: card.querySelector<HTMLElement>('.card-shadow'),
		veil: card.querySelector<HTMLElement>('.card-veil'),
		stackSlot1: card.querySelector<HTMLElement>('.stack-slot-1'),
		stackSlot2: card.querySelector<HTMLElement>('.stack-slot-2'),
		leftSheet: card.querySelector<HTMLElement>('.stack-slot-1 .stack-sheet'),
		rightSheet: card.querySelector<HTMLElement>('.stack-slot-2 .stack-sheet')
	}));
	const cardRefsByEl = new Map<HTMLElement, CardElementRefs>(
		cardRefs.map((refs) => [refs.card, refs])
	);
	const cardCaches: CardStyleCache[] = cards.map(() => ({}));
	const detailCaches: DetailsStyleCache[] = detailItems.map(() => ({}));

	// Tunable stage depth & focus parameters exposed directly in the Anime.js Editor.
	let sideScale = 0.72;
	let sideBlur = 0;
	let sideOpacity = 0.54;
	let sideDepth = 0;
	let sideTilt = 0;
	let parallax = 18;
	let spacing = 0.96;
	let hasPerspective = false;

	let cardWidth = DEFAULT_CARD_WIDTH_PX;
	let currentPosition = clamp(options.initialIndex, 0, Math.max(0, cardCount - 1));
	let targetIndex = Math.round(currentPosition);
	let activeIndex = targetIndex;
	let destroyed = false;

	const cardPoses: CardPose[] = [];
	const listeners = new Set<() => void>();

	let glideAnim: JSAnimation | undefined;
	let hoverAnims: JSAnimation[] = [];
	let hoveredCardEl: HTMLElement | null = null;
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

		const needsPerspective = Math.abs(sideDepth) >= 0.01 || Math.abs(sideTilt) >= 0.01;
		if (trackEl && needsPerspective !== hasPerspective) {
			hasPerspective = needsPerspective;
			trackEl.style.perspective = needsPerspective ? '1400px' : '';
		}

		const nearestIndex = clampIndex(Math.round(currentPosition));

		for (let index = 0; index < cardCount; index++) {
			const offset = index - currentPosition;
			const pose = computeCardPose(offset, cardWidth, feel);
			cardPoses[index] = pose;
			applyCardPose(cardRefs[index], pose, cardCaches[index]);

			const detailEl = detailItems[index];
			if (detailEl) {
				applyDetailsPose(detailEl, computeDetailsPose(offset, cardWidth, feel), detailCaches[index]);
			}
		}

		onPositionChange?.(currentPosition);
		notifyListeners();

		if (nearestIndex !== activeIndex) {
			activeIndex = nearestIndex;
			rememberedIndex = nearestIndex;
			onActiveChange(nearestIndex);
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
		sideScale: 0.72,
		sideBlur: 0,
		sideOpacity: 0.54,
		sideDepth: 0,
		sideTilt: 0,
		parallax: 18,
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

	function cancelHoverAnims(): void {
		for (const anim of hoverAnims) {
			anim.cancel();
		}
		hoverAnims = [];
	}

	function resetHoverCardImmediately(cardEl: HTMLElement | null): void {
		if (!cardEl) return;
		const refs = cardRefsByEl.get(cardEl);
		if (!refs) return;
		if (refs.frame) {
			refs.frame.style.transform = '';
			refs.frame.style.willChange = '';
		}
		if (refs.leftSheet) {
			refs.leftSheet.style.transform = '';
			refs.leftSheet.style.willChange = '';
		}
		if (refs.rightSheet) {
			refs.rightSheet.style.transform = '';
			refs.rightSheet.style.willChange = '';
		}
	}

	function glideTo(index: number, immediate = false): void {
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
		if (hoveredCardEl && cards[clampedIndex] !== hoveredCardEl) {
			hoverCard(hoveredCardEl, false);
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

		const anim = animate(trackProxy, {
			id: 'Portfolio focus glide',
			position: clampedIndex,
			duration: 680,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		});
		glideAnim = anim;
		notifyListeners();
	}

	function goTo(index: number, immediate = false): void {
		glideTo(index, immediate);
	}

	function step(delta: number): void {
		goTo(targetIndex + delta);
	}

	function scrub(nextPosition: number): void {
		if (destroyed || cardCount === 0) return;
		if (hoveredCardEl) {
			hoverCard(hoveredCardEl, false);
		}
		glideAnim?.cancel();
		currentPosition = rubberBandStripPosition(nextPosition, cardCount);
		targetIndex = clampIndex(Math.round(currentPosition));
		renderCards();
	}

	function settle(velocityCardsPerSec = 0): void {
		if (destroyed || cardCount === 0) return;

		if (Math.abs(velocityCardsPerSec) >= STAGE_FLICK_VELOCITY_CARDS_PER_SEC) {
			const flickTarget =
				velocityCardsPerSec > 0
					? Math.floor(currentPosition) + 1
					: Math.ceil(currentPosition) - 1;
			glideTo(flickTarget);
			return;
		}

		const momentumOffset = clamp(
			velocityCardsPerSec * MOMENTUM_THROW_SECONDS,
			-MAX_MOMENTUM_THROW_CARDS,
			MAX_MOMENTUM_THROW_CARDS
		);
		glideTo(Math.round(currentPosition + momentumOffset));
	}

	function hoverCard(cardEl: HTMLElement | null, entering: boolean): void {
		if (destroyed || !cardEl || prefersReducedMotion()) return;
		if (entering && hoveredCardEl && hoveredCardEl !== cardEl) {
			resetHoverCardImmediately(hoveredCardEl);
		}
		cancelHoverAnims();

		const refs = cardRefsByEl.get(cardEl);
		const frame = refs?.frame ?? null;
		const leftSheet = refs?.leftSheet ?? null;
		const rightSheet = refs?.rightSheet ?? null;

		if (entering) {
			hoveredCardEl = cardEl;
			if (frame) {
				frame.style.willChange = 'transform';
				hoverAnims.push(
					animate(frame, {
						id: 'Focused card hover',
						scale: 1.022,
						y: -3,
						duration: 380,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							frame.style.willChange = '';
						}
					})
				);
			}
			if (leftSheet) {
				leftSheet.style.willChange = 'transform';
				hoverAnims.push(
					animate(leftSheet, {
						id: 'Stack left fan hover',
						x: -11,
						y: -4,
						rotate: -2.4,
						scale: 1.01,
						duration: 420,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							leftSheet.style.willChange = '';
						}
					})
				);
			}
			if (rightSheet) {
				rightSheet.style.willChange = 'transform';
				hoverAnims.push(
					animate(rightSheet, {
						id: 'Stack right fan hover',
						x: 12,
						y: -3,
						rotate: 2.6,
						scale: 1.01,
						duration: 420,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							rightSheet.style.willChange = '';
						}
					})
				);
			}
		} else {
			if (hoveredCardEl === cardEl) hoveredCardEl = null;
			if (frame) {
				frame.style.willChange = 'transform';
				hoverAnims.push(
					animate(frame, {
						id: 'Focused card rest',
						scale: 1,
						y: 0,
						duration: 420,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							frame.style.willChange = '';
						}
					})
				);
			}
			if (leftSheet) {
				leftSheet.style.willChange = 'transform';
				hoverAnims.push(
					animate(leftSheet, {
						id: 'Stack left fan rest',
						x: 0,
						y: 0,
						rotate: 0,
						scale: 1,
						duration: 440,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							leftSheet.style.willChange = '';
						}
					})
				);
			}
			if (rightSheet) {
				rightSheet.style.willChange = 'transform';
				hoverAnims.push(
					animate(rightSheet, {
						id: 'Stack right fan rest',
						x: 0,
						y: 0,
						rotate: 0,
						scale: 1,
						duration: 440,
						ease: cubicBezier(0.22, 1, 0.36, 1),
						onComplete: () => {
							rightSheet.style.willChange = '';
						}
					})
				);
			}
		}
	}

	root.classList.add('switcher-ready');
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
			detailsSlotEl,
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
			cancelHoverAnims();
			resetHoverCardImmediately(hoveredCardEl);
			hoveredCardEl = null;
			introTimeline?.revert();
			feelSetter?.revert();
			root.classList.remove('switcher-ready');
			if (trackEl) trackEl.style.perspective = '';
			for (let index = 0; index < cardCount; index++) {
				clearCardPose(cardRefs[index]);
			}
		}
	};
}
