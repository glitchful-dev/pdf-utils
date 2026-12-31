import { zlibSync } from 'fflate';
import { bendOf, type Bend } from '../lib/scan/bend';
import { clean, inkOnly } from '../lib/scan/clean';
import { findPage, type Found } from '../lib/scan/detect';
import { flatten, type Raster } from '../lib/scan/flatten';
import { likeness, printOf, SAME, type Sighting } from '../lib/scan/follow';
import { flatSize, inset, toPixels, turned, type Quad } from '../lib/scan/geometry';
import type { ScanPage, ScanPdfOptions } from '../lib/scan/pdf';
import type { Finish, Finished, Photo, Sheet } from '../lib/scan/sheet';
import type { PageText } from '../lib/scan/text';
import { liveModel, loadModel, model } from './corners';

export type ScanJob =
  | { op: 'warm'; toBuild: boolean }
  | { op: 'see'; frame: ImageBitmap }
  | { op: 'take'; id: string; source: ImageBitmap | Blob; spare?: ImageBitmap }
  | { op: 'find'; id: string; photo: Photo }
  | { op: 'finish'; id: string; photo: Photo; finish: Finish; legible: boolean }
  | { op: 'build'; pages: { sheet: Sheet; text?: PageText }[]; options: ScanPdfOptions };

export type ScanResult<J extends ScanJob> = J['op'] extends 'see'
  ? Sighting
  : J['op'] extends 'take'
    ? { photo: Photo; quad: Quad | null }
    : J['op'] extends 'find'
      ? Quad | null
      : J['op'] extends 'build'
        ? Uint8Array
        : J['op'] extends 'finish'
          ? Finished
          : null;

export type ScanReply = { n: number; result?: unknown; error?: string };

/** Longest side of a photo that is kept: 12 megapixels, and within what an iPhone can put on a canvas. */
const PHOTO = 4032;
/** Longest side of a finished page: about 240 dots per inch on A4, and 300 where every dot is black or white. */
const SHEET = { color: 2800, gray: 2800, photo: 2800, bw: 3508 };
const THUMB = 640;
const LEGIBLE = 2000;

/** Pixels of the last photo, which is usually the next one asked for too. Two of them would be a lot for a phone. */
let last: { id: string; raster: Raster } | null = null;
/** How the last page bends, which is asked for again whenever only its look changes. */
let lastBend: { of: Raster; at: string; bend: Bend | null } | null = null;

function draw(source: CanvasImageSource, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = 'white';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return { canvas, context };
}

const release = (canvas: OffscreenCanvas) => (canvas.width = canvas.height = 0);

/** An iPhone sometimes hands back PNG when asked for JPEG (WebKit bug 335617), so look at what came. */
async function encode(canvas: OffscreenCanvas, quality: number): Promise<{ kind: 'jpeg' | 'png'; bytes: ArrayBuffer }> {
  const bytes = await (await canvas.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer();
  return { kind: new Uint8Array(bytes)[0] === 0xff ? 'jpeg' : 'png', bytes };
}

function toCanvas({ width, height, data }: Raster): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvas;
}

async function shrunk(from: OffscreenCanvas, longest: number, quality: number): Promise<ArrayBuffer> {
  const scale = Math.min(1, longest / Math.max(from.width, from.height));
  const { canvas } = draw(from, Math.max(1, Math.round(from.width * scale)), Math.max(1, Math.round(from.height * scale)));
  const { bytes } = await encode(canvas, quality);
  release(canvas);
  return bytes;
}

async function rasterOf(id: string, photo: Photo): Promise<Raster> {
  if (last?.id === id) return last.raster;
  last = lastBend = null;
  const bitmap = await createImageBitmap(new Blob([photo.bytes], { type: photo.type }));
  const { canvas, context } = draw(bitmap, photo.width, photo.height);
  bitmap.close();
  const raster = context.getImageData(0, 0, photo.width, photo.height);
  release(canvas);
  last = { id, raster };
  return raster;
}

/** Looks for the page in a smaller copy, where paper and table differ more than grain and print do. */
async function look(source: CanvasImageSource, width: number, height: number, longest: number, live?: { last: Found | null }) {
  const scale = Math.min(1, longest / Math.max(width, height));
  const { canvas, context } = draw(source, Math.round(width * scale), Math.round(height * scale));
  const small = context.getImageData(0, 0, canvas.width, canvas.height);
  release(canvas);
  return { small, found: await findPage(small, live ? liveModel : model, !!live, live?.last) };
}

/** What the camera saw a moment ago. */
let lastSeen: Found | null = null;

async function see(frame: ImageBitmap): Promise<Sighting> {
  const { small, found } = await look(frame, frame.width, frame.height, 640, { last: lastSeen });
  lastSeen = found;
  frame.close();
  let light = 0;
  for (let p = 0; p < small.data.length; p += 404) light += small.data[p + 1];
  return {
    quad: found?.quad ?? null,
    before: found?.moved?.before,
    cut: found?.cut,
    sure: found?.sure,
    print: found ? printOf(small, found.moved?.before ?? found.quad) : undefined,
    light: light / Math.ceil(small.data.length / 404),
  };
}

/** Looks for the page in a photo. A photo is worth keeping even when that fails. */
const sightIn = async (picture: OffscreenCanvas | ImageBitmap) => {
  try {
    return await look(picture, picture.width, picture.height, 1280);
  } catch (error) {
    console.warn('Looking for the page:', error);
    return { found: null };
  }
};

/** A hair inside the edge, so that no sliver of the table is left around the page. */
const cornersOf = (found: Found | null) => found && inset(found.quad, 0.003);

async function take(id: string, source: ImageBitmap | Blob, spare?: ImageBitmap) {
  last = lastBend = null; // Two photos at once would be a lot for a phone.
  let bitmap: ImageBitmap;
  try {
    bitmap = source instanceof ImageBitmap ? source : await createImageBitmap(source);
  } catch (error) {
    if (!spare) throw new Error('This picture can’t be opened here. Save it as JPG or PNG and add it again.', { cause: error });
    [bitmap, spare] = [spare, undefined];
  }
  const scale = Math.min(1, PHOTO / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const { canvas, context } = draw(bitmap, width, height);
  bitmap.close();
  const seen = await sightIn(canvas);
  if (spare) {
    // Some phones take the photo a moment after what was on screen. If the page had gone by then, the screen had it.
    const screen = await sightIn(spare);
    const gone = screen.found && (!seen.found || likeness(printOf(screen.small, screen.found.quad), printOf(seen.small, seen.found.quad)) < SAME);
    if (gone) {
      release(canvas);
      return take(id, spare);
    }
    spare.close();
  }
  last = { id, raster: context.getImageData(0, 0, width, height) };
  // Drawn afresh, so nothing of the camera's notes on place and time is left in it.
  const { kind, bytes } = await encode(canvas, 0.92);
  release(canvas);
  return { photo: { bytes, type: `image/${kind}`, width, height }, quad: cornersOf(seen.found) };
}

async function find(id: string, photo: Photo): Promise<Quad | null> {
  const canvas = toCanvas(await rasterOf(id, photo));
  const { found } = await sightIn(canvas);
  release(canvas);
  return cornersOf(found);
}

function bendIn(picture: Raster, corners: Quad): Bend | null {
  const at = JSON.stringify(corners);
  if (lastBend?.of === picture && lastBend.at === at) return lastBend.bend;
  let bend: Bend | null = null;
  try {
    bend = bendOf(picture, corners);
  } catch (error) {
    console.warn('Looking for a bend:', error); // The page is still worth having as it is.
  }
  lastBend = { of: picture, at, bend };
  return bend;
}

async function finish(id: string, photo: Photo, { quad, turns, look: as }: Finish, legible: boolean): Promise<Finished> {
  const picture = await rasterOf(id, photo);
  const corners = toPixels(turned(quad, turns), photo);
  const bend = bendIn(picture, corners);
  const page = flatten(picture, corners, flatSize(corners, photo, SHEET[as], bend?.wider), bend);
  const { width, height } = page;

  let text: ArrayBuffer | undefined;
  const forReading = async (canvas: OffscreenCanvas) => {
    if (legible) text = await shrunk(canvas, LEGIBLE, 0.9);
  };
  if (as === 'photo' && legible) {
    const copy = { width, height, data: page.data.slice() };
    clean(copy, 'gray');
    const canvas = toCanvas(copy);
    await forReading(canvas);
    release(canvas);
  }

  let sheet: Sheet;
  let canvas: OffscreenCanvas;
  if (as === 'bw') {
    const bits = inkOnly(page); // Leaves the evenly lit page behind, which reads better than dots do.
    if (legible) {
      const even = toCanvas(page);
      await forReading(even);
      release(even);
    }
    for (let y = 0, p = 0; y < height; y++) {
      const row = y * Math.ceil(width / 8);
      for (let x = 0; x < width; x++, p += 4) page.data[p] = page.data[p + 1] = page.data[p + 2] = bits[row + (x >> 3)] & (0x80 >> (x & 7)) ? 255 : 0;
    }
    canvas = toCanvas(page);
    sheet = { kind: 'bits', bytes: zlibSync(bits).slice().buffer, width, height };
  } else {
    clean(page, as);
    canvas = toCanvas(page);
    if (as !== 'photo') await forReading(canvas);
    sheet = { ...(await encode(canvas, 0.82)), width, height };
  }
  const thumb = await shrunk(canvas, THUMB, 0.8);
  release(canvas);
  return { sheet, thumb, legible: text };
}

/** pdf-lib is big, and only needed here. */
const pdf = () => import('../lib/scan/pdf');

const toPage = ({ sheet: { kind, bytes, width, height }, text }: { sheet: Sheet; text?: PageText }): ScanPage => ({
  image: { width, height, [kind]: new Uint8Array(bytes) } as ScanPage['image'],
  text,
});

/** Loads everything there is to load, so that scanning goes on when the connection doesn't. */
async function warm(toBuild: boolean) {
  await Promise.all([loadModel(), toBuild && pdf()]);
  return null;
}

const run = async (job: ScanJob): Promise<unknown> => {
  switch (job.op) {
    case 'warm':
      return warm(job.toBuild);
    case 'see':
      return see(job.frame);
    case 'take':
      return take(job.id, job.source, job.spare);
    case 'find':
      return find(job.id, job.photo);
    case 'finish':
      return finish(job.id, job.photo, job.finish, job.legible);
    case 'build':
      return (await pdf()).scansToPdf(job.pages.map(toPage), job.options);
  }
};

self.onmessage = async ({ data: { n, job } }: MessageEvent<{ n: number; job: ScanJob }>) => {
  const reply: ScanReply = { n };
  try {
    reply.result = await run(job);
  } catch (error) {
    if (job.op !== 'see') console.error(error);
    reply.error = error instanceof Error ? error.message : String(error);
  }
  self.postMessage(reply);
};
