import { runJob } from '../../worker/client';
import { readPage } from '../../worker/ocr';
import { ScanWorker } from '../../worker/scan';
import { Session } from './session';
import { openVault } from './vault';

let current: Promise<Session> | null = null;

/** The one scan in progress, brought back from the last visit if it was left unfinished. */
export const currentSession = () =>
  (current ??= (async () => {
    const vault = await openVault();
    const worker = new ScanWorker();
    const session = new Session({
      vault,
      take: (id, source) => worker.run({ op: 'take', id, source }, source instanceof ImageBitmap ? [source] : []),
      find: (id, photo) => worker.run({ op: 'find', id, photo }, [photo.bytes]),
      finish: (id, photo, finish, legible) => worker.run({ op: 'finish', id, photo, finish, legible }),
      read: (legible) => readPage(new Blob([legible], { type: 'image/jpeg' })),
      build: (pages, options) => runJob({ op: 'scans', pages, options }),
      now: () => new Date(),
    });
    await session.restore();
    return session;
  })());
