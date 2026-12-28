import { useRef, type MouseEvent, type PointerEvent } from 'react';

export type Way = 'left' | 'right' | 'up' | 'down';
export type Spot = { x: number; y: number };

const SLOP = 9; // A finger is never quite still. Below this it is a tap.
const EDGE = 22;
/** Phones keep the sides of the screen for going back, so nothing that starts there moves sideways here. */
export const atEdge = (event: PointerEvent) => event.pointerType === 'touch' && (event.clientX < EDGE || event.clientX > innerWidth - EDGE);
export const sideways = (way: Way) => way === 'left' || way === 'right';

/** The way a finger went, once it went far enough to tell. */
export function wayOf(dx: number, dy: number, slop = SLOP): Way | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < slop) return null;
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

export const along = (way: Way, dx: number, dy: number) => ({ left: -dx, right: dx, up: -dy, down: dy })[way];

/** Whether a swipe counts: it went far enough, or was quick. Turning back at the end takes it back. */
export const carries = (distance: number, speed: number, enough: number) => speed > -0.15 && (distance > enough || (distance > 18 && speed > 0.45));

/** Gives way less and less, for moving something that has nowhere to go. */
export const resist = (by: number) => Math.sign(by) * 60 * (1 - 1 / (Math.abs(by) / 110 + 1));

/** Speed over the last moments of a movement, in pixels per millisecond. */
export class Speed {
  private trail: { x: number; y: number; t: number }[] = [];

  add(x: number, y: number, t: number) {
    this.trail.push({ x, y, t });
    while (this.trail.length > 2 && t - this.trail[0].t > 90) this.trail.shift();
  }

  get(): Spot {
    const [first, last] = [this.trail[0], this.trail.at(-1)];
    const time = first && last ? last.t - first.t : 0;
    return time > 0 ? { x: (last!.x - first.x) / time, y: (last!.y - first.y) / time } : { x: 0, y: 0 };
  }
}

/**
 * Keeps the browser from making something of its own of what fingers do on an element. `touch-action` alone is not
 * enough: Chrome still takes a quick swipe for a fling, and swallows the next tap to stop it, a second later even.
 * Returns the way to undo it.
 */
export function claimTouches(element: HTMLElement): () => void {
  // An iPhone needs no more than `touch-action`. Claimed there, a tap whose finger rolls by a hair is no click any more.
  if ('standalone' in navigator) return () => {};
  const claim = (event: TouchEvent) => {
    // While someone has zoomed in on the page itself, they need the browser to get out again.
    if (event.cancelable && element.style.touchAction !== 'auto') event.preventDefault();
  };
  element.addEventListener('touchmove', claim, { passive: false }); // React's own can't be.
  return () => element.removeEventListener('touchmove', claim);
}

type Options = {
  /** Ways that lead somewhere. Any other movement is left alone. */
  ways: Way[] | ((target: HTMLElement) => Way[]);
  /** How far it has to go to count. */
  enough?: number;
  /** `distance` is negative while the finger is behind where it started. */
  onMove: (way: Way, distance: number, target: HTMLElement) => void;
  /** `way` is null when it was taken back. `speed` is what the finger still had when it left, in pixels per millisecond. */
  onEnd: (way: Way | null, target: HTMLElement, speed: Spot) => void;
};

/**
 * Swipes, for spreading on an element. Its CSS has to turn off the browser's own handling in the same
 * direction with `touch-action`. What was a swipe is not a click any more.
 */
export function useSwipe({ ways, enough = 70, onMove, onEnd }: Options) {
  const held = useRef<{ id: number; x: number; y: number; edge: boolean; way: Way | null; speed: Speed } | null>(null);
  const swiped = useRef(false);
  const finish = (event: PointerEvent<HTMLElement>, done: boolean) => {
    const start = held.current;
    if (!start || start.id !== event.pointerId) return;
    held.current = null;
    if (!start.way) return;
    start.speed.add(event.clientX, event.clientY, event.timeStamp);
    const speed = start.speed.get();
    const far = along(start.way, event.clientX - start.x, event.clientY - start.y);
    onEnd(done && carries(far, along(start.way, speed.x, speed.y), enough) ? start.way : null, event.currentTarget, speed);
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (!event.isPrimary || event.button !== 0) {
        // A second finger. What the first one moved goes back, or it would stay where it was.
        if (held.current?.way) onEnd(null, event.currentTarget, { x: 0, y: 0 });
        return void (held.current = null);
      }
      swiped.current = false;
      held.current = { id: event.pointerId, x: event.clientX, y: event.clientY, edge: atEdge(event), way: null, speed: new Speed() };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const start = held.current;
      if (!start || start.id !== event.pointerId) return;
      const [dx, dy] = [event.clientX - start.x, event.clientY - start.y];
      start.speed.add(event.clientX, event.clientY, event.timeStamp);
      if (!start.way) {
        const way = wayOf(dx, dy);
        if (!way) return;
        const target = event.currentTarget;
        if ((start.edge && sideways(way)) || !(typeof ways === 'function' ? ways(target) : ways).includes(way)) return void (held.current = null);
        start.way = way;
        swiped.current = true;
        target.setPointerCapture(event.pointerId);
      }
      onMove(start.way, along(start.way, dx, dy), event.currentTarget);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event, true),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => finish(event, false),
    onClickCapture: (event: MouseEvent) => {
      if (!swiped.current) return;
      swiped.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

export type Zoom = { scale: number; x: number; y: number };
export type Box = { width: number; height: number };

export const FIT: Zoom = { scale: 1, x: 0, y: 0 };
export const MOST = 6;

/** Zooms so that the same spot stays under the finger. */
export function zoomAt(zoom: Zoom, spot: Spot, scale: number): Zoom {
  const next = Math.min(MOST, Math.max(1, scale));
  const by = next / zoom.scale;
  return { scale: next, x: spot.x - (spot.x - zoom.x) * by, y: spot.y - (spot.y - zoom.y) * by };
}

/** Keeps the picture, which lies in the middle of its frame, from being pushed out of sight. */
export function within(zoom: Zoom, frame: Box, picture: Box): Zoom {
  const hold = (at: number, room: number, size: number) => {
    const scaled = size * zoom.scale;
    const inset = ((room - size) / 2) * zoom.scale;
    if (scaled <= room) return (room - scaled) / 2 - inset;
    return Math.min(0 - inset, Math.max(room - scaled - inset, at));
  };
  return { scale: zoom.scale, x: hold(zoom.x, frame.width, picture.width), y: hold(zoom.y, frame.height, picture.height) };
}
