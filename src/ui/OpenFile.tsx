import { Button, Icon, ListRow } from '@glitchful-dev/ds-ui';
import { useEffect, useRef } from 'react';
import { formatBytes } from '../lib/format';
import { browseButton, rescueFocus } from './focus';

/** The one file a tool is working on, with the way back to choosing another. */
export function OpenFile({ file, detail, disabled, onClose }: { file: File; detail: string; disabled?: boolean; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rescueFocus(() => root.current);
    return () => rescueFocus(browseButton);
  }, []);
  return (
    <div className="open-file" ref={root} tabIndex={-1} role="group" aria-label={`Open file: ${file.name}`}>
      <ListRow
        stacked
        leading={<Icon name="file" />}
        label={<span title={file.name}>{file.name}</span>}
        description={
          <span className="ds-num">
            {detail}, {formatBytes(file.size)}
          </span>
        }
        trailing={
          <Button size="sm" disabled={disabled} onClick={onClose}>
            Close file
          </Button>
        }
      />
    </div>
  );
}
