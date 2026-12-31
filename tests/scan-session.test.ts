import { describe, expect, it, vi } from 'vitest';
import { FULL, type Quad } from '../src/lib/scan/geometry';
import { dateName, fileName, Session, type BuildPage, type Helpers } from '../src/tools/scan/session';
import { inMemory, type Vault } from '../src/tools/scan/vault';

const quad: Quad = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
const bytes = (n: number) => new Uint8Array(n).buffer as ArrayBuffer;
const text = (word: string) => ({ width: 100, lines: [{ words: [{ text: word, x0: 0, x1: 9 }], baseline: [{ x: 0, y: 9 }, { x: 9, y: 9 }] as [never, never], height: 9 }] });
const picture = () => new Blob(['x']);
const bend = { columns: 2, rows: 2, right: new Float32Array(4), down: new Float32Array(4), wider: 1 };

function setup(over: Partial<Helpers> = {}) {
  const built: { pages: BuildPage[]; title: string }[] = [];
  const helpers: Helpers = {
    vault: inMemory(),
    take: vi.fn(async () => ({ photo: { bytes: bytes(10), type: 'image/jpeg', width: 300, height: 400 }, quad })),
    find: vi.fn(async () => quad),
    finish: vi.fn(async (_id, _photo, _finish, legible) => ({
      sheet: { kind: 'jpeg' as const, bytes: bytes(5), width: 100, height: 141 },
      thumb: bytes(1),
      legible: legible ? bytes(2) : undefined,
      bend: _finish.bend === undefined ? bend : _finish.bend,
    })),
    read: vi.fn(async () => ({ text: text('word'), turns: 0 })),
    build: vi.fn(async (pages, { title }) => {
      built.push({ pages, title });
      return new Uint8Array([pages.length]);
    }),
    now: () => new Date(2026, 11, 27, 14, 20),
    ...over,
  };
  const session = new Session(helpers);
  const until = (test: () => boolean) => vi.waitFor(() => expect(test()).toBe(true), { interval: 5, timeout: 2000 });
  const settled = () => until(() => !!session.get().file && !session.get().unread && !!built.at(-1)?.pages.every((p) => p.text));
  return { session, helpers, built, until, settled };
}

describe('a scan', () => {
  it('has its PDF ready, with text, before anyone asks', async () => {
    const { session, built, settled } = setup();
    session.add(picture());
    session.add(picture());
    await settled();
    expect(built.at(-1)).toMatchObject({ title: 'Scan 2026-12-27', pages: [{ text: { lines: [{}] } }, {}] });
    expect(session.get().file?.name).toBe('Scan 2026-12-27.pdf');
  });

  it('can be shared while text is still being read', async () => {
    let finishReading = () => {};
    const { session, until, built, settled } = setup({
      read: () => new Promise((go) => (finishReading = () => go({ text: text('late'), turns: 0 }))),
    });
    session.add(picture());
    await until(() => !!session.get().file);
    expect(session.get()).toMatchObject({ unread: 1, complete: false });
    expect(built.at(-1)!.pages[0].text).toBeUndefined();
    finishReading();
    await until(() => !session.get().unread);
    expect(session.get().file).not.toBeNull();
    await settled();
    await until(() => session.get().complete);
    expect(built).toHaveLength(2);
  });

  it('never offers a file that is not these pages', async () => {
    const { session, settled, until, built } = setup();
    const id = session.add(picture());
    await settled();
    for (const change of [() => session.setLook('bw', id), () => session.rotate(id), () => session.setCorners(id, FULL), () => session.setPaper('a4')]) {
      change();
      expect(session.get().file).toBeNull();
      await settled();
    }
    session.add(picture());
    expect(session.get().file).toBeNull();
    await settled();
    expect(built.at(-1)!.pages).toHaveLength(2);
    session.setName('Lease');
    expect(session.get().file).toBeNull();
    await until(() => session.get().file?.name === 'Lease.pdf');
    expect(built.at(-1)!.title).toBe('Lease');
  });

  it('reads text again only when the picture changes, not its look', async () => {
    const { session, helpers, settled } = setup();
    const id = session.add(picture());
    await settled();
    session.setLook('gray');
    await settled();
    expect(helpers.read).toHaveBeenCalledTimes(1);
    session.rotate(id);
    await settled();
    expect(helpers.read).toHaveBeenCalledTimes(2);
    expect(helpers.finish).toHaveBeenLastCalledWith(id, expect.anything(), { quad, turns: 1, look: 'gray', set: false, bend }, true);
  });

  it('looks for a bend once for each set of corners, and leaves it in when asked to', async () => {
    const { session, helpers, settled } = setup();
    const id = session.add(picture());
    await settled();
    const last = () => vi.mocked(helpers.finish).mock.lastCall![2];
    expect(last()).toMatchObject({ set: false, bend: undefined });
    session.setLook('bw');
    await settled();
    expect(last().bend).toBe(bend);
    session.setCurved(id, true);
    await settled();
    expect(last().bend).toBeNull();
    expect(helpers.read).toHaveBeenCalledTimes(2); // The words are elsewhere now.
    session.setCurved(id, false);
    await settled();
    expect(last().bend).toBe(bend);
    const own = quad.map((p) => ({ x: p.x * 0.9, y: p.y })) as Quad;
    session.setCorners(id, own);
    await settled();
    expect(last()).toMatchObject({ set: true, bend: undefined });
    session.setCorners(id, FULL, FULL); // Found again, and left there.
    await settled();
    expect(last()).toMatchObject({ set: false, bend: undefined });
  });

  it('turns a sideways page upright by its text, once, and never against the person', async () => {
    const { session, settled, helpers } = setup({ read: vi.fn(async () => ({ text: text('x'), turns: 1 })) });
    session.add(picture());
    await settled();
    expect(session.get().pages[0].turns).toBe(1);
    session.rotate(session.get().pages[0].id, -1);
    await settled();
    expect(session.get().pages[0]).toMatchObject({ turns: 0, text: { turns: 1, lines: [{}] } });
    expect(helpers.read).toHaveBeenCalledTimes(3);
  });

  it('uses the whole photo when no page is found', async () => {
    const { session, settled } = setup({ take: async () => ({ photo: { bytes: bytes(1), type: 'image/jpeg', width: 3, height: 4 }, quad: null }) });
    session.add(picture());
    await settled();
    expect(session.get().pages[0]).toMatchObject({ quad: FULL, found: null });
  });

  it('puts removed pages back where they were', async () => {
    const { session, settled } = setup();
    const ids = [1, 2, 3].map(() => session.add(picture()));
    await settled();
    const undo = session.remove([ids[1]]);
    expect(session.get().pages.map((p) => p.id)).toEqual([ids[0], ids[2]]);
    undo();
    expect(session.get().pages.map((p) => p.id)).toEqual(ids);
    await settled();
    session.setName('Lease');
    const undoAll = session.remove();
    expect(session.get()).toMatchObject({ pages: [], name: 'Scan 2026-12-27', file: null });
    undoAll();
    expect(session.get()).toMatchObject({ name: 'Lease', pages: [{}, {}, {}] });
  });

  it('gives a scan that comes back its name again, unless the next one has got a name by then', async () => {
    const { session } = setup();
    session.add(picture());
    session.setName('Lease');
    const first = session.remove();
    session.add(picture());
    first();
    expect(session.get()).toMatchObject({ name: 'Lease', pages: [{}, {}] });
    const second = session.remove();
    session.add(picture());
    session.setName('Invoice');
    second();
    expect(session.get()).toMatchObject({ name: 'Invoice', pages: [{}, {}, {}] });
  });

  it('takes the photos of pages that were removed too soon, in case they come back', async () => {
    const { session, settled } = setup();
    session.add(picture());
    session.add(picture());
    session.remove()();
    await settled();
    expect(session.get().pages).toHaveLength(2);
    expect(session.intake).toBe(0);
  });

  it('leaves a page as it was when it can’t be taken again', async () => {
    let broken = false;
    const base = setup();
    const { session, settled, until } = setup({ take: async (...args) => (broken ? Promise.reject(new Error('broken')) : base.helpers.take(...args)) });
    const ids = [1, 2].map(() => session.add(picture()));
    await settled();
    broken = true;
    session.add(picture(), ids[0]);
    expect(session.get().pages[0].id).not.toBe(ids[0]);
    await until(() => session.get().pages[0].id === ids[0]);
    expect(session.get().notice).toMatch(/left as it was/);
    await settled();
    expect(session.get().file).not.toBeNull();
  });

  it('comes back with the old page if the phone reloads before the new photo is stored', async () => {
    const vault = inMemory();
    let stuck = false;
    const base = setup();
    const first = setup({ vault, take: (...args) => (stuck ? new Promise(() => {}) : base.helpers.take(...args)) });
    const id = first.session.add(picture());
    await first.settled();
    stuck = true;
    first.session.add(picture(), id);
    await new Promise((go) => setTimeout(go, 50));
    const second = setup({ vault });
    await second.session.restore();
    expect(second.session.get().pages.map((p) => p.id)).toEqual([id]);
    await second.settled();
  });

  it('can undo taking a page again', async () => {
    const { session, settled } = setup();
    const id = session.add(picture());
    await settled();
    const again = session.add(picture(), id);
    await settled();
    session.bringBack(id, again);
    expect(session.get().pages.map((p) => p.id)).toEqual([id]);
    await settled();
  });

  it('goes on after the store failed for a while', async () => {
    const good = inMemory();
    let down = false;
    const vault: Vault = { ...good, lasting: true, put: (...a) => (down ? Promise.reject(new Error('down')) : good.put(...a)), drop: (...a) => (down ? Promise.reject(new Error('down')) : good.drop(...a)) };
    const { session, settled, until, built } = setup({ vault });
    const first = session.add(picture());
    await settled();
    down = true;
    const lost = session.add(picture());
    session.remove([first])();
    session.emptyTrash();
    await until(() => !!session.get().pages.find((p) => p.id === lost)?.failed);
    down = false;
    session.retry();
    session.add(picture());
    await until(() => built.at(-1)?.pages.length === 2 && !!session.get().file);
    expect(session.get().pages.find((p) => p.id === lost)?.failed).toBeTruthy();
  });

  it('writes nothing over a scan it could not open', async () => {
    const good = inMemory();
    const first = setup({ vault: good });
    first.session.add(picture());
    await first.settled();
    const before = JSON.stringify(await good.loadNotes());
    const second = setup({ vault: { ...good, loadNotes: () => Promise.reject(new Error('unreadable')) } });
    await second.session.restore();
    expect(second.session.get()).toMatchObject({ ready: true, lasting: false, notice: expect.stringMatching(/could not be opened/) });
    second.session.add(picture());
    await second.settled();
    expect(JSON.stringify(await good.loadNotes())).toBe(before);
  });

  it('catches up on text once it can be read again', async () => {
    let offline = true;
    const { session, until, settled } = setup({ read: async () => (offline ? Promise.reject(new Error('offline')) : { text: text('word'), turns: 0 }) });
    session.add(picture());
    await until(() => session.get().unreadable);
    offline = false;
    session.add(picture());
    await settled();
    expect(session.get()).toMatchObject({ unreadable: false, unread: 0 });
  });

  it('replaces a page in its place and keeps its look', async () => {
    const { session, settled } = setup();
    const ids = [1, 2].map(() => session.add(picture()));
    session.setLook('bw', ids[0]);
    const again = session.add(picture(), ids[0]);
    await settled();
    expect(session.get().pages.map((p) => [p.id, p.look])).toEqual([[again, 'bw'], [ids[1], 'color']]);
  });

  it('comes back after a reload, without what was removed', async () => {
    const vault = inMemory();
    const first = setup({ vault });
    const ids = [1, 2, 3].map(() => first.session.add(picture()));
    await first.settled();
    first.session.remove([ids[0]]);
    first.session.move(ids[2], 0);
    first.session.setName('Lease');
    await first.settled();

    const second = setup({ vault });
    await second.session.restore();
    expect(second.session.get()).toMatchObject({ ready: true, name: 'Lease', pages: [{ id: ids[2] }, { id: ids[1] }] });
    await second.settled();
    expect(second.helpers.finish).not.toHaveBeenCalled();
    expect((await vault.keys()).some((key) => key.startsWith(ids[0]))).toBe(false);
  });

  it('finishes pages that were only photographed when the phone reloaded', async () => {
    const vault = inMemory();
    const first = setup({ vault, finish: () => new Promise(() => {}) });
    first.session.add(picture());
    await first.until(() => !!first.session.get().pages[0].photo);
    await vi.waitFor(async () => expect(((await vault.loadNotes()) as { pages: { photo?: unknown }[] }).pages[0].photo).toBeTruthy());
    const second = setup({ vault });
    await second.session.restore();
    await second.settled();
    expect(second.session.get().pages).toHaveLength(1);
  });

  it('keeps the other pages when one fails', async () => {
    let n = 0;
    const base = setup();
    const { session, until, built } = setup({
      take: async (...args) => {
        if (n++ === 0) throw new Error('broken');
        return base.helpers.take(...args);
      },
    });
    session.add(picture());
    session.add(picture());
    await until(() => !!session.get().file);
    expect(session.get().pages[0].failed).toBe('broken');
    expect(built.at(-1)!.pages).toHaveLength(1);
  });

  it('works without text recognition', async () => {
    const { session, until } = setup({ read: async () => Promise.reject(new Error('offline')) });
    session.add(picture());
    await until(() => session.get().unreadable && !!session.get().file);
    expect(session.get().unread).toBe(0);
  });
});

it('names files so that every system takes them', () => {
  expect(dateName(new Date(2026, 0, 5))).toBe('Scan 2026-01-05');
  expect(fileName('Nájem 2026/27: "byt"')).toBe('Nájem 2026 27 byt.pdf');
  expect(fileName('  ')).toBe('Scan.pdf');
  expect(fileName('..hidden')).toBe('hidden.pdf');
});
