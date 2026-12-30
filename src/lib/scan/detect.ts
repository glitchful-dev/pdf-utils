import type { Raster } from './flatten';
import { area, distance, farthest, isConvex, toFractions, type Quad, type Size } from './geometry';
import { refine } from './refine';

/** Side of the square picture the model looks at. */
export const LOOKS_AT = 224;

/**
 * A model that finds the corners of a document in a picture of 224 by 224 pixels. Corners are fractions of
 * the picture, clockwise from the document's top left; the score is how likely there is one at all.
 * `closeUp` says that the picture was cut out around a page, which the model has other weights for.
 */
export type Model = (pixels: Uint8ClampedArray, closeUp: boolean) => Promise<{ corners: Quad; score: number }>;

export type Found = {
  quad: Quad;
  /** Whether both looks agree and its sides lie on real edges. If not, it may be right, but someone should check. */
  sure: boolean;
};

type Box = { x: number; y: number; width: number; height: number };

/** Shrinks part of a picture to what the model looks at, averaging all pixels that end up in each spot. */
export function shrink({ data, width, height }: Raster, box: Box): Uint8ClampedArray {
  const out = new Uint8ClampedArray(LOOKS_AT * LOOKS_AT * 4);
  const sx = box.width / LOOKS_AT;
  const sy = box.height / LOOKS_AT;
  for (let y = 0, at = 0; y < LOOKS_AT; y++) {
    const y0 = Math.min(height - 1, Math.floor(box.y + y * sy));
    const y1 = Math.min(height, Math.max(y0 + 1, Math.round(box.y + (y + 1) * sy)));
    for (let x = 0; x < LOOKS_AT; x++, at += 4) {
      const x0 = Math.min(width - 1, Math.floor(box.x + x * sx));
      const x1 = Math.min(width, Math.max(x0 + 1, Math.round(box.x + (x + 1) * sx)));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let v = y0; v < y1; v++) {
        for (let u = x0, p = (v * width + x0) * 4; u < x1; u++, p += 4) {
          r += data[p];
          g += data[p + 1];
          b += data[p + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      out[at] = r / n;
      out[at + 1] = g / n;
      out[at + 2] = b / n;
      out[at + 3] = 255;
    }
  }
  return out;
}

type Look = { quad: Quad; score: number };

/** Runs the model on part of the picture. The answer is in pixels of the whole picture. */
async function lookAt(picture: Raster, box: Box, model: Model): Promise<Look> {
  const { corners, score } = await model(shrink(picture, box), false);
  return { quad: corners.map((p) => ({ x: box.x + p.x * box.width, y: box.y + p.y * box.height })) as Quad, score };
}

/** Swaps left and right. */
function mirrored(pixels: Uint8ClampedArray): Uint8ClampedArray {
  const from = new Uint32Array(pixels.buffer, pixels.byteOffset, LOOKS_AT * LOOKS_AT);
  const out = new Uint32Array(LOOKS_AT * LOOKS_AT);
  for (let y = 0; y < LOOKS_AT; y++) for (let x = 0; x < LOOKS_AT; x++) out[y * LOOKS_AT + x] = from[(y + 1) * LOOKS_AT - 1 - x];
  return new Uint8ClampedArray(out.buffer);
}

/** Looks closely at what lies around an outline, also in the mirror if asked to. The corners keep the outline's order. */
async function lookCloser(picture: Raster, quad: Quad, model: Model, mirror = false): Promise<Look> {
  const box = around(quad, picture);
  const pixels = shrink(picture, box);
  const { corners, score } = await model(mirror ? mirrored(pixels) : pixels, true);
  const seen = corners.map((p) => ({ x: box.x + (mirror ? 1 - p.x : p.x) * box.width, y: box.y + p.y * box.height }));
  if (mirror) seen.reverse(); // Still clockwise.
  return { quad: inOrderOf(quad, seen as Quad), score };
}

const middle = ({ width, height }: Size, share: number): Box => ({
  x: (width * (1 - share)) / 2,
  y: (height * (1 - share)) / 2,
  width: width * share,
  height: height * share,
});

function around(quad: Quad, { width, height }: Size): Box {
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const room = 0.14 * Math.max(right - left, bottom - top);
  const x = Math.max(0, left - room);
  const y = Math.max(0, top - room);
  return { x, y, width: Math.min(width, right + room) - x, height: Math.min(height, bottom + room) - y };
}

/** Whether a flat sheet can look like this to a camera held anywhere near it. */
function plausible(quad: Quad): boolean {
  if (!isConvex(quad)) return false;
  const side = [0, 1, 2, 3].map((i) => distance(quad[i], quad[(i + 1) % 4]));
  const uneven = (a: number, b: number) => Math.max(a, b) / Math.min(a, b) > 2;
  if (uneven(side[0], side[2]) || uneven(side[1], side[3])) return false;
  return quad.every((p, i) => {
    const a = quad[(i + 3) % 4];
    const b = quad[(i + 1) % 4];
    const cos = ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) / (side[(i + 3) % 4] * side[i]);
    return Math.abs(cos) < 0.65; // 50 to 130 degrees
  });
}

/** The same outline, starting at the corner that fits another one best. */
function inOrderOf(like: Quad, quad: Quad): Quad {
  const orders = quad.map((_, k) => quad.map((_, i) => quad[(i + k) % 4]) as Quad);
  return orders.reduce((best, next) => (farthest(next, like) < farthest(best, like) ? next : best));
}

/** How far apart two outlines are at their worst corner, as a share of the page's size. */
const apart = (a: Quad, b: Quad) => farthest(a, b) / Math.sqrt(area(b));

/*
 * Tried on 943 photos and video frames with known corners, among them 50 without any document. The numbers
 * below come from there. Pages on a desk were found in 97 of 100 frames, with the worst corner typically off
 * by 0.7% of the page, and nothing was found where there was nothing.
 */

/**
 * Finds the outline of a page: a look at the whole picture, closer looks at the page, then its exact edges.
 * `quick` leaves out what makes little difference while a camera is running.
 */
export async function findPage(picture: Raster, model: Model, quick = false): Promise<Found | null> {
  const { width, height } = picture;
  let first = await lookAt(picture, { x: 0, y: 0, width, height }, model);
  if (first.score < 0.5) {
    // Something as small as a card is clearer when the edges of the picture are left out.
    first = await lookAt(picture, middle(picture, 0.6), model);
    if (first.score < 0.8) return null;
  }
  if (!plausible(first.quad)) return null;

  // The first look knows where the page is, the closer ones know its corners.
  const fits = ({ quad, score }: Look, before: Quad) => score >= 0.5 && plausible(quad) && apart(quad, before) < 0.4;
  let { quad } = first;
  const closer = await lookCloser(picture, quad, model);
  if (closer.score < 0.5) return null;
  if (fits(closer, quad)) quad = closer.quad;
  const steady = apart(quad, first.quad);

  // Once more around the better outline, and in the mirror. Where the page is hard to tell, the two disagree.
  const looks = [await lookCloser(picture, quad, model, true)];
  if (!quick) looks.push(await lookCloser(picture, quad, model));
  const good = looks.filter((look) => fits(look, quad)).map((look) => look.quad);
  if (quick) good.push(quad);
  if (good.length) quad = quad.map((_, i) => ({ x: mean(good.map((q) => q[i].x)), y: mean(good.map((q) => q[i].y)) })) as Quad;
  const spread = good.length > 1 ? Math.max(...good.map((q) => apart(q, quad))) : Infinity;

  const exact = refine(picture, quad);
  return { quad: toFractions(exact.quad, picture), sure: steady < 0.05 && spread < 0.01 && exact.support > 0.5 };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
