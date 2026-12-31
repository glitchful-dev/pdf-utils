import type { Raster } from './flatten';
import { squareTo, type Quad, type Size } from './geometry';
import { clamp } from './net';

/** What can be seen of how a page bends: where its edges run, and which way its lines go. */

const ranked = (values: number[], share: number) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * share)];

/** Finds ranks among many values from 0 to 255, to a quarter, without sorting them. */
class Tally {
  private counts = new Uint32Array(1024);
  private total = 0;

  /** Takes no notice of what isn't a number, which is how places outside of the photo are marked. */
  add(value: number) {
    if (!(value >= 0)) return;
    this.counts[Math.min(1023, value * 4) | 0]++;
    this.total++;
  }

  /** The value below which `share` of them lie. Starts afresh after that. */
  take(share: number): number {
    let left = this.total * share;
    let at = 0;
    while (at < 1023 && (left -= this.counts[at]) > 0) at++;
    const rank = this.total ? at / 4 : NaN;
    this.counts.fill(0);
    this.total = 0;
    return rank;
  }
}

/** The page laid out for looking at, with a margin of what is around it. Red, green and blue; NaN outside of the photo. */
export type Copy = Size & { margin: number; rgb: Float32Array };

/** How far each point of a row moves, in shares of the page. */
export type Shifts = (y: number) => { right: Float32Array; down: Float32Array };

/** `width` and `height` are those of the page; the margin comes on top of them. */
export function layOut({ data, width: w, height: h }: Raster, corners: Quad, { width, height }: Size, margin: number, shifts: Shifts | null): Copy {
  const m = squareTo(corners);
  const [W, H] = [width + 2 * margin, height + 2 * margin];
  const rgb = new Float32Array(W * H * 3);
  for (let y = 0, at = 0; y < H; y++) {
    const shift = shifts?.(y);
    const beside = y < margin || y >= margin + height; // Nobody looks past the corners, so nothing is worked out there.
    for (let x = 0; x < W; x++, at += 3) {
      if (beside && (x < margin || x >= margin + width)) continue;
      const u = (x + 0.5 - margin) / width + (shift ? shift.right[x] : 0);
      const v = (y + 0.5 - margin) / height + (shift ? shift.down[x] : 0);
      const deep = m[6] * u + m[7] * v + 1;
      const px = (m[0] * u + m[1] * v + m[2]) / deep - 0.5;
      const py = (m[3] * u + m[4] * v + m[5]) / deep - 0.5;
      if (!(deep > 0.05 && px >= 0 && py >= 0 && px < w - 1 && py < h - 1)) {
        rgb[at] = rgb[at + 1] = rgb[at + 2] = NaN;
        continue;
      }
      const x0 = px | 0;
      const y0 = py | 0;
      const fx = px - x0;
      const fy = py - y0;
      const p = (y0 * w + x0) * 4;
      const q = p + w * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      rgb[at] = data[p] * w00 + data[p + 4] * w10 + data[q] * w01 + data[q + 4] * w11;
      rgb[at + 1] = data[p + 1] * w00 + data[p + 5] * w10 + data[q + 1] * w01 + data[q + 5] * w11;
      rgb[at + 2] = data[p + 2] * w00 + data[p + 6] * w10 + data[q + 2] * w01 + data[q + 6] * w11;
    }
  }
  return { width, height, margin, rgb };
}

/**
 * Where the paper really ends along a side: how many pixels outside of the straight line between the corners, and how
 * surely from 0 to 1, for every `BIN` pixels along it. `straight` says how much of an edge that line itself lies on.
 */
export type Trace = { off: Float32Array; sure: Float32Array; straight: number };

export const BIN = 6;

/** How much more of an edge a curved path has to lie on than a straight one, to be believed. */
const BETTER = 0.08;
/** A path that is less of an edge than this has to be twice as good as the straight one. */
const CLEAR = 0.45;

/** How far inside of the straight line an edge is looked for, next to how far outside of it. */
const INWARD = 1.5;
/** An edge is followed at any of these slants, in pixels for each bin. */
const SLANTS = [0, -2, 2, -4, 4];
/** What it costs an edge to go a pixel up or down from one bin to the next, and what each costs beyond `STEEP`. */
const TURN = 0.12;
const JUMP = 0.3;
const STEEP = 5;

/** A side that lies on so much of an edge is straight. */
const CERTAIN = 0.75;

/** Sides are top, right, bottom and left. `tie` says how much a path is held to the straight line. */
export function traceSide(copy: Copy, side: number, tie: number): Trace {
  const straight = trace(copy, side, 72, 40, null);
  return straight.straight > CERTAIN ? straight : trace(copy, side, Math.round(copy.margin * INWARD), copy.margin, tie);
}

/** Looks so many pixels inside and outside of the line between the corners; for a straight edge only, if there is no `tie`. */
function trace({ width, height, margin, rgb }: Copy, side: number, inside: number, outside: number, tie: number | null): Trace {
  const lying = side % 2 === 0;
  const W = width + 2 * margin;
  const bins = Math.floor((lying ? width : height) / BIN);
  const deep = Math.min(inside, Math.floor((lying ? height : width) / 2)); // Spot s begins s - deep pixels outside of the side.
  const spots = deep + outside;
  const strip = new Float32Array(bins * spots * 3);
  for (let b = 0; b < bins; b++) {
    for (let s = 0; s < spots; s++) {
      const line = side === 0 || side === 3 ? margin + deep - 1 - s : margin + (lying ? height : width) - deep + s;
      for (let k = 0; k < BIN; k++) {
        const along = margin + b * BIN + k;
        const p = (lying ? line * W + along : along * W + line) * 3;
        for (let c = 0; c < 3; c++) strip[(b * spots + s) * 3 + c] += rgb[p + c] / BIN;
      }
    }
  }
  const tally = new Tally();
  /** What is usual around each bin: the middle one of a few bins in a row, or another one of them by rank. */
  const usually = (one: (b: number) => number, reach: number, share = 0.5) => {
    const all = Array.from({ length: bins }, (_, b) => one(b));
    return Float32Array.from(all, (_, b) => ranked(all.slice(Math.max(0, b - reach), b + reach + 1).filter((v) => v === v), share) ?? NaN);
  };
  // What the paper looks like along the side: its light changes there, more so when it bends. Where the side runs far
  // inside of the straight line, what is next to that is table, and the paper is farther in.
  const colour = (b: number, from: number, to: number) =>
    [0, 1, 2].map((c) => {
      for (let s = from; s < to; s++) tally.add(strip[(b * spots + s) * 3 + c]);
      return tally.take(0.7);
    });
  const unlike = (a: number[], b: number[]) => Math.max(...a.map((v, c) => Math.abs(v - b[c])));
  const usualPaper = Array.from({ length: bins }, (_, b) => {
    const near = colour(b, Math.max(0, deep - 80), deep - 16);
    if (deep < 140) return near;
    const far = colour(b, 0, deep - 100);
    const table = colour(b, deep + 8, Math.min(spots, deep + 60));
    return unlike(near, table) < 0.5 * unlike(near, far) ? far : near;
  });
  // A picture next to the edge hides it, but there is mostly a margin of paper around that.
  const paper = [0, 1, 2].map((c) => usually((b) => usualPaper[b][c], 20, 0.75));
  const local = [0, 1, 2].map((c) => usually((b) => usualPaper[b][c], 3));
  // Every step in colour from the spots before to the spots after may be an edge, if it has paper on its inner side.
  // In colour, because a dark blue header on a dark brown desk is no edge at all in shades of grey.
  const steps = new Float32Array(bins * spots);
  const like = new Float32Array(bins * spots);
  for (let b = 0; b < bins; b++) {
    for (let s = 2; s < spots - 2; s++) {
      const p = (b * spots + s) * 3;
      let step = 0;
      let off = 0;
      let away = 0;
      for (let c = 0; c < 3; c++) {
        const inner = strip[p - 6 + c] + strip[p - 3 + c];
        step = Math.max(step, Math.abs(strip[p + c] + strip[p + 3 + c] - inner) / 2);
        off = Math.max(off, Math.abs(inner / 2 / paper[c][b] - 1));
        away = Math.max(away, Math.abs(inner / 2 / local[c][b] - 1));
      }
      if (!(step >= 0) || !(off >= 0)) continue;
      steps[b * spots + s] = step;
      like[b * spots + s] = Math.exp(-((Math.min(off, away) / 0.2) ** 2));
    }
  }
  // A faint step is an edge where all else is smooth, and nothing among the squares of a tablecloth.
  const usual = usually((b) => {
    for (let s = 2; s < spots - 2; s++) if (steps[b * spots + s]) tally.add(steps[b * spots + s]);
    return tally.take(0.6);
  }, 4);
  const each = steps.map((step, p) => step && (step / (step + 3 + 2 * usual[Math.floor(p / spots)])) * (0.25 + 0.75 * like[p]));
  // An edge goes on without gaps. A line of writing has them between letters, so it counts as little as its gaps do.
  const near = new Float32Array(bins * spots);
  for (let b = 0, p = 0; b < bins; b++) {
    for (let s = 0; s < spots; s++, p++) {
      let most = 0;
      for (let q = Math.max(0, s - 2) - s; q <= Math.min(spots - 1, s + 2) - s; q++) if (each[p + q] > most) most = each[p + q];
      near[p] = most;
    }
  }
  const score = new Float32Array(bins * spots);
  for (let b = 0, p = 0; b < bins; b++) {
    for (let s = 0; s < spots; s++, p++) {
      const own = each[p];
      let most = 0;
      for (const slant of SLANTS) {
        let least = own;
        for (let k = -2; k <= 2 && least > most; k++) {
          const to = s + k * slant;
          if (b + k >= 0 && b + k < bins) least = Math.min(least, to >= 0 && to < spots ? near[p + k * (spots + slant)] : 0);
        }
        if (least > most) most = least;
      }
      score[p] = most;
    }
  }
  // The best line close to the one between the corners.
  let straight = 0;
  let line = [0, 0];
  for (let a = -4; a <= 4; a++) {
    for (let z = -4; z <= 4; z++) {
      let all = 0;
      for (let b = 0; b < bins; b++) {
        const p = b * spots + deep + Math.round(a + ((z - a) * (b + 0.5)) / bins);
        all += Math.max(score[p - 1], score[p], score[p + 1]);
      }
      if (all / bins > straight) [straight, line] = [all / bins, [a, z]];
    }
  }
  const path = Int16Array.from({ length: bins }, (_, b) => {
    const s = deep + Math.round(line[0] + ((line[1] - line[0]) * (b + 0.5)) / bins);
    return [s - 1, s, s + 1].reduce((best, q) => (score[b * spots + q] > score[b * spots + best] ? q : best), s);
  });
  const amiss = tie === null ? null : misfit(strip, bins, spots, deep, paper);
  if (amiss) {
    // A side is straight unless there is a path that is clearly better.
    const curved = pathAlong(score, amiss, bins, spots, deep, tie!);
    let edge = 0;
    curved.forEach((s, b) => (edge += score[b * spots + s] / bins));
    if (edge >= straight + BETTER && (edge >= CLEAR || edge >= 2 * straight) && meets(curved, score, spots, deep)) path.set(curved);
  }

  const off = new Float32Array(bins);
  const own = new Float32Array(bins);
  path.forEach((s, b) => {
    const p = b * spots + s;
    const [before, here, after] = [steps[p - 1], steps[p], steps[p + 1]];
    const turn = before - 2 * here + after;
    off[b] = s - deep + (turn < 0 && here >= before && here >= after ? (0.5 * (before - after)) / turn : 0);
    own[b] = score[p] * (1 - (amiss?.[p] ?? 0));
  });
  // Seen well in many places in a row, or not to be relied on.
  const sure = own.map((v, b) => {
    const row = own.subarray(Math.max(0, b - 7), b + 8);
    return Math.min(v, row.reduce((sum, n) => sum + n, 0) / row.length);
  });
  return { off, sure, straight };
}

/** The path along a side that has the most edge under it. It starts and ends near the corners and doesn't jump for little. */
function pathAlong(score: Float32Array, amiss: Float32Array, bins: number, spots: number, deep: number, tie: number): Int16Array {
  const sum = new Float32Array(bins * spots);
  const from = new Int16Array(bins * spots);
  const ways = new Float32Array(spots);
  const came = new Int16Array(spots);
  const pinned = Math.ceil(bins * 0.04);
  for (let b = 0; b < bins; b++) {
    const at = b * spots;
    if (b) {
      // The best way to come from the bin before: a few pixels up or down cost little, and more of them more.
      const last = sum.subarray(at - spots, at);
      const pass = (s: number, before: number) => {
        if (!(ways[before] - JUMP > ways[s])) return;
        ways[s] = ways[before] - JUMP;
        came[s] = came[before];
      };
      for (let s = 0; s < spots; s++) {
        ways[s] = last[s];
        came[s] = s;
        if (s) pass(s, s - 1);
      }
      for (let s = spots - 2; s >= 0; s--) pass(s, s + 1);
      for (let s = 0; s < spots; s++) {
        let best = s;
        let most = ways[s];
        for (let q = Math.max(0, s - STEEP), end = Math.min(spots - 1, s + STEEP); q <= end; q++) {
          const all = ways[q] - TURN * Math.abs(q - s);
          if (all > most) {
            most = all;
            best = q;
          }
        }
        sum[at + s] = most;
        from[at + s] = came[best];
      }
    }
    for (let s = 0; s < spots; s++) {
      const far = Math.abs(s - deep);
      sum[at + s] += score[at + s] - 0.5 * amiss[at + s] - tie * far - (b < pinned || b >= bins - pinned ? 0.06 * Math.max(0, far - 2) : 0);
    }
  }
  const path = new Int16Array(bins);
  for (let q = 1, last = (bins - 1) * spots; q < spots; q++) if (sum[last + q] > sum[last + path[bins - 1]]) path[bins - 1] = q;
  for (let b = bins - 1; b > 0; b--) path[b - 1] = from[b * spots + path[b]];
  return path;
}

/** How far from a corner an edge may lead past it, in pixels. */
const PAST = 13;
/** And how far its middle has to be off the line between its ends, if it leads to one corner only. */
const CURVED = 15;
/** How many pixels it may leap to and fro. */
const LEAP = 20;

/**
 * Whether an edge leads to the corners. One that runs beside the page belongs to something else, or the page was cut out
 * of a larger one. Where a corner curls up, the edge may leave it at once, but then it doesn't run straight.
 */
function meets(path: Int16Array, score: Float32Array, spots: number, deep: number): boolean {
  const bins = path.length;
  const seen: [number, number][] = [];
  path.forEach((s, b) => score[b * spots + s] >= 0.3 && seen.push([b, s - deep]));
  /** Where the curve through three parts of some points is at `b`. */
  const through = (points: [number, number][], at: number) => {
    const [[a, p], [b, q], [c, r]] = [0, 1, 2].map((k) => {
      const some = points.slice(Math.floor((k * points.length) / 3), Math.floor(((k + 1) * points.length) / 3));
      return [at, 0].map((from, n) => some.reduce((sum, point) => sum + point[n], 0) / some.length - from);
    });
    return (p * b * c) / ((a - b) * (a - c)) + (q * a * c) / ((b - a) * (b - c)) + (r * a * b) / ((c - a) * (c - b));
  };
  /** How far along the side the path is only on its way from the corner at this end to the edge that it follows. */
  const landed = (end: number) => {
    const at = (k: number) => path[Math.abs(end - k)];
    let far = 0;
    for (let k = 0; k < bins * 0.2; k++) if (Math.abs(at(k + 3) - at(k)) > 9) far = k + 3;
    return far;
  };
  const led = [0, bins - 1].filter((end) => {
    const from = landed(end);
    const close = seen.filter(([b]) => Math.abs(b - end) < bins * 0.3 && Math.abs(b - end) >= from);
    return close.length < 6 || Math.abs(through(close, end)) < PAST; // With less it is folded over, or under a finger.
  }).length;
  if (!led) return false;
  // An edge that leaps outwards and back again is that of a sheet that sticks out from under this one, or lies on it.
  const leaps = [0, 0];
  for (let b = Math.ceil(bins * 0.15); b < bins * 0.85; b++) {
    const by = path[b] - path[b - 1];
    if (Math.abs(by) > STEEP || score[b * spots + path[b]] < 0.25) leaps[by > 0 ? 0 : 1] += Math.abs(by);
  }
  if (Math.min(...leaps) > LEAP) return false;
  if (led > 1) return true;
  if (seen.length < bins * 0.6) return false;
  const [first, last] = [0, bins - 1].map((end) => through(seen, end));
  return Math.abs(through(seen, (bins - 1) / 2) - (first + last) / 2) > CURVED;
}

/**
 * How wrong it would be, from 0 to 1, to let the page end at each spot of each bin. What a path further in cuts off has
 * to look like what lies outside, and not like paper; what one further out adds, like paper and not like what follows.
 */
function misfit(strip: Float32Array, bins: number, spots: number, deep: number, paper: Float32Array[]): Float32Array {
  const amiss = new Float32Array(bins * spots);
  const sums = new Float32Array((spots + 1) * 3);
  const plenty = 30 ** 2; // No two things have to differ more than this.
  for (let b = 0; b < bins; b++) {
    for (let s = 0; s < spots * 3; s++) sums[s + 3] = sums[s] + strip[b * spots * 3 + s];
    const mean = (from: number, to: number, c: number) => (sums[Math.min(spots, to) * 3 + c] - sums[from * 3 + c]) / (Math.min(spots, to) - from);
    const apart = (from: number, to: number, other: (c: number) => number) =>
      Math.max(Math.abs(mean(from, to, 0) - other(0)), Math.abs(mean(from, to, 1) - other(1)), Math.abs(mean(from, to, 2) - other(2))) ** 2;
    const sheet = (c: number) => paper[c][b];
    const same = (difference: number) => Math.exp(-difference / (0.04 * sheet(1)) ** 2);
    for (let s = 1; s < spots - 3; s++) {
      let wrong = 0;
      if (s < deep - 3) {
        const paperly = apart(s, deep, sheet);
        // What is just outside of the line may still be paper, when the edge bulges. What is farther out hardly is.
        const outside = Math.max(apart(s, deep, (c) => mean(deep + 2, deep + 10, c)), 0.5 * apart(s, deep, (c) => mean(deep + 25, deep + 50, c)) || 0);
        // A line drawn on the paper has the same on both sides.
        const sides = apart(s + 3, s + 9, (c) => mean(Math.max(0, s - 9), Math.max(1, s - 3), c));
        wrong = Math.max(same(Math.min(paperly, sides)), outside / (outside + Math.min(paperly, plenty) + 9));
      } else if (s > deep + 3) {
        const paperly = apart(deep, s, sheet);
        const beyond = apart(deep, s, (c) => mean(s + 2, s + 10, c));
        wrong = Math.max(0.5 * same(apart(s + 2, s + 10, sheet)), paperly / (paperly + Math.min(beyond, plenty) + 9));
      }
      amiss[b * spots + s] = wrong >= 0 ? wrong : 1; // Nothing can be said where the photo ends.
    }
  }
  return amiss;
}

/** How dark each point of the page is next to the paper around it, from 0 to a half. */
export function inkOf({ width, height, margin, rgb }: Copy): Float32Array {
  const light = new Float32Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    let p = ((y + margin) * (width + 2 * margin) + margin) * 3;
    for (let x = 0; x < width; x++, i++, p += 3) light[i] = 0.3 * rgb[p] + 0.59 * rgb[p + 1] + 0.11 * rgb[p + 2];
  }
  const cell = 15;
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const tally = new Tally();
  const paper = new Float32Array(columns * rows);
  for (let p = 0; p < paper.length; p++) {
    const [left, top] = [(p % columns) * cell, Math.floor(p / columns) * cell];
    for (let y = top; y < Math.min(height, top + cell); y += 2) for (let x = left; x < Math.min(width, left + cell); x += 2) tally.add(light[y * width + x]);
    paper[p] = Math.max(1, tally.take(0.85)); // No number where there is no photo, and so no ink next to that.
  }
  // Pictures have lines of their own. Where a whole cell is far darker than the paper around, there is one.
  const picture = paper.map((v, p) => {
    const [i, j] = [p % columns, Math.floor(p / columns)];
    for (let y = Math.max(0, j - 12); y <= Math.min(rows - 1, j + 12); y += 3) for (let x = Math.max(0, i - 12); x <= Math.min(columns - 1, i + 12); x += 3) tally.add(paper[y * columns + x]);
    return v < 0.65 * tally.take(0.9) ? 1 : 0;
  });
  const ink = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const gy = clamp((y + 0.5) / cell - 0.5, 0, rows - 1);
    const j = Math.floor(gy);
    const below = Math.min(rows - 1, j + 1) * columns;
    for (let x = 0; x < width; x++) {
      const gx = clamp((x + 0.5) / cell - 0.5, 0, columns - 1);
      const i = Math.floor(gx);
      const [a, b, c, d] = [j * columns + i, j * columns + Math.min(columns - 1, i + 1), below + i, below + Math.min(columns - 1, i + 1)];
      if (picture[a] || picture[b] || picture[c] || picture[d]) continue;
      const [fx, fy] = [gx - i, gy - j];
      const dark = 1 - light[y * width + x] / ((paper[a] * (1 - fx) + paper[b] * fx) * (1 - fy) + (paper[c] * (1 - fx) + paper[d] * fx) * fy);
      if (dark > 0.08) ink[y * width + x] = Math.min(0.5, dark);
    }
  }
  return ink;
}

/** A direction seen in the writing: at this point, lines go down by `slope` pixels for every pixel to the right. */
export type Slope = { x: number; y: number; slope: number; weight: number };

/** Pixels across which are taken together, and how many of those make half a block; and half of its height in pixels. */
const PIECE = 8;
const WIDE = 8;
const TALL = 40;
/** Slopes that are tried, on each side of level. */
const STEP = 0.02;
const TRIES = 12;

/** The directions of lines of writing, and of ruled ones, in blocks all over the page. */
export function slopesOf(ink: Float32Array, width: number, height: number): Slope[] {
  const pieces = Math.floor(width / PIECE);
  const sums = new Float32Array(pieces * height);
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < pieces; k++) {
      let sum = 0;
      for (let x = k * PIECE; x < (k + 1) * PIECE; x++) sum += ink[y * width + x];
      sums[k * height + y] = sum / PIECE;
    }
  }
  const found: Slope[] = [];
  const line = new Float32Array(2 * TALL + 3);
  const scores = new Float32Array(2 * TRIES + 1);
  for (let cy = TALL / 2; cy < height - TALL / 4; cy += TALL) {
    for (let k = WIDE / 2; k <= pieces - WIDE / 2; k += 5) {
      const first = Math.max(0, k - WIDE);
      const last = Math.min(pieces, k + WIDE);
      let mass = 0;
      let middle = 0;
      let level = 0;
      for (let i = first; i < last; i++) {
        for (let y = Math.max(0, cy - TALL); y < Math.min(height, cy + TALL); y++) {
          const v = sums[i * height + y];
          mass += v;
          middle += v * (i + 0.5);
          level += v * y;
        }
      }
      if (mass < 6) continue;
      middle /= mass;
      // Added up along the right slope, lines and the gaps between them stand out the most.
      const contrast = (t: number) => {
        line.fill(0);
        for (let i = first; i < last; i++) {
          const down = (t - TRIES) * STEP * (i + 0.5 - middle) * PIECE;
          const whole = Math.floor(down);
          const part = down - whole;
          const top = cy - TALL - 1 + whole;
          for (let q = Math.max(0, -top), end = Math.min(line.length, height - 1 - top); q < end; q++) {
            line[q] += sums[i * height + top + q] * (1 - part) + sums[i * height + top + q + 1] * part;
          }
        }
        let sum = 0;
        for (let q = 2; q < line.length; q++) sum += (line[q] - line[q - 2]) ** 2;
        return sum;
      };
      const coarse: number[] = [];
      let best = 0;
      for (let t = 0; t <= 2 * TRIES; t += 2) {
        coarse.push((scores[t] = contrast(t)));
        if (scores[t] > scores[best]) best = t;
      }
      if (best === 0 || best === 2 * TRIES) continue;
      for (const t of [best - 1, best + 1]) scores[t] = contrast(t);
      if (scores[best + 1] > scores[best]) best++;
      else if (scores[best - 1] > scores[best]) best--;
      const [before, here, after] = [scores[best - 1], scores[best], scores[best + 1]];
      const shift = (0.5 * (before - after)) / (before - 2 * here + after) || 0;
      // Lines of writing come to 5 and more, the stems of its letters to 1 or 2.
      const weight = Math.min(40, here / (ranked(coarse, 0.3) + 0.5) - 1);
      found.push({ x: middle * PIECE, y: level / mass, slope: (best - TRIES + shift) * STEP, weight });
    }
  }
  return found;
}
