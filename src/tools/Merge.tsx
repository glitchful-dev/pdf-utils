import { Badge, Button, Dropzone, toast } from '@glitchful-dev/ds-ui';
import { useState } from 'react';
import { PdfError } from '../lib/errors';
import { formatBytes, plural } from '../lib/format';
import type { PdfInfo } from '../lib/open';
import { byName, FileList, moveItem, newId, PDF_TYPES, putBack, rejectedMessage } from '../ui/FileList';
import { browseButton, rescueFocus } from '../ui/focus';
import { PasswordDialog } from '../ui/PasswordDialog';
import { JobStatus, useJob } from '../ui/useJob';
import { inspectFile } from '../worker/client';

type Item = { id: string; file: File; info?: PdfInfo; password?: string };

export function Merge() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState<Item | null>(null);
  const job = useJob();

  const change = (next: Item[] | ((prev: Item[]) => Item[])) => {
    job.reset();
    setError(null);
    setItems(next);
  };

  const inspect = (item: Item) => {
    inspectFile(item.file).then(
      (info) => setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, info } : x))),
      (reason: Error) => {
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        setError((prev) => [prev, `“${item.file.name}” was left out. ${reason.message}`].filter(Boolean).join(' '));
      },
    );
  };
  const add = (files: File[]) => {
    const added = files.map((file): Item => ({ id: newId(), file }));
    change((prev) => [...prev, ...added]);
    added.forEach(inspect);
  };

  const unlock = async (password: string) => {
    const item = unlocking!;
    try {
      const info = await inspectFile(item.file, password);
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, info, password } : x)));
      return null;
    } catch (reason) {
      return reason instanceof PdfError ? reason.message : String(reason);
    }
  };

  const remove = (index: number, count: number, title: string) => {
    const removed = items.slice(index, index + count);
    change(items.toSpliced(index, count));
    const undo = () => {
      change((prev) => putBack(prev, removed, index));
      removed.filter((x) => !x.info).forEach(inspect);
    };
    if (count === items.length) rescueFocus(browseButton);
    toast({ title, action: { label: 'Undo', onClick: undo } });
  };

  const locked = items.filter((x) => x.info?.locked).length;
  const reading = items.some((x) => !x.info);
  const pages = items.reduce((sum, x) => sum + (x.info?.pageCount ?? 0), 0);
  const bytes = items.reduce((sum, x) => sum + x.file.size, 0);
  const unprotects = items.some((x) => x.password);

  const merge = () =>
    job.run({
      job: { op: 'merge', inputs: items.map(({ file, password }) => ({ file, password })) },
      label: `Merging ${items.length} PDFs`,
      failed: 'The PDFs were not merged',
      name: 'merged.pdf',
      note: [plural(pages, 'page'), unprotects && 'The merged file opens without a password'].filter(Boolean).join('. '),
    });

  return (
    <>
      <Dropzone
        accept={PDF_TYPES}
        multiple
        disabled={job.busy}
        title="Drop PDFs here, or"
        hint="They are joined from top to bottom. You can add more at any time."
        error={error}
        onFiles={add}
        onReject={(files) => setError(rejectedMessage(files, 'PDF'))}
      />

      {items.length > 0 && (
        <>
          <div className="summary">
            <p className="ds-num" aria-live="polite">
              {plural(items.length, 'PDF')}
              {pages > 0 && `, ${plural(pages, 'page')}`}, {formatBytes(bytes)}
            </p>
            <Button size="sm" variant="ghost" disabled={items.length < 2 || job.busy} onClick={() => change((prev) => prev.slice().sort(byName))}>
              Sort by name
            </Button>
            <Button size="sm" variant="ghost" disabled={job.busy} onClick={() => remove(0, items.length, `Removed ${plural(items.length, 'PDF')}`)}>
              Remove all
            </Button>
          </div>
          <FileList
            label="PDFs to merge"
            disabled={job.busy}
            onMove={(i, by) => change(moveItem(items, i, by))}
            onRemove={(i) => remove(i, 1, `Removed ${items[i].file.name}`)}
            rows={items.map((item) => ({
              id: item.id,
              name: item.file.name,
              description: (
                <span className="ds-num">
                  {!item.info ? 'Reading…' : item.info.locked ? 'Locked' : plural(item.info.pageCount, 'page')}, {formatBytes(item.file.size)}
                </span>
              ),
              action: item.info?.locked ? (
                <Button size="sm" onClick={() => setUnlocking(item)}>
                  Unlock…
                </Button>
              ) : item.password ? (
                <Badge tone="success">Unlocked</Badge>
              ) : null,
            }))}
          />
        </>
      )}

      <div className="actions">
        <Button variant="primary" size="lg" loading={job.busy} disabled={items.length < 2 || locked > 0 || reading} onClick={merge}>
          {items.length > 1 ? `Merge ${items.length} PDFs` : 'Merge PDFs'}
        </Button>
        {items.length === 1 && !locked && <p className="ds-muted">Add one more PDF to merge.</p>}
        {locked > 0 && <p className="ds-muted">Unlock or remove the locked {locked === 1 ? 'file' : 'files'} to merge.</p>}
      </div>
      <JobStatus job={job} />
      <PasswordDialog file={unlocking?.file ?? null} onClose={() => setUnlocking(null)} onSubmit={unlock} />
    </>
  );
}
