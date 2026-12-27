import { Button, Checkbox, Dropzone, Field, Icon, Select, toast } from '@glitchful-dev/ds-ui';
import { useEffect, useState } from 'react';
import { baseName, formatBytes, plural } from '../lib/format';
import type { PageSize } from '../lib/images';
import { byName, FileList, moveItem, newId, putBack, rejectedMessage } from '../ui/FileList';
import { browseButton, rescueFocus } from '../ui/focus';
import { JobStatus, useJob } from '../ui/useJob';

type Item = { id: string; file: File };

function Thumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return <span className="image-thumb">{failed ? <Icon name="file" /> : url && <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />}</span>;
}

export function Images() {
  const [items, setItems] = useState<Item[]>([]);
  const [pageSize, setPageSize] = useState<PageSize>('a4');
  const [margin, setMargin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const job = useJob();

  const change = (next: Item[] | ((prev: Item[]) => Item[])) => {
    job.reset();
    setError(null);
    setItems(next);
  };
  const remove = (index: number, count: number, title: string) => {
    const removed = items.slice(index, index + count);
    change(items.toSpliced(index, count));
    if (count === items.length) rescueFocus(browseButton);
    toast({ title, action: { label: 'Undo', onClick: () => change((prev) => putBack(prev, removed, index)) } });
  };

  const save = () =>
    job.run({
      job: { op: 'images', files: items.map((x) => x.file), options: { pageSize, margin } },
      label: `Placing ${plural(items.length, 'image')}`,
      failed: 'The PDF was not made',
      name: items.length === 1 ? `${baseName(items[0].file.name)}.pdf` : 'images.pdf',
      note: plural(items.length, 'page'),
    });

  return (
    <>
      <Dropzone
        accept="image/*,.heic,.heif"
        multiple
        disabled={job.busy}
        title="Drop images here, or"
        hint="JPG, PNG, WebP and anything else this browser can show. Each one becomes a page."
        error={error}
        onFiles={(files) => change([...items, ...files.map((file) => ({ id: newId(), file }))])}
        onReject={(files) => setError(rejectedMessage(files, 'image'))}
      />

      {items.length > 0 && (
        <>
          <div className="summary">
            <p className="ds-num" aria-live="polite">
              {plural(items.length, 'image')}, {formatBytes(items.reduce((sum, x) => sum + x.file.size, 0))}
            </p>
            <Button size="sm" variant="ghost" disabled={items.length < 2 || job.busy} onClick={() => change(items.slice().sort(byName))}>
              Sort by name
            </Button>
            <Button size="sm" variant="ghost" disabled={job.busy} onClick={() => remove(0, items.length, `Removed ${plural(items.length, 'image')}`)}>
              Remove all
            </Button>
          </div>
          <FileList
            label="Images, one per page"
            disabled={job.busy}
            onMove={(i, by) => change(moveItem(items, i, by))}
            onRemove={(i) => remove(i, 1, `Removed ${items[i].file.name}`)}
            rows={items.map(({ id, file }) => ({
              id,
              name: file.name,
              leading: <Thumb file={file} />,
              description: <span className="ds-num">{formatBytes(file.size)}</span>,
            }))}
          />
        </>
      )}

      <div className="options">
        <Field label="Page size" className="options__field">
          <Select
            value={pageSize}
            disabled={job.busy}
            onChange={(e) => {
              job.reset();
              setPageSize(e.target.value as PageSize);
            }}
            options={[
              { value: 'a4', label: 'A4' },
              { value: 'letter', label: 'US Letter' },
              { value: 'image', label: 'Shape of each image' },
            ]}
          />
        </Field>
        <Checkbox
          checked={margin}
          disabled={job.busy}
          onChange={(e) => {
            job.reset();
            setMargin(e.target.checked);
          }}
        >
          Leave a margin
        </Checkbox>
      </div>

      <div className="actions">
        <Button variant="primary" size="lg" loading={job.busy} disabled={!items.length} onClick={save}>
          Save as PDF
        </Button>
        <p className="ds-muted">Location and camera details in photos are left out.</p>
      </div>
      <JobStatus job={job} />
    </>
  );
}
