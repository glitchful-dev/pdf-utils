import { clean, inkOnly, type Look } from '../lib/scan/clean';
import { findPage } from '../lib/scan/detect';
import { flatten, type Raster } from '../lib/scan/flatten';
import { printOf, type Sighting } from '../lib/scan/follow';
import { flatSize, toPixels, turned, type Quad } from '../lib/scan/geometry';

/** A picture as taken, kept so that corners can be moved later. */
export type Photo = { bytes: ArrayBuffer; type: string; width: number; height: number };

/** A finished page. `bits` is one bit per pixel, see `ScanImage`. */
export type Sheet = { kind: 'jpeg' | 'png' | 'bits'; bytes: ArrayBuffer; width: number; height: number };

export type Finish = { quad: Quad; turns: number; look: Look };

export type Finished = {
  sheet: Sheet;
  /** Small JPEG for the screen. */
  thumb: ArrayBuffer;
  /** The page as text recognition likes it, whatever its look. */
  legible?: ArrayBuffer;
};

export type ScanJob =
  | { op: 'see'; frame: ImageBitmap }
  | { op: 'take'; id: string; source: ImageBitmap | Blob }
  | { op: 'find'; id: string; photo: Photo }
  | { op: 'finish'; id: string; photo: Photo; finish: Finish; legible: boolean };

export type ScanResult<J extends ScanJob> = J['op'] extends 'see'
  ? Sighting
  : J['op'] extends 'take'
    ? { photo: Photo; quad: Quad | null }
    : J['op'] extends 'find'
      ? Quad | null
      : Finished;

export type ScanReply = { n: number; result?: unknown; error?: string };

/** Longest side of a photo that is kept: 12 megapixels, and within what an iPhone can put on a canvas. */
const PHOTO = 4032;
/** Longest side of a finished page: about 240 dots per inch on A4, and 300 where every dot is black or white. */
const SHEET = { color: 2800, gray: 2800, photo: 2800, bw: 3508 };
const THUMB = 640;
const LEGIBLE = 2000;

/** Pixels of the last photo, which is usually the next one asked for too. Two of them would be a lot for a phone. */
let last: { id: string; raster: Raster } | null = null;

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
  last = null;
  const bitmap = await createImageBitmap(new Blob([photo.bytes], { type: photo.type }));
  const { canvas, context } = draw(bitmap, photo.width, photo.height);
  bitmap.close();
  const raster = context.getImageData(0, 0, photo.width, photo.height);
  release(canvas);
  last = { id, raster };
  return raster;
}

/** Looks for the page in a smaller copy, where paper and table differ more than grain and print do. */
async function look(source: CanvasImageSource, width: number, height: number, longest: number, careful: boolean) {
  const scale = Math.min(1, longest / Math.max(width, height));
  const { canvas, context } = draw(source, Math.round(width * scale), Math.round(height * scale));
  const small = context.getImageData(0, 0, canvas.width, canvas.height);
  release(canvas);
  return { small, quad: (await findPage(small, careful))?.quad ?? null };
}

async function see(frame: ImageBitmap): Promise<Sighting> {
  const { small, quad } = await look(frame, frame.width, frame.height, 640, false);
  frame.close();
  let light = 0;
  for (let p = 0; p < small.data.length; p += 404) light += small.data[p + 1];
  return { quad, light: light / Math.ceil(small.data.length / 404), print: quad ? printOf(small, quad) : undefined };
}

async function take(id: string, source: ImageBitmap | Blob) {
  const bitmap = source instanceof ImageBitmap ? source : await createImageBitmap(source);
  const scale = Math.min(1, PHOTO / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const { canvas, context } = draw(bitmap, width, height);
  bitmap.close();
  const { quad } = await look(canvas, width, height, 1280, true);
  last = { id, raster: context.getImageData(0, 0, width, height) };
  // Drawn afresh, so nothing of the camera's notes on place and time is left in it.
  const { kind, bytes } = await encode(canvas, 0.92);
  release(canvas);
  return { photo: { bytes, type: `image/${kind}`, width, height }, quad };
}

async function find(id: string, photo: Photo): Promise<Quad | null> {
  const canvas = toCanvas(await rasterOf(id, photo));
  const { quad } = await look(canvas, photo.width, photo.height, 1280, true);
  release(canvas);
  return quad;
}

async function finish(id: string, photo: Photo, { quad, turns, look: as }: Finish, legible: boolean): Promise<Finished> {
  const picture = await rasterOf(id, photo);
  const corners = toPixels(turned(quad, turns), photo);
  const page = flatten(picture, corners, flatSize(corners, photo, SHEET[as]));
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
    sheet = { kind: 'bits', bytes: bits.buffer as ArrayBuffer, width, height };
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

const run = (job: ScanJob): Promise<unknown> => {
  switch (job.op) {
    case 'see':
      return see(job.frame);
    case 'take':
      return take(job.id, job.source);
    case 'find':
      return find(job.id, job.photo);
    case 'finish':
      return finish(job.id, job.photo, job.finish, job.legible);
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
