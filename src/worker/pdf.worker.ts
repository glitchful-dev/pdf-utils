import { zipSync } from 'fflate';
import { PdfError, type PdfErrorCode } from '../lib/errors';
import { partName } from '../lib/format';
import { imagesToPdf, type ImageOptions } from '../lib/images';
import { inspectPdf, type PdfInfo } from '../lib/open';
import { scansToPdf, type ScanPage, type ScanPdfOptions } from '../lib/scan/pdf';
import type { Sheet } from '../lib/scan/sheet';
import type { PageText } from '../lib/scan/text';
import { addPassword, arrangePages, mergePdfs, removePassword, splitPages, type PageEdit } from '../lib/pdf';

/** A file picked by the person. It is read here, off the main thread, so that the page stays responsive. */
export type Picked = { file: File; password?: string };

export type Job =
  | { op: 'inspect'; input: Picked }
  | { op: 'merge'; inputs: Picked[] }
  | { op: 'arrange'; input: Picked; pages: PageEdit[] }
  | { op: 'split'; input: Picked; pages: PageEdit[]; size: number; name: string }
  | { op: 'images'; files: File[]; options: ImageOptions }
  | { op: 'scans'; pages: { sheet: Sheet; text?: PageText }[]; options: ScanPdfOptions }
  | { op: 'add-password'; input: Picked; newPassword: string }
  | { op: 'remove-password'; input: Picked };

export type JobResult<J extends Job> = J['op'] extends 'inspect' ? PdfInfo : Uint8Array;

export type Reply =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; result: PdfInfo | Uint8Array }
  | { type: 'error'; code: PdfErrorCode; message: string };

const post = (reply: Reply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(reply, transfer);
const onProgress = (done: number, total: number) => post({ type: 'progress', done, total });

async function readFile(file: File): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new PdfError('unknown', `“${file.name}” can’t be read any more. It may have been moved or changed; add it again.`);
  }
}
const read = async ({ file, password }: Picked) => ({ bytes: await readFile(file), password });

/** Lets the browser decode formats that PDF has no place for. Photos become JPEG, drawings PNG. */
async function decode(bytes: Uint8Array): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  const head = String.fromCharCode(...bytes.subarray(0, 4));
  const lossless = head === 'GIF8' || head.startsWith('BM');
  if (!lossless) {
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvas.convertToBlob(lossless ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.92 });
  return new Uint8Array(await blob.arrayBuffer());
}

const toScanPage = ({ sheet: { kind, bytes, width, height }, text }: { sheet: Sheet; text?: PageText }): ScanPage => ({
  image: { width, height, [kind]: new Uint8Array(bytes) } as ScanPage['image'],
  text,
});

async function run(job: Job): Promise<PdfInfo | Uint8Array> {
  switch (job.op) {
    case 'inspect':
      return inspectPdf(await read(job.input));
    case 'merge':
      return mergePdfs(await Promise.all(job.inputs.map(read)), onProgress);
    case 'arrange':
      return arrangePages(await read(job.input), job.pages);
    case 'split': {
      const parts = await splitPages(await read(job.input), job.pages, job.size, onProgress);
      const files = parts.map((part, i) => [partName(job.name, i, job.size, job.pages.length), part] as const);
      return zipSync(Object.fromEntries(files), { level: 0 });
    }
    case 'images': {
      const images = await Promise.all(job.files.map(async (file) => ({ name: file.name, bytes: await readFile(file) })));
      return imagesToPdf(images, job.options, decode, onProgress);
    }
    case 'scans':
      return scansToPdf(job.pages.map(toScanPage), job.options, onProgress);
    case 'add-password':
      return addPassword(await read(job.input), job.newPassword);
    case 'remove-password':
      return removePassword(await read(job.input));
  }
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const result = await run(data);
    post({ type: 'done', result }, result instanceof Uint8Array ? [result.buffer as ArrayBuffer] : []);
  } catch (error) {
    if (error instanceof PdfError) post({ type: 'error', code: error.code, message: error.message });
    else {
      console.error(error);
      const detail = error instanceof Error ? error.message : String(error);
      post({ type: 'error', code: 'unknown', message: `The file could not be processed (${detail}).` });
    }
  }
};
