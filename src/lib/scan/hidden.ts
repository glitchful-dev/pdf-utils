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
function smaller({ data, width, height }: Raster, times: number): Raster {
  if (times <= 1) return { data, width, height };
  const w = Math.floor(width / times);
  const h = Math.floor(height / times);
  const out = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0, at = 0; y < h; y++) {
    for (let x = 0; x < w; x++, at += 4) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let v = 0; v < times; v++) for (let u = 0; u < times; u++) sum += data[((y * times + v) * width + x * times + u) * 4 + c];
        out[at + c] = sum / (times * times);
      }
    }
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
      const step = (c: number) => Math.abs(colors[(s + 1) * 3 + c] - colors[(s - 1) * 3 + c]);
      steps[s] = Math.max(step(0), step(1), step(2)) || 0; // Nothing to see outside the picture.
    }
    const peak = (s: number) => (steps[s] >= (steps[s - 1] || 0) && steps[s] >= (steps[s + 1] || 0) ? Math.min(1, Math.max(0, (steps[s] - 5) / 20)) : 0);
    // An edge a pixel to the side counts nearly as much.
    for (let s = 1; s <= columns; s++) edges[i * columns + s - 1] = Math.max(peak(s), s > 1 ? peak(s - 1) * 0.8 : 0, s < columns ? peak(s + 1) * 0.8 : 0);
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

const worth = (line: Line) => line.seen + 0.35 * line.rest;

/** The best line where the side is now, give or take a pixel, and the best few others that end somewhere else. */
function linesFor(edges: Float32Array, reach: number, tight: number, backwards: boolean) {
  let now = follow(edges, reach, 0, 0, backwards);
  for (const near of [-1, 0, 1]) {
    for (const far of [-1, 0, 1]) {
      const line = follow(edges, reach, near, far, backwards);
      if (worth(line) > worth(now)) now = line;
    }
  }
  const all: Line[] = [];
  for (let near = -tight; near <= tight; near++) for (let far = -reach; far <= reach; far++) all.push(follow(edges, reach, near, far, backwards));
  all.sort((a, b) => worth(b) - worth(a));
  const best: Line[] = [];
  for (const line of all) {
    if (best.every((other) => Math.abs(other.far - line.far) > 3)) best.push(line);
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
    .slice(0, 2)
    .filter(({ way }) => way > LEAST);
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
