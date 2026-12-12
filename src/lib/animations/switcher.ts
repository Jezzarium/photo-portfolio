import { animate, createTimeline, cubicBezier, utils, type JSAnimation, type Timeline } from 'animejs';
import { ensureEditor, isEditorReady } from '#lib/dev/editor.ts';
import { reducedMotion } from '#lib/springs.ts';

export interface SwitcherController {
	/** Jump or glide to a portfolio index. */
	goTo(index: number, immediate?: boolean): void;
	/** Step relative to the current target index (e.g. -1 or +1). */
	step(delta: number): void;
	/** Directly scrub the continuous position during drag or wheel input. */
	scrub(nextPosition: number): void;
	/** Release drag/wheel with optional velocity (in cards/sec) and glide to the target index. */
	settle(velocityCardsPerSec?: number): void;
	/** Current continuous position along the strip. */
	getPosition(): number;
	/** Currently active (nearest) integer index. */
	getActiveIndex(): number;
	/** Target index the strip is resting on or gliding toward. */
	getTargetIndex(): number;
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

export function setRememberedIndex(index: number) {
	rememberedIndex = Math.max(0, index);
}

export function getRememberedIndex(count: number): number {
	if (count <= 0) return 0;
	return Math.max(0, Math.min(count - 1, rememberedIndex));
}

export async function mountSwitcher(options: MountSwitcherOptions): Promise<SwitcherController> {
	if (!isEditorReady()) await ensureEditor();

	const { root, cards, detailsEl, onActiveChange, onPositionChange } = options;
	const count = cards.length;
	const photoEls = cards.map((card) => card.querySelector<HTMLElement>('.card-media'));

	// Tunable stage depth & focus parameters exposed directly in the Anime.js Editor.
	let sideScale = 0.78;
	let sideBlur = 5.5;
	let sideOpacity = 0.54;
	let sideDepth = 150;
	let sideTilt = 9;
	let parallax = 42;
	let spacing = 0.96;

	let cardWidth = 380;
	let currentPos = Math.max(0, Math.min(count - 1, options.initialIndex));
	let targetIndex = Math.round(currentPos);
	let activeIndex = targetIndex;
	let destroyed = false;

	let glideAnim: JSAnimation | undefined;
	let detailsAnim: JSAnimation | undefined;
	let hoverAnim: JSAnimation | undefined;
	let introTimeline: Timeline | undefined;

	function clampIndex(i: number): number {
		return Math.max(0, Math.min(count - 1, i));
	}

	function rubberBand(pos: number): number {
		if (count <= 1) return 0;
		const max = count - 1;
		if (pos < 0) return pos * 0.28;
		if (pos > max) return max + (pos - max) * 0.28;
		return pos;
	}

	function measure() {
		const first = cards[0];
		if (!first) return;
		const w = first.offsetWidth;
		if (w > 0) cardWidth = w;
		renderCards();
	}

	function renderCards() {
		if (destroyed || count === 0) return;

		const stepX = cardWidth * spacing;

		for (let i = 0; i < count; i++) {
			const card = cards[i];
			const d = i - currentPos;
			const abs = Math.abs(d);

			const k = Math.min(abs, 1);
			const beyond = Math.max(0, abs - 1);

			// Smoothly fade all the way to 0 before hiding so cards never pop at the edges.
			const outerFade = beyond <= 0 ? 1 : Math.max(0, 1 - beyond / 1.9);
			const opacity =
				beyond <= 0 ? 1 - (1 - sideOpacity) * k : sideOpacity * Math.pow(outerFade, 1.6);

			if (opacity <= 0.004) {
				card.style.opacity = '0';
				card.style.visibility = 'hidden';
				card.style.pointerEvents = 'none';
				continue;
			}
			card.style.visibility = 'visible';
			card.style.pointerEvents = '';

			const x = Math.sign(d) * (k * stepX + Math.min(beyond, 1.5) * stepX * 0.8);
			const scale = Math.max(0.55, 1 - (1 - sideScale) * k - Math.min(beyond, 1.5) * 0.08);
			const z = -sideDepth * k - Math.min(beyond, 1.5) * sideDepth * 0.45;
			const rotY = -Math.sign(d) * sideTilt * Math.min(abs, 1.35);
			const blur = sideBlur * k + Math.min(beyond, 1.5) * sideBlur * 0.55;
			const zIndex = Math.round(100 - abs * 20);

			card.style.transform = `translate3d(${x.toFixed(2)}px, 0px, ${z.toFixed(2)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
			card.style.opacity = opacity.toFixed(3);
			card.style.filter = blur < 0.05 ? '' : `blur(${blur.toFixed(2)}px)`;
			card.style.zIndex = String(zIndex);

			const media = photoEls[i];
			if (media) {
				const px = Math.max(-1.4, Math.min(1.4, d)) * -parallax;
				media.style.transform = `translate3d(${px.toFixed(2)}px, 0px, 0px) scale(1.1)`;
			}
		}

		onPositionChange?.(currentPos);

		const nearest = clampIndex(Math.round(currentPos));
		if (nearest !== activeIndex) {
			activeIndex = nearest;
			rememberedIndex = nearest;
			onActiveChange(nearest);
			animateDetailsSwap();
		}
	}

	// Plain accessor target so edits in the Anime.js Editor update the stage live immediately.
	const stageFeel = {
		get sideScale() {
			return sideScale;
		},
		set sideScale(v: number) {
			sideScale = v;
			renderCards();
		},
		get sideBlur() {
			return sideBlur;
		},
		set sideBlur(v: number) {
			sideBlur = v;
			renderCards();
		},
		get sideOpacity() {
			return sideOpacity;
		},
		set sideOpacity(v: number) {
			sideOpacity = v;
			renderCards();
		},
		get sideDepth() {
			return sideDepth;
		},
		set sideDepth(v: number) {
			sideDepth = v;
			renderCards();
		},
		get sideTilt() {
			return sideTilt;
		},
		set sideTilt(v: number) {
			sideTilt = v;
			renderCards();
		},
		get parallax() {
			return parallax;
		},
		set parallax(v: number) {
			parallax = v;
			renderCards();
		},
		get spacing() {
			return spacing;
		},
		set spacing(v: number) {
			spacing = v;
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
			return currentPos;
		},
		set position(v: number) {
			currentPos = v;
			renderCards();
		}
	};

	function animateDetailsSwap() {
		if (destroyed || reducedMotion()) return;
		detailsAnim?.cancel();
		detailsAnim = animate(detailsEl, {
			id: 'Active details swap',
			y: { from: 12, to: 0 },
			opacity: { from: 0, to: 1 },
			duration: 440,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		});
	}

	function goTo(index: number, immediate = false) {
		if (destroyed || count === 0) return;
		const clamped = clampIndex(index);
		targetIndex = clamped;
		rememberedIndex = clamped;
		glideAnim?.cancel();

		if (immediate || reducedMotion() || Math.abs(currentPos - clamped) < 0.001) {
			currentPos = clamped;
			renderCards();
			return;
		}

		glideAnim = animate(trackProxy, {
			id: 'Portfolio focus glide',
			position: clamped,
			duration: 680,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		});
	}

	function step(delta: number) {
		goTo(targetIndex + delta);
	}

	function scrub(nextPosition: number) {
		if (destroyed || count === 0) return;
		glideAnim?.cancel();
		currentPos = rubberBand(nextPosition);
		targetIndex = clampIndex(Math.round(currentPos));
		renderCards();
	}

	function settle(velocityCardsPerSec = 0) {
		if (destroyed || count === 0) return;
		// Project a short momentum throw (~180ms) clamped to +/- 1 neighbor for crisp editorial feel.
		const projected = currentPos + Math.max(-0.85, Math.min(0.85, velocityCardsPerSec * 0.18));
		goTo(Math.round(projected));
	}

	function hoverCard(frame: HTMLElement | null, entering: boolean) {
		if (destroyed || !frame || reducedMotion()) return;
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
	if (!reducedMotion() && !options.skipIntro) {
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
		getPosition: () => currentPos,
		getActiveIndex: () => activeIndex,
		getTargetIndex: () => targetIndex,
		hoverCard,
		measure,
		destroy() {
			destroyed = true;
			glideAnim?.cancel();
			detailsAnim?.cancel();
			hoverAnim?.cancel();
			introTimeline?.revert();
			feelSetter?.revert();
		}
	};
}
