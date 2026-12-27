import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { sealedWorker } from './sealed';

/** Draws page previews with pdf.js, which is only loaded when someone opens a file to arrange. */
export type Preview = {
  /** Resolves to an image URL of the page, unrotated by the app. */
  page(index: number): Promise<string>;
  close(): void;
};

const SIZE = 360;
const AT_ONCE = 2;

export async function openPreview(file: File, password?: string): Promise<Preview> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const port = sealedWorker(pdfjsWorkerUrl);
  const worker = new pdfjs.PDFWorker({ port } as never);
  const assets = `${import.meta.env.BASE_URL}pdfjs/`;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    password,
    worker,
    verbosity: 0,
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  });
  const stop = () => {
    void task.destroy().catch(() => {}).finally(() => {
      worker.destroy();
      port.terminate();
    });
  };
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (error) {
    stop();
    throw error;
  }

  const urls = new Map<number, Promise<string>>();
  const waiting: (() => void)[] = [];
  let running = 0;
  let closed = false;

  const draw = async (index: number) => {
    if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
    running++;
    try {
      if (closed) throw new Error('closed');
      const page = await doc.getPage(index + 1);
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: SIZE / Math.max(natural.width, natural.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      await page.render({ canvas, viewport }).promise;
      page.cleanup();
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
      canvas.width = 0;
      if (!blob || closed) throw new Error('no preview');
      return URL.createObjectURL(blob);
    } finally {
      running--;
      waiting.shift()?.();
    }
  };

  return {
    page(index) {
      let url = urls.get(index);
      if (!url) urls.set(index, (url = draw(index)));
      return url;
    },
    close() {
      closed = true;
      urls.forEach((url) => url.then(URL.revokeObjectURL, () => {}));
      stop();
    },
  };
}
