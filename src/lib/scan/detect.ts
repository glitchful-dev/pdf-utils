import { goOn } from './beyond';
import type { Raster } from './flatten';
import { area, distance, farthest, isConvex, overlap, toFractions, trim, type Quad, type Size } from './geometry';
import { movesFor, trust } from './hidden';
import { refine } from './refine';
import { writingOf } from './writing';

/** Side of the square picture the model looks at. */
export const LOOKS_AT = 224;

/**
 * What the model looks with: `whole` was trained on pictures that may show anything, `close` on ones cut out
 * around a page, and `second` is for a second opinion on either. `beyond` was trained on photos with an empty border
 * around them, and places corners there when a page runs out of the photo.
 */
export type Eye = 'whole' | 'close' | 'second' | 'beyond';

/**
 * A model that finds the corners of a document in a picture of 224 by 224 pixels. Corners are fractions of
 * the picture, clockwise from the document's top left; the score is how likely there is one at all.
 */
export type Model = (pixels: Uint8ClampedArray, eye: Eye) => Promise<{ corners: Quad; score: number }>;

export type Found = {
  quad: Quad;
  /** Whether the looks agreed on where the page is and its sides lie on real edges. If not, it may be right, but someone should check. */
  sure: boolean;
  /** Set when the page runs out of the photo. */
  cut?: true;
  /** Set when a covered corner was moved: which one, and the outline before that, which wanders less in front of a camera. */
  moved?: { corner: number; before: Quad };
};

type Box = { x: number; y: number; width: number; height: number };

/** What the model sees where there is no photo: the colour that means nothing to it. */
const NOTHING = [124, 116, 104, 255];

/** Shrinks part of a picture to what the model looks at, averaging all pixels that end up in each spot. */
export function shrink({ data, width, height }: Raster, box: Box): Uint8ClampedArray {
  const out = new Uint8ClampedArray(LOOKS_AT * LOOKS_AT * 4);
  const sx = box.width / LOOKS_AT;
  const sy = box.height / LOOKS_AT;
  for (let y = 0, at = 0; y < LOOKS_AT; y++) {
    const cy = box.y + (y + 0.5) * sy;
    const y0 = Math.min(height - 1, Math.max(0, Math.floor(box.y + y * sy)));
    const y1 = Math.min(height, Math.max(y0 + 1, Math.round(box.y + (y + 1) * sy)));
    for (let x = 0; x < LOOKS_AT; x++, at += 4) {
      const cx = box.x + (x + 0.5) * sx;
      if (cx < 0 || cy < 0 || cx > width || cy > height) {
        out.set(NOTHING, at);
        continue;
      }
      const x0 = Math.min(width - 1, Math.max(0, Math.floor(box.x + x * sx)));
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
async function lookAt(picture: Raster, box: Box, model: Model, eye: Eye): Promise<Look> {
  const { corners, score } = await model(shrink(picture, box), eye);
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
async function lookCloser(picture: Raster, quad: Quad, model: Model, eye: Eye, mirror = false): Promise<Look> {
  const box = around(quad, eye === 'beyond' ? null : picture);
  const pixels = shrink(picture, box);
  const { corners, score } = await model(mirror ? mirrored(pixels) : pixels, eye);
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

/** The page with some room on all sides, which may go on outside of the photo unless `within` is given. */
function around(quad: Quad, within: Size | null): Box {
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const room = 0.14 * Math.max(right - left, bottom - top);
  if (!within) return { x: left - room, y: top - room, width: right - left + 2 * room, height: bottom - top + 2 * room };
  const x = Math.max(0, left - room);
  const y = Math.max(0, top - room);
  return { x, y, width: Math.min(within.width, right + room) - x, height: Math.min(within.height, bottom + room) - y };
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

/** Whether a closer look saw the same page. */
const fits = ({ quad, score }: Look, before: Quad) => score >= 0.5 && plausible(quad) && apart(quad, before) < 0.4;

/** Looks once more around an outline, and in the mirror. Tells how far the two are apart: where a page is hard to tell, the mirror shows another one. */
async function lookAgain(picture: Raster, quad: Quad, model: Model, eye: Eye, quick: boolean): Promise<{ quad: Quad; spread: number }> {
  const looks = [await lookCloser(picture, quad, model, eye, true)];
  if (!quick) looks.push(await lookCloser(picture, quad, model, eye));
  const good = looks.filter((look) => fits(look, quad)).map((look) => look.quad);
  if (quick) good.push(quad);
  if (!good.length) return { quad, spread: Infinity };
  const middle = quad.map((_, i) => ({ x: mean(good.map((q) => q[i].x)), y: mean(good.map((q) => q[i].y)) })) as Quad;
  return { quad: middle, spread: good.length > 1 ? Math.max(...good.map((q) => apart(q, middle))) : Infinity };
}

type Outline = {
  quad: Quad;
  /** How far the first look and the closer one are apart, as a share of the page's size. Infinite when it saw something else. */
  steady: number;
  /** How far the last looks are apart. */
  spread: number;
  /** How much of the outline lies on real edges, in all and for each side. */
  support: number;
  sides: number[];
};

/**
 * A look at the whole picture, closer looks at the page, then its exact edges. `quick` leaves out the look that
 * makes the least difference.
 */
async function outline(picture: Raster, model: Model, far: Eye, near: Eye, quick: boolean): Promise<Outline | null> {
  const { width, height } = picture;
  let first = await lookAt(picture, { x: 0, y: 0, width, height }, model, far);
  if (first.score < 0.5) {
    // Something as small as a card is clearer when the edges of the picture are left out.
    first = await lookAt(picture, middle(picture, 0.6), model, far);
    if (first.score < 0.8) return null;
  }
  if (!plausible(first.quad)) return null;

  // The first look knows where the page is, the closer ones know its corners.
  let { quad } = first;
  const closer = await lookCloser(picture, quad, model, near);
  if (closer.score < 0.5) return null;
  const steady = fits(closer, quad) ? apart(closer.quad, quad) : Infinity;
  if (steady < Infinity) quad = closer.quad;

  const again = await lookAgain(picture, quad, model, near, quick);
  return { ...refine(picture, again.quad), steady, spread: again.spread };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Moves a covered corner to where its two sides lead, if what can be seen there speaks for it. That includes another
 * look around the new outline. `last` is the corner that was moved in the camera frame before this one: it takes less
 * to stay with it, or the border would jump back and forth where the evidence is only just enough.
 */
async function uncover(picture: Raster, page: Outline, model: Model, last?: number): Promise<Outline & { corner?: number }> {
  if (page.support > 0.9) return page; // All of it can be seen.
  let best: { page: Outline & { corner?: number }; lead: number } = { page, lead: 0 };
  for (const move of movesFor(picture, page.quad)) {
    const { corner } = move;
    const { quad, support } = refine(picture, move.quad);
    const again = await lookCloser(picture, quad, model, 'close');
    const off = distance(again.quad[corner], quad[corner]) / (distance(quad[corner], page.quad[corner]) || 1);
    const lead = trust(move, support, off) - (corner === last ? 0.3 : 0.6);
    if (lead > best.lead) best = { page: { ...page, quad, support, corner }, lead };
  }
  return best.page;
}

/** Whether a corner is outside of the picture, or closer to its border than that. The distance is a share of the page's size. */
const outside = (quad: Quad, { width, height }: Size, by: number) => {
  const least = by * Math.sqrt(area(quad));
  return quad.some((p) => Math.max(-p.x, -p.y, p.x - width, p.y - height) > least);
};

/**
 * The outline of a page that runs out of the photo, with corners outside of it, given what was found of the page so far.
 * Null if it doesn't.
 */
async function cutOff(picture: Raster, page: Outline, model: Model, quick: boolean): Promise<Quad | null> {
  // A page with an edge to be seen on all sides lies in the photo, also when it nearly fills it. A camera is quicker to
  // say so, as it wouldn't take the page otherwise.
  if (!outside(page.quad, picture, -0.1) || Math.min(...page.sides) > (quick ? 0.6 : 0.75)) return null;
  const { width, height } = picture;
  const room = 0.12 * Math.max(width, height);
  const first = await lookAt(picture, { x: -room, y: -room, width: width + 2 * room, height: height + 2 * room }, model, 'beyond');
  if (first.score < 0.5 || !plausible(first.quad) || !outside(first.quad, picture, 0.02)) return null;
  first.quad = inOrderOf(page.quad, first.quad);
  const closer = await lookCloser(picture, first.quad, model, 'beyond');
  if (closer.score < 0.5) return null;
  const follow = async (quad: Quad) => refine(picture, (await lookAgain(picture, quad, model, 'beyond', quick)).quad).quad;
  const seen = await follow(fits(closer, first.quad) ? closer.quad : first.quad);
  if (!outside(seen, picture, 0.02)) return null;
  let whole = goOn(picture, seen, quick);
  if (!quick) whole = goOn(picture, await follow(whole));
  if (!outside(whole, picture, 0.02)) return null; // Its sides led back into the photo.

  // It has to be the same page, and can't leave the photo across a side that has a clear edge in it.
  const { ofPage, ofBoth } = overlap(page.quad, whole, picture);
  if (!(ofPage > 0.85 && ofBoth > 0.5)) return null;
  const left = whole.map((a, i) => {
    const b = whole[(i + 1) % 4];
    const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    return x < 0 || y < 0 || x > width || y > height;
  });
  if (left.some((is, i) => is && page.sides[i] > 0.9)) return null;
  const cut = trim(whole, picture);
  if (quick) return cut;
  const [before, after] = [page.quad, cut].map((quad) => writingOf(picture, quad)?.lean);
  return before && after && after > before + 0.02 ? null : cut; // Its lines should be as level as before.
}

/*
 * Tried on 943 photos and video frames with known corners, among them 50 without any document, and on 162 photos of
 * stapled sets, pads and piles. The numbers here come from there. Pages on a tidy desk were found in all of 288 frames,
 * with the worst corner typically off by 0.5% of the page. Of 87 photos of a page with an earlier one folded over its
 * corner, 79% are off by less than 4%, where the second opinion alone gets 20%. Papers lying all over each other are
 * still hard.
 *
 * Of 246 photos with the page partly outside, cropped from others and not looked at before the end, 39% came out less than
 * 2 degrees askew, with less than 3% of the page missing and 4% of table on it. Without following pages out of the photo
 * it was 16%. Of whole pages with less than half a percent of the photo beside them, one in fifteen is called cut off.
 */

/**
 * Finds the outline of a page. `quick` is for a running camera, where the next picture comes soon anyway, and `last`
 * for what was found in the one before.
 */
export async function findPage(picture: Raster, model: Model, quick = false, last?: Found | null): Promise<Found | null> {
  let page = await outline(picture, model, 'whole', 'close', quick);
  // The first two sets of weights know pages under folded ones, the third is better at some of everything else. A
  // camera asks it less often, to keep up.
  if (!page || page.spread > (quick ? 0.01 : 0.005)) {
    const other = await outline(picture, model, 'second', 'second', quick).catch(() => null); // It does without.
    if (other && (!page || (other.support > page.support && other.spread < page.spread - 0.005))) page = other;
  }
  if (!page) return null;
  const cut = await cutOff(picture, page, model, quick).catch(() => null);
  if (cut) return { quad: toFractions(cut, picture), sure: false, cut: true };
  const { quad, steady, spread, support, corner } = await uncover(picture, page, model, last?.moved?.corner);
  const found: Found = { quad: toFractions(quad, picture), sure: steady < 0.05 && spread < 0.01 && support > 0.5 };
  if (corner !== undefined) found.moved = { corner, before: toFractions(page.quad, picture) };
  return found;
}
