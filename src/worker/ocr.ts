import type { Worker as Tesseract } from 'tesseract.js';
import { readingScore, toPageText, type PageText, type RawLine } from '../lib/scan/text';

/*
 * Reads the text of scanned pages with Tesseract, on this device. Its engine and the languages come from
 * this site (see vite.config.ts) the first time a page is scanned. It starts its worker from a blob, so
 * the page's content security policy holds there too.
 */

const LANGUAGES = ['ces', 'eng'];
/** The engine keeps a few hundred megabytes; a phone wants them back once the pages are read. */
const IDLE = 45_000;

let engine: Promise<Tesseract> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let queue: Promise<unknown> = Promise.resolve();

/** Small, so it can be loaded ahead. The engine and the languages wait until there is a page to read. */
export const prepareReading = () => import('tesseract.js');

async function start(): Promise<Tesseract> {
  const { createWorker, OEM } = await prepareReading();
  const at = new URL(`${import.meta.env.BASE_URL}ocr`, location.href).href;
  return new Promise((resolve, reject) => {
    // Tesseract never hands over a worker that fails to start, and each would keep its memory. So note which one it makes.
    let made: Worker | undefined;
    const Real = globalThis.Worker;
    globalThis.Worker = class extends Real {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        made = this;
      }
    };
    try {
      // Without the error handler, a language that fails to load would leave this waiting for ever.
      const fail = (error: unknown) => {
        made?.terminate();
        reject(new Error(String(error)));
      };
      createWorker(LANGUAGES, OEM.LSTM_ONLY, { workerPath: `${at}/worker.min.js`, corePath: at, langPath: at, gzip: true, errorHandler: fail }).then(resolve, fail);
    } finally {
      globalThis.Worker = Real;
    }
  });
}

function release() {
  const old = engine;
  engine = null;
  old?.then((worker) => worker.terminate()).catch(() => {});
}

/** `turns` is how many quarter turns to the right would put the page upright. */
export type Reading = { text: PageText; turns: number };

async function read(picture: Blob): Promise<Reading> {
  clearTimeout(idle);
  try {
    engine ??= start();
    const worker = await engine;
    const attempt = async (turns: number, longest: number) => {
      const canvas = await turned(picture, turns, longest);
      const { data } = await worker.recognize(canvas, {}, { text: false, blocks: true });
      const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)) as RawLine[];
      const { width } = canvas;
      canvas.width = canvas.height = 0;
      return { turns, score: readingScore(lines), text: toPageText(lines, width) };
    };
    const upright = await attempt(0, Infinity);
    if (upright.score >= 70) return upright;
    // Text that makes no sense may be sideways or upside down: a phone held flat can't tell which way is up.
    let best = upright;
    for (const turns of [2, 1, 3]) {
      const other = await attempt(turns, 1400);
      if (other.score > best.score) best = other;
      if (other.score >= 80) break;
    }
    return best.score >= 70 && best.score > upright.score + 20 ? best : upright;
  } catch (error) {
    release(); // Offline, say, or out of memory. The next page starts afresh.
    throw error;
  } finally {
    clearTimeout(idle);
    idle = setTimeout(release, IDLE);
  }
}

async function turned(picture: Blob, turns: number, longest: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(picture);
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = turns % 2 ? h : w;
  canvas.height = turns % 2 ? w : h;
  const context = canvas.getContext('2d')!;
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turns * Math.PI) / 2);
  context.drawImage(bitmap, -w / 2, -h / 2, w, h);
  bitmap.close();
  return canvas;
}

/** Reads pages one at a time. */
export function readPage(picture: Blob): Promise<Reading> {
  const next = queue.then(() => read(picture));
  queue = next.catch(() => {});
  return next;
}
