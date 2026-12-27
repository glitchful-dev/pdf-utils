/*
 * Keeps the current scan on this device, so that a phone that reloads the page in the middle of it loses
 * nothing. Pictures live here and not in memory: fifty of them would be too much for a phone. They are
 * stored as plain bytes because Safari has lost and mixed up stored blobs (WebKit bugs 331240, 333363).
 */

export interface Vault {
  /** Whether what is put here is still there after a reload. */
  readonly lasting: boolean;
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  get(key: string): Promise<ArrayBuffer | undefined>;
  drop(keys: string[]): Promise<void>;
  keys(): Promise<string[]>;
  saveNotes(notes: unknown): Promise<void>;
  loadNotes(): Promise<unknown>;
}

const NOTES = 'current';

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const settled = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });

async function connect(): Promise<IDBDatabase> {
  const request = indexedDB.open('scan', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('files');
    request.result.createObjectStore('notes');
  };
  const db = await done(request);
  db.onversionchange = () => db.close();
  return db;
}

const isFull = (error: unknown) => (error as Error | null)?.name === 'QuotaExceededError';

function onDevice(first: IDBDatabase): Vault {
  let db: Promise<IDBDatabase> | null = Promise.resolve(first);
  /** Safari drops the connection of a page that was in the background for a while. Connecting again is all it takes. */
  const using = async <T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> => {
    try {
      return await work(await (db ??= connect()));
    } catch (error) {
      if (isFull(error)) throw error;
      db?.then((old) => old.close()).catch(() => {});
      db = null;
      await new Promise((go) => setTimeout(go, 200));
      return work(await (db = connect()));
    }
  };
  const write = (store: string, work: (store: IDBObjectStore) => void) =>
    using((open) => {
      const transaction = open.transaction(store, 'readwrite');
      work(transaction.objectStore(store));
      transaction.commit?.(); // Not left for later: the page may be closing.
      return settled(transaction);
    });
  const read = <T>(store: string, work: (store: IDBObjectStore) => IDBRequest<T>) => using((open) => done(work(open.transaction(store).objectStore(store))));
  /** What the store would not take. Better in memory than lost. */
  const held = new Map<string, ArrayBuffer>();
  return {
    lasting: true,
    put: async (key, bytes) => {
      try {
        await write('files', (files) => files.put(bytes, key));
        held.delete(key);
      } catch (error) {
        if (isFull(error)) throw error;
        held.set(key, bytes);
      }
    },
    get: async (key) => held.get(key) ?? (await read('files', (files) => files.get(key))),
    drop: (keys) => {
      keys.forEach((key) => held.delete(key));
      return write('files', (files) => keys.forEach((key) => files.delete(key)));
    },
    keys: () => read('files', (files) => files.getAllKeys()) as Promise<string[]>,
    saveNotes: (notes) => write('notes', (store) => store.put(notes, NOTES)),
    loadNotes: () => read('notes', (store) => store.get(NOTES)),
  };
}

export function inMemory(): Vault {
  const files = new Map<string, ArrayBuffer>();
  let notes: unknown;
  return {
    lasting: false,
    put: async (key, bytes) => void files.set(key, bytes),
    get: async (key) => files.get(key),
    drop: async (keys) => keys.forEach((key) => files.delete(key)),
    keys: async () => [...files.keys()],
    saveNotes: async (next) => void (notes = structuredClone(next)),
    loadNotes: async () => notes,
  };
}

/** Opens the store, or falls back to memory where the browser has none, as in some private windows. */
export async function openVault(): Promise<Vault> {
  try {
    return onDevice(await connect());
  } catch (error) {
    console.warn('Scans are not kept:', error);
    return inMemory();
  }
}
