import { sealedWorker } from './sealed';
import type { ScanJob, ScanReply, ScanResult } from './scan.worker';
import workerUrl from './scan.worker.ts?worker&url';

/** A worker that finds and finishes pages. It stays, unlike the PDF one, because pages come one after another. */
export class ScanWorker {
  private worker: Worker | null = null;
  private waiting = new Map<number, { resolve: (value: never) => void; reject: (reason: Error) => void }>();
  private n = 0;
  private closed = false;
  /** Whether this worker ever ran. If not, it could not be loaded. */
  private answered = false;

  run<J extends ScanJob>(job: J, transfer: Transferable[] = []): Promise<ScanResult<J>> {
    if (this.closed) return Promise.reject(new DOMException('Stopped', 'AbortError'));
    this.worker ??= this.start();
    const n = ++this.n;
    return new Promise((resolve, reject) => {
      this.waiting.set(n, { resolve, reject });
      this.worker!.postMessage({ n, job }, transfer);
    });
  }

  /** For good: whatever is asked of it later is refused. */
  close() {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const { reject } of this.waiting.values()) reject(new DOMException('Stopped', 'AbortError'));
    this.waiting.clear();
  }

  private start(): Worker {
    const worker = sealedWorker(workerUrl);
    this.answered = false;
    worker.onmessage = ({ data: { n, result, error } }: MessageEvent<ScanReply>) => {
      this.answered = true;
      const job = this.waiting.get(n);
      this.waiting.delete(n);
      if (error === undefined) job?.resolve(result as never);
      else job?.reject(new Error(error));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (worker !== this.worker) return;
      // Out of memory, most likely. A fresh worker starts with the next page.
      worker.terminate();
      this.worker = null;
      const why = this.answered
        ? 'The browser stopped the work, often because it ran out of memory. Close other tabs and apps, then try again.'
        : 'The scanner could not be loaded. Check the connection, then reload this page.';
      for (const { reject } of this.waiting.values()) reject(new Error(why));
      this.waiting.clear();
    };
    return worker;
  }
}
