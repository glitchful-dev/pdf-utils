import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  dismissToast,
  Dropzone,
  Field,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  NumberField,
  SelectionBar,
  Tile,
  TileGrid,
  toast,
} from '@glitchful-dev/ds-ui';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { PdfError } from '../lib/errors';
import { baseName, plural } from '../lib/format';
import { movePagesTo, nudgePages, removePages, rotatePages, type PageItem } from '../lib/pages';
import { parseRanges } from '../lib/ranges';
import { PDF_TYPES, rejectedMessage } from '../ui/FileList';
import { RotateRightIcon, UndoIcon } from '../ui/icons';
import { OpenFile } from '../ui/OpenFile';
import { PasswordDialog } from '../ui/PasswordDialog';
import { JobStatus, useJob } from '../ui/useJob';
import { inspectFile } from '../worker/client';
import { openPreview, type Preview } from '../worker/preview';

type Opened = { file: File; password?: string; count: number };

export function Pages() {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [locked, setLocked] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (file: File, password?: string) => {
    setError(null);
    const info = await inspectFile(file, password);
    if (info.locked) setLocked(file);
    else setOpened({ file, password, count: info.pageCount });
  };

  if (opened) return <Editor key={opened.file.name + opened.file.lastModified} opened={opened} onClose={() => setOpened(null)} />;
  return (
    <>
      <Dropzone
        accept={PDF_TYPES}
        disabled={reading}
        title="Drop a PDF here, or"
        hint="You will see its pages, ready to rearrange."
        error={error}
        onFiles={async ([file]) => {
          setReading(true);
          await open(file).catch((reason: Error) => setError(`“${file.name}” can’t be opened. ${reason.message}`));
          setReading(false);
        }}
        onReject={(files) => setError(files.some((f) => /\.pdf$/i.test(f.name)) ? 'Add one PDF at a time here. To join several, merge them first.' : rejectedMessage(files, 'PDF'))}
      >
        {reading ? 'Reading the file…' : null}
      </Dropzone>
      <PasswordDialog
        file={locked}
        onClose={() => setLocked(null)}
        onSubmit={(password) =>
          open(locked!, password).then(
            () => null,
            (reason) => (reason instanceof PdfError ? reason.message : String(reason)),
          )
        }
      />
    </>
  );
}

function Editor({ opened: { file, password, count }, onClose }: { opened: Opened; onClose: () => void }) {
  const [pages, setPages] = useState<PageItem[]>(() => Array.from({ length: count }, (_, id) => ({ id, rotate: 0 })));
  const [history, setHistory] = useState<PageItem[][]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [range, setRange] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [saved, setSaved] = useState<PageItem[] | null>(null);
  const [closing, setClosing] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const anchor = useRef<number | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const job = useJob();

  useEffect(() => {
    let live = true;
    let mine: Preview | undefined;
    openPreview(file, password).then(
      (next) => {
        mine = next;
        if (live) setPreview(next);
        else next.close();
      },
      (reason) => console.warn('No previews:', reason),
    );
    return () => {
      live = false;
      mine?.close();
    };
  }, [file, password]);

  const { reset } = job;
  const removedToast = useRef<string | null>(null);
  const changed = () => {
    reset();
    // Its Undo would take back this change instead of the removal it names.
    if (removedToast.current) dismissToast(removedToast.current);
    removedToast.current = null;
  };
  const edit = (next: PageItem[]) => {
    changed();
    setHistory((prev) => [...prev, pages]);
    setPages(next);
  };
  const undo = () => {
    const { history: past } = latest.current;
    if (!past.length) return;
    changed();
    setPages(past[past.length - 1]);
    setHistory(past.slice(0, -1));
  };

  // Tiles are memoised, so they get handlers that never change and read the latest state here.
  const latest = useRef({ pages, selected, history });
  latest.current = { pages, selected, history };
  const toggle = useCallback((id: number, extend: boolean) => {
    const { pages: list } = latest.current;
    const from = list.findIndex((p) => p.id === anchor.current);
    const to = list.findIndex((p) => p.id === id);
    setSelected((prev) => {
      const next = new Set(prev);
      if (extend && from >= 0) {
        for (const p of list.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(p.id);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchor.current = id;
  }, []);

  const selectRange = (event: FormEvent) => {
    event.preventDefault();
    try {
      const wanted = new Set(parseRanges(range, count));
      const found = pages.filter((p) => wanted.has(p.id));
      if (wanted.size && !found.length) throw new Error('Those pages were removed. Undo to bring them back.');
      setSelected(new Set(found.map((p) => p.id)));
      if (found.length) grid.current?.querySelector(`[data-page="${found[0].id}"]`)?.scrollIntoView({ block: 'nearest' });
    } catch (reason) {
      setRangeError((reason as Error).message);
    }
  };

  const remove = () => {
    const first = pages.findIndex((p) => selected.has(p.id));
    const next = removePages(pages, selected);
    edit(next);
    setSelected(new Set());
    removedToast.current = toast({ title: `Removed ${plural(selected.size, 'page')}`, action: { label: 'Undo', onClick: undo } });
    // The bar that held focus is gone; carry on from where the pages were.
    const neighbour = next[Math.min(first, next.length - 1)];
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-page="${neighbour?.id}"] button`)?.focus({ preventScroll: true }));
  };

  // Dragging. The bar and the menu do the same for keyboard and touch.
  const [dragging, setDragging] = useState<Set<number> | null>(null);
  const [drop, setDrop] = useState<{ id: number; side: 'before' | 'after' } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const [ghostCount, setGhostCount] = useState(1);
  const dragged = useRef<Set<number> | null>(null);
  const onDragStart = useCallback((id: number, event: DragEvent) => {
    const { selected: sel } = latest.current;
    const moving = sel.has(id) ? sel : new Set([id]);
    dragged.current = moving;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', '');
    if (moving.size > 1 && ghost.current) {
      ghost.current.textContent = plural(moving.size, 'page');
      event.dataTransfer.setDragImage(ghost.current, 0, 0);
    }
    setGhostCount(moving.size);
    // Changing the dragged element while the event runs cancels the drag in Chrome.
    setTimeout(() => setDragging(moving));
  }, []);
  const onDragOver = useCallback((id: number, event: DragEvent<HTMLElement>) => {
    if (!dragged.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const box = event.currentTarget.getBoundingClientRect();
    const side = event.clientX < box.left + box.width / 2 ? 'before' : 'after';
    setDrop((prev) => (prev?.id === id && prev.side === side ? prev : { id, side }));
  }, []);
  const endDrag = useCallback(() => {
    dragged.current = null;
    setDragging(null);
    setDrop(null);
  }, []);
  const onDrop = (event: DragEvent) => {
    if (!dragged.current) return;
    event.preventDefault();
    if (drop) {
      const at = pages.findIndex((p) => p.id === drop.id) + (drop.side === 'after' ? 1 : 0);
      edit(movePagesTo(pages, dragged.current, at));
      setSelected(new Set(dragged.current));
    }
    endDrag();
  };

  const chosen = useMemo(() => pages.filter((p) => selected.has(p.id)), [pages, selected]);
  const toEdits = (list: PageItem[]) => list.map(({ id, rotate }) => ({ index: id, rotate }));
  const base = baseName(file.name);
  const input = { file, password };
  const note = (n: number) => [plural(n, 'page'), password && 'The new file opens without a password'].filter(Boolean).join('. ');

  // Undoing back to the start leaves nothing to lose either.
  const unsaved = history.length > 0 && saved !== pages;
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);
  const save = async () => {
    const done = await job.run({
      job: { op: 'arrange', input, pages: toEdits(pages) },
      label: 'Saving the PDF',
      failed: 'The PDF was not saved',
      name: `${base}-edited.pdf`,
      note: note(pages.length),
    });
    if (done) setSaved(pages);
  };
  const extract = () =>
    job.run({
      job: { op: 'arrange', input, pages: toEdits(chosen) },
      label: `Saving ${plural(chosen.length, 'page')}`,
      failed: 'The pages were not saved',
      name: `${base}-pages.pdf`,
      note: note(chosen.length),
    });
  const split = async (size: number) => {
    setSplitting(false);
    const done = await job.run({
      job: { op: 'split', input, pages: toEdits(pages), size, name: base },
      label: 'Splitting the PDF',
      failed: 'The PDF was not split',
      name: `${base}-split.zip`,
      type: 'application/zip',
      note: `${plural(Math.ceil(pages.length / size), 'PDF')} in a ZIP file`,
    });
    if (done) setSaved(pages);
  };

  const rotate = (by: number) => edit(rotatePages(pages, selected, by));
  const all = selected.size === pages.length;

  return (
    <>
      <OpenFile file={file} detail={pages.length === count ? plural(count, 'page') : `${pages.length} of ${count} pages`} disabled={job.busy} onClose={() => (unsaved ? setClosing(true) : onClose())} />

      <div className="actions">
        <Button variant="primary" size="lg" loading={job.busy} disabled={!pages.length} onClick={save}>
          Save PDF
        </Button>
        <Button size="lg" disabled={!chosen.length || job.busy} onClick={extract}>
          Save selected pages
        </Button>
        <Button size="lg" disabled={pages.length < 2 || job.busy} onClick={() => setSplitting(true)}>
          Split…
        </Button>
        <Button size="lg" variant="ghost" leading={<UndoIcon />} disabled={!history.length || job.busy} onClick={undo}>
          Undo
        </Button>
      </div>
      <JobStatus job={job} />

      <form className="select-pages" onSubmit={selectRange}>
        <Field label="Pages to select" hint="Numbers and ranges, like 1-3, 8" error={rangeError} className="select-pages__field">
          <Input
            mono
            autoComplete="off"
            enterKeyHint="done"
            value={range}
            onChange={(e) => {
              setRange(e.target.value);
              setRangeError(null);
            }}
          />
        </Field>
        <Button type="submit" disabled={!range.trim()}>
          Select
        </Button>
        <Button variant="ghost" onClick={() => setSelected(all ? new Set() : new Set(pages.map((p) => p.id)))} disabled={!pages.length}>
          {all && pages.length ? 'Select none' : 'Select all'}
        </Button>
      </form>

      <TileGrid
        ref={grid}
        minTileWidth="8.5rem"
        aria-label="Pages"
        onDrop={onDrop}
        onDragOver={(e) => dragged.current && e.preventDefault()}
        onDragEnd={endDrag}
      >
        {pages.map((page) => (
          <PageTile
            key={page.id}
            page={page}
            preview={preview}
            selected={selected.has(page.id)}
            dragging={!!dragging?.has(page.id)}
            drop={drop?.id === page.id ? drop.side : undefined}
            onToggle={toggle}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
          />
        ))}
      </TileGrid>
      {!pages.length && <p className="ds-muted">Every page is removed. Undo to bring them back.</p>}
      <div className="drag-ghost" aria-hidden="true">
        <Badge ref={ghost as never} tone="accent" variant="solid">
          {plural(ghostCount, 'page')}
        </Badge>
      </div>

      <SelectionBar count={selected.size} onClear={() => setSelected(new Set())} position="sticky" label="Selected pages">
        <IconButton size="sm" label="Rotate right" disabled={job.busy} onClick={() => rotate(90)}>
          <RotateRightIcon />
        </IconButton>
        <IconButton size="sm" label="Move earlier" disabled={job.busy} onClick={() => edit(nudgePages(pages, selected, -1))}>
          <Icon name="chevron-left" />
        </IconButton>
        <IconButton size="sm" label="Move later" disabled={job.busy} onClick={() => edit(nudgePages(pages, selected, 1))}>
          <Icon name="chevron-right" />
        </IconButton>
        <IconButton size="sm" label="Remove" disabled={job.busy} onClick={remove}>
          <Icon name="trash" />
        </IconButton>
        <Menu
          aria-label="More page actions"
          placement="top-end"
          trigger={
            <IconButton size="sm" label="More page actions" disabled={job.busy}>
              <Icon name="more" />
            </IconButton>
          }
        >
          <MenuItem onSelect={() => rotate(90)}>Rotate right</MenuItem>
          <MenuItem onSelect={() => rotate(-90)}>Rotate left</MenuItem>
          <MenuItem onSelect={() => rotate(180)}>Turn upside down</MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => edit(movePagesTo(pages, selected, 0))}>Move to start</MenuItem>
          <MenuItem onSelect={() => edit(movePagesTo(pages, selected, pages.length))}>Move to end</MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => void extract()}>Save selected pages</MenuItem>
          <MenuSeparator />
          <MenuItem tone="danger" onSelect={remove}>
            Remove
          </MenuItem>
        </Menu>
      </SelectionBar>

      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title="Discard changes to this file?"
        description="The page changes haven’t been saved to a new PDF."
        confirmLabel="Discard"
        cancelLabel="Cancel"
        danger
        onConfirm={onClose}
      />
      <SplitDialog open={splitting} count={pages.length} onClose={() => setSplitting(false)} onSplit={split} />
    </>
  );
}

type TileProps = {
  page: PageItem;
  preview: Preview | null;
  selected: boolean;
  dragging: boolean;
  drop?: 'before' | 'after';
  onToggle: (id: number, extend: boolean) => void;
  onDragStart: (id: number, event: DragEvent) => void;
  onDragOver: (id: number, event: DragEvent<HTMLElement>) => void;
};

const PageTile = memo(function PageTile({ page, preview, selected, dragging, drop, onToggle, onDragStart, onDragOver }: TileProps) {
  const name = `Page ${page.id + 1}`;
  const root = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    if (!preview || !root.current) return;
    let live = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        preview.page(page.id).then(
          (next) => live && setUrl(next),
          () => {}, // The tile keeps its icon; the page itself is untouched.
        );
      },
      // The shell's main region is what scrolls; a margin only counts from there.
      { root: root.current.closest('#main'), rootMargin: '400px' },
    );
    observer.observe(root.current);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [preview, page.id]);

  return (
    <Tile
      ref={root}
      className="page-tile"
      data-page={page.id}
      data-dragging={dragging || undefined}
      data-drop={drop}
      title={name}
      meta={page.rotate ? `${page.rotate}°` : undefined}
      selected={selected}
      onSelectedChange={() => onToggle(page.id, false)}
      mainProps={{ onClick: (e) => onToggle(page.id, e.shiftKey), 'aria-pressed': selected }}
      media={
        url ? (
          <span className="page-tile__sheet">
            <img src={url} alt="" draggable={false} style={{ rotate: `${page.rotate}deg` }} />
          </span>
        ) : (
          <Icon name="file" />
        )
      }
      draggable
      onDragStart={(e) => onDragStart(page.id, e)}
      onDragOver={(e) => onDragOver(page.id, e)}
    />
  );
});

function SplitDialog({ open, count, onClose, onSplit }: { open: boolean; count: number; onClose: () => void; onSplit: (size: number) => void }) {
  const form = useId();
  const [size, setSize] = useState<number | null>(1);
  const pages = Math.min(size ?? 1, Math.max(1, count - 1));
  const files = Math.ceil(count / pages);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Split into several PDFs"
      size="sm"
      hideClose
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={form} variant="primary">
            Split
          </Button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          onSplit(pages);
        }}
      >
        <Field label="Pages in each file" hint={`Makes ${plural(files, 'PDF')}, saved together as a ZIP file.`}>
          <NumberField value={pages} onValueChange={setSize} min={1} max={Math.max(1, count - 1)} />
        </Field>
      </form>
    </Dialog>
  );
}
