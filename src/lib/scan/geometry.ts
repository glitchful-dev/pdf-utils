/** Points and four-cornered shapes in a picture, and the maths of looking at a flat page from an angle. */

export type Point = { x: number; y: number };

/** Corners clockwise from the page's top left, as fractions of the picture's width and height. */
export type Quad = [Point, Point, Point, Point];

export type Size = { width: number; height: number };

export const FULL: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

const map = (quad: Quad, change: (p: Point, i: number) => Point) => quad.map(change) as Quad;

export const toPixels = (quad: Quad, { width, height }: Size): Quad => map(quad, (p) => ({ x: p.x * width, y: p.y * height }));
export const toFractions = (quad: Quad, { width, height }: Size): Quad => map(quad, (p) => ({ x: p.x / width, y: p.y / height }));

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const mix = (a: Quad, b: Quad, t: number): Quad => map(a, (p, i) => ({ x: p.x + (b[i].x - p.x) * t, y: p.y + (b[i].y - p.y) * t }));

/** The same page after `turns` quarter turns to the right: another corner becomes its top left. */
export const turned = (quad: Quad, turns: number): Quad => map(quad, (_, i) => quad[(((i - turns) % 4) + 4) % 4]);

/** The same shape, a little smaller: each corner moves towards the middle by a share of the way. */
export function inset(quad: Quad, share: number): Quad {
  const middle = { x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 };
  return mix(quad, [middle, middle, middle, middle], share);
}

/** Positive when the corners run clockwise on screen. */
export function area(shape: Point[]): number {
  let sum = 0;
  for (let i = 0; i < shape.length; i++) {
    const a = shape[i];
    const b = shape[(i + 1) % shape.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

const turn = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

/** Whether the shape could be a flat page seen from the front: no crossed sides and no dents. */
export const isConvex = (quad: Quad) => quad.every((p, i) => turn(p, quad[(i + 1) % 4], quad[(i + 2) % 4]) > 0);

/** The farthest any corner moved, in the units of the quads. */
export const farthest = (a: Quad, b: Quad) => Math.max(...a.map((p, i) => distance(p, b[i])));

/** Puts corners in order: clockwise, starting with the one nearest the picture's top left. */
export function ordered(points: Point[]): Quad {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / 4;
  const round = points.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  const first = round.reduce((best, p, i) => (p.x + p.y < round[best].x + round[best].y ? i : best), 0);
  return [0, 1, 2, 3].map((i) => round[(first + i) % 4]) as Quad;
}

/** Row-major 3×3 matrix that takes the unit square, clockwise from its top left, to the quad. */
export type Matrix = [number, number, number, number, number, number, number, number, number];

export function squareTo([a, b, c, d]: Quad): Matrix {
  const dx1 = b.x - c.x;
  const dx2 = d.x - c.x;
  const dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y;
  const dy2 = d.y - c.y;
  const dy3 = a.y - b.y + c.y - d.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  return [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x, b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y, g, h, 1];
}

export function apply(m: Matrix, { x, y }: Point): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}

/** Where a point is inside a quad, the other way round than `apply(squareTo(quad), point)`. */
export function placeIn([a, b, c, d, e, f, g, h, i]: Matrix, { x, y }: Point): Point {
  const w = (d * h - e * g) * x + (b * g - a * h) * y + (a * e - b * d);
  return { x: ((e * i - f * h) * x + (c * h - b * i) * y + (b * f - c * e)) / w, y: ((f * g - d * i) * x + (a * i - c * g) * y + (c * d - a * f)) / w };
}

/** The part of a shape without dents that lies inside of all of these borders, each given by how far inside of it a point is. */
const within = (shape: Point[], borders: ((p: Point) => number)[]) =>
  borders.reduce(
    (rest, inside) =>
      rest.flatMap((p, i) => {
        const q = rest[(i + 1) % rest.length];
        const [a, b] = [inside(p), inside(q)];
        const crossing = a >= 0 !== b >= 0 ? [{ x: p.x + ((q.x - p.x) * a) / (a - b), y: p.y + ((q.y - p.y) * a) / (a - b) }] : [];
        return a >= 0 ? [p, ...crossing] : crossing;
      }),
    shape,
  );

const bordersOf = ({ width, height }: Size) => [(p: Point) => p.x, (p: Point) => p.y, (p: Point) => width - p.x, (p: Point) => height - p.y];

/** Cuts off what lies outside of the picture, in the directions of the page, so that all of it that can be seen stays in. */
export function trim(page: Quad, picture: Size): Quad {
  const seen = within(page, bordersOf(picture));
  if (seen.length < 3) return page;
  const m = squareTo(page);
  const places = seen.map((p) => placeIn(m, p));
  const [xs, ys] = [places.map((p) => p.x), places.map((p) => p.y)];
  const [left, right, top, bottom] = [Math.max(0, Math.min(...xs)), Math.min(1, Math.max(...xs)), Math.max(0, Math.min(...ys)), Math.min(1, Math.max(...ys))];
  const cut = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }].map((p) => apply(m, p)) as Quad;
  return isConvex(cut) ? cut : page;
}

/** How much of what can be seen of one page lies on the other, and how much of what can be seen of both lies on both. */
export function overlap(page: Quad, other: Quad, picture: Size): { ofPage: number; ofBoth: number } {
  const [seen, rest] = [page, other].map((quad) => within(quad, bordersOf(picture)));
  const both = area(within(seen, other.map((a, i) => (p: Point) => turn(a, other[(i + 1) % 4], p))));
  return { ofPage: both / area(seen), ofBoth: both / (area(seen) + area(rest) - both) };
}

/** Focal length of a phone's main camera, as a share of the picture's long side. */
export const PHONE_LENS = 0.77;

/** A direction as seen from the camera: to the right, down and away from it. */
export type Direction = [number, number, number];
export const cross = (a: Direction, b: Direction): Direction => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a: Direction, b: Direction) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Width of the real page divided by its height, worked out from how its sides converge (Zhang and He,
 * "Whiteboard scanning and image enhancement"). The lens is assumed to look at the middle of the picture.
 * `corners` are in pixels.
 */
export function pageRatio(corners: Quad, { width, height }: Size): number {
  const [tl, tr, br, bl] = corners;
  const at = (p: Point): Direction => [p.x - width / 2, p.y - height / 2, 1];
  const [m1, m2, m3, m4] = [at(tl), at(tr), at(bl), at(br)];
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const across: Direction = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1];
  const down: Direction = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];

  // The picture tells the focal length only when both pairs of sides converge. A phone tilted straight
  // over a page shows one pair, so there a typical lens stands in.
  const long = Math.max(width, height);
  const measured = Math.sqrt(-(across[0] * down[0] + across[1] * down[1]) / (across[2] * down[2])) / long;
  const converge = Math.min(Math.abs(across[2]), Math.abs(down[2])) > 0.05;
  const lens = (converge && measured > 0.55 && measured < 1.3 ? measured : PHONE_LENS) * long;
  const length = (n: Direction) => Math.hypot(n[0] / lens, n[1] / lens, n[2]);
  return length(across) / length(down);
}

/** Paper sizes people scan, short side over long side. */
export const PAPERS = [
  { ratio: 210 / 297, within: 0.035 }, // A4, and A5, A3…
  { ratio: 8.5 / 11, within: 0.03 },
  { ratio: 8.5 / 14, within: 0.02 },
  { ratio: 53.98 / 85.6, within: 0.02 }, // Bank and identity cards
];

/** Moves a measured ratio to the paper size it all but matches, so that the page fills its sheet exactly. */
export function snapRatio(ratio: number): number {
  const upright = Math.min(ratio, 1 / ratio);
  const near = PAPERS.map((p) => ({ ...p, off: Math.abs(upright / p.ratio - 1) }))
    .filter((p) => p.off < p.within)
    .sort((a, b) => a.off - b.off)[0];
  if (!near) return ratio;
  return ratio <= 1 ? near.ratio : 1 / near.ratio;
}

/**
 * Pixel size for the flattened page: as sharp as the picture allows, up to `longest` on the long side. `wider` is how
 * much wider for its height the page is than its corners make it look.
 */
export function flatSize(corners: Quad, picture: Size, longest: number, wider = 1): Size {
  const [tl, tr, br, bl] = corners;
  const ratio = snapRatio(pageRatio(corners, picture) * wider);
  let width = Math.max(distance(tl, tr), distance(bl, br));
  let height = Math.max(distance(tl, bl), distance(tr, br));
  if (width / height > ratio) height = width / ratio;
  else width = height * ratio;
  // A long receipt may use as many pixels as a sheet of A4 does.
  const scale = Math.min(1, longest / Math.min(Math.max(width, height), Math.sqrt(width * height * Math.SQRT2)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
