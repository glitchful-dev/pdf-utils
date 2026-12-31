import type { Raster } from './flatten';
import { apply, cross, distance, dot, farthest, flatSize, FULL, PHONE_LENS, squareTo, toPixels, type Direction, type Point, type Quad, type Size } from './geometry';
import { smaller } from './hidden';
import { clamp, flip, settle, valueAt, type Cloth, type Wish } from './net';
import { BIN, layOut, traceSide, type Copy, type Shifts, type Slope, type Trace } from './traces';
import { leaning, writingOn, type Writing } from './writing';

/**
 * How a page that isn't flat strays from the flat one between its corners: for a net of columns × rows points all over
 * the page, how far to the right and down of its place each of them is seen, in shares of the page's width and height.
 * And how much wider for its height the page really is than its corners make it look.
 */
export type Bend = { columns: number; rows: number; right: Float32Array; down: Float32Array; wider: number };

/** Long side of the page while it is looked at. */
const LOOK = 800;
/** Pages smaller than this tell nothing of how they bend. */
const SMALL = 200;
/** How far around it to look for its edges, as a share of that. */
const AROUND = 0.18;
/** A bend of fewer pixels than this is as likely a slip as a bend, and hardly shows. */
const SEEN = 4.5;
/** The page is straightened, looked at again, and so on: a strong bend comes out bit by bit. */
const ROUNDS = 3;
/** How much to leave out along the edges, so that no sliver of the table is left. */
const HAIR = 1.5;

/** Both parts of the bend in pixels. The one to the right is kept as if the page lay on its side, so that both are alike. */
type Field = { right: Float64Array; down: Float64Array };

const COLUMNS = 17;
const ROWS = 23;
/** Seen along its lines a page may take any shape. From line to line it changes little, as paper bends one way only. */
const upright: Cloth = { columns: COLUMNS, rows: ROWS, loose: [2.5, 0.4], pull: 60 };
const lying: Cloth = { ...upright, columns: ROWS, rows: COLUMNS };
/** Paper that can't bend. */
const STIFF = { loose: [0.02, 0.02] as [number, number], pull: 500 };

/**
 * Finds out how the page bends. Null when it is flat, or when straightening it wouldn't help. `corners` are in pixels, and
 * `set` says that a person put them where they are: that may be inside of the paper, and it is where the page ends.
 */
export function bendOf(picture: Raster, corners: Quad, set = false): Bend | null {
  const { width, height } = flatSize(corners, picture, LOOK);
  if (!(Math.min(width, height) >= SMALL)) return null;
  // Someone who takes the whole photo for the page wants it as it is.
  if (farthest(corners, toPixels(FULL, picture)) < Math.max(picture.width, picture.height) * 0.01) return null;
  const sides = corners.map((p, i) => distance(p, corners[(i + 1) % 4]));
  const by = Math.max(1, Math.floor(Math.max(...sides) / Math.max(width, height) + 0.2));
  const small = smaller(picture, by);
  const near = corners.map((p) => ({ x: p.x / by, y: p.y / by })) as Quad;
  const margin = Math.round(Math.max(width, height) * AROUND);
  const look = (field: Field | null, round: number) => {
    const shifts = field && follow(toBend(field, width, height), { width, height }, margin);
    return view(layOut(small, near, { width, height }, margin, shifts), round);
  };

  const nothing: Field = { right: new Float64Array(COLUMNS * ROWS), down: new Float64Array(COLUMNS * ROWS) };
  const fit = ({ sides, lines, posts }: View, { right, down }: Field, stiff = false): Field => ({
    down: settle([...ends(sides, width, down, upright, set), ...levels(lines, width, height, down, upright)], stiff ? { ...upright, ...STIFF } : upright, 4).net,
    right: settle([...ends([sides[3], sides[2], sides[1], sides[0]], height, right, lying, set), ...levels(posts, height, width, right, lying)], stiff ? { ...lying, ...STIFF } : lying, 4).net,
  });
  const whole = look(null, 0);
  // Paper whose edges all run straight is flat, however its lines were written. Only its corners may be a little off.
  if (whole.sides.every(runsStraight)) {
    const moved = plane(fit({ ...whole, lines: [], posts: [] }, nothing, true), width, height);
    return set || apart(moved, nothing) < SEEN ? null : toBend(moved, width, height);
  }
  // An edge that doesn't join the corners that someone set is another one than what they meant.
  const meant = whole.sides.map((side) => !set || joins(side, 0.02 * Math.max(width, height)));
  const only = (seen: View): View => ({ ...seen, sides: seen.sides.map((side, i) => (meant[i] ? side : unseen(side))) });
  const first = only(whole);
  let [home, field, last] = [nothing, nothing, first];
  let level = first;
  // The page may well be flat, and only its corners aren't where they should be.
  const tilted = plane(fit(first, nothing, true), width, height);
  if (!set && apart(tilted, nothing) >= SEEN && leanWith(first, tilted, width, height) < first.lean * 0.8) {
    const seen = look(tilted, 1);
    if (seen.lean < first.lean / 2 && seen.lean < first.lean - 0.006 && gained(first, seen).edges > -0.03) {
      home = field = tilted;
      last = level = seen;
    }
  }
  for (let round = 1; round <= ROUNDS; round++) {
    const before = field;
    field = fit(last, before);
    if (apart(field, nothing) < SEEN) return null;
    if (round > 1 && apart(field, before) < SEEN / 1.5) break;
    last = only(look(field, round));
  }
  const flat = home !== nothing && gained(level, last).edges < 0.04 && level.lean - last.lean < 0.003;
  if (flat) [field, last] = [home, level];
  // Sides without an edge, as where the photo ends, have no say in it.
  const { gains, edges } = gained(first, last);
  const print = first.lean - last.lean;
  // All sides together may be faint, and still show that they lay better before.
  if (first.sides.reduce((sum, side, i) => sum + side.straight - last.sides[i].straight, 0) > 0.25) return null;
  // With no edge at all it may be a flat page anywhere in the photo, unless this makes its lines all but level.
  if (gains.every((gain) => gain === null) && last.lean > first.lean / 3) return null;
  // Paper whose edges are all straight is flat, and lines that aren't level on it were written that way.
  if (first.sides.every((side) => side.straight > 0.5) && edges < 0.03) return null;
  if (!((edges > 0.04 && print > -0.002) || (print > 0.002 && edges > -0.06) || print > 0.02)) return null;
  // Lines that don't become level are none of writing but of a picture. Corners that someone set aren't left for less.
  if (edges < 0.04 && last.lean > Math.min(0.02, first.lean * 0.4)) return null;
  if (set && last.lean > first.lean / 2) return null;
  if (flat) return toBend(field, width, height);
  // How paper bends shows only next to how it would lie if it was flat.
  const tilt = plane(field, width, height);
  const { field: spaced, wider } = space(blend(field, tilt, -1), width, height, eyeOver(cornersOf(tilt, corners, width, height), picture));
  return toBend(blend(spaced, tilt, 1), width, height, wider);
}

/** How far two of them are apart, at most. */
const apart = (a: Field, b: Field) => Math.max(...a.right.map((v, i) => Math.abs(v - b.right[i])), ...a.down.map((v, i) => Math.abs(v - b.down[i])));

const blend = (a: Field, b: Field, times: number): Field => ({ right: a.right.map((v, i) => v + times * b.right[i]), down: a.down.map((v, i) => v + times * b.down[i]) });

/** Where the corners of a page go with a field. */
function cornersOf({ right, down }: Field, corners: Quad, width: number, height: number): Quad {
  const m = squareTo(corners);
  const at = (x: number, y: number) => ({ x: x + right[x * (COLUMNS - 1) * ROWS + y * (ROWS - 1)] / width, y: y + down[y * (ROWS - 1) * COLUMNS + x * (COLUMNS - 1)] / height });
  return [at(0, 0), at(1, 0), at(1, 1), at(0, 1)].map((p) => apply(m, p)) as Quad;
}

/** The field of a flat page whose corners are where those of this one are. */
function plane(field: Field, width: number, height: number): Field {
  const { right, down } = field;
  const m = squareTo(cornersOf(field, FULL, width, height));
  const flat: Field = { right: right.slice(), down: down.slice() };
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLUMNS; i++) {
      const [u, v] = [i / (COLUMNS - 1), j / (ROWS - 1)];
      const { x, y } = apply(m, { x: u, y: v });
      flat.right[i * ROWS + j] = (x - u) * width;
      flat.down[j * COLUMNS + i] = (y - v) * height;
    }
  }
  return flat;
}

/** How much more of an edge each side lies on than before, where there is one at all, and all of them together. */
function gained(before: View, after: View) {
  const gains = before.sides.map(({ straight }, i) => (Math.max(straight, after.sides[i].straight) > 0.4 ? after.sides[i].straight - straight : null));
  return { gains, edges: gains.reduce<number>((sum, gain) => sum + (gain ?? 0) / 4, 0) };
}

type View = Writing & { sides: Trace[] };

/** Looks at the page as it is straightened so far. */
function view(copy: Copy, round: number): View {
  const sides = [0, 1, 2, 3].map((side) => traceSide(copy, side, round ? 0.008 : 0.0015));
  return { sides, ...writingOn(copy) };
}

/** Whether the edge along a side starts and ends within so many pixels of its corners. */
function joins({ off, sure }: Trace, by: number): boolean {
  const some = Math.ceil(off.length * 0.12);
  const ends = [off.map((_, b) => b).slice(0, some), off.map((_, b) => b).slice(-some)];
  return ends.every((bins) => {
    const far = Array.from(bins.filter((b) => sure[b] >= 0.4), (b) => Math.abs(off[b])).sort((a, b) => a - b);
    return far.length > 0 && far[far.length >> 1] < by;
  });
}

/** A side with no edge to go by. */
const unseen = ({ off }: Trace): Trace => ({ off: off.map(() => 0), sure: off.map(() => 0), straight: 0 });

/** Whether the edge along a side can be seen nearly everywhere and is a straight line, though maybe not the one between the corners. */
function runsStraight({ off, sure }: Trace): boolean {
  const seen = Array.from(off, (y, x) => ({ x, y })).filter(({ x }) => sure[x] >= 0.4);
  if (seen.length < off.length * 0.7) return false;
  const middle = (of: (p: Point) => number) => seen.reduce((sum, p) => sum + of(p), 0) / seen.length;
  const [x, y] = [middle((p) => p.x), middle((p) => p.y)];
  const slope = middle((p) => (p.x - x) * (p.y - y)) / middle((p) => (p.x - x) ** 2);
  return seen.filter((p) => Math.abs(p.y - y - slope * (p.x - x)) < 1.5).length >= seen.length * 0.95;
}

/**
 * The page's outer edges are where the paper ends. Its corners stay, as they were found with more care than anything
 * here, and so does an edge that can't be seen, unless the lines say otherwise.
 */
function ends([before, right, after, left]: Trace[], length: number, now: Float64Array, { columns, rows }: Cloth, set: boolean): Wish[] {
  const wishes: Wish[] = [];
  for (const [{ off, sure }, y] of [[before, 0], [after, 1]] as const) {
    for (const x of [0, 1]) {
      // A corner that no edge leads to may be anywhere near, as where another sheet or a pen lies on it.
      const [side, other] = [y ? after : before, x ? right : left];
      const led = Math.min(leads(side, x), leads(other, y)) > 0.35;
      wishes.push({ x: [x], y: [y], times: [1], value: 0, give: set ? 0.3 : led ? 3 : 8, firm: set || led });
    }
    off.forEach((far, b) => {
      const x = ((b + 0.5) * BIN) / length;
      if (sure[b] < 0.4) wishes.push({ x: [x], y: [y], times: [1], value: 0, give: 250, firm: true });
      else wishes.push({ x: [x], y: [y], times: [1], value: valueAt(now, columns, rows, x, y) + (y ? far - HAIR : HAIR - far), give: 1 / sure[b] });
    });
  }
  return wishes;
}

/** How far from level lines would be with this field. */
const leanWith = ({ lines, posts }: View, { right, down }: Field, width: number, height: number) =>
  leaning([[lines, down, width, height, upright] as const, [posts, right, height, width, lying] as const].flatMap(([slopes, net, long, high, { columns, rows }]) =>
    slopes.map((s) => {
      const at = (x: number) => valueAt(net, columns, rows, clamp(x / long, 0, 1), s.y / high);
      return { ...s, slope: s.slope - (at(s.x + 20) - at(s.x - 20)) / 40 };
    }),
  ));

/** How well an edge is seen at its beginning (0) or its end (1). */
const leads = ({ sure }: Trace, end: number) => {
  const some = Math.ceil(sure.length * 0.15);
  return (end ? sure.slice(-some) : sure.slice(0, some)).reduce((sum, v) => sum + v, 0) / some;
};

/** Lines of writing are level. */
function levels(slopes: Slope[], width: number, height: number, now: Float64Array, { columns, rows }: Cloth): Wish[] {
  return slopes.map(({ x, y, slope, weight }) => {
    const [a, b, v] = [clamp((x - 32) / width, 0, 1), clamp((x + 32) / width, 0, 1), y / height];
    const value = valueAt(now, columns, rows, b, v) - valueAt(now, columns, rows, a, v) + slope * (b - a) * width;
    return { x: [a, b], y: [v, v], times: [-1, 1], value, give: 0.4 + 3 / weight };
  });
}

/** Where the camera is: right above which point of the page, in shares of it, and how high in widths and in heights of it. */
type Eye = { u: number; v: number; up: [number, number] };

function eyeOver(corners: Quad, { width, height }: Size): Eye {
  const lens = PHONE_LENS * Math.max(width, height); // Little here hangs on what it really is.
  const m = squareTo(corners);
  const [a, b, c] = [0, 1, 2].map((i) => [(m[i] - (width / 2) * m[6 + i]) / lens, (m[3 + i] - (height / 2) * m[6 + i]) / lens, m[6 + i]] as Direction);
  // Seen from the camera, the page's point u, v is at a·u + b·v + c. A step along n, away from the page, leads back to it.
  const n = cross(a, b);
  const size = dot(n, n);
  const up = Math.abs(dot(n, c)) / Math.sqrt(size);
  return { u: -dot(cross(c, b), n) / size, v: -dot(cross(a, c), n) / size, up: [up / Math.hypot(...a), up / Math.hypot(...b)] };
}

/**
 * Edges and lines tell where a line is, but not how far apart lines and letters are. That follows from them: paper that
 * rises towards the camera is seen farther away from the point below the camera, in both directions at once, and paper
 * on a slope is seen shorter than it is.
 */
function space({ right, down }: Field, width: number, height: number, eye: Eye): { field: Field; wider: number } {
  const u = (i: number) => i / (COLUMNS - 1);
  const v = (j: number) => j / (ROWS - 1);
  const wishes: Wish[] = [];
  for (const x of [0, 1]) for (const y of [0, 1]) wishes.push({ x: [x], y: [y], times: [1], value: 0, give: 0.002 });
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLUMNS; i++) {
      const [x, y] = [(u(i) - eye.u) * width, (v(j) - eye.v) * height];
      if (i) wishes.push({ x: [u(i - 1), u(i)], y: [v(j), v(j)], times: [-y, y], value: down[j * COLUMNS + i] - down[j * COLUMNS + i - 1], give: 1 });
      if (j) wishes.push({ x: [u(i), u(i)], y: [v(j - 1), v(j)], times: [-x, x], value: right[i * ROWS + j] - right[i * ROWS + j - 1], give: 1 });
    }
  }
  // How much each point rises, as a share of what is left up to the camera.
  const { net: rise, miss } = settle(wishes, { columns: COLUMNS, rows: ROWS, loose: [0.006, 0.006], pull: 0.3 }, 1);
  let off = 0;
  let whole = 0;
  wishes.forEach(({ x, value }, w) => {
    if (x.length === 1) return;
    off += miss[w] ** 2;
    whole += value ** 2;
  });
  if (off > whole / 2 || Math.max(...rise) > 0.25) return { field: { right, down }, wider: 1 }; // Not something paper does. The corners may be wrong.
  const spread = (net: Float64Array, { columns, rows }: Cloth, at: (i: number, j: number) => number, foot: number, up: number, size: number) => {
    const shift = new Float64Array(rows);
    let chord = 0; // How much shorter the way straight from edge to edge is than the one along the paper.
    for (let i = 0; i < columns; i++) {
      const places = [0];
      for (let j = 1; j < rows; j++) {
        const [a, b] = [at(i, j - 1), at(i, j)];
        const climb = up * (b / (1 + b) - a / (1 + a)) * (rows - 1);
        places.push(places[j - 1] + Math.sqrt(Math.max(0.2, 1 - climb ** 2)));
      }
      chord += places[rows - 1] / (rows - 1) / columns;
      places.forEach((place, j) => {
        const y = place / places[rows - 1];
        shift[j] += (((y - foot) * at(i, j) + y - j / (rows - 1)) * size - net[j * columns + i]) / columns;
      });
    }
    // All of a line moves alike, so that it stays straight. The outer edges stay where they were seen.
    const moved = net.map((d, p) => {
      const j = Math.floor(p / columns);
      return d + shift[j] - shift[0] - ((shift[rows - 1] - shift[0]) * j) / (rows - 1);
    });
    return { net: moved, chord };
  };
  const [below, beside] = [
    spread(down, upright, (i, j) => rise[j * COLUMNS + i], eye.v, eye.up[1], height),
    spread(right, lying, (j, i) => rise[j * COLUMNS + i], eye.u, eye.up[0], width),
  ];
  return { field: { down: below.net, right: beside.net }, wider: below.chord / beside.chord };
}

const toBend = ({ right, down }: Field, width: number, height: number, wider = 1): Bend => ({
  columns: COLUMNS,
  rows: ROWS,
  right: Float32Array.from(flip(right, ROWS, COLUMNS), (v) => v / width),
  down: Float32Array.from(down, (v) => v / height),
  wider: wider > 0.6 && wider < 1.7 ? wider : 1,
});

/** The same bend after the page was turned to the right this many times. */
export function turnedBend(bend: Bend, turns: number): Bend {
  let { columns, rows, right, down, wider } = bend;
  for (let turn = 0; turn < ((turns % 4) + 4) % 4; turn++) {
    // What was the left side is the upper one now, seen from its lower end.
    const from = (net: Float32Array, sign: number) => net.map((_, p) => sign * net[(rows - 1 - (p % rows)) * columns + Math.floor(p / rows)]);
    [right, down] = [from(down, -1), from(right, 1)];
    [columns, rows, wider] = [rows, columns, 1 / wider];
  }
  return { columns, rows, right, down, wider };
}

/** Shares of the four points around the place `t` of the way from the second to the third, for a smooth curve through all. */
const curve = (t: number) => [((2 - t) * t - 1) * t * 0.5, ((3 * t - 5) * t * t + 2) * 0.5, ((4 - 3 * t) * t + 1) * t * 0.5, (t - 1) * t * t * 0.5];

/**
 * The bend at every pixel of a page of this size, a row at a time. In a margin around the page, everything moves along
 * with the nearest part of its edge.
 */
export function follow({ columns, rows, right, down }: Bend, { width, height }: Size, margin = 0): Shifts {
  const across = width + 2 * margin;
  const shift = { right: new Float32Array(across), down: new Float32Array(across) };
  const place = (at: number, length: number, points: number) => {
    const g = clamp((at + 0.5 - margin) / length, 0, 1) * (points - 1);
    const i = Math.min(points - 2, Math.floor(g));
    return { i, shares: curve(g - i) };
  };
  const spots = Array.from({ length: across }, (_, x) => place(x, width, columns));
  const line = new Float32Array(columns + 2); // With one more point on either end, straight on.
  return (y) => {
    const { i: j, shares } = place(y, height, rows);
    for (const [net, to] of [[right, shift.right], [down, shift.down]]) {
      for (let c = 0; c < columns; c++) {
        const [b, d] = [net[j * columns + c], net[(j + 1) * columns + c]];
        const a = j > 0 ? net[(j - 1) * columns + c] : 2 * b - d;
        const e = j < rows - 2 ? net[(j + 2) * columns + c] : 2 * d - b;
        line[c + 1] = a * shares[0] + b * shares[1] + d * shares[2] + e * shares[3];
      }
      line[0] = 2 * line[1] - line[2];
      line[columns + 1] = 2 * line[columns] - line[columns - 1];
      for (let x = 0; x < across; x++) {
        const { i, shares: k } = spots[x];
        to[x] = k[0] * line[i] + k[1] * line[i + 1] + k[2] * line[i + 2] + k[3] * line[i + 3];
      }
    }
    return shift;
  };
}
