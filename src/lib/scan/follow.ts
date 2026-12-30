import { flatten, type Raster } from './flatten';
import { area, farthest, mix, toPixels, type Quad } from './geometry';

/** One look at a camera frame. */
export type Sighting = {
  /** The page's outline, or null when there is none. */
  quad: Quad | null;
  /** The outline before a covered corner was moved. Whether a corner counts as covered may change while the page lies still. */
  before?: Quad;
  /** Whether the page runs out of the picture. */
  cut?: boolean;
  /** Whether the outline is good enough to take the picture without asking. */
  sure?: boolean;
  /** What is on the page, very roughly: enough to tell it from the next one. */
  print?: Float32Array;
  /** Average brightness of the frame, 0 to 255. */
  light: number;
};

export type Hint = 'search' | 'dark' | 'closer' | 'cut' | 'tap' | 'hold' | 'next';

export type View = {
  quad: Quad | null;
  hint: Hint;
  /** How far the wait for a sharp picture has come, 0 to 1. At 1 it is time to take it. */
  steady: number;
};

const STILL = 0.014; // Corners may wander this far, as a share of the picture, and still count as still.
const HOLD = 700; // How long they have to, in milliseconds.
const FORGET = 350; // How long an outline stays when the page is not found for a moment.
/** Prints more alike than this are the same page. Look-alike letters stay below 0.5. */
export const SAME = 0.55;

/** Turns sightings, which jump around a little, into a calm outline, a hint and the moment to take the picture. */
export class Follower {
  private shown: Quad | null = null;
  private seenAt = -Infinity;
  private bare: Quad | null = null;
  private anchor: Quad | null = null;
  private stillSince = 0;
  private doubt: Quad | null = null;
  private last: Float32Array | null = null;
  private unsure = 0;

  /** Call after taking a picture, so that the same page isn't taken again. */
  taken(print: Float32Array | undefined) {
    this.last = print ?? null;
    this.anchor = null;
  }

  see({ quad, before, cut, sure, print, light }: Sighting, now: number): View {
    if (!quad) {
      this.anchor = null;
      this.doubt = null;
      if (now - this.seenAt > FORGET) this.shown = null;
      return { quad: this.shown, hint: light < 38 ? 'dark' : 'search', steady: 0 };
    }

    const bare = before ?? quad;
    const moved = this.shown ? farthest(this.shown, quad) : Infinity;
    if (this.shown && moved > 0.12 && !(this.bare && farthest(this.bare, bare) < 0.06) && !(this.doubt && farthest(this.doubt, quad) < 0.06)) {
      // A sudden jump is a mistake as often as not. Believe it when it is seen twice.
      this.doubt = quad;
      this.anchor = null;
      if (now - this.seenAt <= FORGET) return { quad: this.shown, hint: 'hold', steady: 0 };
    }
    this.doubt = null;
    // Small differences are noise and get smoothed; larger ones are the hand moving, and are followed at once.
    this.shown = this.shown && moved < 0.12 ? mix(this.shown, quad, Math.min(1, 0.3 + moved * 25)) : quad;
    this.bare = bare;
    this.seenAt = now;

    if (print && this.last && likeness(print, this.last) > SAME) {
      this.anchor = null;
      return { quad: this.shown, hint: 'next', steady: 0 };
    }
    if (area(quad) < 0.12) return this.wait('closer');
    if (cut || quad.filter((p) => p.x < 0.004 || p.y < 0.004 || p.x > 0.996 || p.y > 0.996).length >= 2) return this.wait('cut');
    // One unsure look among sure ones is the camera finding its focus.
    this.unsure = sure ? 0 : this.unsure + 1;
    if (this.unsure > 1) return this.wait('tap');

    if (!this.anchor || farthest(this.anchor, bare) > STILL) {
      this.anchor = bare;
      this.stillSince = now;
    }
    return { quad: this.shown, hint: 'hold', steady: Math.min(1, (now - this.stillSince) / HOLD) };
  }

  private wait(hint: Hint): View {
    this.anchor = null;
    return { quad: this.shown, hint, steady: 0 };
  }
}

const PRINT = 32;

/** The average around each cell, `reach` cells each way. */
function around(cells: Float32Array, reach: number): Float32Array {
  const out = new Float32Array(cells.length);
  for (let y = 0; y < PRINT; y++) {
    for (let x = 0; x < PRINT; x++) {
      let sum = 0;
      let n = 0;
      for (let v = Math.max(0, y - reach); v <= Math.min(PRINT - 1, y + reach); v++) {
        for (let u = Math.max(0, x - reach); u <= Math.min(PRINT - 1, x + reach); u++, n++) sum += cells[v * PRINT + u];
      }
      out[y * PRINT + x] = sum / n;
    }
  }
  return out;
}

/** A tiny picture of what is on the page, for telling pages apart. Neither shadows nor the lamp show in it. */
export function printOf(frame: Raster, quad: Quad): Float32Array {
  const fine = 4;
  const { data } = flatten(frame, toPixels(quad, frame), { width: PRINT * fine, height: PRINT * fine });
  const cells = new Float32Array(PRINT * PRINT);
  for (let y = 0, p = 0; y < PRINT * fine; y++) {
    for (let x = 0; x < PRINT * fine; x++, p += 4) cells[((y / fine) | 0) * PRINT + ((x / fine) | 0)] += data[p] + data[p + 1] + data[p + 2];
  }
  const soft = around(cells, 1);
  const light = around(soft, 3);
  return soft.map((cell, i) => cell / Math.max(1, light[i]) - 1);
}

/** 1 for the same page, around 0 for unrelated ones. Allows for corners that were found a little apart. */
export function likeness(a: Float32Array, b: Float32Array): number {
  const edge = 3;
  let best = -1;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let y = edge; y < PRINT - edge; y++) {
        for (let x = edge; x < PRINT - edge; x++) {
          const p = a[y * PRINT + x];
          const q = b[(y + dy) * PRINT + x + dx];
          ab += p * q;
          aa += p * p;
          bb += q * q;
        }
      }
      // Two blank pages have nothing to compare, and are the same as far as anyone can tell.
      if (aa < 0.03 && bb < 0.03) return 1;
      best = Math.max(best, ab / Math.sqrt(aa * bb || 1));
    }
  }
  return best;
}
