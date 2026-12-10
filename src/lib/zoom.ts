import { clamp, rubberBand, type Point } from './gestures.ts';
import { center, type Placement } from './hero.svelte.ts';

export const REST: Placement = { x: 0, y: 0, sx: 1, sy: 1 };

export const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** The box a zoomed photo shows within: its slide, inside the padding. */
function frame(img: HTMLElement) {
	const slide = img.offsetParent as HTMLElement;
	const r = slide.getBoundingClientRect();
	const pad = getComputedStyle(slide);
	const [t, rt, b, l] = [pad.paddingTop, pad.paddingRight, pad.paddingBottom, pad.paddingLeft].map(parseFloat);
	return { left: r.left + l, top: r.top + t, width: r.width - l - rt, height: r.height - t - b };
}

/**
 * How far photo `img` zoomed to `s` can move: up to its edges where it's bigger than its
 * frame, and not at all where it's smaller (drifting from where it rests to the middle of the
 * frame as it grows).
 */
function bounds(img: HTMLElement, s: number) {
	const box = frame(img);
	const c = center(img);
	const axis = (middle: number, size: number, room: number): [number, number] => {
		const over = (s * size - room) / 2;
		if (over > 0) return [middle - over, middle + over];
		const p = room > size ? middle * clamp(((s - 1) * size) / (room - size), 0, 1) : middle;
		return [p, p];
	};
	return {
		x: axis(box.left + box.width / 2 - c.x, img.offsetWidth, box.width),
		y: axis(box.top + box.height / 2 - c.y, img.offsetHeight, box.height)
	};
}

/** `z` moved within bounds, or rubber-banding past them when given room to `give` (px). */
export function within(img: HTMLElement, z: Placement, give = 0): Placement {
	const b = bounds(img, z.sx);
	const fit = (v: number, [lo, hi]: [number, number]) => {
		if (v < lo) return lo - (give ? rubberBand(lo - v, give) : 0);
		if (v > hi) return hi + (give ? rubberBand(v - hi, give) : 0);
		return v;
	};
	return { ...z, x: fit(z.x, b.x), y: fit(z.y, b.y) };
}

/** `img` zoomed from `z` to `s` around the point at `m`, which ends up at `to`. */
export function around(img: HTMLElement, z: Placement, s: number, m: Point, to = m): Placement {
	const c = center(img);
	const k = s / z.sx;
	return { x: to.x - c.x - k * (m.x - c.x - z.x), y: to.y - c.y - k * (m.y - c.y - z.y), sx: s, sy: s };
}
