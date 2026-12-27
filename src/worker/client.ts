import { PdfError } from '../lib/errors';
import type { Job, JobResult, Reply } from './pdf.worker';
import workerUrl from './pdf.worker.ts?worker&url';
import { sealedWorker } from './sealed';

type Options = { onProgress?: (done: number, total: number) => void; signal?: AbortSignal };

/** Runs one job in its own worker, so that cancelling is immediate and all its memory is freed after. */
export function runJob<J extends Job>(job: J, { onProgress, signal }: Options = {}): Promise<JobResult<J>> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const worker = sealedWorker(workerUrl);
    const finish = (settle: () => void) => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
      settle();
    };
    const abort = () => finish(() => reject(signal!.reason));
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'progress') onProgress?.(data.done, data.total);
      else if (data.type === 'done') finish(() => resolve(data.result as JobResult<J>));
      else finish(() => reject(new PdfError(data.code, data.message)));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish(() => reject(new PdfError('unknown', 'The browser stopped the work, often because the files are too big for its memory. Try fewer or smaller files.')));
    };
    worker.postMessage(job);
  });
}

let queue: Promise<unknown> = Promise.resolve();

/** Looks at files one after another, so that adding many at once doesn't load them all together. */
export function inspectFile(file: File, password?: string) {
  const next = queue.then(() => runJob({ op: 'inspect', input: { file, password } }));
  queue = next.catch(() => {});
  return next;
}
