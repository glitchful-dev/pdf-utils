import { prepareReading, readPage } from '../../worker/ocr';
import { ScanWorker } from '../../worker/scan';
import { Session } from './session';
import { openVault } from './vault';

/** Looks for the page in what the camera sees. Kept apart from the other work, so that the border never waits for it. */
export const eyes = new ScanWorker();

let current: Promise<Session> | null = null;
const watchers = new Set<() => void>();

/** Calls back when another tab takes the scan over. */
export function onTakenOver(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/**
 * Makes this tab the owner of the scan stored on this device. Two tabs writing it would overwrite each other's
 * pages, so the one opened last has it, and the other one lets go.
 */
const claim = () =>
  new Promise<void>((resolve) => {
    if (!navigator.locks) return resolve();
    let held = false;
    const hold = () => {
      held = true;
      resolve();
      return new Promise(() => {});
    };
    navigator.locks.request('scan', { steal: true }, hold).catch(() => {
      if (!held) return resolve(); // Site data is blocked here, so no other tab shares it either.
      void current?.then((session) => session.stop());
      current = null;
      watchers.forEach((watcher) => watcher());
    });
  });

/** The one scan in progress, brought back from the last visit if it was left unfinished. */
export const currentSession = () =>
  (current ??= (async () => {
    await claim();
    const worker = new ScanWorker();
    const session = new Session({
      vault: await openVault(),
      take: (id, source) => {
        const { picture, spare } = source instanceof Blob ? { picture: source, spare: undefined } : source;
        return worker.run({ op: 'take', id, source: picture, spare }, [picture, spare].filter((each) => each instanceof ImageBitmap));
      },
      find: (id, photo) => worker.run({ op: 'find', id, photo }),
      finish: (id, photo, finish, legible) => worker.run({ op: 'finish', id, photo, finish, legible }),
      read: (legible) => readPage(new Blob([legible], { type: 'image/jpeg' })),
      build: (pages, options) => worker.run({ op: 'build', pages, options }),
      close: () => worker.close(),
      now: () => new Date(),
    });
    // While there is a connection. Either may be all that is needed for the rest of the visit.
    for (const loading of [eyes.run({ op: 'warm', toBuild: false }), worker.run({ op: 'warm', toBuild: true }), prepareReading()]) {
      loading.catch((error) => console.warn('Not loaded yet:', error));
    }
    window.addEventListener('online', () => session.catchUp());
    await session.restore();
    return session;
  })());
