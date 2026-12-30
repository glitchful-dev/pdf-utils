import { readFileSync } from 'node:fs';
import { scanDocument } from 'scanic';
import { describe, expect, it } from 'vitest';
import { clean, inkOnly } from '../src/lib/scan/clean';
import { findPage, LOOKS_AT, type Model } from '../src/lib/scan/detect';
import { flatten, type Raster } from '../src/lib/scan/flatten';
import { Follower, likeness, printOf, type Sighting } from '../src/lib/scan/follow';
import { apply, area, farthest, flatSize, FULL, inset, isConvex, ordered, pageRatio, snapRatio, squareTo, toFractions, toPixels, turned, type Quad } from '../src/lib/scan/geometry';
import { refine } from '../src/lib/scan/refine';
import { fromHalf } from '../src/lib/scan/weights';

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

/** A sheet with lines of writing on a wooden table, lit from one side by a warm lamp. `lines` tells sheets apart. */
function scene(corners: Quad | null, { width = 480, height = 640, table = [120, 84, 56], lines = 7 } = {}): Raster {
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
      if (m && [0, 1, 2, 3].every((n) => side(p, n) > 0)) {
        // The other way round: from the picture to the sheet.
        const X = (e * i - f * h) * p.x + (c * h - b * i) * p.y + (b * f - c * e);
        const Y = (f * g - d * i) * p.x + (a * i - c * g) * p.y + (c * d - a * f);
        const W = (d * h - e * g) * p.x + (b * g - a * h) * p.y + (a * e - b * d);
        const [u, v] = [X / W, Y / W];
        const row = (v - 0.1) * 26;
        const ink = u > 0.12 && u < 0.88 && v > 0.1 && v < 0.85 && row % 1 < 0.4 && (Math.floor(row) * 5 + Math.floor(u * 24)) % lines > 1;
        color = (ink ? [45, 45, 60] : [238, 236, 230]).map((k) => k + 2 * noise());
      }
      const light = 1.02 - 0.4 * (x / width) - 0.15 * (y / height);
      data.set([color[0] * light, color[1] * light * 0.95, color[2] * light * 0.82, 255], at);
    }
  }
  return { width, height, data };
}

const [whole, close] = ['whole', 'close'].map((name) => {
  const stored = readFileSync(new URL(`../src/worker/weights/${name}.bin`, import.meta.url));
  return { name, bytes: fromHalf(new Uint16Array(new Uint8Array(stored).buffer)).buffer };
});
/** The real network, fed directly: there is no canvas here. */
const model: Model = async (pixels, closeUp) => {
  const weights = closeUp ? close : whole;
  const mean = [0.485, 0.456, 0.406];
  const spread = [0.229, 0.224, 0.225];
  const inputData = new Float32Array(LOOKS_AT * LOOKS_AT * 3).map((_, i) => (pixels[Math.floor(i / 3) * 4 + (i % 3)] / 255 - mean[i % 3]) / spread[i % 3]);
  const size = { width: LOOKS_AT, height: LOOKS_AT };
  const ml = { modelUrl: weights.name, modelBytes: weights.bytes, inputData, numThreads: 1, minScore: 0 };
  const { corners, score } = await scanDocument(size as never, { detector: 'ml', ml });
  const { topLeft, topRight, bottomRight, bottomLeft } = corners!;
  return { corners: toFractions([topLeft, topRight, bottomRight, bottomLeft], size), score: score! };
};

const size = { width: 480, height: 640 };
const diagonal = (quad: Quad) => Math.hypot(quad[0].x - quad[2].x, quad[0].y - quad[2].y);
const tilted = seen(210, 297, [0.35, 0.2, 0.08]);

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

describe('finding a page', () => {
  it('puts the border on the edges of the sheet', async () => {
    for (const table of [[120, 84, 56], [40, 42, 48], [205, 200, 192]]) {
      const found = await findPage(scene(tilted, { table }), model);
      expect(found?.sure).toBe(true);
      expect(farthest(toPixels(found!.quad, size), tilted) / diagonal(tilted)).toBeLessThan(0.006);
    }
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
  });

  it('keeps the border through a short gap, then lets go', () => {
    const follower = new Follower();
    watch(follower, {}, 0, 200);
    expect(follower.see({ quad: null, light: 120 }, 300).quad).not.toBeNull();
    expect(follower.see({ quad: null, light: 120 }, 900).quad).toBeNull();
  });
});
