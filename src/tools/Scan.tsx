import { Alert, Badge, Button, dismissToast, Dropzone, Field, Icon, Input, Select, Spinner, Tile, TileGrid, toast } from '@glitchful-dev/ds-ui';
import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import type { Look } from '../lib/scan/clean';
import type { Paper } from '../lib/scan/pdf';
import { formatBytes, plural } from '../lib/format';
import { downloadFile } from '../ui/download';
import { rejectedMessage } from '../ui/FileList';
import { browseButton, rescueFocus } from '../ui/focus';
import { CameraIcon, ShareIcon } from '../ui/icons';
import { canShare, share } from '../ui/share';
import { Camera } from './scan/Camera';
import { isApple, isInstalled } from './scan/camera';
import { currentSession } from './scan/current';
import { LOOKS, PageEditor } from './scan/PageEditor';
import { fileName, isCurrent, type Session } from './scan/session';

const PAPERS: { value: Paper; label: string }[] = [
  { value: 'auto', label: 'Match the paper' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'US Letter' },
];

export function Scan({ active }: { active: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  // An unfinished scan takes some work to bring back, so not before someone looks here.
  useEffect(() => {
    if (active) void currentSession().then(setSession);
  }, [active]);
  return session && <Scanner session={session} />;
}

type View = { at: 'pages' } | { at: 'camera'; replace?: string } | { at: 'page'; id: string; from: 'pages' | 'camera' };
type Outcome = { tone: 'success' | 'danger'; title: string; text: string };

function Scanner({ session }: { session: Session }) {
  const state = useSyncExternalStore(session.subscribe, session.get);
  const { pages, name, look, paper, file } = state;
  const [view, setView] = useState<View>({ at: 'pages' });
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [sharing, setSharing] = useState(false);
  const photos = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLButtonElement>(null);

  const choosePhotos = () => photos.current?.click();
  const addPhotos = (files: Iterable<File>, replace?: string) => {
    setError(null);
    setOutcome(null);
    for (const each of files) {
      if (each.type.startsWith('image/') || /\.hei[cf]$/i.test(each.name)) session.add(each, replace);
      else setError(rejectedMessage([each], 'image'));
      if (replace) break;
    }
    setView({ at: 'pages' });
  };
  const openCameraView = (replace?: string) => {
    setOutcome(null);
    setView({ at: 'camera', replace });
  };

  const remove = (ids?: string[]) => {
    const count = ids?.length ?? pages.length;
    const title = ids ? `Removed page ${pages.findIndex((page) => page.id === ids[0]) + 1}` : `Removed ${plural(count, 'page')}`;
    const undo = session.remove(ids);
    setOutcome(null);
    if (count === pages.length) rescueFocus(() => camera.current ?? browseButton());
    const id = toast({ title, action: { label: 'Undo', onClick: undo } });
    // Removed pages are private too, so they don't stay on the device for long.
    clearTimeout(trash);
    trash = setTimeout(() => {
      dismissToast(id);
      session.emptyTrash();
    }, 60_000);
  };

  const save = () => {
    if (!file) return;
    downloadFile(file);
    setOutcome({ tone: 'success', title: `Saved ${file.name}`, text: formatBytes(file.size) });
  };
  const send = async () => {
    if (!file || sharing) return;
    setSharing(true);
    setOutcome(null);
    const result = await share(file);
    setSharing(false);
    if (result === 'failed') setOutcome({ tone: 'danger', title: 'The PDF was not shared', text: 'Try again, or save it and send it from there.' });
  };

  const drag = useReorder((id, to) => session.move(id, to), pages.map((page) => page.id));
  const making = pages.filter((page) => !page.failed && !isCurrent(page)).length;
  const { main, other } = useWaysOut();
  const buttons = {
    share: { label: 'Share a copy', icon: <ShareIcon />, onClick: () => void send() },
    save: { label: 'Save PDF', icon: undefined, onClick: save },
    both: { label: 'Save or share', icon: <ShareIcon />, onClick: () => void send() },
  };

  return (
    <>
      <input
        ref={photos}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        hidden
        onChange={(event) => {
          addPhotos([...(event.target.files ?? [])], view.at === 'camera' ? view.replace : undefined);
          event.target.value = '';
        }}
      />

      {!pages.length ? (
        <>
          <div className="actions">
            <Button ref={camera} variant="primary" size="lg" leading={<CameraIcon />} onClick={() => openCameraView()}>
              Start scanning
            </Button>
            <p className="ds-muted">Hold the camera over a page. It is taken by itself once it is sharp.</p>
          </div>
          <Dropzone
            accept="image/*,.heic,.heif"
            multiple
            title="Or drop photos of pages here, or"
            hint="Pages are found, straightened and cleaned up in photos as well."
            error={error}
            onFiles={addPhotos}
            onReject={(files) => setError(rejectedMessage(files, 'image'))}
          />
        </>
      ) : (
        <>
          <div className="summary scan-summary">
            <p className="ds-num" role="status">
              {making ? `Preparing ${plural(making, 'page')}` : [plural(pages.length, 'page'), file && formatBytes(file.size)].filter(Boolean).join(', ')}
            </p>
            <Button size="sm" variant="ghost" onClick={() => remove()}>
              Start new scan
            </Button>
          </div>

          <TileGrid minTileWidth="8.5rem" aria-label="Scanned pages" onDragOver={drag.onGridOver} onDrop={drag.onDrop} onDragEnd={drag.onEnd}>
            {pages.map((page, i) => (
              <Tile
                key={page.id}
                className="page-tile"
                title={`Page ${i + 1}`}
                badges={page.failed ? <Badge tone="danger">Failed</Badge> : undefined}
                aria-busy={!page.failed && !isCurrent(page)}
                media={
                  page.thumb ? (
                    <span className="page-tile__sheet">
                      <img src={page.thumb} alt="" draggable={false} />
                    </span>
                  ) : page.failed ? (
                    <Icon name="alert" />
                  ) : (
                    <span className="page-tile__sheet">
                      <Spinner label="Straightening the page" />
                    </span>
                  )
                }
                onOpen={() => setView({ at: 'page', id: page.id, from: 'pages' })}
                {...drag.tile(page.id)}
              />
            ))}
          </TileGrid>
          <div className="actions">
            <Button leading={<CameraIcon />} onClick={() => openCameraView()}>
              Add pages
            </Button>
            <Button variant="ghost" onClick={choosePhotos}>
              Add photos
            </Button>
          </div>
          {error && (
            <Alert tone="danger" title="Not added" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          )}

          <div className="options">
            <Field label="File name" className="options__name">
              <Input
                value={name}
                autoComplete="off"
                enterKeyHint="done"
                onFocus={(event) => event.target.select()}
                onChange={(event) => session.setName(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
              />
            </Field>
            <Field label="Look" className="options__field">
              <Select value={look} options={LOOKS} onChange={(event) => session.setLook(event.target.value as Look)} />
            </Field>
            <Field label="Page size" className="options__field">
              <Select value={paper} options={PAPERS} onChange={(event) => session.setPaper(event.target.value as Paper)} />
            </Field>
          </div>

          <div className="scan-out">
            {state.problem && (
              <Alert tone="danger" title="The PDF was not made" actions={<Button size="sm" onClick={() => session.retry()}>Try again</Button>}>
                {state.problem}
              </Alert>
            )}
            {outcome && (
              <Alert tone={outcome.tone} title={outcome.title} onDismiss={() => setOutcome(null)}>
                {outcome.text}
              </Alert>
            )}
            <div className="actions">
              {[main, other].map(
                (way, i) =>
                  way && (
                    <Button key={way} size="lg" variant={i ? 'secondary' : 'primary'} leading={buttons[way].icon} loading={!file && !state.problem} disabled={!file || sharing} onClick={buttons[way].onClick}>
                      {buttons[way].label}
                    </Button>
                  ),
              )}
            </div>
            <p className="ds-muted">
              {state.unread
                ? `Reading the text of ${plural(state.unread, 'page')}, to make it searchable. No need to wait.`
                : state.unreadable
                  ? 'The text could not be read, so it can’t be searched. The pages themselves are complete.'
                  : pages.some((page) => page.text?.lines.length)
                    ? 'The text can be searched and copied.'
                    : 'No text was found on these pages.'}
              {main === 'both' && ' To keep the PDF on this device, choose Save to Files.'}
            </p>
          </div>
          <p className="ds-muted">
            {state.lasting ? 'These pages stay on this device, even if it reloads this page, until you start a new scan.' : 'This browser keeps nothing between visits, so save the PDF before you leave.'}
          </p>
        </>
      )}

      {view.at === 'camera' && (
        <Camera
          session={session}
          replace={view.replace}
          onClose={() => setView({ at: 'pages' })}
          onOpenPage={(id) => setView({ at: 'page', id, from: 'camera' })}
          onChoosePhotos={choosePhotos}
        />
      )}
      {view.at === 'page' && (
        <PageEditor
          session={session}
          pages={pages}
          id={view.id}
          onOpen={(id) => setView({ ...view, id })}
          onRetake={(id) => openCameraView(id)}
          onRemove={(id) => {
            remove([id]);
            setView({ at: 'pages' });
          }}
          onClose={() => setView({ at: view.from })}
        />
      )}
    </>
  );
}

let trash: ReturnType<typeof setTimeout> | undefined;

/** Which buttons get the PDF out, the likelier one first. */
function useWaysOut(): { main: 'share' | 'save' | 'both'; other?: 'share' | 'save' } {
  return useState(() => {
    const shares = canShare(new File(['%PDF'], fileName('Scan'), { type: 'application/pdf' }));
    if (!shares) return { main: 'save' as const };
    // A download in an app on an iPhone's home screen opens a page with no way back. Its share sheet saves too.
    if (isApple && isInstalled()) return { main: 'both' as const };
    return matchMedia('(pointer: coarse)').matches ? { main: 'share' as const, other: 'save' as const } : { main: 'save' as const, other: 'share' as const };
  })[0];
}

/** Dragging tiles to another place. On phones, a long press picks one up. */
function useReorder(move: (id: string, to: number) => void, ids: string[]) {
  const dragged = useRef<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  const onEnd = () => {
    dragged.current = null;
    setDragging(null);
    setDrop(null);
  };
  return {
    onEnd,
    onGridOver: (event: DragEvent) => dragged.current && event.preventDefault(),
    onDrop: (event: DragEvent) => {
      if (!dragged.current) return;
      event.preventDefault();
      if (drop && drop.id !== dragged.current) {
        const rest = ids.filter((id) => id !== dragged.current);
        move(dragged.current, rest.indexOf(drop.id) + (drop.side === 'after' ? 1 : 0));
      }
      onEnd();
    },
    tile: (id: string) => ({
      draggable: true,
      'data-dragging': dragging === id || undefined,
      'data-drop': drop?.id === id && dragging !== id ? drop.side : undefined,
      onDragStart: (event: DragEvent) => {
        dragged.current = id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', '');
        setTimeout(() => setDragging(id));
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragged.current) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const side = event.clientX < box.left + box.width / 2 ? 'before' : 'after';
        setDrop((prev) => (prev?.id === id && prev.side === side ? prev : { id, side }));
      },
    }),
  };
}
