import {
	animate,
	createTimeline,
	cubicBezier,
	stagger,
	type JSAnimation,
	type Timeline
} from 'animejs';
import { ensureEditor, isEditorReady } from '#lib/dev/editor.ts';
import { reducedMotion } from '#lib/springs.ts';

export interface FlightRect {
	left: number;
	top: number;
	width: number;
	height: number;
	radius: number;
}

interface ImageFrame {
	cx: number;
	cy: number;
	w: number;
	h: number;
	ratio: number;
}

interface PendingFlight {
	direction: 'open' | 'close';
	slug: string;
	from: FlightRect;
	fromImg: ImageFrame;
	src: string;
	color: string;
	portal: HTMLElement;
	shadow: HTMLElement;
	img: HTMLImageElement;
	scrim: HTMLElement;
}

const SCRIM_GRADIENT =
	'linear-gradient(to bottom, rgb(0 0 0 / 0.04) 0%, rgb(0 0 0 / 0.14) 48%, rgb(0 0 0 / 0.58) 100%)';

let pending: PendingFlight | undefined;
let activeFlightAnim: JSAnimation | undefined;
let activeTimeline: Timeline | undefined;

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function clamp01(v: number): number {
	return Math.max(0, Math.min(1, v));
}

function coverSize(boxW: number, boxH: number, ratio: number): { w: number; h: number } {
	if (boxW <= 0 || boxH <= 0) return { w: Math.max(1, boxW), h: Math.max(1, boxH) };
	const safeRatio = ratio > 0 && Number.isFinite(ratio) ? ratio : boxW / boxH;
	if (boxW / boxH > safeRatio) {
		return { w: boxW, h: boxW / safeRatio };
	}
	return { w: boxH * safeRatio, h: boxH };
}

function readRect(el: HTMLElement): FlightRect {
	const r = el.getBoundingClientRect();
	const radius = parseFloat(getComputedStyle(el).borderRadius) || 14;
	return { left: r.left, top: r.top, width: r.width, height: r.height, radius };
}

function readImageFrame(imgEl: HTMLImageElement, fallbackBox: FlightRect): ImageFrame {
	const r = imgEl.getBoundingClientRect();
	const boxW = r.width > 0 ? r.width : fallbackBox.width;
	const boxH = r.height > 0 ? r.height : fallbackBox.height;
	const left = r.width > 0 ? r.left : fallbackBox.left;
	const top = r.height > 0 ? r.top : fallbackBox.top;
	const ratio =
		imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0
			? imgEl.naturalWidth / imgEl.naturalHeight
			: boxW / Math.max(1, boxH);
	const size = coverSize(boxW, boxH, ratio);
	return {
		cx: left + boxW / 2,
		cy: top + boxH / 2,
		w: size.w,
		h: size.h,
		ratio
	};
}

function createPortal(
	from: FlightRect,
	fromImg: ImageFrame,
	src: string,
	color: string,
	initialScrimOpacity: number
): { portal: HTMLElement; shadow: HTMLElement; img: HTMLImageElement; scrim: HTMLElement } {
	// Soft elevation shadow sits directly beneath the clipped portal (compositor-only transform).
	const shadow = document.createElement('div');
	shadow.setAttribute('data-portfolio-portal-shadow', '');
	Object.assign(shadow.style, {
		position: 'fixed',
		zIndex: '14',
		left: `${from.left.toFixed(2)}px`,
		top: `${from.top.toFixed(2)}px`,
		width: `${from.width.toFixed(2)}px`,
		height: `${from.height.toFixed(2)}px`,
		borderRadius: `${from.radius.toFixed(2)}px`,
		boxShadow: '0 24px 54px -22px rgb(0 0 0 / 0.30)',
		pointerEvents: 'none',
		transformOrigin: '0 0',
		willChange: 'transform, opacity'
	});

	const portal = document.createElement('div');
	portal.setAttribute('data-portfolio-portal', '');
	Object.assign(portal.style, {
		position: 'fixed',
		zIndex: '15',
		left: `${from.left.toFixed(2)}px`,
		top: `${from.top.toFixed(2)}px`,
		width: `${from.width.toFixed(2)}px`,
		height: `${from.height.toFixed(2)}px`,
		borderRadius: `${from.radius.toFixed(2)}px`,
		overflow: 'hidden',
		pointerEvents: 'none',
		backgroundColor: color,
		contain: 'layout style paint',
		willChange: 'clip-path'
	});

	const img = document.createElement('img');
	img.src = src;
	img.alt = '';
	img.decoding = 'sync';
	const tx = fromImg.cx - from.left - fromImg.w / 2;
	const ty = fromImg.cy - from.top - fromImg.h / 2;
	Object.assign(img.style, {
		position: 'absolute',
		left: '0px',
		top: '0px',
		width: `${fromImg.w.toFixed(2)}px`,
		height: `${fromImg.h.toFixed(2)}px`,
		maxWidth: 'none',
		maxHeight: 'none',
		display: 'block',
		transformOrigin: '50% 50%',
		transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0px)`,
		willChange: 'transform'
	});

	const scrim = document.createElement('div');
	Object.assign(scrim.style, {
		position: 'absolute',
		left: '0px',
		right: '0px',
		top: '0px',
		height: `${from.height.toFixed(2)}px`,
		background: SCRIM_GRADIENT,
		opacity: String(initialScrimOpacity),
		pointerEvents: 'none',
		willChange: 'transform, opacity'
	});

	portal.appendChild(img);
	portal.appendChild(scrim);
	document.body.appendChild(shadow);
	document.body.appendChild(portal);

	return { portal, shadow, img, scrim };
}

function removeFlightElements(flight: Pick<PendingFlight, 'portal' | 'shadow'>) {
	flight.portal.remove();
	flight.shadow.remove();
}

/**
 * Configures the portal onto the union bounding box of `from` and `to` so the entire flight runs
 * with zero layout reflows: `clip-path` morphs the rounded frame, `transform` glides & scales the
 * photo monotonically without aspect-ratio kinks, and the scrim blends seamlessly in place.
 */
function createFlightDriver(opts: {
	flight: PendingFlight;
	to: FlightRect;
	toImg: ImageFrame;
	scrimStart: number;
	scrimEnd: number;
	scrimWindow: [number, number];
}) {
	const { flight, to, toImg, scrimStart, scrimEnd, scrimWindow } = opts;
	const { from, fromImg, portal, shadow, img, scrim } = flight;

	const unionLeft = Math.min(from.left, to.left);
	const unionTop = Math.min(from.top, to.top);
	const unionRight = Math.max(from.left + from.width, to.left + to.width);
	const unionBottom = Math.max(from.top + from.height, to.top + to.height);
	const unionW = Math.max(1, unionRight - unionLeft);
	const unionH = Math.max(1, unionBottom - unionTop);

	// Size the image once to the larger of start/end cover dimensions so it always downscales crisply.
	const refW = Math.max(fromImg.w, toImg.w);
	const refH = refW / Math.max(0.01, fromImg.ratio);
	const startScale = fromImg.w / refW;
	const endScale = toImg.w / refW;

	// Banner height for the scrim matches whichever endpoint is the hero banner.
	const scrimHeight = scrimEnd > scrimStart ? to.height : from.height;

	Object.assign(portal.style, {
		left: `${unionLeft.toFixed(2)}px`,
		top: `${unionTop.toFixed(2)}px`,
		width: `${unionW.toFixed(2)}px`,
		height: `${unionH.toFixed(2)}px`,
		borderRadius: '0px'
	});

	Object.assign(img.style, {
		width: `${refW.toFixed(2)}px`,
		height: `${refH.toFixed(2)}px`
	});

	scrim.style.height = `${scrimHeight.toFixed(2)}px`;

	// Base the shadow element on `to` so it lands at exact scale(1, 1) with crisp target radius.
	Object.assign(shadow.style, {
		left: `${to.left.toFixed(2)}px`,
		top: `${to.top.toFixed(2)}px`,
		width: `${to.width.toFixed(2)}px`,
		height: `${to.height.toFixed(2)}px`,
		borderRadius: `${to.radius.toFixed(2)}px`
	});

	const fromRight = from.left + from.width;
	const fromBottom = from.top + from.height;
	const toRight = to.left + to.width;
	const toBottom = to.top + to.height;
	const [winStart, winEnd] = scrimWindow;
	const winSpan = Math.max(0.001, winEnd - winStart);

	let progress = 0;

	function apply(v: number) {
		const curLeft = lerp(from.left, to.left, v);
		const curTop = lerp(from.top, to.top, v);
		const curRight = lerp(fromRight, toRight, v);
		const curBottom = lerp(fromBottom, toBottom, v);
		const curW = Math.max(1, curRight - curLeft);
		const curH = Math.max(1, curBottom - curTop);
		const curRadius = lerp(from.radius, to.radius, v);

		const insetTop = Math.max(0, curTop - unionTop);
		const insetRight = Math.max(0, unionRight - curRight);
		const insetBottom = Math.max(0, unionBottom - curBottom);
		const insetLeft = Math.max(0, curLeft - unionLeft);
		portal.style.clipPath = `inset(${insetTop.toFixed(2)}px ${insetRight.toFixed(2)}px ${insetBottom.toFixed(2)}px ${insetLeft.toFixed(2)}px round ${curRadius.toFixed(2)}px)`;

		const imgCx = lerp(fromImg.cx, toImg.cx, v);
		const imgCy = lerp(fromImg.cy, toImg.cy, v);
		const curCx = (curLeft + curRight) / 2;
		const curCy = (curTop + curBottom) / 2;

		// Guarantee full coverage of the visible frame at every intermediate aspect ratio.
		const needW = curW + 2 * Math.abs(imgCx - curCx);
		const needH = curH + 2 * Math.abs(imgCy - curCy);
		const minScale = Math.max(needW / refW, needH / refH);
		const scale = Math.max(lerp(startScale, endScale, v), minScale);

		const tx = imgCx - unionLeft - refW / 2;
		const ty = imgCy - unionTop - refH / 2;
		img.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0px) scale(${scale.toFixed(4)})`;

		// Keep the scrim anchored to the bottom of the visible frame as it opens or closes.
		const scrimY = curBottom - unionTop - scrimHeight;
		const scrimT = clamp01((v - winStart) / winSpan);
		scrim.style.transform = `translate3d(0px, ${scrimY.toFixed(2)}px, 0px)`;
		scrim.style.opacity = lerp(scrimStart, scrimEnd, scrimT).toFixed(3);

		// Transform the background shadow without triggering layout.
		const shX = curLeft - to.left;
		const shY = curTop - to.top;
		const shSx = curW / Math.max(1, to.width);
		const shSy = curH / Math.max(1, to.height);
		shadow.style.transform = `translate3d(${shX.toFixed(2)}px, ${shY.toFixed(2)}px, 0px) scale(${shSx.toFixed(4)}, ${shSy.toFixed(4)})`;
	}

	const proxy = {
		get progress() {
			return progress;
		},
		set progress(v: number) {
			progress = v;
			apply(v);
		}
	};

	proxy.progress = 0;
	return proxy;
}

export function clearPendingFlight() {
	activeFlightAnim?.cancel();
	activeFlightAnim = undefined;
	if (pending) {
		removeFlightElements(pending);
		pending = undefined;
	}
}

export function hasPendingFlight(direction?: 'open' | 'close', slug?: string): boolean {
	if (!pending) return false;
	if (direction && pending.direction !== direction) return false;
	if (slug && pending.slug !== slug) return false;
	return true;
}

export function getPendingOpenSrc(slug: string): string | undefined {
	return pending?.direction === 'open' && pending.slug === slug ? pending.src : undefined;
}

export function getPendingCloseSlug(): string | undefined {
	return pending?.direction === 'close' ? pending.slug : undefined;
}

/**
 * Called during `onNavigate` when leaving `/` for `/[trip]`.
 * Captures the focused portfolio card into a fixed portal (matching its exact zoomed crop) and
 * briskly clears the switcher chrome so the cover expansion can launch with zero dead pause.
 */
export async function startOpenPortfolio(slug: string): Promise<boolean> {
	if (reducedMotion()) return false;
	if (!isEditorReady()) await ensureEditor();
	clearPendingFlight();

	const activeFrame = document.querySelector<HTMLElement>('.card.active .card-frame');
	const imgEl = activeFrame?.querySelector<HTMLImageElement>('img');
	if (!activeFrame || !imgEl) return false;

	const src = imgEl.currentSrc || imgEl.src;
	if (!src) return false;

	const from = readRect(activeFrame);
	const fromImg = readImageFrame(imgEl, from);
	const photoEl = activeFrame.querySelector<HTMLElement>('.photo');
	const color = photoEl ? getComputedStyle(photoEl).backgroundColor : 'transparent';

	const { portal, shadow, img, scrim } = createPortal(from, fromImg, src, color, 0);
	activeFrame.style.visibility = 'hidden';

	pending = { direction: 'open', slug, from, fromImg, src, color, portal, shadow, img, scrim };

	// Only fade elements that belong to the home switcher (never the shared layout footer).
	const trackEl = document.querySelector<HTMLElement>('.switcher-stage .track');
	const chrome = [
		document.querySelector<HTMLElement>('.switcher-header'),
		document.querySelector<HTMLElement>('.switcher-footer')
	].filter((el): el is HTMLElement => !!el);

	const exitTl = createTimeline({
		id: 'Portfolio switcher exit',
		autoplay: true
	});

	if (chrome.length) {
		exitTl.add(
			chrome,
			{
				id: 'Switcher chrome out',
				opacity: { from: 1, to: 0 },
				y: { from: 0, to: -8 },
				duration: 90,
				ease: cubicBezier(0.4, 0, 1, 1)
			},
			0
		);
	}

	if (trackEl) {
		exitTl.add(
			trackEl,
			{
				id: 'Side cards clear',
				opacity: { from: 1, to: 0 },
				scale: { from: 1, to: 0.96 },
				duration: 90,
				ease: cubicBezier(0.4, 0, 1, 1)
			},
			0
		);
	}

	exitTl.init();
	await exitTl.then(() => {}).catch(() => {});
	return true;
}

/**
 * Called on `/[trip]` mount.
 * If arriving from the switcher, expands the floating cover portal into the hero banner with
 * compositor-only `clip-path` + `transform` while revealing the title above the darkening scrim
 * and cascading the photo grid smoothly below.
 */
export async function finishOpenPortfolio(opts: {
	slug: string;
	bannerEl: HTMLElement;
	bannerCopyEl: HTMLElement;
	gridItems: HTMLElement[];
	onFlightStart?: () => void;
	onBannerReveal?: () => void;
}): Promise<() => void> {
	if (!isEditorReady()) await ensureEditor();
	const { slug, bannerEl, bannerCopyEl, gridItems, onFlightStart, onBannerReveal } = opts;

	// Limit stagger cascade to the first 12 tiles so offscreen rows aren't delayed.
	const visibleItems = gridItems.slice(0, 12);

	if (reducedMotion()) {
		clearPendingFlight();
		onFlightStart?.();
		onBannerReveal?.();
		return () => {};
	}

	activeTimeline?.revert();
	activeTimeline = undefined;

	const flight = pending && pending.direction === 'open' && pending.slug === slug ? pending : undefined;

	if (flight) {
		pending = undefined;
		const to = readRect(bannerEl);
		const toCover = coverSize(to.width, to.height, flight.fromImg.ratio);
		const toImg: ImageFrame = {
			cx: to.left + to.width / 2,
			cy: to.top + to.height / 2,
			w: toCover.w,
			h: toCover.h,
			ratio: flight.fromImg.ratio
		};

		const flightProxy = createFlightDriver({
			flight,
			to,
			toImg,
			scrimStart: 0,
			scrimEnd: 1,
			scrimWindow: [0.45, 1]
		});

		const revealBanner = () => {
			onBannerReveal?.();
			removeFlightElements(flight);
		};

		const flightAnim = animate(flightProxy, {
			id: 'Portfolio cover expand',
			progress: { from: 0, to: 1 },
			duration: 580,
			ease: cubicBezier(0.32, 0.12, 0.16, 1),
			autoplay: false,
			onComplete: () => {
				revealBanner();
				if (activeFlightAnim === flightAnim) activeFlightAnim = undefined;
			}
		});
		activeFlightAnim = flightAnim;

		const enterTl = createTimeline({
			id: 'Portfolio gallery enter',
			autoplay: false
		});

		if (visibleItems.length) {
			enterTl.add(
				visibleItems,
				{
					id: 'Grid photos cascade',
					opacity: { from: 0, to: 1 },
					y: { from: 20, to: 0 },
					duration: 440,
					delay: stagger(32),
					ease: cubicBezier(0.22, 1, 0.36, 1)
				},
				240
			);
		}

		enterTl.add(
			bannerCopyEl,
			{
				id: 'Banner copy reveal',
				opacity: { from: 0, to: 1 },
				y: { from: 12, to: 0 },
				duration: 360,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			380
		);

		enterTl.init();
		// Anime.js has now written initial opacity/transform onto copy & grid items, so clear CSS hold.
		onFlightStart?.();
		activeTimeline = enterTl;

		// Launch playback on the first clean frame after the new route's mount/layout paint commits,
		// so the opening frames of the morph are never eaten by route-mount work.
		let raf1 = 0;
		let raf2 = 0;
		let cancelled = false;
		raf1 = requestAnimationFrame(() => {
			raf2 = requestAnimationFrame(() => {
				if (cancelled) return;
				flightAnim.play();
				enterTl.play();
			});
		});

		return () => {
			cancelled = true;
			cancelAnimationFrame(raf1);
			cancelAnimationFrame(raf2);
			flightAnim.cancel();
			if (activeFlightAnim === flightAnim) activeFlightAnim = undefined;
			revealBanner();
			enterTl.revert();
			if (activeTimeline === enterTl) activeTimeline = undefined;
		};
	}

	onFlightStart?.();
	onBannerReveal?.();

	// Direct page load or deep link into `/[trip]` (not arriving from switcher).
	const directTl = createTimeline({
		id: 'Portfolio direct enter',
		autoplay: true
	});

	directTl.add(
		bannerEl,
		{
			id: 'Direct banner reveal',
			opacity: { from: 0, to: 1 },
			y: { from: 16, to: 0 },
			scale: { from: 0.985, to: 1 },
			duration: 560,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		},
		0
	);

	directTl.add(
		bannerCopyEl,
		{
			id: 'Direct copy reveal',
			opacity: { from: 0, to: 1 },
			y: { from: 12, to: 0 },
			duration: 440,
			ease: cubicBezier(0.22, 1, 0.36, 1)
		},
		120
	);

	if (visibleItems.length) {
		directTl.add(
			visibleItems,
			{
				id: 'Direct grid cascade',
				opacity: { from: 0, to: 1 },
				y: { from: 22, to: 0 },
				duration: 500,
				delay: stagger(32),
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	directTl.init();
	activeTimeline = directTl;

	return () => {
		directTl.revert();
		if (activeTimeline === directTl) activeTimeline = undefined;
	};
}

/**
 * Called during `onNavigate` when returning from `/[trip]` back to `/`.
 * If the hero banner is visible in the viewport, lifts it into a fixed portal (preserving its
 * scrim) and briskly fades the title + grid away so it can fly seamlessly back into the switcher.
 */
export async function startClosePortfolio(slug: string): Promise<boolean> {
	if (reducedMotion()) return false;
	if (!isEditorReady()) await ensureEditor();
	clearPendingFlight();

	const bannerEl = document.querySelector<HTMLElement>('.hero-banner');
	const bannerMediaEl = bannerEl?.querySelector<HTMLElement>('.hero-banner-media');
	const imgEl = bannerMediaEl?.querySelector<HTMLImageElement>('img');
	if (!bannerEl || !bannerMediaEl || !imgEl) return false;

	const from = readRect(bannerEl);
	// If the user scrolled far past the hero banner, fall back to a clean crossfade instead of flying from offscreen.
	if (from.top + from.height < 60 || from.top > window.innerHeight - 60) {
		return false;
	}

	const src = imgEl.currentSrc || imgEl.src;
	if (!src) return false;

	const fromImg = readImageFrame(imgEl, from);
	const photoEl = bannerMediaEl.querySelector<HTMLElement>('.photo');
	const color = photoEl ? getComputedStyle(photoEl).backgroundColor : 'transparent';

	const { portal, shadow, img, scrim } = createPortal(from, fromImg, src, color, 1);
	bannerEl.style.visibility = 'hidden';

	const bannerCopyEl = bannerEl.querySelector<HTMLElement>('.hero-copy');
	if (bannerCopyEl) bannerCopyEl.style.visibility = 'visible';

	pending = { direction: 'close', slug, from, fromImg, src, color, portal, shadow, img, scrim };

	const gridEl = document.querySelector<HTMLElement>('.grid');
	const targets = [bannerCopyEl, gridEl].filter((el): el is HTMLElement => !!el);

	if (targets.length) {
		const outAnim = animate(targets, {
			id: 'Portfolio gallery exit',
			opacity: { from: 1, to: 0 },
			y: { from: 0, to: 10 },
			duration: 120,
			ease: cubicBezier(0.4, 0, 1, 1)
		});
		await outAnim.then(() => {}).catch(() => {});
	}

	return true;
}

/**
 * Called on `/` mount when returning from `/[trip]`.
 * Contracts the floating hero portal smoothly back into the active switcher card while the
 * blurred side cards and switcher chrome settle back into place.
 */
export async function finishClosePortfolio(opts: {
	rootEl: HTMLElement;
	activeCardEl: HTMLElement | undefined;
}): Promise<boolean> {
	const flight = pending && pending.direction === 'close' ? pending : undefined;
	if (!flight) return false;

	if (!isEditorReady()) await ensureEditor();
	pending = undefined;

	const activeFrame = opts.activeCardEl?.querySelector<HTMLElement>('.card-frame');
	const activeImgEl = activeFrame?.querySelector<HTMLImageElement>('img');
	if (!activeFrame || reducedMotion()) {
		removeFlightElements(flight);
		return false;
	}

	const to = readRect(activeFrame);
	const toImg = activeImgEl
		? readImageFrame(activeImgEl, to)
		: {
				cx: to.left + to.width / 2,
				cy: to.top + to.height / 2,
				...coverSize(to.width * 1.1, to.height * 1.1, flight.fromImg.ratio),
				ratio: flight.fromImg.ratio
			};
	activeFrame.style.visibility = 'hidden';

	const returnProxy = createFlightDriver({
		flight,
		to,
		toImg,
		scrimStart: 1,
		scrimEnd: 0,
		scrimWindow: [0, 0.55]
	});

	const returnAnim = animate(returnProxy, {
		id: 'Portfolio cover return',
		progress: { from: 0, to: 1 },
		duration: 540,
		ease: cubicBezier(0.32, 0.12, 0.16, 1),
		autoplay: false,
		onComplete: () => {
			activeFrame.style.visibility = '';
			removeFlightElements(flight);
			if (activeFlightAnim === returnAnim) activeFlightAnim = undefined;
		}
	});
	activeFlightAnim = returnAnim;

	const headerEl = opts.rootEl.querySelector<HTMLElement>('.switcher-header');
	const footerWrapEl = opts.rootEl.querySelector<HTMLElement>('.switcher-footer');
	const trackEl = opts.rootEl.querySelector<HTMLElement>('.switcher-stage .track');

	const settleTl = createTimeline({
		id: 'Switcher return settle',
		autoplay: false
	});

	if (headerEl) {
		settleTl.add(
			headerEl,
			{
				id: 'Return header reveal',
				opacity: { from: 0, to: 1 },
				y: { from: -10, to: 0 },
				duration: 400,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	if (footerWrapEl) {
		settleTl.add(
			footerWrapEl,
			{
				id: 'Return footer reveal',
				opacity: { from: 0, to: 1 },
				y: { from: 12, to: 0 },
				duration: 420,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			180
		);
	}

	if (trackEl) {
		settleTl.add(
			trackEl,
			{
				id: 'Return side cards',
				opacity: { from: 0, to: 1 },
				scale: { from: 0.96, to: 1 },
				duration: 440,
				ease: cubicBezier(0.22, 1, 0.36, 1)
			},
			160
		);
	}

	settleTl.init();
	activeTimeline = settleTl;

	requestAnimationFrame(() => {
		requestAnimationFrame(() => {
			if (activeFlightAnim !== returnAnim) return;
			returnAnim.play();
			settleTl.play();
		});
	});
	return true;
}
