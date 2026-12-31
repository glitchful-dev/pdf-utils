import type { Bend } from '../../lib/scan/bend';
import type { Look } from '../../lib/scan/clean';
import { farthest, FULL, type Quad } from '../../lib/scan/geometry';
import type { Paper } from '../../lib/scan/pdf';
import type { Finish, Finished, Photo, Sheet } from '../../lib/scan/sheet';
import type { PageText } from '../../lib/scan/text';
import type { Vault } from './vault';

type SheetNote = { key: string; kind: Sheet['kind']; width: number; height: number; size: number };

/** What is remembered about a page. Its pictures are in the vault under `<id>/photo`, `/sheet` and `/thumb`. */
export type Page = {
  id: string;
  photo?: { type: string; width: number; height: number };
  /** Corners in use, and the ones that were found, if any. */
  quad: Quad;
  found: Quad | null;
  turns: number;
  /** Turned by hand, so recognising text must not turn it again. */
  settled: boolean;
  look: Look;
  /** How the paper bends with these corners, null for not at all. */
  bend?: { key: string; is: Bend | null };
  /** Left as curved as it is, because someone wants it so. */
  curved?: boolean;
  sheet?: SheetNote;
  text?: PageText & { key: string };
  /** Address of the small picture, for as long as the page is open. */
  thumb?: string;
  failed?: string;
};

export type ScanState = {
  /** False until it is known whether an unfinished scan is waiting. */
  ready: boolean;
  /** Whether pages survive a reload. */
  lasting: boolean;
  pages: Page[];
  /** Name without its extension. */
  name: string;
  look: Look;
  paper: Paper;
  /** The PDF of exactly these pages, once it is built. Lacks only text that is still being read. */
  file: File | null;
  problem: string | null;
  /** Something that went wrong but was dealt with. */
  notice: string | null;
  /** Whether that PDF has all the text there is. */
  complete: boolean;
  /** Pages whose text is still to be read. */
  unread: number;
  /** Text recognition isn't available, for example because the device is offline. */
  unreadable: boolean;
};

export type BuildPage = { sheet: Sheet; text?: PageText };

/** A chosen file, or a picture of the camera. A `spare` is what was on screen when a separate photo was asked for. */
export type Source = Blob | { picture: ImageBitmap | Blob; spare?: ImageBitmap };

/** The work a session hands out, so that it can be tested without a browser. */
export type Helpers = {
  vault: Vault;
  take(id: string, source: Source): Promise<{ photo: Photo; quad: Quad | null }>;
  find(id: string, photo: Photo): Promise<Quad | null>;
  finish(id: string, photo: Photo, finish: Finish, legible: boolean): Promise<Finished>;
  read(legible: ArrayBuffer): Promise<{ text: PageText; turns: number }>;
  build(pages: BuildPage[], options: { paper: Paper; title: string }): Promise<Uint8Array>;
  /** Lets go of the workers. */
  close?(): void;
  now(): Date;
};

type Notes = { version: 1; pages: Page[]; name: string; look: Look; paper: Paper };

/** Counts up when the same corners give another page than before, so that pages of an unfinished scan are made afresh. */
const LAID = 2;
const place = (page: Page) => JSON.stringify([LAID, page.quad]);
const shape = (page: Page) => JSON.stringify([LAID, page.quad, page.turns, !!page.curved]);
const wanted = (page: Page) => JSON.stringify([LAID, page.quad, page.turns, !!page.curved, page.look]);

/** Whether the finished page shows the latest corners, turn and look. */
export const isCurrent = (page: Page) => page.sheet?.key === wanted(page);

/** Everything the PDF shows. When this changes, a PDF made before is out of date. */
export const contents = ({ pages, paper, name }: ScanState) =>
  JSON.stringify([pages.filter((page) => !page.failed).map((page) => [page.id, wanted(page)]), paper, name]);

/** "Scan 2026-12-27", which sorts by date and says nothing else. */
export const dateName = (now: Date) =>
  `Scan ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Makes a name that every system accepts. */
export const fileName = (name: string) => `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '') || 'Scan'}.pdf`;

/** The current scan: its pages, and the work that turns them into a PDF as they come. */
export class Session {
  private state: ScanState;
  private listeners = new Set<() => void>();
  private urgent: (() => Promise<void>)[] = [];
  private jobs: (() => Promise<void>)[] = [];
  private busy = false;
  private saving: Promise<void> = Promise.resolve();
  private saveAgain = false;
  /** Set when this scan is not the stored one any more, which must then be left alone. */
  private aside = false;
  private stopped = false;
  private building: AbortController | null = null;
  private built = { pages: '', text: '' };
  private removed = new Map<string, Page>();
  /** Pages being taken again, by the id of the new one, until its photo is safe. */
  private replaced = new Map<string, Page>();
  private last = 0;

  constructor(private readonly helpers: Helpers) {
    this.state = {
      ready: false,
      lasting: helpers.vault.lasting,
      pages: [],
      name: dateName(helpers.now()),
      look: 'color',
      paper: 'auto',
      file: null,
      problem: null,
      notice: null,
      complete: false,
      unread: 0,
      unreadable: false,
    };
  }

  get = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Brings back an unfinished scan, if there is one. */
  async restore() {
    const { vault } = this.helpers;
    const twice = <T>(read: () => Promise<T>) => read().catch(read);
    try {
      const notes = (await twice(() => vault.loadNotes())) as Notes | undefined;
      const kept = new Set(await twice(() => vault.keys()));
      const pages: Page[] = [];
      for (const page of notes?.version === 1 ? notes.pages : []) {
        if (!page.photo || !kept.has(`${page.id}/photo`)) continue;
        const thumb = await vault.get(`${page.id}/thumb`).catch(() => undefined);
        const whole = page.sheet && thumb && kept.has(`${page.id}/sheet`);
        pages.push({ ...page, failed: undefined, sheet: whole ? page.sheet : undefined, thumb: thumb && this.address(thumb) });
      }
      if (notes && pages.length) this.set({ pages, name: notes.name, look: notes.look, paper: notes.paper });
      const mine = new Set(pages.map((page) => page.id));
      const stray = [...kept].filter((key) => !mine.has(key.split('/')[0]));
      if (stray.length) await vault.drop(stray);
    } catch (error) {
      // What can't be read now may be readable later, so nothing is written over it.
      console.warn('The last scan could not be opened:', error);
      this.aside = true;
      this.set({ lasting: false, notice: 'The last scan could not be opened. Reload this page to try again.' });
    }
    this.set({ ready: true });
    this.state.pages.forEach((page) => this.work(page.id));
    this.rebuild();
  }

  /** Ends this session without touching what is stored: another tab carries on with it. */
  stop() {
    this.aside = this.stopped = true;
    this.building?.abort();
    this.helpers.close?.();
  }

  /** Adds a page, or takes one again. Returns its id at once; the page fills in when it is ready. */
  add(source: Source, replace?: string): string {
    const id = `p${Date.now().toString(36)}${(++this.last).toString(36)}`;
    const old = replace === undefined ? undefined : this.page(replace);
    const page: Page = { id, quad: FULL, found: null, turns: 0, settled: false, look: old?.look ?? this.state.look };
    if (old) {
      this.replaced.set(id, this.replaced.get(old.id) ?? old);
      this.swap(old.id, page);
    }
    else this.set({ pages: [...this.state.pages, page], notice: null });
    this.rebuild();
    // Ahead of all other work: until it is put away, a photo takes up fifty megabytes.
    void this.enqueue(async () => {
      if (!this.page(id) && !this.removed.has(id)) return;
      try {
        const { photo, quad } = await this.helpers.take(id, source);
        const { bytes, ...note } = photo;
        await this.keep(`${id}/photo`, bytes);
        if (!this.page(id) && !this.removed.has(id)) return void (await this.helpers.vault.drop([`${id}/photo`]));
        this.replaced.delete(id);
        this.change(id, { photo: note, quad: quad ?? FULL, found: quad });
        this.work(id);
      } catch (error) {
        const before = this.replaced.get(id);
        this.replaced.delete(id);
        if (before?.photo && this.page(id)) {
          this.removed.delete(before.id);
          this.set({
            pages: this.state.pages.map((each) => (each.id === id ? before : each)),
            notice: 'The new picture could not be used, so the page was left as it was.',
          });
          this.work(before.id);
          this.rebuild();
        } else this.fail(id, error);
      }
    }, true);
    return id;
  }

  /** Puts a page in the place of another, which can still be brought back. */
  private swap(from: string, to: Page) {
    const old = this.page(from);
    if (!old) return;
    this.removed.set(from, old);
    this.set({ pages: this.state.pages.map((page) => (page.id === from ? to : page)), notice: null });
  }

  /** Undoes a retake: the old page returns, and the new one goes. */
  bringBack(old: string, taken: string) {
    const page = this.removed.get(old);
    if (!page || !this.page(taken)) return;
    this.removed.delete(old);
    this.swap(taken, page);
    this.work(old);
    this.rebuild();
  }

  /** Moves the corners. `found` are the ones that were found last, if they were looked for again. */
  setCorners(id: string, quad: Quad, found?: Quad) {
    this.change(id, { quad, failed: undefined, ...(found && { found }) });
    this.work(id);
  }

  /** Leaves a page as curved as it was photographed, or straightens it after all. */
  setCurved(id: string, curved: boolean) {
    this.change(id, { curved });
    this.work(id);
  }

  /** Looks for the page in the photo again. Resolves to null when there is none to be seen. */
  async findCorners(id: string): Promise<Quad | null> {
    return this.enqueue(async () => {
      const photo = await this.photo(id);
      return photo ? this.helpers.find(id, photo) : null;
    });
  }

  /** Finishes what could not be finished before, such as text that was scanned without a connection. */
  catchUp() {
    this.state.pages.forEach((page) => this.work(page.id));
  }

  dismissNotice() {
    this.set({ notice: null });
  }

  rotate(id: string, by = 1) {
    const page = this.page(id);
    if (!page) return;
    this.change(id, { turns: (page.turns + by + 4) % 4, settled: true });
    this.work(id);
  }

  /** Changes how one page looks, or all of them and those to come. */
  setLook(look: Look, id?: string) {
    if (id === undefined) this.set({ look, pages: this.state.pages.map((page) => ({ ...page, look })) });
    else this.change(id, { look });
    (id === undefined ? this.state.pages.map((page) => page.id) : [id]).forEach((each) => this.work(each));
  }

  setName(name: string) {
    this.set({ name });
    this.rebuild();
  }

  setPaper(paper: Paper) {
    this.set({ paper });
    this.rebuild();
  }

  move(id: string, to: number) {
    const from = this.state.pages.findIndex((page) => page.id === id);
    if (from < 0) return;
    const pages = this.state.pages.slice();
    const [page] = pages.splice(from, 1);
    pages.splice(Math.max(0, Math.min(pages.length, to)), 0, page);
    this.set({ pages });
    this.rebuild();
  }

  /** Takes pages out, all of them by default. The returned function puts them back. */
  remove(ids = this.state.pages.map((page) => page.id)): () => void {
    const before = this.state;
    const gone = before.pages.map((page, at) => ({ page, at })).filter(({ page }) => ids.includes(page.id));
    gone.forEach(({ page }) => this.removed.set(page.id, page));
    const pages = before.pages.filter((page) => !ids.includes(page.id));
    // An empty session is a new scan, and gets a name of its own.
    this.set(pages.length ? { pages } : { pages, name: dateName(this.helpers.now()), problem: null });
    this.rebuild();
    return () => {
      const back = gone.map(({ page, at }) => ({ page: this.removed.get(page.id), at })).filter((x): x is { page: Page; at: number } => !!x.page);
      if (!back.length) return;
      const list = this.state.pages.slice();
      for (const { page, at } of back) {
        this.removed.delete(page.id);
        list.splice(Math.min(at, list.length), 0, page);
      }
      // The scan they came from had a name. It comes back as well, unless there is a new one by now.
      const untouched = !pages.length && this.state.name === dateName(this.helpers.now());
      this.set({ pages: list, ...(untouched ? { name: before.name } : {}) });
      back.forEach(({ page }) => this.work(page.id));
      this.rebuild();
    };
  }

  /** Lets go of removed pages for good, once they can no longer be brought back. */
  emptyTrash() {
    // Except a page that is being taken again: it is needed until its new photo is safe.
    const needed = new Set([...this.replaced.values()].map((page) => page.id));
    const gone = [...this.removed.values()].filter((page) => !needed.has(page.id));
    gone.forEach((page) => this.removed.delete(page.id));
    this.forget(gone);
  }

  /** The original photo of a page, for moving its corners. */
  async photo(id: string): Promise<Photo | null> {
    const note = (this.page(id) ?? this.removed.get(id))?.photo;
    const bytes = note && (await this.helpers.vault.get(`${id}/photo`));
    return bytes ? { ...note, bytes } : null;
  }

  /** The finished page at full size. */
  async sheet(id: string): Promise<Sheet | null> {
    const note = this.page(id)?.sheet;
    const bytes = note && (await this.helpers.vault.get(`${id}/sheet`));
    return bytes ? { kind: note.kind, width: note.width, height: note.height, bytes } : null;
  }

  /** Photos taken but not put away yet. */
  get intake() {
    return this.state.pages.filter((page) => !page.photo && !page.failed).length;
  }

  private page = (id: string) => this.state.pages.find((page) => page.id === id);

  private set(change: Partial<ScanState>) {
    const pages = change.pages ?? this.state.pages;
    const { unreadable } = { ...this.state, ...change };
    const unread = unreadable ? 0 : pages.filter((page) => !page.failed && page.text?.key !== shape(page)).length;
    this.state = { ...this.state, ...change, unread };
    if (this.state.file && contents(this.state) !== this.built.pages) this.state.file = null;
    this.state.complete = !!this.state.file && !unread && !this.built.text.includes('false');
    this.listeners.forEach((listener) => listener());
    if (change.pages || change.name !== undefined || change.look || change.paper) this.save();
  }

  private change(id: string, change: Partial<Page>) {
    // A removed page keeps up to date as well, in case it is put back.
    const away = this.removed.get(id);
    if (away) this.removed.set(id, { ...away, ...change });
    else this.set({ pages: this.state.pages.map((page) => (page.id === id ? { ...page, ...change } : page)) });
  }

  private fail(id: string, error: unknown) {
    if ((error as Error)?.name === 'AbortError') return;
    console.warn('A page could not be made:', error);
    this.change(id, { failed: error instanceof Error ? error.message : String(error) });
    this.rebuild();
  }

  /** Runs one thing at a time: a phone has memory for one full photo, not for several. */
  private enqueue<T>(job: () => Promise<T>, urgent = false): Promise<T> {
    return new Promise((resolve, reject) => {
      (urgent ? this.urgent : this.jobs).push(async () => {
        // Whatever goes wrong in one job, the next ones still get their turn.
        try {
          resolve(await job());
        } catch (error) {
          reject(error as Error);
        }
      });
      if (this.busy) return;
      this.busy = true;
      void (async () => {
        for (let next; (next = this.urgent.shift() ?? this.jobs.shift()); ) await next();
        this.busy = false;
      })();
    });
  }

  /** Brings a page up to date with its settings, if it isn't. */
  private work(id: string) {
    void this.enqueue(async () => {
      const page = this.page(id);
      if (!page?.photo) return;
      if (isCurrent(page) && page.text?.key === shape(page)) {
        if (page.failed) this.change(id, { failed: undefined });
        this.rebuild();
        return;
      }
      try {
        const photo = await this.photo(id);
        if (!photo) throw new Error('The photo of this page is gone. Take it again.');
        await this.finish(id, photo);
      } catch (error) {
        this.fail(id, error);
      }
    });
  }

  private async finish(id: string, photo: Photo) {
    const page = this.page(id);
    if (!page) return;
    const { quad, found, turns, look, curved } = page;
    const key = wanted(page);
    const legible = page.text?.key !== shape(page);
    const set = !found || farthest(quad, found) > 1e-6;
    const known = curved ? null : page.bend?.key === place(page) ? page.bend.is : undefined;
    const { sheet, thumb, legible: picture, bend } = await this.helpers.finish(id, photo, { quad, turns, look, set, bend: known }, legible);
    const now = this.page(id);
    if (!now || wanted(now) !== key) return; // Changed again meanwhile; that change has its own turn in the queue.
    const { bytes, ...note } = sheet;
    await this.keep(`${id}/sheet`, bytes);
    await this.keep(`${id}/thumb`, thumb);
    if (now.thumb) URL.revokeObjectURL(now.thumb);
    this.change(id, { sheet: { ...note, key, size: bytes.byteLength }, thumb: this.address(thumb), failed: undefined, ...(!curved && { bend: { key: place(page), is: bend } }) });
    this.rebuild();
    if (picture) void this.readText(id, shape(page), picture);
  }

  private async readText(id: string, key: string, picture: ArrayBuffer) {
    try {
      const { text, turns } = await this.helpers.read(picture);
      const page = this.page(id);
      if (!page || shape(page) !== key) return;
      if (turns && !page.settled) {
        // The text runs another way than the photo, so the photo was taken with the phone turned.
        this.change(id, { turns: (page.turns + turns) % 4, settled: true });
        this.work(id);
        return;
      }
      this.change(id, { text: { ...text, turns, key } });
      if (this.state.unreadable) {
        // It works again, so catch up on the pages that missed out.
        this.set({ unreadable: false });
        this.catchUp();
      }
    } catch (error) {
      if (this.stopped) return;
      // The PDF is fine without it. Reading is tried again with the next page.
      console.warn('Text could not be read:', error);
      this.set({ unreadable: true });
    }
    this.rebuild();
  }

  /** Builds the PDF ahead of time: a phone only lets it be shared within seconds of the tap that asks for it. */
  private rebuild() {
    const { pages, paper, name } = this.state;
    const good = pages.filter((page) => !page.failed);
    const key = contents(this.state);
    const text = JSON.stringify(good.map((page) => page.text?.key === shape(page)));
    this.building?.abort();
    // A file that only lacks some text stays, so that it can be shared until its replacement is ready.
    if (this.state.file && text === this.built.text) return;
    if (this.state.problem) this.set({ problem: null });
    if (!good.length || !good.every(isCurrent)) return;
    const { signal } = (this.building = new AbortController());
    void (async () => {
      // Typing a name shouldn't build a file per letter, nor fifty pages of text fifty files.
      await new Promise((go) => setTimeout(go, !this.state.file ? 200 : this.state.unread ? 3000 : 100));
      try {
        const parts: BuildPage[] = [];
        for (const page of good) {
          if (signal.aborted) return;
          const sheet = await this.sheet(page.id);
          if (!sheet) throw new Error('A page is missing from this device’s storage.');
          parts.push({ sheet, text: page.text?.key === shape(page) ? page.text : undefined });
        }
        if (signal.aborted) return;
        const bytes = await this.helpers.build(parts, { paper, title: name.trim() || 'Scan' });
        if (signal.aborted) return;
        this.built = { pages: key, text };
        this.set({ file: new File([bytes as BlobPart], fileName(name), { type: 'application/pdf' }), problem: null });
      } catch (error) {
        if (!signal.aborted) this.set({ file: null, problem: error instanceof Error ? error.message : String(error) });
      }
    })();
  }

  /** Tries again to build a PDF that failed. */
  retry() {
    this.built = { pages: '', text: '' };
    // A page without its photo can't be made any more; it has to be taken again.
    this.state.pages.filter((page) => page.failed && page.photo).forEach((page) => this.change(page.id, { failed: undefined }));
    this.state.pages.forEach((page) => this.work(page.id));
    void this.enqueue(async () => this.rebuild());
  }

  private address = (picture: ArrayBuffer) => URL.createObjectURL(new Blob([picture], { type: 'image/jpeg' }));

  private async keep(key: string, bytes: ArrayBuffer) {
    try {
      await this.helpers.vault.put(key, bytes);
    } catch (error) {
      console.warn('Not stored:', error);
      throw new Error('This page was not stored. Free some space on the device, then try again.');
    }
  }

  private forget(pages: Page[]) {
    pages.forEach((page) => page.thumb && URL.revokeObjectURL(page.thumb));
    const keys = pages.flatMap(({ id }) => [`${id}/photo`, `${id}/sheet`, `${id}/thumb`]);
    if (keys.length) void this.helpers.vault.drop(keys).catch((error) => console.warn('Not deleted:', error));
  }

  /** Writes down the state of the scan, one write at a time and never an old one after a newer one. */
  private save() {
    if (this.saveAgain || this.aside) return;
    this.saveAgain = true;
    this.saving = this.saving.then(async () => {
      this.saveAgain = false;
      if (this.aside) return;
      const { name, look, paper } = this.state;
      // Until a new photo is stored, the page it replaces is the one to come back to.
      const pages = this.state.pages.map((page) => ({ ...(this.replaced.get(page.id) ?? page), thumb: undefined }));
      await this.helpers.vault.saveNotes({ version: 1, pages, name, look, paper } satisfies Notes);
    }).catch((error) => console.warn('Not saved:', error));
  }
}
