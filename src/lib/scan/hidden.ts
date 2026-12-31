import type { Raster } from './flatten';
import { area, distance, isConvex, pageRatio, PAPERS, type Point, type Quad } from './geometry';
import { judge } from './hidden-trees';

/*
 * One corner of a page is often covered: by the folded first page of a stapled set, or by a thumb. The page finder
 * then tends to cut it off where the cover begins. But the two sides that meet there can be seen further along, so
 * the corner is where they lead. This looks for such sides, and tells good finds from lines that just happen to fit.
 */

/** Another place for one corner of an outline, and what speaks for it. */
export type Move = {
  quad: Quad;
  corner: number;
  /** How much of the two sides lies on an edge, away from the corner. The weaker side counts, here and below. */
  seen: number;
  /** The same for the sides as they were. */
  seenBefore: number;
  /** How much of the sides as they were lies on an edge near the corner. */
  nearBefore: number;
  /** How far along the sides one can go from their other ends without losing the edge. */
  run: number;
  runBefore: number;
  /** How far the shape is from that of common paper. */
  odd: number;
};

const CUTS = 56;
const LOOKS_AT = 640; // Longest side of the picture that is searched. Finer detail is grain and print.
const REACH = 0.14; // How far off a side may be at the corner in doubt, as a share of the page's size.
const [LEAST, MOST] = [0.02, 0.25]; // How far a corner moves. Less is not worth the risk.
const FAR = 0.6; // The part of a side that counts as away from the corner.

/** Makes a picture a whole number of times smaller. */
export function smaller({ data, width, height }: Raster, times: number): Raster {
  if (times < 2) return { data, width, height };
  const [w, h] = [Math.floor(width / times), Math.floor(height / times)];
  const out = new Uint8ClampedArray(w * h * 4).fill(255);
  const sums = new Uint32Array(w * 3);
  for (let y = 0, at = 0; y < h; y++) {
    sums.fill(0);
    for (let row = y * times; row < (y + 1) * times; row++) {
      for (let x = 0, p = row * width * 4; x < w * 3; x += 3) {
        for (let i = 0; i < times; i++, p += 4) {
          sums[x] += data[p];
          sums[x + 1] += data[p + 1];
          sums[x + 2] += data[p + 2];
        }
      }
    }
    for (let x = 0; x < w * 3; x += 3, at += 4) for (let c = 0; c < 3; c++) out[at + c] = sums[x + c] / (times * times);
  }
  return { data: out, width: w, height: h };
}

/** How clear an edge there is around a side, from 0 to 1: a row for each cut across it, a column for each pixel sideways. */
function edgesAround({ data, width, height }: Raster, a: Point, b: Point, reach: number): Float32Array {
  const length = distance(a, b);
  const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const columns = 2 * reach + 1;
  const edges = new Float32Array(CUTS * columns);
  const colors = new Float32Array((columns + 2) * 3);
  const steps = new Float32Array(columns + 2);
  for (let i = 0; i < CUTS; i++) {
    const at = length * placeOf(i);
    for (let s = 0; s < columns + 2; s++) {
      const off = s - reach - 1;
      const x = a.x + along.x * at + along.y * off - 0.5;
      const y = a.y + along.y * at - along.x * off - 0.5;
      const inside = x >= 0 && y >= 0 && x <= width - 1 && y <= height - 1;
      const x0 = Math.min(width - 2, Math.floor(x));
      const y0 = Math.min(height - 2, Math.floor(y));
      const [fx, fy] = [x - x0, y - y0];
      const p = (y0 * width + x0) * 4;
      const q = p + width * 4;
      for (let c = 0; c < 3; c++) {
        colors[s * 3 + c] = inside ? (data[p + c] * (1 - fx) + data[p + 4 + c] * fx) * (1 - fy) + (data[q + c] * (1 - fx) + data[q + 4 + c] * fx) * fy : NaN;
      }
    }
    for (let s = 1; s <= columns; s++) {
      const [p, q] = [(s - 1) * 3, (s + 1) * 3];
      const step = Math.max(Math.abs(colors[q] - colors[p]), Math.abs(colors[q + 1] - colors[p + 1]), Math.abs(colors[q + 2] - colors[p + 2]));
      steps[s] = step || 0; // Nothing to see outside the picture.
    }
    for (let s = 1; s <= columns; s++) {
      const step = steps[s];
      if (step <= 5 || step < steps[s - 1] || step < steps[s + 1]) continue;
      const clear = Math.min(1, (step - 5) / 20);
      const at = i * columns + s - 1;
      edges[at] = Math.max(edges[at], clear);
      // A pixel to the side counts nearly as much.
      if (s > 1) edges[at - 1] = Math.max(edges[at - 1], clear * 0.8);
      if (s < columns) edges[at + 1] = Math.max(edges[at + 1], clear * 0.8);
    }
  }
  return edges;
}

/** Where along a side a cut is, as a share of its length. */
const placeOf = (cut: number) => 0.02 + (0.96 * (cut + 0.5)) / CUTS;

/** A line close to a side, by how far it is moved outwards at the end where the corner is in doubt and at the other one. */
type Line = { far: number; near: number; seen: number; rest: number; run: number };

function follow(edges: Float32Array, reach: number, near: number, far: number, backwards: boolean): Line {
  const columns = 2 * reach + 1;
  let [seen, seenOf, rest, restOf, run, missed] = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < CUTS; i++) {
    const place = placeOf(i);
    const column = Math.round(near + (far - near) * place) + reach;
    const edge = column < 0 || column >= columns ? 0 : edges[(backwards ? CUTS - 1 - i : i) * columns + column];
    if (missed < 4) {
      if (edge > 0.15) [run, missed] = [place, 0];
      else missed++;
    }
    if (place < FAR) {
      seen += edge;
      seenOf++;
    } else {
      rest += edge;
      restOf++;
    }
  }
  return { near, far, seen: seen / seenOf, rest: rest / restOf, run };
}

const NEARER = 0.35; // What the part of a side near the corner counts, which may be covered.
const worth = (line: Line) => line.seen + NEARER * line.rest;

const FIRST = Array.from({ length: CUTS }, (_, i) => placeOf(i)).filter((place) => place < FAR).length;
/** The same without the rest, for trying many lines. */
function worthOf(edges: Float32Array, reach: number, near: number, far: number, backwards: boolean): number {
  const columns = 2 * reach + 1;
  let [seen, rest] = [0, 0];
  for (let i = 0; i < CUTS; i++) {
    const column = Math.round(near + (far - near) * (0.02 + (0.96 * (i + 0.5)) / CUTS)) + reach;
    if (column < 0 || column >= columns) continue;
    const edge = edges[(backwards ? CUTS - 1 - i : i) * columns + column];
    if (i < FIRST) seen += edge;
    else rest += edge;
  }
  return seen / FIRST + (NEARER * rest) / (CUTS - FIRST);
}

/** The best line where the side is now, give or take a pixel, and the best few others that end somewhere else. */
function linesFor(edges: Float32Array, reach: number, tight: number, backwards: boolean) {
  let now = follow(edges, reach, 0, 0, backwards);
  for (const near of [-1, 0, 1]) {
    for (const far of [-1, 0, 1]) {
      const line = follow(edges, reach, near, far, backwards);
      if (worth(line) > worth(now)) now = line;
    }
  }
  // For every place where the line may end, the best place for it to begin.
  const ends = Array.from({ length: 2 * reach + 1 }, (_, i) => {
    const end = { far: i - reach, near: 0, worth: -1 };
    for (let near = -tight; near <= tight; near++) {
      const value = worthOf(edges, reach, near, end.far, backwards);
      if (value > end.worth) [end.near, end.worth] = [near, value];
    }
    return end;
  }).sort((a, b) => b.worth - a.worth);
  const best: Line[] = [];
  for (const { near, far } of ends) {
    if (best.every((other) => Math.abs(other.far - far) > 3)) best.push(follow(edges, reach, near, far, backwards));
    if (best.length === 5) break;
  }
  return { now, best };
}

type Found = Move & { gain: number; way: number };

/** Finds up to two corners that may belong elsewhere, the more promising one first. */
export function movesFor(picture: Raster, outline: Quad): Move[] {
  const times = Math.max(1, Math.round(Math.max(picture.width, picture.height) / LOOKS_AT));
  const image = smaller(picture, times);
  const quad = outline.map((p) => ({ x: p.x / times, y: p.y / times })) as Quad;
  const size = Math.sqrt(area(quad));
  if (!(size > 40)) return [];
  const reach = Math.ceil(size * REACH);
  const tight = Math.max(1, Math.round(size * 0.012));
  const edges = quad.map((p, i) => edgesAround(image, p, quad[(i + 1) % 4], reach));

  const found: Found[] = [];
  for (let corner = 0; corner < 4; corner++) {
    const before = (corner + 3) % 4;
    const after = (corner + 1) % 4;
    const [a, c, b] = [quad[before], quad[corner], quad[after]];
    const sideA = linesFor(edges[before], reach, tight, false);
    const sideB = linesFor(edges[corner], reach, tight, true);
    let best: Found | null = null;
    for (const lineA of sideA.best) {
      for (const lineB of sideB.best) {
        const [a1, a2] = [beside(a, a, c, lineA.near), beside(c, a, c, lineA.far)];
        const [b1, b2] = [beside(b, c, b, lineB.near), beside(c, c, b, lineB.far)];
        const meeting = meet(a1, a2, b1, b2);
        if (!meeting) continue;
        const moved = [...quad] as Quad;
        [moved[before], moved[corner], moved[after]] = [a1, meeting, b1];
        const way = distance(meeting, c) / size;
        if (way > MOST || !isConvex(moved)) continue;
        const gain = worth(lineA) + worth(lineB) - worth(sideA.now) - worth(sideB.now) - 0.5 * way;
        if (gain <= Math.max(0.1, best?.gain ?? 0)) continue;
        best = {
          quad: moved.map((p) => ({ x: p.x * times, y: p.y * times })) as Quad,
          corner,
          gain,
          way,
          seen: Math.min(lineA.seen, lineB.seen),
          seenBefore: Math.min(sideA.now.seen, sideB.now.seen),
          nearBefore: Math.min(sideA.now.rest, sideB.now.rest),
          run: Math.min(lineA.run, lineB.run),
          runBefore: Math.min(sideA.now.run, sideB.now.run),
          odd: oddness(pageRatio(moved, image)),
        };
      }
    }
    if (best) found.push(best);
  }
  return found
    .sort((a, b) => b.gain - a.gain)
    .filter(({ way }) => way > LEAST)
    .slice(0, 2);
}

/** A point moved outwards from the side between two others. */
function beside(p: Point, from: Point, to: Point, off: number): Point {
  const length = distance(from, to);
  return { x: p.x + ((to.y - from.y) / length) * off, y: p.y - ((to.x - from.x) / length) * off };
}

function meet(a: Point, b: Point, c: Point, d: Point): Point | null {
  const [ab, cd] = [{ x: b.x - a.x, y: b.y - a.y }, { x: d.x - c.x, y: d.y - c.y }];
  const det = ab.x * cd.y - ab.y * cd.x;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((c.x - a.x) * cd.y - (c.y - a.y) * cd.x) / det;
  return { x: a.x + ab.x * t, y: a.y + ab.y * t };
}

const oddness = (ratio: number) => Math.min(0.5, ...PAPERS.flatMap((paper) => [Math.abs(Math.log(ratio / paper.ratio)), Math.abs(Math.log(ratio * paper.ratio))]));

/**
 * How likely a move makes the outline better, from 0 to 1. `support` is how much of the moved outline lies on edges,
 * `off` how far from the moved corner the page finder sees it when it looks there again, as a share of the way moved.
 */
export const trust = (move: Move, support: number, off: number) => judge(evidence(move, support, off));

export const evidence = ({ seen, seenBefore, nearBefore, run, runBefore, odd }: Move, support: number, off: number) => [
  seen,
  seen - seenBefore,
  nearBefore,
  run,
  run - runBefore,
  odd,
  support,
  Math.min(off, 3),
];
