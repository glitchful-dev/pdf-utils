import { Button, Icon, IconButton, Menu, MenuItem, Select, Spinner } from '@glitchful-dev/ds-ui';
import { unzlibSync } from 'fflate';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import type { Look } from '../../lib/scan/clean';
import type { Sheet } from '../../lib/scan/sheet';
import { rescueFocus } from '../../ui/focus';
import { CornersIcon, RotateRightIcon } from '../../ui/icons';
import { Corners } from './Corners';
import { isCurrent, type Page, type Session } from './session';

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
  onOpen: (id: string) => void;
  onRetake: (id: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
};

/** One page at full size, with everything that can be done to it. */
export function PageEditor({ session, pages, id, onOpen, onRetake, onRemove, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cornering, setCornering] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const at = pages.findIndex((page) => page.id === id);
  const page = pages[at];
  const full = useSheet(session, page);

  useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
  }, []);

  // Zoomed in on the spot that was tapped.
  const spot = useRef({ x: 0.5, y: 0 });
  const sheet = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = sheet.current;
    if (!zoomed || !box) return;
    box.scrollLeft = spot.current.x * box.scrollWidth - box.clientWidth / 2;
    box.scrollTop = spot.current.y * box.scrollHeight - box.clientHeight / 2;
  }, [zoomed]);
  const zoom = (event: MouseEvent) => {
    const box = event.currentTarget.querySelector('img')!.getBoundingClientRect();
    // A key press has no position. Then the top left is where reading starts.
    spot.current = event.detail ? { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height } : { x: 0, y: 0 };
    setZoomed(!zoomed);
  };

  if (!page) return null;
  const adjust = () => {
    session.settle(id); // Reading its text must not turn the page under someone's fingers.
    setCornering(true);
  };
  const adjusted = () => {
    setCornering(false);
    rescueFocus(() => dialog.current?.querySelector<HTMLElement>('.editor__tools button'));
  };
  const stale = !page.failed && !isCurrent(page);
  const title = `Page ${at + 1} of ${pages.length}`;
  const go = (to: number) => {
    setZoomed(false);
    onOpen(pages[to].id);
  };

  return (
    <dialog
      ref={dialog}
      className="camera editor"
      data-theme="dark"
      aria-label={cornering ? `Corners of page ${at + 1}` : title}
      onCancel={(event) => {
        // Menus inside send this too, for themselves.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (cornering) adjusted();
        else onClose();
      }}
    >
      <div className="camera__bar">
        {cornering ? (
          <h2 className="editor__title">Adjust corners</h2>
        ) : (
          <>
            <IconButton size="lg" label="Back to all pages" onClick={onClose}>
              <Icon name="chevron-left" />
            </IconButton>
            <h2 className="editor__title ds-num">{title}</h2>
            <IconButton size="lg" label="Previous page" disabled={at === 0} onClick={() => go(at - 1)}>
              <Icon name="chevron-up" />
            </IconButton>
            <IconButton size="lg" label="Next page" disabled={at === pages.length - 1} onClick={() => go(at + 1)}>
              <Icon name="chevron-down" />
            </IconButton>
            <Menu
              aria-label="More page actions"
              placement="bottom-end"
              trigger={
                <IconButton size="lg" label="More page actions">
                  <Icon name="more" />
                </IconButton>
              }
            >
              <MenuItem disabled={at === 0} onSelect={() => session.move(id, at - 1)}>
                Move earlier
              </MenuItem>
              <MenuItem disabled={at === pages.length - 1} onSelect={() => session.move(id, at + 1)}>
                Move later
              </MenuItem>
            </Menu>
          </>
        )}
      </div>

      {cornering ? (
        <Corners key={id} session={session} page={page} onDone={adjusted} />
      ) : (
        <>
          <div ref={sheet} className="editor__page" data-zoomed={zoomed || undefined} aria-busy={stale}>
            {page.failed ? (
              <div className="camera__problem" role="alert">
                <h2>This page could not be made</h2>
                <p className="ds-muted">{page.failed}</p>
                <div className="actions">
                  {page.photo && (
                    <Button size="lg" variant="primary" onClick={() => session.retry()}>
                      Try again
                    </Button>
                  )}
                  <Button size="lg" variant={page.photo ? 'secondary' : 'primary'} onClick={() => onRetake(id)}>
                    Take it again
                  </Button>
                </div>
              </div>
            ) : page.thumb ? (
              <button type="button" aria-label={zoomed ? 'Zoom out' : 'Zoom in'} onClick={zoom}>
                <img src={full ?? page.thumb} alt={title} />
              </button>
            ) : null}
            {stale && <Spinner size="lg" label="Straightening the page" />}
          </div>
          <div className="editor__tools">
            <Button size="lg" variant="ghost" leading={<CornersIcon />} aria-label="Adjust corners" disabled={!page.photo} onClick={adjust}>
              Corners
            </Button>
            <Button size="lg" variant="ghost" leading={<RotateRightIcon />} disabled={!page.photo} onClick={() => session.rotate(id)}>
              Rotate
            </Button>
            <Button size="lg" variant="ghost" onClick={() => onRetake(id)}>
              Retake
            </Button>
            <IconButton size="lg" label="Remove page" onClick={() => onRemove(id)}>
              <Icon name="trash" />
            </IconButton>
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
