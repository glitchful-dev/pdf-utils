import { Button, Icon, IconButton, Menu, MenuItem, Select } from '@glitchful-dev/ds-ui';
import { unzlibSync } from 'fflate';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Look } from '../../lib/scan/clean';
import type { Sheet } from '../../lib/scan/sheet';
import { DialogToasts } from '../../ui/DialogToasts';
import { rescueFocus } from '../../ui/focus';
import { CameraIcon, CornersIcon, RotateRightIcon } from '../../ui/icons';
import { Corners } from './Corners';
import { Pager, type PagerHandle } from './Pager';
import type { Page, Session } from './session';
import type { From } from './views';

export const LOOKS: { value: Look; label: string }[] = [
  { value: 'color', label: 'Clean colour' },
  { value: 'gray', label: 'Greyscale' },
  { value: 'bw', label: 'Black and white' },
  { value: 'photo', label: 'As photographed' },
];

type Props = {
  session: Session;
  pages: Page[];
  id: string;
  from: From;
  cornering: boolean;
  onOpen: (id: string) => void;
  onCorners: () => void;
  onRetake: () => void;
  onRemove: () => void;
  /** Goes back one step: from the corners to the page, and from the page to where it was opened. */
  onBack: () => void;
};

/** One page at full size, with everything that can be done to it. */
export function PageEditor({ session, pages, id, from, cornering, onOpen, onCorners, onRetake, onRemove, onBack }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pager = useRef<PagerHandle>(null);
  const at = pages.findIndex((page) => page.id === id);
  const page = pages[at];
  const full = useSheet(session, page);

  useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
  }, []);
  const wasCornering = useRef(cornering);
  useEffect(() => {
    if (wasCornering.current && !cornering) rescueFocus(() => dialog.current?.querySelector<HTMLElement>('.editor__tools button'));
    wasCornering.current = cornering;
  }, [cornering]);

  if (!page) return null;
  const toCamera = from === 'camera';
  const turn = (to: number) => (to < pages.length ? onOpen(pages[to].id) : onBack());
  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1 }[event.key];
    if (cornering || to === undefined || !pages[to] || (event.target as HTMLElement).closest('select, [role="menu"]')) return;
    onOpen(pages[to].id);
  };
  const remove = async () => {
    await pager.current?.toss();
    onRemove();
  };

  return (
    <dialog
      ref={dialog}
      className="camera editor"
      data-theme="dark"
      data-from={from}
      aria-label={cornering ? `Corners of page ${at + 1}` : `Page ${at + 1} of ${pages.length}`}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        // Menus inside send this too, for themselves.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onBack();
      }}
    >
      <div className="camera__bar">
        {cornering ? (
          <h2 className="editor__title">Adjust corners</h2>
        ) : (
          <>
            <Button size="lg" variant="ghost" leading={<Icon name="chevron-left" />} aria-label={toCamera ? 'Back to the camera' : 'Back to all pages'} onClick={onBack}>
              {toCamera ? 'Camera' : 'Pages'}
            </Button>
            <h2 className="editor__title ds-num">
              {at + 1} of {pages.length}
            </h2>
            <Menu
              aria-label="More page actions"
              placement="bottom-end"
              trigger={
                <IconButton size="lg" label="More page actions">
                  <Icon name="more" />
                </IconButton>
              }
            >
              <MenuItem disabled={at === 0} onSelect={() => session.move(id, 0)}>
                Move to the start
              </MenuItem>
              <MenuItem disabled={at === 0} onSelect={() => session.move(id, at - 1)}>
                Move earlier
              </MenuItem>
              <MenuItem disabled={at === pages.length - 1} onSelect={() => session.move(id, at + 1)}>
                Move later
              </MenuItem>
              <MenuItem disabled={at === pages.length - 1} onSelect={() => session.move(id, pages.length - 1)}>
                Move to the end
              </MenuItem>
              {(page.curved || page.bend?.is) && (
                <MenuItem onSelect={() => session.setCurved(id, !page.curved)}>{page.curved ? 'Straighten the paper' : 'Undo straightening'}</MenuItem>
              )}
            </Menu>
          </>
        )}
      </div>

      {cornering ? (
        <Corners key={id} session={session} page={page} onDone={onBack} />
      ) : (
        <>
          <div className="editor__page">
            <Pager
              handle={pager}
              pages={pages}
              at={at}
              full={full}
              camera={toCamera}
              onTurn={turn}
              onClose={onBack}
              failed={(broken) => (
                <div className="camera__problem" role="alert">
                  <h2>This page could not be made</h2>
                  <p className="ds-muted">{broken.failed}</p>
                  <div className="actions">
                    {broken.photo && (
                      <Button size="lg" variant="primary" onClick={() => session.retry()}>
                        Try again
                      </Button>
                    )}
                    <Button size="lg" variant={broken.photo ? 'secondary' : 'primary'} onClick={onRetake}>
                      Take it again
                    </Button>
                  </div>
                </div>
              )}
            />
            <DialogToasts />
          </div>
          <div className="editor__tools">
            <Button className="editor__tool" variant="ghost" leading={<CornersIcon />} aria-label="Adjust corners" disabled={!page.photo} onClick={onCorners}>
              Corners
            </Button>
            <Button className="editor__tool" variant="ghost" leading={<RotateRightIcon />} disabled={!page.photo} onClick={() => session.rotate(id)}>
              Rotate
            </Button>
            <Button className="editor__tool" variant="ghost" leading={<CameraIcon />} onClick={onRetake}>
              Retake
            </Button>
            <Button className="editor__tool" variant="ghost" leading={<Icon name="trash" />} onClick={() => void remove()}>
              Remove
            </Button>
            <div className="editor__look">
              <Select aria-label="Look of this page" value={page.look} options={LOOKS} onChange={(event) => session.setLook(event.target.value as Look, id)} />
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}

/** Address of the finished page at full size, or undefined until it is there. */
function useSheet(session: Session, page: Page | undefined): string | undefined {
  const [shown, setShown] = useState<{ key: string; url: string }>();
  const id = page?.id;
  const key = page?.sheet && `${id} ${page.sheet.key}`;
  useEffect(() => {
    if (!id || !key) return;
    let gone = false;
    let url: string | undefined;
    session
      .sheet(id)
      .then(async (sheet) => sheet && picture(sheet))
      .then((blob) => {
        if (gone || !blob) return;
        url = URL.createObjectURL(blob);
        setShown({ key, url });
      })
      .catch(() => {}); // The small picture stays.
    return () => {
      gone = true;
      if (!url) return;
      URL.revokeObjectURL(url);
      setShown(undefined);
    };
  }, [session, id, key]);
  return shown && shown.key === key ? shown.url : undefined;
}

async function picture({ kind, bytes, width, height }: Sheet): Promise<Blob | null> {
  if (kind !== 'bits') return new Blob([bytes], { type: `image/${kind}` });
  const bits = unzlibSync(new Uint8Array(bytes));
  const stride = Math.ceil(width / 8);
  const image = new ImageData(width, height);
  const pixels = new Uint32Array(image.data.buffer);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) pixels[i] = bits[y * stride + (x >> 3)] & (0x80 >> (x & 7)) ? 0xffffffff : 0xff000000;
  }
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  canvas.width = canvas.height = 0;
  return blob;
}
