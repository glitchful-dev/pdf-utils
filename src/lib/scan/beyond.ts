import type { Raster } from './flatten';
import { area, cross, distance, dot, isConvex, PHONE_LENS, trim, type Direction, type Point, type Quad } from './geometry';
import { smaller } from './hidden';
import { findSide } from './refine';
import { level } from './writing';

/*
 * A page may run out of the photo. What can be seen of it still tells how it goes on: the sides that leave the photo can
 * be followed up to its border, and how they converge tells how the page lies in front of the camera. That gives the
 * direction of a side that can't be seen at all, and so do the lines of writing on it.
 */

const CUTS = 64;
const LOOKS_AT = 640; // Longest side of the picture that is searched. Finer detail is grain and print.
// Shares of the page's size:
const AT_BORDER = 0.03; // A corner this close to the border of the photo may be one that was cut off.
const REACH = 0.12; // How far off a side may be where it leaves the photo.
const TIGHT = 0.012; // The same at its other end.
const STRIP = 0.02; // How far on both sides of a line the picture is compared.

type Line = { a: Point; b: Point };

/**
 * Finds the line that a side follows as far as it can be seen. Only ends that are `loose` may move far. Paper on one side
 * and something else on the other counts for twice as much as a line printed on the page.
 */
function followSide({ data, width, height }: Raster, { a, b }: Line, size: number, loose: { a: boolean; b: boolean }): Line {
  const length = distance(a, b);
  const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const reach = Math.ceil(size * REACH);
  const strip = Math.max(2, Math.round(size * STRIP));
  const columns = 2 * reach + 1;
  const wide = columns + 2 * strip + 2;
  // How clear an edge there is: a row for each cut across the side, a column for each pixel sideways. -1 outside of the photo.
  const edges = new Float32Array(CUTS * columns).fill(-1);
  const sums = [0, 1, 2].map(() => new Float64Array(wide + 1));
  const known = new Uint16Array(wide + 1);
  const steps = new Float32Array(columns + 2);
  /** The largest difference in colour between the `n` pixels before a place and the `n` after it. */
  const differs = (s: number, n: number) => {
    const [from, to] = [s - n, s + 1 + n];
    const [before, after] = [known[s] - known[from], known[to] - known[s + 1]];
    if (!before || !after) return 0;
    return Math.max(...sums.map((sum) => Math.abs((sum[s] - sum[from]) / before - (sum[to] - sum[s + 1]) / after)));
  };
  for (let i = 0; i < CUTS; i++) {
    const at = (length * (i + 0.5)) / CUTS;
    for (let s = 0; s < wide; s++) {
      const off = s - reach - strip - 1;
      const x = Math.floor(a.x + along.x * at + along.y * off);
      const y = Math.floor(a.y + along.y * at - along.x * off);
      const inside = x >= 0 && y >= 0 && x < width && y < height;
      known[s + 1] = known[s] + (inside ? 1 : 0);
      for (let c = 0; c < 3; c++) sums[c][s + 1] = sums[c][s] + (inside ? data[(y * width + x) * 4 + c] : 0);
    }
    for (let k = 0; k < columns + 2; k++) steps[k] = differs(k + strip, 1);
    for (let k = 0; k < columns; k++) {
      const place = i * columns + k;
      const s = k + strip + 1;
      if (known[s + 1] > known[s]) edges[place] = Math.max(edges[place], 0);
      const step = steps[k + 1];
      if (step <= 5 || step < steps[k] || step < steps[k + 2]) continue;
      const paper = Math.min(1, Math.max(0, differs(s, strip) - 6) / 30);
      const clear = Math.min(1, (step - 5) / 20) * (0.5 + 0.5 * paper);
      edges[place] = Math.max(edges[place], clear);
      // A pixel to the side counts nearly as much.
      if (k > 0) edges[place - 1] = Math.max(edges[place - 1], clear * 0.8);
      if (k < columns - 1) edges[place + 1] = clear * 0.8;
    }
  }

  /** How well a line fits that is moved outwards by so many pixels at each end. Between equals, the closest one is best. */
  const worth = (atA: number, atB: number) => {
    let [sum, seen] = [0, 0];
    for (let i = 0; i < CUTS; i++) {
      const column = Math.round(atA + ((atB - atA) * (i + 0.5)) / CUTS) + reach;
      const edge = column < 0 || column >= columns ? -1 : edges[i * columns + column];
      if (edge < 0) continue;
      sum += edge;
      seen++;
    }
    return seen < CUTS / 5 ? -1 : sum / seen - (0.125 * (Math.abs(atA) + Math.abs(atB))) / reach;
  };
  const tight = Math.max(1, Math.round(size * TIGHT));
  const [rangeA, rangeB] = [loose.a ? reach >> 1 : tight, loose.b ? reach : tight];
  let best = { atA: 0, atB: 0, worth: 0 };
  for (const atA of [-1, 0, 1]) for (const atB of [-1, 0, 1]) best.worth = Math.max(best.worth, worth(atA, atB) + 0.06); // Moving has to pay.
  for (let atA = -rangeA; atA <= rangeA; atA++) {
    for (let atB = -rangeB; atB <= rangeB; atB++) {
      const value = worth(atA, atB);
      if (value > best.worth) best = { atA, atB, worth: value };
    }
  }
  const moved = (p: Point, off: number) => ({ x: p.x + along.y * off, y: p.y - along.x * off });
  return { a: moved(a, best.atA), b: moved(b, best.atB) };
}

const DEGREE = Math.PI / 180;
const unit = (a: Direction): Direction => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

/**
 * Which way the page's top and left side point, in front of the camera. Each side of the outline tells something about
 * that, a `missing` one little: it is only where the page finder believes it. So do lines of `writing` across the page and
 * down it, each given by the plane that it spans with the camera. People hold a phone over a page rather than beside it,
 * which decides where all of that leaves it open.
 */
function lyingLike(corners: Direction[], missing: boolean[], writing: { across: Direction[]; down: Direction[] }): [Direction, Direction] {
  const planes = corners.map((corner, i) => unit(cross(corner, corners[(i + 1) % 4])));
  /** By how much each of these is off, as a multiple of what is usual. */
  const offs = ([across, down]: Direction[]) => [
    ...planes.map((plane, i) => dot(plane, i % 2 ? down : across) / DEGREE / (missing[i] ? 5 : 1)),
    ...writing.across.map((plane) => dot(plane, across) / DEGREE),
    ...writing.down.map((plane) => dot(plane, down) / DEGREE),
    across[2] / DEGREE / 12,
    down[2] / DEGREE / 12,
  ];
  const turned = ([p, q, r]: Direction[], [x, y, z]: Direction): Direction[] => {
    const across = unit([0, 1, 2].map((i) => p[i] + z * q[i] - y * r[i]) as Direction);
    const leaning = [0, 1, 2].map((i) => q[i] - z * p[i] + x * r[i]) as Direction;
    const share = dot(across, leaning);
    const down = unit(leaning.map((v, i) => v - share * across[i]) as Direction);
    return [across, down, cross(across, down)];
  };
  const total = (values: number[]) => values.reduce((sum, value) => sum + value * value, 0);

  // Starts flat in front of the camera, turned like the outline, and improves on that step by step (Levenberg and Marquardt).
  const [tl, tr, br, bl] = corners;
  const top = Math.atan2(tr[1] - tl[1] + br[1] - bl[1], tr[0] - tl[0] + br[0] - bl[0]);
  const left = Math.atan2(bl[1] - tl[1] + br[1] - tr[1], bl[0] - tl[0] + br[0] - tr[0]) - Math.PI / 2;
  const turn = top + Math.atan2(Math.sin(left - top), Math.cos(left - top)) / 2;
  let best: Direction[] = [[Math.cos(turn), Math.sin(turn), 0], [-Math.sin(turn), Math.cos(turn), 0], [0, 0, 1]];
  let now = offs(best);
  let damping = 1e-3;
  for (let round = 0; round < 30 && damping < 1e9; round++) {
    const slopes = [0, 1, 2].map((axis) => {
      const bit = [0, 0, 0].map((_, i) => (i === axis ? 1e-4 : 0)) as Direction;
      return offs(turned(best, bit)).map((off, i) => (off - now[i]) / 1e-4);
    });
    const pull = slopes.map((slope) => -slope.reduce((sum, v, i) => sum + v * now[i], 0)) as Direction;
    const [a, b, c] = slopes.map((p, i) => slopes.map((q, j) => p.reduce((sum, v, k) => sum + v * q[k], i === j ? damping : 0)) as Direction);
    const det = dot(a, cross(b, c));
    const step = [dot(pull, cross(b, c)) / det, dot(a, cross(pull, c)) / det, dot(a, cross(b, pull)) / det] as Direction;
    const length = Math.hypot(...step);
    if (!(length > 1e-6)) break;
    const next = turned(best, step.map((v) => v * Math.min(1, 0.3 / length)) as Direction);
    const then = offs(next);
    if (total(then) < total(now)) [best, now, damping] = [next, then, damping / 4];
    else damping *= 8;
  }
  return [best[0], best[1]];
}

/**
 * Lets the outline of a page that runs out of the photo go on outside of it. The sides that can be seen are put on the
 * page's edges, and the others farther out than anything in the photo. `quick` leaves out reading the direction of lines.
 */
export function goOn(picture: Raster, outline: Quad, quick = false): Quad {
  const { width, height } = picture;
  const size = Math.sqrt(Math.abs(area(outline)));
  const near = size * AT_BORDER;
  const at = outline.map((p) => [p.x < near, p.y < near, p.x > width - near, p.y > height - near]);
  const loose = at.map((borders) => borders.includes(true));
  const reach = Math.max(4, size * 0.01);

  const times = Math.max(1, Math.round(Math.max(width, height) / LOOKS_AT));
  const image = smaller(picture, times);
  const missing: boolean[] = [];
  const lines = outline.map((a, i): Line => {
    const next = (i + 1) % 4;
    const b = outline[next];
    // A side along the border is where the photo ends, not the page, unless there is an edge.
    missing[i] = at[i].some((there, border) => there && at[next][border]) && !((findSide(picture, a, b, reach)?.support ?? 0) > 0.55);
    if (missing[i] || (!loose[i] && !loose[next])) return { a, b };
    const small = (p: Point) => ({ x: p.x / times, y: p.y / times });
    const line = followSide(image, { a: small(a), b: small(b) }, size / times, { a: loose[i], b: loose[next] });
    const [from, to] = [line.a, line.b].map((p) => ({ x: p.x * times, y: p.y * times }));
    const exact = findSide(picture, from, to, reach);
    if (!exact || exact.support <= 0.5) return { a: from, b: to };
    const length = distance(from, to);
    return { a: exact.point, b: { x: exact.point.x + exact.along.x * length, y: exact.point.y + exact.along.y * length } };
  });

  // From here on, a point is the direction it is seen in and a line the plane that it spans with the camera.
  const lens = PHONE_LENS * Math.max(width, height);
  const seen = (p: Point): Direction => [(p.x - width / 2) / lens, (p.y - height / 2) / lens, 1];
  const planes = lines.map(({ a, b }) => cross(seen(a), seen(b)));
  const shown = (p: Direction) => ({ x: p[0] * lens + width / 2, y: p[1] * lens + height / 2 });
  const cornersOf = (planes: Direction[]) => planes.map((plane, i) => cross(planes[(i + 3) % 4], plane).map((v, _, all) => v / all[2]) as Direction);
  if (missing.includes(true)) {
    const corners = cornersOf(planes);
    if (!corners.every((corner) => corner.every(Number.isFinite))) return outline;
    const guess = corners.map(shown) as Quad;
    const writing = quick || !isConvex(guess) ? { across: [], down: [] } : level(picture, trim(guess, picture));
    const plane = ([a, b]: [Point, Point]) => unit(cross(seen(a), seen(b)));
    const ways = lyingLike(corners, missing, { across: writing.across.map(plane), down: writing.down.map(plane) });
    const borders = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }].map(seen);
    missing.forEach((is, i) => {
      if (!is) return;
      const [a, b] = [seen(outline[i]), seen(outline[(i + 1) % 4])];
      const through = (p: Direction) => unit(cross(p, ways[i % 2]));
      const own = through([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 1]);
      const out = dot(own, seen(outline[(i + 2) % 4])) > 0 ? -1 : 1;
      planes[i] = borders.map((p) => ({ plane: through(p), way: out * dot(own, p) })).reduce((best, next) => (next.way > best.way ? next : best), { plane: own, way: 0 }).plane;
    });
  }
  const result = cornersOf(planes).map(shown) as Quad;
  const sound = result.every((p) => p.x > -width && p.y > -height && p.x < 2 * width && p.y < 2 * height); // Not NaN either.
  return sound && isConvex(result) ? result : outline;
}
