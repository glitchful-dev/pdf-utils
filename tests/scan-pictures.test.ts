import { readFileSync } from 'node:fs';
import { scanDocument } from 'scanic';
import { describe, expect, it } from 'vitest';
import { goOn } from '../src/lib/scan/beyond';
import { clean, inkOnly } from '../src/lib/scan/clean';
import { findPage, LOOKS_AT, type Eye, type Model } from '../src/lib/scan/detect';
import { flatten, type Raster } from '../src/lib/scan/flatten';
import { Follower, likeness, printOf, type Sighting } from '../src/lib/scan/follow';
import { apply, area, farthest, flatSize, FULL, inset, isConvex, ordered, overlap, pageRatio, placeIn, snapRatio, squareTo, toFractions, toPixels, trim, turned, type Quad } from '../src/lib/scan/geometry';
import { movesFor, trust } from '../src/lib/scan/hidden';
import { refine } from '../src/lib/scan/refine';
import { fromHalf } from '../src/lib/scan/weights';
import { level, writingOf } from '../src/lib/scan/writing';

const A4 = 210 / 297;

/** The corners of a sheet as a phone would see it, tilted by angles around each axis. Sizes in millimetres and pixels. */
function seen(width: number, height: number, tilt: [number, number, number], picture = { width: 480, height: 640 }, away = 420): Quad {
  const lens = 0.77 * Math.max(picture.width, picture.height);
  const [rx, ry, rz] = tilt;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    const [x, y] = [(u * width) / 2, (v * height) / 2];
    const [x1, y1] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    const [y2, z2] = [y1 * Math.cos(rx), y1 * Math.sin(rx)];
    const [x3, z3] = [x1 * Math.cos(ry) + z2 * Math.sin(ry), -x1 * Math.sin(ry) + z2 * Math.cos(ry)];
    return { x: picture.width / 2 + (x3 / (z3 + away)) * lens, y: picture.height / 2 + (y2 / (z3 + away)) * lens };
  }) as Quad;
}

let seed = 1;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;

/**
 * A sheet with lines of writing on a wooden table, lit from one side by a warm lamp. `lines` tells sheets apart.
 * With `fold`, a sheet stapled on top of it is turned over at its top left corner, along a crease that starts this far
 * along the two edges. What shows of that one is its blank back.
 */
function scene(corners: Quad | null, { width = 480, height = 640, table = [120, 84, 56], lines = 7, fold = null as [number, number] | null } = {}): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  const side = (p: { x: number; y: number }, i: number) => {
    const [a, b] = [corners![i], corners![(i + 1) % 4]];
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  };
  const m = corners && squareTo(corners);
  const [a, b, c, d, e, f, g, h, i] = m ?? squareTo(FULL);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const p = { x: x + 0.5, y: y + 0.5 };
      let color = table.map((v) => v + 8 * Math.sin(y / 3 + Math.sin(x / 60) * 4) + 4 * noise());
      if (m) {
        // The other way round: from the picture to the sheet.
        const X = (e * i - f * h) * p.x + (c * h - b * i) * p.y + (b * f - c * e);
        const Y = (f * g - d * i) * p.x + (a * i - c * g) * p.y + (c * d - a * f);
        const W = (d * h - e * g) * p.x + (b * g - a * h) * p.y + (a * e - b * d);
        const [u, v] = [X / W, Y / W];
        const row = (v - 0.1) * 26;
        const ink = u > 0.12 && u < 0.88 && v > 0.1 && v < 0.85 && row % 1 < 0.4 && (Math.floor(row) * 5 + Math.floor(u * 24)) % lines > 1;
        if ([0, 1, 2, 3].every((n) => side(p, n) > 0)) color = (ink ? [45, 45, 60] : [238, 236, 230]).map((k) => k + 2 * noise());
        // Past the crease lies whatever is as far on its other side, on a sheet as wide as 1 and as high as 1 / A4.
        const [cu, cv] = fold ? [1 / fold[0], A4 / fold[1]] : [0, 0];
        const past = 1 - u * cu - (v / A4) * cv;
        const [U, V] = [u + (2 * past * cu) / (cu * cu + cv * cv), (v / A4 + (2 * past * cv) / (cu * cu + cv * cv)) * A4];
        if (fold && past > 0 && U > 0 && U < 1 && V > 0 && V < 1) color = [226, 224, 219].map((k) => k - 45 * Math.exp(-past * 5) + 2 * noise());
      }
      const light = 1.02 - 0.4 * (x / width) - 0.15 * (y / height);
      data.set([color[0] * light, color[1] * light * 0.95, color[2] * light * 0.82, 255], at);
    }
  }
  return { width, height, data };
}

const weightsOf = (eye: Eye) => fromHalf(new Uint16Array(new Uint8Array(readFileSync(new URL(`../src/worker/weights/${eye}.bin`, import.meta.url))).buffer)).buffer;
const weights: Record<Eye, ArrayBuffer> = { whole: weightsOf('whole'), close: weightsOf('close'), second: weightsOf('second'), beyond: weightsOf('beyond') };
/** The real network, fed directly: there is no canvas here. */
const model: Model = async (pixels, eye) => {
  const mean = [0.485, 0.456, 0.406];
  const spread = [0.229, 0.224, 0.225];
  const inputData = new Float32Array(LOOKS_AT * LOOKS_AT * 3).map((_, i) => (pixels[Math.floor(i / 3) * 4 + (i % 3)] / 255 - mean[i % 3]) / spread[i % 3]);
  const size = { width: LOOKS_AT, height: LOOKS_AT };
  const ml = { modelUrl: eye, modelBytes: weights[eye], inputData, numThreads: 1, minScore: 0 };
  const { corners, score } = await scanDocument(size as never, { detector: 'ml', ml });
  const { topLeft, topRight, bottomRight, bottomLeft } = corners!;
  return { corners: toFractions([topLeft, topRight, bottomRight, bottomLeft], size), score: score! };
};

const size = { width: 480, height: 640 };
const diagonal = (quad: Quad) => Math.hypot(quad[0].x - quad[2].x, quad[0].y - quad[2].y);
const tilted = seen(210, 297, [0.35, 0.2, 0.08]);

/** What a closer look around one outline shows of another. Both in fractions of the picture. */
function closeUp(quad: Quad, around: Quad): Quad {
  const all = toPixels(around, size);
  const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)];
  const room = 0.14 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const [left, top] = [Math.max(0, Math.min(...xs) - room), Math.max(0, Math.min(...ys) - room)];
  const [right, bottom] = [Math.min(size.width, Math.max(...xs) + room), Math.min(size.height, Math.max(...ys) + room)];
  return toPixels(quad, size).map((p) => ({ x: (p.x - left) / (right - left), y: (p.y - top) / (bottom - top) })) as Quad;
}
const inMirror = (quad: Quad) => quad.map(({ x, y }) => ({ x: 1 - x, y })).reverse() as Quad;

describe('the shape of a page', () => {
  it('is worked out from any angle, also when only one pair of sides converges', () => {
    for (const tilt of [[0, 0, 0], [0.5, 0, 0], [0, 0.4, 0.1], [0.4, -0.3, 0.2]] as [number, number, number][]) {
      expect(pageRatio(seen(210, 297, tilt), size) / A4).toBeCloseTo(1, 1);
      expect(flatSize(seen(210, 297, tilt), size, 3000).width / flatSize(seen(210, 297, tilt), size, 3000).height).toBeCloseTo(A4, 2);
    }
  });

  it('snaps to paper sizes, and leaves others as they are', () => {
    expect(snapRatio(0.72)).toBeCloseTo(A4, 5);
    expect(snapRatio(1.4)).toBeCloseTo(1 / A4, 5);
    expect(snapRatio(0.76)).toBeCloseTo(8.5 / 11, 5);
    expect(snapRatio(0.3)).toBe(0.3);
    expect(snapRatio(1)).toBe(1);
  });

  it('is kept in order when turned', () => {
    expect(turned(FULL, 1)[0]).toEqual({ x: 0, y: 1 });
    expect(turned(turned(FULL, 3), 1)).toEqual(FULL);
    expect(ordered([FULL[2], FULL[0], FULL[3], FULL[1]])).toEqual(FULL);
    expect(isConvex(tilted) && area(tilted) > 0).toBe(true);
    expect(isConvex([FULL[0], FULL[2], FULL[1], FULL[3]])).toBe(false);
    expect(area(inset(FULL, 0.1))).toBeCloseTo(0.81);
    FULL.forEach((p, i) => expect(farthest([apply(squareTo(tilted), p), ...tilted.slice(1)] as Quad, [tilted[i], ...tilted.slice(1)] as Quad)).toBeLessThan(1e-6));
  });
});

describe('stored weights', () => {
  it('are unpacked from half precision', () => {
    const stored = new Uint16Array([0x0000, 0x3c00, 0xc000, 0x7bff, 0x0001, 0x8200, 0x3555]);
    expect([...fromHalf(stored)]).toEqual([0, 1, -2, 65504, 2 ** -24, -(2 ** -15), 0.333251953125]);
  });
});

describe('a page that goes on outside of the photo', () => {
  const h = size.height;

  it('is cut where the photo ends, along its own sides', () => {
    const level = [{ x: 60, y: 80 }, { x: 420, y: 80 }, { x: 420, y: 800 }, { x: 60, y: 800 }] as Quad;
    expect(farthest(trim(level, size), [level[0], level[1], { x: 420, y: h }, { x: 60, y: h }])).toBeLessThan(1e-6);
    expect(trim(tilted, size)).toEqual(tilted.map((p) => ({ x: expect.closeTo(p.x, 6), y: expect.closeTo(p.y, 6) })));
    // A tilted one keeps everything that can be seen, so one corner stays outside.
    const steep = seen(210, 297, [0.1, 0.1, 0.12]).map((p) => ({ x: p.x * 1.1 - 20, y: p.y * 1.1 + 130 })) as Quad;
    const cut = trim(steep, size);
    const below = [cut[2].y, cut[3].y].sort((a, b) => a - b);
    expect(below[0]).toBeCloseTo(h, 6);
    expect(below[1]).toBeGreaterThan(h + 10);
    expect(below[1]).toBeLessThan(Math.max(steep[2].y, steep[3].y));
  });

  // The same sheet, slid along the table until some of it is out of sight.
  const table = squareTo(seen(210, 297, [0.35, 0.25, 0.1], size, 300));
  const slid = (x: number, y: number) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => apply(table, { x: 0.08 + 0.84 * u + x, y: 0.08 + 0.84 * v + y })) as Quad;
  const within = (quad: Quad) => quad.map((p) => ({ x: Math.min(size.width, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) })) as Quad;

  it('goes on the way its sides lead, also where none of a side can be seen', () => {
    for (const [x, y] of [[0, 0.6], [0, -0.4], [0.35, 0], [-0.5, 0]]) {
      const page = slid(x, y);
      const stops = within(page);
      const further = trim(goOn(scene(page), stops), size);
      expect(farthest(further, trim(page, size)) / diagonal(page)).toBeLessThan(0.06);
    }
    // One that can be seen as a whole stays as it is.
    expect(farthest(goOn(scene(tilted), tilted), tilted)).toBeLessThan(1);
  });

  it('goes on the way its writing does, however little of its sides can be seen', () => {
    const page = slid(0.05, -0.45); // Its top can't be seen.
    const picture = scene(page);
    const guess = [{ x: page[0].x, y: page[0].y - 40 }, page[1], page[2], page[3]] as Quad;
    const { across } = level(picture, trim(guess, size));
    expect(across.length).toBe(2);
    const m = squareTo(page);
    for (const [a, b] of across) {
      const [from, to] = [a, b].map((p) => placeIn(m, p));
      expect(Math.abs((to.y - from.y) / (to.x - from.x))).toBeLessThan(0.012);
    }
    expect(writingOf(picture, trim(page, size))!.lean).toBeLessThan(writingOf(picture, trim(guess, size))!.lean / 2);
  });

  it('is told from another sheet by how much of the two is the same', () => {
    const square = toPixels(FULL, size);
    const left = toPixels([{ x: -0.5, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 1 }, { x: -0.5, y: 1 }], size);
    expect(overlap(square, left, size)).toEqual({ ofPage: expect.closeTo(0.5), ofBoth: expect.closeTo(0.5) });
    expect(overlap(left, square, size)).toEqual({ ofPage: expect.closeTo(1), ofBoth: expect.closeTo(0.5) });
    expect(overlap(tilted, tilted, size)).toEqual({ ofPage: expect.closeTo(1), ofBoth: expect.closeTo(1) });
  });

  it('gets blank paper there instead of stripes', () => {
    const page = [{ x: 40, y: 200 }, { x: 440, y: 200 }, { x: 440, y: 780 }, { x: 40, y: 780 }] as Quad;
    const flat = flatten(scene(page), page, { width: 400, height: 580 });
    const row = (y: number) => Array.from({ length: 360 }, (_, x) => flat.data[(y * 400 + x + 20) * 4 + 1]);
    for (const y of [450, 500, 570]) expect(Math.max(...row(y)) - Math.min(...row(y))).toBeLessThan(110);
    // As bright as the paper is where the photo ends, which lies in the shade on the right.
    const [last, beyond] = [row(436), row(500)].map((values) => [Math.max(...values.slice(0, 60)), Math.max(...values.slice(-60))]);
    expect(Math.abs(last[0] - beyond[0])).toBeLessThan(6);
    expect(Math.abs(last[1] - beyond[1])).toBeLessThan(6);
  });
});

describe('finding a page', () => {
  it('puts the border on the edges of the sheet', async () => {
    for (const table of [[120, 84, 56], [40, 42, 48], [205, 200, 192]]) {
      const found = await findPage(scene(tilted, { table }), model);
      expect(found?.sure).toBe(true);
      expect(farthest(toPixels(found!.quad, size), tilted) / diagonal(tilted)).toBeLessThan(0.006);
    }
  });

  it('finds a page that runs out of the photo, and says so', async () => {
    const page = [{ x: 90, y: 150 }, { x: 430, y: 170 }, { x: 440, y: 700 }, { x: 60, y: 690 }] as Quad;
    const found = await findPage(scene(page), model);
    expect(found?.cut).toBe(true);
    expect(farthest(toPixels(found!.quad, size), trim(page, size)) / diagonal(page)).toBeLessThan(0.03);
  });

  it('takes a page that nearly fills the photo for a whole one, without another look', async () => {
    const page = [{ x: 12, y: 14 }, { x: 470, y: 10 }, { x: 466, y: 630 }, { x: 9, y: 626 }] as Quad;
    const asked: Eye[] = [];
    const found = await findPage(scene(page), (pixels, eye) => (asked.push(eye), model(pixels, eye)));
    expect(found?.cut).toBeUndefined();
    expect(farthest(toPixels(found!.quad, size), page) / diagonal(page)).toBeLessThan(0.006);
    expect(asked).not.toContain('beyond');
  });

  it('takes a page for a whole one when its sides lead back into the photo', async () => {
    const page = [{ x: 90, y: 150 }, { x: 430, y: 160 }, { x: 440, y: 637 }, { x: 60, y: 634 }] as Quad;
    const guess = page.map((p, i) => ({ x: p.x, y: p.y + (i > 1 ? 22 : 0) })) as Quad;
    const picture = scene(page);
    // Lines of the table hide the lower edge from all but the closest look.
    const off: Model = async (pixels, eye) => {
      if (eye !== 'beyond') return model(pixels, eye);
      const room = 0.12 * 640;
      return { corners: guess.map((p) => ({ x: (p.x + room) / (480 + 2 * room), y: (p.y + room) / (640 + 2 * room) })) as Quad, score: 0.9 };
    };
    const found = await findPage(picture, off, true);
    expect(farthest(toPixels(found!.quad, size), page) / diagonal(page)).toBeLessThan(0.01);
    expect(found!.cut).toBeUndefined();
  });

  it('follows a side out of the photo the same way from either end', () => {
    const wide = { width: 640, height: 480 };
    const page = [{ x: 166, y: 155 }, { x: 366, y: 200 }, { x: 296, y: 505 }, { x: 84, y: 448 }] as Quad;
    const guess = [page[0], page[1], { x: 288, y: 542 }, page[3]] as Quad;
    const mirrored = (quad: Quad) => ordered(quad.map((p) => ({ x: 640 - p.x, y: p.y })));
    for (const [real, rough] of [[page, guess], [mirrored(page), mirrored(guess)]]) {
      expect(farthest(goOn(scene(real, wide), rough), real)).toBeLessThan(6);
    }
  });

  it('doesn’t follow another sheet out of the photo', async () => {
    const page = [{ x: 90, y: 150 }, { x: 430, y: 170 }, { x: 440, y: 700 }, { x: 60, y: 690 }] as Quad;
    const elsewhere = [{ x: 0.12, y: 0.55 }, { x: 0.7, y: 0.55 }, { x: 0.7, y: 0.98 }, { x: 0.12, y: 0.98 }] as Quad;
    const picture = scene(page);
    const found = await findPage(picture, (pixels, eye) => (eye === 'beyond' ? Promise.resolve({ corners: elsewhere, score: 0.9 }) : model(pixels, eye)));
    expect(found).not.toBeNull();
    expect(found!.cut).toBeUndefined();
  });

  it('finds the second page of a stapled set, with the first one turned over across its corner', async () => {
    for (const table of [[120, 84, 56], [40, 42, 48]]) {
      const page = seen(210, 297, [0.25, 0.1, 0.05], size, 620);
      const found = await findPage(scene(page, { table, fold: [0.3, 0.3] }), model);
      expect(farthest(toPixels(found!.quad, size), page) / diagonal(page)).toBeLessThan(0.01);
    }
  });

  it('puts a covered corner where its two sides lead', () => {
    const page = seen(210, 297, [0.25, 0.1, 0.05], size, 620);
    const picture = scene(page, { fold: [0.3, 0.3] });
    // Cut off where the folded sheet begins, as the page finder may do.
    const cut = [{ x: page[0].x + 12, y: page[0].y + 14 }, page[1], page[2], page[3]] as Quad;
    const [move] = movesFor(picture, cut);
    const { quad, support } = refine(picture, move.quad);
    expect(move.corner).toBe(0);
    expect(farthest(quad, page) / diagonal(page)).toBeLessThan(0.006);
    expect(trust(move, support, 0.5)).toBeGreaterThan(0.6);
  });

  it('uncovers a corner that all looks cut off, and says so', async () => {
    const page = inset(FULL, 0.2);
    const cut = [{ x: 0.15, y: 0.14 }, page[1], page[2], page[3]] as Quad;
    const eyes: Eye[] = [];
    const answers = [cut, closeUp(cut, cut), inMirror(closeUp(cut, cut)), closeUp(page, page)];
    const cutting: Model = async (_, eye) => ({ corners: answers[Math.min(3, eyes.push(eye) - 1)], score: 0.9 });
    const found = await findPage(scene(toPixels(page, size), { fold: [0.3, 0.3] }), cutting, true);
    expect(eyes.slice(0, 3)).toEqual(['whole', 'close', 'close']);
    expect(farthest(found!.quad, page)).toBeLessThan(0.006);
    expect(found!.moved?.corner).toBe(0);
    expect(farthest(found!.moved!.before, cut)).toBeLessThan(0.01);
  });

  it('leaves the corners of an uncovered page alone', () => {
    for (const table of [[120, 84, 56], [40, 42, 48], [205, 200, 192]]) expect(movesFor(scene(tilted, { table }), tilted)).toEqual([]);
    expect(movesFor(scene(null), [{ x: 5, y: 5 }, { x: 30, y: 5 }, { x: 30, y: 30 }, { x: 5, y: 30 }])).toEqual([]);
  });

  it('goes on without the second opinion when it can’t be loaded', async () => {
    const asked: Eye[] = [];
    const alone: Model = async (pixels, eye) => {
      asked.push(eye);
      if (eye === 'second') throw new Error('offline');
      const { corners, score } = await model(pixels, eye);
      // Another answer each time, as for a page that is hard to tell.
      return { corners: corners.map(({ x, y }) => ({ x: x + asked.length * 0.004, y })) as Quad, score };
    };
    expect(await findPage(scene(tilted), alone)).not.toBeNull();
    expect(asked).toContain('second');
  });

  it('is not sure of a page when one of the looks saw something else', async () => {
    const page = inset(FULL, 0.2);
    const seeing = (closer: Quad): Model => {
      const answers = [page, closeUp(closer, page), inMirror(closeUp(page, page))];
      return async () => ({ corners: answers.shift() ?? closeUp(page, page), score: 0.9 });
    };
    const picture = scene(toPixels(page, size));
    expect((await findPage(picture, seeing(page), true))?.sure).toBe(true);
    expect((await findPage(picture, seeing(inset(FULL, 0.8)), true))?.sure).toBe(false);
  });

  it('finds nothing on an empty table', async () => {
    expect(await findPage(scene(null), model)).toBeNull();
  });

  it('refines an outline that is a little off to a fraction of a pixel', () => {
    const rough = tilted.map((p, i) => ({ x: p.x + (i % 2 ? 3 : -2), y: p.y + (i > 1 ? 2 : -3) })) as Quad;
    const { quad, support } = refine(scene(tilted), rough, 0.02);
    expect(farthest(quad, tilted)).toBeLessThan(0.7);
    expect(support).toBeGreaterThan(0.9);
  });
});

describe('cleaning a page', () => {
  const flat = () => flatten(scene(tilted), inset(tilted, 0.01), { width: 420, height: 594 });
  const at = ({ data, width }: Raster, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];

  it('turns paper white in light and shade, and keeps ink dark', () => {
    const page = flat();
    const before = [at(page, 20, 20), at(page, 400, 570)];
    expect(before[0][0] - before[1][0]).toBeGreaterThan(40);
    clean(page, 'color');
    for (const spot of [at(page, 20, 20), at(page, 400, 570), at(page, 210, 560)]) expect(Math.min(...spot)).toBeGreaterThan(245);
    let darkest = 255;
    for (let p = 0; p < page.data.length; p += 4) darkest = Math.min(darkest, page.data[p]);
    expect(darkest).toBeLessThan(60);
  });

  it('keeps colours in colour, and only there', () => {
    const stamped = () => {
      const page = flat();
      for (let y = 520; y < 560; y++) for (let x = 60; x < 120; x++) page.data.set([150, 30, 30], (y * page.width + x) * 4);
      return page;
    };
    const color = stamped();
    clean(color, 'color');
    const [r, g] = at(color, 90, 540);
    expect(r - g).toBeGreaterThan(90);
    const gray = stamped();
    clean(gray, 'gray');
    expect(new Set(at(gray, 90, 540)).size).toBe(1);
    const same = stamped();
    const before = at(same, 20, 20);
    clean(same, 'photo');
    expect(at(same, 90, 540)).toEqual([150, 30, 30]);
    expect(at(same, 20, 20)).toEqual(before);
  });

  it('makes ink black and paper white, also inside solid areas', () => {
    const page = flat();
    for (let y = 510; y < 580; y++) for (let x = 40; x < 380; x++) page.data.set([20, 40, 90], (y * page.width + x) * 4);
    const bits = inkOnly(page);
    const white = (x: number, y: number) => !!(bits[y * Math.ceil(page.width / 8) + (x >> 3)] & (0x80 >> (x & 7)));
    expect([white(20, 20), white(400, 300), white(210, 545), white(60, 520)]).toEqual([true, true, false, false]);
  });
});

describe('following a page', () => {
  const quad = toFractions(tilted, size);
  const print = printOf(scene(tilted), quad);
  const next = printOf(scene(tilted, { lines: 4 }), quad);
  const shifted = (by: number) => quad.map((p) => ({ x: p.x + by, y: p.y })) as Quad;
  /** Shows the same thing for a while, 80 ms apart, and returns the last view. */
  const watch = (follower: Follower, sighting: Partial<Sighting>, from: number, ms: number) => {
    let view = follower.see({ quad, sure: true, print, light: 120, ...sighting }, from);
    for (let t = from + 80; t <= from + ms; t += 80) view = follower.see({ quad, sure: true, print, light: 120, ...sighting }, t);
    return view;
  };

  it('knows a page from the next one', () => {
    expect(likeness(print, printOf(scene(shifted(0.02).map((p) => ({ x: p.x * 480, y: p.y * 640 })) as Quad), shifted(0.022)))).toBeGreaterThan(0.55);
    expect(likeness(print, next)).toBeLessThan(0.55);
  });

  it('takes the picture once the page holds still, and only once', () => {
    const follower = new Follower();
    expect(watch(follower, {}, 0, 400).steady).toBeLessThan(1);
    expect(watch(follower, {}, 480, 480)).toMatchObject({ steady: 1, hint: 'hold' });
    follower.taken(print);
    expect(watch(follower, {}, 1000, 20_000)).toMatchObject({ steady: 0, hint: 'next' });
    expect(watch(follower, { print: next }, 22_000, 900).steady).toBe(1);
  });

  it('waits while the hand moves', () => {
    const follower = new Follower();
    let view = follower.see({ quad, sure: true, print, light: 120 }, 0);
    for (let i = 1; i < 30; i++) view = follower.see({ quad: shifted(i % 2 ? 0.03 : 0), sure: true, print, light: 120 }, i * 80);
    expect(view.steady).toBeLessThan(0.3);
  });

  it('doesn’t take a corner that is uncovered in some frames only for a moving hand', () => {
    for (const by of [0.05, 0.2]) {
      const follower = new Follower();
      const uncovered = [{ x: quad[0].x - by, y: quad[0].y - by }, ...quad.slice(1)] as Quad;
      let view = follower.see({ quad, sure: true, print, light: 120 }, 0);
      for (let t = 80; t <= 800; t += 80) view = follower.see({ quad: t % 240 ? uncovered : quad, before: quad, sure: true, print, light: 120 }, t);
      expect(view.steady).toBe(1);
    }
  });

  it('leaves doubtful pages to the person', () => {
    expect(watch(new Follower(), { sure: false }, 0, 3000)).toMatchObject({ hint: 'tap', steady: 0 });
  });

  it('says what would help', () => {
    const small = quad.map((p) => ({ x: 0.4 + p.x * 0.25, y: 0.4 + p.y * 0.25 })) as Quad;
    const cut = quad.map((p) => ({ x: Math.max(0, p.x * 1.6 - 0.45), y: p.y })) as Quad;
    expect(watch(new Follower(), { quad: null }, 0, 200).hint).toBe('search');
    expect(watch(new Follower(), { quad: null, light: 20 }, 0, 200).hint).toBe('dark');
    expect(watch(new Follower(), { quad: small }, 0, 200).hint).toBe('closer');
    expect(watch(new Follower(), { quad: cut }, 0, 200).hint).toBe('cut');
    expect(watch(new Follower(), { cut: true }, 0, 3000)).toMatchObject({ hint: 'cut', steady: 0 });
  });

  it('keeps the border through a short gap, then lets go', () => {
    const follower = new Follower();
    watch(follower, {}, 0, 200);
    expect(follower.see({ quad: null, light: 120 }, 300).quad).not.toBeNull();
    expect(follower.see({ quad: null, light: 120 }, 900).quad).toBeNull();
  });
});
