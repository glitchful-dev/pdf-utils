import { Icon, IconButton, ListRow } from '@glitchful-dev/ds-ui';
import { useRef, type ReactNode } from 'react';
import { browseButton, rescueFocus } from './focus';

export type FileRow = { id: string; name: string; description: ReactNode; leading?: ReactNode; action?: ReactNode };

type Props = {
  label: string;
  rows: FileRow[];
  disabled?: boolean;
  onMove: (index: number, by: -1 | 1) => void;
  onRemove: (index: number) => void;
};

/** Files in the order they will be used, with buttons to change it. */
export function FileList({ label, rows, disabled, onMove, onRemove }: Props) {
  const list = useRef<HTMLOListElement>(null);
  // Buttons of a row, by position: up, down, remove.
  const button = (row: number, fromEnd: number) =>
    [...(list.current?.children[row]?.querySelectorAll<HTMLButtonElement>('button') ?? [])].at(-fromEnd);
  const move = (index: number, by: -1 | 1) => {
    onMove(index, by);
    // At the end of the list the pressed button switches off; its opposite is next to it.
    rescueFocus(() => button(index + by, by === -1 ? 2 : 3));
  };
  const remove = (index: number) => {
    onRemove(index);
    rescueFocus(() => button(Math.min(index, rows.length - 2), 1) ?? browseButton());
  };
  return (
    <ol ref={list} role="list" className="files" aria-label={label}>
      {rows.map((row, i) => (
        <li key={row.id}>
          <ListRow
            stacked
            leading={
              <>
                <span className="files__index ds-mono">{i + 1}</span>
                {row.leading}
              </>
            }
            label={<span title={row.name}>{row.name}</span>}
            description={row.description}
            trailing={
              <>
                {row.action}
                <IconButton size="sm" label={`Move ${row.name} up`} title="Move up" disabled={disabled || i === 0} onClick={() => move(i, -1)}>
                  <Icon name="chevron-up" />
                </IconButton>
                <IconButton
                  size="sm"
                  label={`Move ${row.name} down`}
                  title="Move down"
                  disabled={disabled || i === rows.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <Icon name="chevron-down" />
                </IconButton>
                <IconButton size="sm" label={`Remove ${row.name}`} title="Remove" disabled={disabled} onClick={() => remove(i)}>
                  <Icon name="x" />
                </IconButton>
              </>
            }
          />
        </li>
      ))}
    </ol>
  );
}

export function moveItem<T>(list: T[], index: number, by: -1 | 1): T[] {
  const target = index + by;
  if (target < 0 || target >= list.length) return list;
  const next = list.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Undoes a removal without touching what was added since. */
export const putBack = <T,>(list: T[], removed: T[], index: number): T[] => [...list.slice(0, index), ...removed, ...list.slice(index)];

export const byName = (a: { file: File }, b: { file: File }) =>
  a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' });

let last = 0;
export const newId = () => `f${++last}`;

export const PDF_TYPES = '.pdf,application/pdf';

/** "a.docx and 2 more are not PDFs." */
export function rejectedMessage(files: File[], kind: string): string {
  const [first, ...rest] = files;
  return rest.length ? `“${first.name}” and ${rest.length} more are not ${kind}s.` : `“${first.name}” is not a ${kind}.`.replace('a image', 'an image');
}
