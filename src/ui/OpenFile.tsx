import { Button, Icon, ListRow } from '@glitchful-dev/ds-ui';
import { formatBytes } from '../lib/format';

/** The one file a tool is working on, with the way back to choosing another. */
export function OpenFile({ file, detail, disabled, onClose }: { file: File; detail: string; disabled?: boolean; onClose: () => void }) {
  return (
    <div className="open-file">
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
