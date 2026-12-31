import { describe, expect, it } from 'vitest';
import { bendOf, follow, type Bend } from '../src/lib/scan/bend';
import { flatten, type Raster } from '../src/lib/scan/flatten';
import { apply, flatSize, FULL, inset, placeIn, squareTo, toPixels, turned, type Point, type Quad } from '../src/lib/scan/geometry';
import { settle, valueAt } from '../src/lib/scan/net';
import { layOut, traceSide } from '../src/lib/scan/traces';

const size = { width: 900, height: 1200 };
/** A sheet of A4, seen from straight above and at an angle. */
const level: Quad = [{ x: 150, y: 170 }, { x: 750, y: 170 }, { x: 750, y: 1019 }, { x: 150, y: 1019 }];
const tilted: Quad = [{ x: 170, y: 150 }, { x: 735, y: 190 }, { x: 790, y: 1010 }, { x: 95, y: 985 }];

let seed = 1;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;

/** Where points of the page are seen, next to where they would be if it was flat: in shares of its width and height. */
type Shape = (p: Point) => Point;
const flat: Shape = () => ({ x: 0, y: 0 });
/** Where the sheet rises towards a camera above its middle, all there is spreads away from that point, or else closes in. */
const risen = (rise: (p: Point) => number): Shape => (p) => ({ x: (p.x - 0.5) * rise(p), y: (p.y - 0.5) * rise(p) });
/** Sags between its sides: its upper and lower edge run in an arch, and so do its lines. */
const arched = risen(({ x }) => -0.3 * x * (1 - x));
/** Like a scroll: its sides run in an arch, and its lines are level. */
const rolled = risen(({ y }) => 0.35 * y * (1 - y));

/** Lines of words, as `row` counts them, on a sheet as high as 40 of them. */
const LINES = 40;
const written = ({ x, y }: Point) => {
  const row = Math.floor(y * LINES);
  return x > 0.12 && x < 0.88 && row >= 4 && row < 34 && (y * LINES) % 1 < 0.4 && (row * 5 + Math.floor(x * 60)) % 7 > 1;
};

/** A photo of the sheet on a table, lit from one side. */
function photo(corners: Quad, shape: Shape, table = [120, 84, 56], ink = written): Raster {
  const { width, height } = size;
  const data = new Uint8ClampedArray(width * height * 4);
  const [a, b, c, d, e, f, g, h, i] = squareTo(corners);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const [px, py] = [x + 0.5, y + 0.5];
      const deep = (d * h - e * g) * px + (b * g - a * h) * py + (a * e - b * d);
      const seen = { x: ((e * i - f * h) * px + (c * h - b * i) * py + (b * f - c * e)) / deep, y: ((f * g - d * i) * px + (a * i - c * g) * py + (c * d - a * f)) / deep };
      // The other way round: which point of the page is seen here?
      let p = seen;
      for (let round = 0; round < 6; round++) {
        const by = shape(p);
        p = { x: seen.x - by.x, y: seen.y - by.y };
      }
      const on = p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1;
      const color = on ? (ink(p) ? [45, 45, 60] : [238, 236, 230]) : table.map((v) => v + 8 * Math.sin(y / 5 + Math.sin(x / 90) * 4));
      const light = 1.02 - 0.3 * (x / width) - 0.1 * (y / height);
      data.set([...color.map((v) => (v + 3 * noise()) * light), 255], at);
    }
  }
  return { width, height, data };
}

/** How far a bend is from the true shape, at worst, in thousandths of the page. */
function miss(bend: Bend, shape: Shape): number {
  let most = 0;
  for (let y = 0; y <= 1; y += 0.05) {
    for (let x = 0; x <= 1; x += 0.05) {
      const by = shape({ x, y });
      const at = (net: Float32Array) => valueAt(net, bend.columns, bend.rows, x, y);
      most = Math.max(most, Math.abs(at(bend.right) - by.x), Math.abs(at(bend.down) - by.y));
    }
  }
  return most * 1000;
}

describe('a page that bends', () => {
  it('is found out from its edges and its lines', () => {
    const bend = bendOf(photo(level, arched), level);
    expect(miss(bend!, flat)).toBeGreaterThan(30);
    expect(miss(bend!, arched)).toBeLessThan(10);
  });

  it('is laid flat, with no table left along its edges and its lines level', () => {
    const picture = photo(level, arched);
    const sheet = { width: 600, height: 849 };
    const row = (page: Raster, y: number) => Array.from({ length: 560 }, (_, x) => page.data[(y * page.width + x + 20) * 4 + 1]);
    const share = (values: number[], dark: (v: number) => boolean) => values.filter(dark).length / values.length;
    const [before, after] = [flatten(picture, level, sheet), flatten(picture, level, sheet, bendOf(picture, level))];
    expect(share(row(before, 846), (v) => v < 120)).toBeGreaterThan(0.5);
    expect(share(row(after, 846), (v) => v < 120)).toBe(0);
    // In the gap below a line of words there is nothing but paper, all the way across.
    const gap = Math.round((8.7 / LINES) * sheet.height);
    expect(share(row(before, gap), (v) => v < 120)).toBeGreaterThan(0.1);
    expect(share(row(after, gap), (v) => v < 120)).toBe(0);
  });

  it('gets its lines back to where they are on the paper, though nothing shows how far apart they should be', () => {
    const bend = bendOf(photo(level, rolled), level)!;
    const at = (y: number) => valueAt(bend.down, bend.columns, bend.rows, 0.5, y);
    // Its lines stay level, so only its sides give it away.
    for (const y of [0.2, 0.35, 0.65, 0.8]) expect(at(y)).toBeCloseTo(rolled({ x: 0.5, y }).y, 2.2);
    expect(miss(bend, rolled)).toBeLessThan(10);
  });

  it('is followed where a fold stands far out from the line between its corners', () => {
    const folded = risen(({ y }) => -0.44 * Math.min(y, 1 - y));
    const picture = photo(level, folded);
    const bend = bendOf(picture, level)!;
    // Halfway down the sides are a tenth of the width inside of that line.
    expect(valueAt(bend.right, bend.columns, bend.rows, 0, 0.5)).toBeCloseTo(0.11, 1.7);
    expect(valueAt(bend.right, bend.columns, bend.rows, 1, 0.5)).toBeCloseTo(-0.11, 1.7);
  });

  it('comes out as high as the paper is long, not as high as it looks', () => {
    const picture = photo(level, risen(({ y }) => 0.7 * y * (1 - y)));
    const { wider } = bendOf(picture, level)!;
    expect(wider).toBeLessThan(0.99);
    const [seen, really] = [flatSize(level, picture, 800), flatSize(level, picture, 800, 0.8)];
    expect(really.width / really.height).toBeCloseTo((seen.width / seen.height) * 0.8, 2);
  });

  it('is the same page when it lies on its side', () => {
    const picture = photo(level, arched);
    const [upright, onSide] = [bendOf(picture, level)!, bendOf(picture, turned(level, 1))!];
    const down = (y: number) => valueAt(upright.down, upright.columns, upright.rows, 0.5, y);
    for (const y of [0, 0.5, 1]) expect(valueAt(onSide.right, onSide.columns, onSide.rows, 1 - y, 0.5)).toBeCloseTo(-down(y), 2);
  });

  it('is followed smoothly from point to point, and past its edges', () => {
    const net = { columns: 3, rows: 3, wider: 1, right: new Float32Array(9).fill(0.1), down: Float32Array.from([0, 0, 0, 1, 1, 1, 2, 2, 2]) };
    const row = follow(net, { width: 10, height: 20 }, 5);
    expect([...row(0).down]).toEqual(Array(20).fill(0));
    expect(row(15).down[10]).toBeCloseTo(1.05, 5);
    expect(row(29).right[19]).toBeCloseTo(0.1, 5);
  });
});

describe('a page that is flat', () => {
  it('stays as it is', () => {
    for (const table of [[120, 84, 56], [40, 42, 48], [215, 212, 205]]) {
      for (const corners of [level, tilted]) expect(bendOf(photo(corners, flat, table), corners)).toBeNull();
    }
  });

  it('stays as it is when its lines were written at a slant', () => {
    const slanted = ({ x, y }: Point) => written({ x, y: y + 0.03 * x });
    expect(bendOf(photo(tilted, flat, undefined, slanted), tilted)).toBeNull();
  });

  it('takes no notice of a sheet that sticks out from under it', () => {
    const picture = photo(level, flat);
    // As white as this one, so that nothing shows where one ends and the other begins.
    for (let y = 330; y < 850; y++) {
      const edge = (y * size.width + 150) * 4;
      for (let x = 4; x < 66 * 4; x += 4) picture.data.copyWithin(edge - x, edge + x, edge + x + 4);
    }
    const { off } = traceSide(layOut(picture, level, { width: 566, height: 800 }, 144, null), 3, 0.0015);
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(4);
    expect(bendOf(picture, level)).toBeNull();
  });

  it('keeps its lines straight when its corners were set badly', () => {
    const picture = photo(tilted, flat);
    const off = tilted.map((p, i) => ({ x: p.x + [18, 6, -14, 10][i], y: p.y + [4, 24, -20, 8][i] })) as Quad;
    const bend = bendOf(picture, off)!;
    const slopes = [0.2, 0.5, 0.8].map((y) => {
      // Where three points in a row on the finished page are on the paper.
      const [a, b, c] = [0.1, 0.5, 0.9].map((x) => {
        const by = (net: Float32Array) => valueAt(net, bend.columns, bend.rows, x, y);
        return placeIn(squareTo(tilted), apply(squareTo(off), { x: x + by(bend.right), y: y + by(bend.down) }));
      });
      expect(Math.abs((a.y + c.y) / 2 - b.y)).toBeLessThan(0.0015);
      return (c.y - a.y) / (c.x - a.x);
    });
    expect(Math.max(...slopes.map(Math.abs))).toBeLessThan(0.004);
  });

  it('isn’t pulled to the edges of the paper when only a part of it was asked for', () => {
    const picture = photo(level, flat);
    for (const share of [0.08, 0.2]) expect(bendOf(picture, inset(level, share))).toBeNull();
  });

  it('may be the whole photo, or too small to tell', () => {
    const table = photo(level, flat, undefined, () => false);
    expect(bendOf(table, toPixels(FULL, size))).toBeNull();
    expect(bendOf(photo(tilted, arched), toPixels(FULL, size))).toBeNull();
    expect(bendOf(table, toPixels(inset(FULL, 0.9), size))).toBeNull();
  });
});

describe('a smooth field', () => {
  const cloth = { columns: 9, rows: 11, loose: [1, 1] as [number, number], pull: 1000 };
  const wish = (x: number, y: number, value: number) => ({ x: [x], y: [y], times: [1], value, give: 1 });

  it('is zero where nothing is asked of it', () => {
    expect(Math.max(...settle([], cloth, 2).net.map(Math.abs))).toBe(0);
  });

  it('goes where most of the wishes are, and leaves out the odd one', () => {
    const plane = (x: number, y: number) => 10 * x - 6 * y;
    const wishes = Array.from({ length: 80 }, (_, i) => [(i % 9) / 8, Math.floor(i / 9) / 8]).map(([x, y]) => wish(x, y, plane(x, y)));
    const { net } = settle([...wishes, wish(0.5, 0.5, 60)], cloth, 6);
    for (const [x, y] of [[0.1, 0.9], [0.5, 0.5], [0.8, 0.3]]) expect(valueAt(net, 9, 11, x, y)).toBeCloseTo(plane(x, y), 0);
  });

  it('keeps to what is firm', () => {
    const wishes = Array.from({ length: 20 }, () => wish(0.5, 0.5, 0));
    const firm = { ...wish(0.5, 0.5, 9), give: 0.1, firm: true };
    expect(valueAt(settle([...wishes, firm], cloth, 6).net, 9, 11, 0.5, 0.5)).toBeGreaterThan(7);
  });
});
