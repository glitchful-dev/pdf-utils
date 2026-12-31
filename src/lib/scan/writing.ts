import type { Raster } from './flatten';
import { apply, distance, squareTo, type Point, type Quad } from './geometry';
import { smaller } from './hidden';
import { flip } from './net';
import { inkOf, layOut, slopesOf, type Copy, type Slope } from './traces';

/** What the lines of writing on a page, and ruled ones, tell about how it lies. */

/** `posts` are those that go down the page, kept as if it lay on its side. `lean` is how far from level they all are, on average. */
export type Writing = { lines: Slope[]; posts: Slope[]; lean: number };

/** Few of them say nothing: then it is 0. */
export function leaning(slopes: Slope[]): number {
  let all = 0;
  let sum = 0;
  for (const { slope, weight } of slopes) {
    all += Math.min(1, weight / 5);
    sum += Math.min(1, weight / 5) * Math.min(0.1, Math.abs(slope)) ** 2;
  }
  return all > 8 ? Math.sqrt(sum / all) : 0;
}

export function writingOn(copy: Copy): Writing {
  const { width, height } = copy;
  const ink = inkOf(copy);
  const seen = [slopesOf(ink, width, height), slopesOf(flip(ink, width, height), height, width)];
  // A page may lie on its side. Then its lines are the posts, and what the stems of its letters say is of little worth.
  const usual = seen.map((slopes) => slopes.map((s) => s.weight).sort((a, b) => a - b)[Math.floor(slopes.length * 0.6)] ?? 0);
  const [lines, posts] = seen.map((slopes, i) => slopes.filter((s) => s.weight > Math.max(1.5, usual[1 - i] * 0.35)));
  return { lines, posts, lean: leaning([...lines, ...posts]) };
}

/** Longest side of the page while its writing is looked at. */
const LOOK = 640;

/** The writing on a page of the picture, and the size it was looked at in. Null for a page too small for that. */
export function writingOf(picture: Raster, corners: Quad): (Writing & { width: number; height: number }) | null {
  const [top, right, bottom, left] = corners.map((p, i) => distance(p, corners[(i + 1) % 4]));
  const [wide, high] = [Math.max(top, bottom), Math.max(left, right)];
  const share = Math.min(1, LOOK / Math.max(wide, high));
  const [width, height] = [Math.round(wide * share), Math.round(high * share)];
  if (!(Math.min(width, height) > 120)) return null;
  const by = Math.max(1, Math.floor(1 / share + 0.2));
  const near = corners.map((p) => ({ x: p.x / by, y: p.y / by })) as Quad;
  return { ...writingOn(layOut(smaller(picture, by), near, { width, height }, 0, null)), width, height };
}

/** The slope that most lines have, `at` a height from 0 to 1. It may change from top to bottom. Null when they don't agree. */
function usualSlope(lines: Slope[], height: number): ((at: number) => number) | null {
  const seen = lines.map(({ slope, y, weight }) => ({ slope, at: y / height - 0.5, counts: Math.min(1, weight / 5) })).sort((a, b) => a.slope - b.slope);
  const all = seen.reduce((sum, one) => sum + one.counts, 0);
  if (all < 6) return null;
  let half = all / 2;
  let middle = seen.find((one) => (half -= one.counts) <= 0)?.slope ?? 0;
  let change = 0;
  let agreeing = 0;
  // Those far from the others count less and less.
  for (let round = 0, near = 0.06; round < 12; round++, near = Math.max(0.012, near * 0.75)) {
    let [n, x, y, xx, xy] = [0, 0, 0, 0, 0];
    for (const { slope, at, counts } of seen) {
      const w = counts / (1 + ((slope - middle - change * at) / near) ** 2) ** 2;
      n += w;
      x += w * at;
      y += w * slope;
      xx += w * at * at;
      xy += w * at * slope;
    }
    xx += 0.02 * n; // No change unless there is something to tell it from.
    const det = n * xx - x * x;
    middle = (y * xx - x * xy) / det;
    change = (n * xy - x * y) / det;
    agreeing = n / all;
  }
  return agreeing > 0.5 ? (at) => middle + change * (at - 0.5) : null;
}

/** Two lines that go across the page the way its writing does, and two that go down it, as far as there is any. In pixels of the picture. */
export function level(picture: Raster, corners: Quad): { across: [Point, Point][]; down: [Point, Point][] } {
  const writing = writingOf(picture, corners);
  if (!writing) return { across: [], down: [] };
  const { lines, posts, width, height } = writing;
  const m = squareTo(corners);
  const two = (slopes: Slope[], long: number, high: number, place: (along: number, at: number) => Point) => {
    const slope = usualSlope(slopes, high);
    if (!slope) return [];
    return [0.2, 0.8].map((at): [Point, Point] => {
      const falls = (slope(at) * long) / high / 4;
      return [apply(m, place(0.25, at - falls)), apply(m, place(0.75, at + falls))];
    });
  };
  return { across: two(lines, width, height, (along, at) => ({ x: along, y: at })), down: two(posts, height, width, (along, at) => ({ x: at, y: along })) };
}
