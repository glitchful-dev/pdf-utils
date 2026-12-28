import { prepareReading, readPage } from '../../worker/ocr';
import { ScanWorker } from '../../worker/scan';
import { Session } from './session';
import { openVault } from './vault';

/** Looks for the page in what the camera sees. Kept apart from the other work, so that the border never waits for it. */
export const eyes = new ScanWorker();

let current: Promise<Session | null> | null = null;
const watchers = new Set<() => void>();

/** Calls back when another tab takes the scan over. */
export function onTakenOver(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/**
 * Makes this tab the owner of the scan stored on this device. Two tabs writing it would overwrite each other's
 * pages, so only one has it at a time. `insist` takes it from another tab, which then lets go. Resolves to
 * whether this tab has it now.
 */
const claim = (insist: boolean) =>
  new Promise<boolean>((resolve) => {
    if (!navigator.locks) return resolve(true);
    let held = false;
    const hold = (lock: Lock | null) => {
      held = !!lock;
      resolve(held);
      return lock ? new Promise(() => {}) : undefined;
    };
    navigator.locks.request('scan', insist ? { steal: true } : { ifAvailable: true }, hold).catch(() => {
      if (!held) return resolve(true); // Site data is blocked here, so no other tab shares it either.
      void current?.then((session) => session?.stop());
      current = null;
      watchers.forEach((watcher) => watcher());
    });
  });

/** Takes, finishes and stores pages, and builds the PDF. */
let hands: ScanWorker | null = null;
let warmed = false;

/** Loads what scanning needs, while there is a connection. Either worker may be all that is needed for the rest of the visit. */
export function warmUp() {
  if (warmed || !hands) return;
  warmed = true;
  for (const loading of [eyes.run({ op: 'warm', toBuild: false }), hands.run({ op: 'warm', toBuild: true }), prepareReading()]) {
    loading.catch((error: unknown) => console.warn('Not loaded yet:', error));
  }
}

async function open(insist: boolean): Promise<Session | null> {
  if (!(await claim(insist))) return null;
  const worker = new ScanWorker();
  hands = worker;
  warmed = false;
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
  window.addEventListener('online', () => session.catchUp());
  await session.restore();
  return session;
}

/**
 * The one scan in progress, brought back from the last visit if it was left unfinished. Null when another tab has
 * it, unless this one insists.
 */
export function currentSession(insist: boolean): Promise<Session | null> {
  if (current) return current;
  const opening = open(insist);
  current = opening;
  void opening.then((session) => {
    if (!session && current === opening) current = null;
  });
  return opening;
}
