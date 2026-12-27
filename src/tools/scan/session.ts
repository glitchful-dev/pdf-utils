import type { Look } from '../../lib/scan/clean';
import { FULL, type Quad } from '../../lib/scan/geometry';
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
  /** Pages whose text is still to be read. */
  unread: number;
  /** Text recognition isn't available, for example because the device is offline. */
  unreadable: boolean;
};

export type BuildPage = { sheet: Sheet; text?: PageText };

/** The work a session hands out, so that it can be tested without a browser. */
export type Helpers = {
  vault: Vault;
  take(id: string, source: ImageBitmap | Blob): Promise<{ photo: Photo; quad: Quad | null }>;
  find(id: string, photo: Photo): Promise<Quad | null>;
  finish(id: string, photo: Photo, finish: Finish, legible: boolean): Promise<Finished>;
  read(legible: ArrayBuffer): Promise<{ text: PageText; turns: number }>;
  build(pages: BuildPage[], options: { paper: Paper; title: string }): Promise<Uint8Array>;
  now(): Date;
};

type Notes = { version: 1; pages: Page[]; name: string; look: Look; paper: Paper };

const shape = (page: Page) => JSON.stringify([page.quad, page.turns]);
const wanted = (page: Page) => JSON.stringify([page.quad, page.turns, page.look]);

/** Whether the finished page shows the latest corners, turn and look. */
export const isCurrent = (page: Page) => page.sheet?.key === wanted(page);

/** Everything the PDF shows. When this changes, a PDF made before is out of date. */
const contents = ({ pages, paper, name }: ScanState) =>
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
  private builds = 0;
  private built = { pages: '', text: '' };
  private removed = new Map<string, Page>();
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
    try {
      const notes = (await vault.loadNotes()) as Notes | undefined;
      const kept = new Set(await vault.keys());
      const pages: Page[] = [];
      for (const page of notes?.version === 1 ? notes.pages : []) {
        if (!page.photo || !kept.has(`${page.id}/photo`)) continue;
        const thumb = await vault.get(`${page.id}/thumb`);
        const whole = page.sheet && thumb && kept.has(`${page.id}/sheet`);
        pages.push({ ...page, failed: undefined, sheet: whole ? page.sheet : undefined, thumb: thumb && this.address(thumb) });
      }
      // Pages that were taken while this was loading come after.
      if (notes && pages.length) this.set({ pages: [...pages, ...this.state.pages], name: notes.name, look: notes.look, paper: notes.paper });
      const mine = new Set(this.state.pages.map((page) => page.id));
      await vault.drop([...kept].filter((key) => !mine.has(key.split('/')[0])));
    } catch (error) {
      console.warn('The last scan could not be opened:', error);
    }
    this.set({ ready: true });
    this.state.pages.forEach((page) => this.work(page.id));
    this.rebuild();
  }

  /** Adds a page, or takes one again. Returns its id at once; the page fills in when it is ready. */
  add(source: ImageBitmap | Blob, replace?: string): string {
    const id = `p${Date.now().toString(36)}${(++this.last).toString(36)}`;
    const old = replace === undefined ? undefined : this.page(replace);
    const page: Page = { id, quad: FULL, found: null, turns: 0, settled: false, look: old?.look ?? this.state.look };
    this.set({ pages: old ? this.state.pages.map((p) => (p.id === old.id ? page : p)) : [...this.state.pages, page] });
    if (old) this.forget([old]);
    // Ahead of all other work: until it is put away, a photo takes up fifty megabytes.
    void this.enqueue(async () => {
      if (!this.page(id)) return;
      try {
        const { photo, quad } = await this.helpers.take(id, source);
        const { bytes, ...note } = photo;
        await this.keep(`${id}/photo`, bytes);
        this.change(id, { photo: note, quad: quad ?? FULL, found: quad });
        this.work(id);
      } catch (error) {
        this.fail(id, error);
      }
    }, true);
    return id;
  }

  setCorners(id: string, quad: Quad) {
    this.change(id, { quad, failed: undefined });
    this.work(id);
  }

  /** Looks for the page in the photo again. Resolves to null when there is none to be seen. */
  async findCorners(id: string): Promise<Quad | null> {
    return this.enqueue(async () => {
      const photo = await this.photo(id);
      return photo ? this.helpers.find(id, photo) : null;
    });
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
      this.set(this.state.pages.length ? { pages: list } : { pages: list, name: before.name });
      back.forEach(({ page }) => this.work(page.id));
      this.rebuild();
    };
  }

  /** Lets go of removed pages for good, once they can no longer be brought back. */
  emptyTrash() {
    const gone = [...this.removed.values()];
    this.removed.clear();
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
      (urgent ? this.urgent : this.jobs).push(() => job().then(resolve, reject));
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
      if (!page?.photo || (isCurrent(page) && page.text?.key === shape(page))) return;
      try {
        const photo = await this.photo(id);
        if (photo) await this.finish(id, photo);
      } catch (error) {
        this.fail(id, error);
      }
    });
  }

  private async finish(id: string, photo: Photo) {
    const page = this.page(id);
    if (!page) return;
    const { quad, turns, look } = page;
    const key = wanted(page);
    const legible = page.text?.key !== shape(page);
    const { sheet, thumb, legible: picture } = await this.helpers.finish(id, photo, { quad, turns, look }, legible);
    const now = this.page(id);
    if (!now || wanted(now) !== key) return; // Changed again meanwhile; that change has its own turn in the queue.
    const { bytes, ...note } = sheet;
    await this.keep(`${id}/sheet`, bytes);
    await this.keep(`${id}/thumb`, thumb);
    if (now.thumb) URL.revokeObjectURL(now.thumb);
    this.change(id, { sheet: { ...note, key, size: bytes.byteLength }, thumb: this.address(thumb), failed: undefined });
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
      this.change(id, { text: { ...text, key } });
      this.set({ unreadable: false });
    } catch (error) {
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
    const build = ++this.builds;
    // A file that only lacks some text stays, so that it can be shared until its replacement is ready.
    if (this.state.file && text === this.built.text) return;
    if (this.state.problem) this.set({ problem: null });
    if (!good.length || !good.every(isCurrent)) return;
    void (async () => {
      await new Promise((go) => setTimeout(go, 120)); // Typing a name shouldn't build a file per letter.
      if (build !== this.builds) return;
      try {
        const parts: BuildPage[] = [];
        for (const page of good) {
          const sheet = await this.sheet(page.id);
          if (!sheet) throw new Error('A page is missing from this device’s storage.');
          parts.push({ sheet, text: page.text?.key === shape(page) ? page.text : undefined });
        }
        if (build !== this.builds) return;
        const bytes = await this.helpers.build(parts, { paper, title: name.trim() || 'Scan' });
        if (build !== this.builds) return;
        this.built = { pages: key, text };
        this.set({ file: new File([bytes as BlobPart], fileName(name), { type: 'application/pdf' }), problem: null });
      } catch (error) {
        if (build === this.builds) this.set({ file: null, problem: error instanceof Error ? error.message : String(error) });
      }
    })();
  }

  /** Tries again to build a PDF that failed. */
  retry() {
    this.built = { pages: '', text: '' };
    this.state.pages.filter((page) => page.failed).forEach((page) => this.change(page.id, { failed: undefined }));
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
    if (keys.length) void this.enqueue(() => this.helpers.vault.drop(keys));
  }

  /** Writes down the state of the scan, one write at a time and never an old one after a newer one. */
  private save() {
    if (this.saveAgain) return;
    this.saveAgain = true;
    this.saving = this.saving.then(async () => {
      this.saveAgain = false;
      const { name, look, paper } = this.state;
      const pages = this.state.pages.map(({ thumb: _, ...page }) => page);
      await this.helpers.vault.saveNotes({ version: 1, pages, name, look, paper } satisfies Notes);
    }).catch((error) => console.warn('Not saved:', error));
  }
}
