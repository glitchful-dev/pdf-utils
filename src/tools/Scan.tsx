import { Alert, Badge, Button, dismissToast, Dropzone, Field, Icon, IconButton, Input, Select, Spinner, Tile, TileGrid, toast, toastStore } from '@glitchful-dev/ds-ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import { flushSync } from 'react-dom';
import type { Look } from '../lib/scan/clean';
import type { Paper } from '../lib/scan/pdf';
import { formatBytes, plural } from '../lib/format';
import { downloadFile } from '../ui/download';
import { rejectedMessage } from '../ui/FileList';
import { rescueFocus } from '../ui/focus';
import { CameraIcon, ShareIcon } from '../ui/icons';
import { OnPhone } from '../ui/OnPhone';
import { canShare, share } from '../ui/share';
import { Camera, forgetLastPage } from './scan/Camera';
import { isApple, isInstalled } from './scan/camera';
import { currentSession, onTakenOver, warmUp } from './scan/current';
import { LOOKS, PageEditor } from './scan/PageEditor';
import { contents, fileName, isCurrent, type Session } from './scan/session';
import { afterRemoval, behind, depth, hasCamera, type From, type View } from './scan/views';
import { useBack } from '../ui/useBack';

const PAPERS: { value: Paper; label: string }[] = [
  { value: 'auto', label: 'Match the paper' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'US Letter' },
];

const isPhone = () => matchMedia('(pointer: coarse)').matches;

export function Scan({ active, asked }: { active: boolean; asked: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  const [elsewhere, setElsewhere] = useState(false);
  const open = useCallback(async (insist: boolean) => {
    const mine = await currentSession(insist);
    setSession(mine);
    setElsewhere(!mine);
  }, []);
  // The site opens with this tool, also for those who came for another one. So on a computer, unless it was asked for,
  // it neither takes the scan from another tab, nor loads the megabytes it needs. A phone shows one tab at a time,
  // and those forgotten behind it shouldn't stand in the way.
  useEffect(() => {
    if (!active) return;
    const wanted = asked || isPhone();
    void open(wanted).then(() => wanted && warmUp());
  }, [active, asked, open]);
  useEffect(
    () =>
      onTakenOver(() => {
        setSession(null);
        setElsewhere(true);
      }),
    [],
  );
  if (elsewhere) {
    return (
      <Alert tone="info" title="The scan is open in another tab" actions={<Button size="sm" onClick={() => void open(true)}>Continue here</Button>}>
        Its pages can only change in one place at a time.
      </Alert>
    );
  }
  return session && <Scanner session={session} active={active} />;
}

type Outcome = { tone: 'success' | 'danger'; title: string; text: string };

/** How long a removed page can be brought back. It is private too, so it doesn't stay on the device for longer. */
const REGRET = 60_000;
const UNDO = 'scan-undo';
let emptying: ReturnType<typeof setTimeout> | undefined;

function Scanner({ session, active }: { session: Session; active: boolean }) {
  const state = useSyncExternalStore(session.subscribe, session.get);
  const { pages, name, look, paper, file } = state;
  const [view, setView] = useState<View>({ at: 'pages' });
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [sharing, setSharing] = useState(false);
  const made = contents(state);
  useEffect(() => setOutcome(null), [made]); // What was saved is not what is here any more.
  const photos = useRef<HTMLInputElement>(null);
  const phoneCamera = useRef<HTMLInputElement>(null);
  const start = useRef<HTMLButtonElement>(null);

  // Another tool was opened, say from the app's icon. The camera must not go on behind it.
  useEffect(() => {
    if (!active) setView({ at: 'pages' });
  }, [active]);

  const back = () => setView(behind);
  /** Closes what is open now. Some of it slides away first, and by then it may have been closed another way. */
  const close = () => setView((now) => (depth(now) >= depth(view) ? behind(now) : now));
  // An app on the home screen has nothing to go back to.
  useBack(depth(view), back, !isInstalled());

  // A page that could not be taken again gives way to the old one, also while someone is looking at it.
  const lost = 'id' in view && !pages.some((page) => page.id === view.id);
  useEffect(() => {
    if (lost) setView((now) => ('id' in now && !session.get().pages.some((page) => page.id === now.id) ? { at: now.from } : now));
  }, [lost, session]);

  // What had the focus went away with the view, so carry on from where it leads.
  const before = useRef(view);
  useEffect(() => {
    const from = before.current;
    before.current = view;
    if (view.at !== 'pages' || from.at === 'pages') return;
    const page = 'id' in from ? `[data-page="${from.id}"] button` : '';
    rescueFocus(() => (page && document.querySelector<HTMLElement>(page)) || document.querySelector<HTMLElement>('.scan-pages button') || start.current);
  }, [view]);

  const thenLeave = useRef(false);
  /** `leave` closes the camera when there are photos, because it doesn't work. Otherwise scanning goes on. */
  const choosePhotos = (leave = false) => {
    thenLeave.current = leave;
    photos.current?.click();
  };
  const addPhotos = (files: Iterable<File>) => {
    const replace = view.at === 'retake' ? view : undefined;
    setError(null);
    setOutcome(null);
    let wrong = false;
    warmUp();
    for (const each of files) {
      if (!each.type.startsWith('image/') && !/\.hei[cf]$/i.test(each.name)) {
        setError(rejectedMessage([each], 'image'));
        wrong = true;
        continue;
      }
      const id = session.add(each, replace?.id);
      if (replace) return retaken(replace, id);
    }
    // From the camera, they join the row there and scanning goes on. The message about a wrong file is on the page.
    if (wrong || thenLeave.current) setView({ at: 'pages' });
  };
  const openCamera = () => {
    warmUp();
    setOutcome(null);
    setView({ at: 'camera' });
  };

  /** What can be undone, the latest last. Going back in that order keeps the pages in theirs. */
  const undos = useRef<{ title: string; undo: () => void; back?: string }[]>([]);
  const offerUndo = (title: string, undo: () => void, back?: string) => {
    if (!toastStore.getToasts().some((each) => each.id === UNDO)) undos.current = [];
    undos.current.push({ title, undo, back });
    showUndo();
  };
  const showUndo = () => {
    const last = undos.current.at(-1);
    if (!last) return;
    const goBack = () => {
      undos.current.pop();
      last.undo();
      // Whoever is looking at a page wants to see the one that came back.
      if (last.back) setView((now) => (now.at === 'page' ? { ...now, id: last.back! } : now));
      setTimeout(showUndo); // The one before it, once this message has closed.
    };
    toast({ id: UNDO, title: last.title, duration: REGRET, action: { label: 'Undo', onClick: goBack } });
    clearTimeout(emptying);
    emptying = setTimeout(emptyTrash, REGRET);
  };
  const emptyTrash = useCallback(() => {
    clearTimeout(emptying);
    dismissToast(UNDO);
    session.emptyTrash();
  }, [session]);
  // Nobody can undo anything in a page that is closed.
  useEffect(() => {
    window.addEventListener('pagehide', emptyTrash);
    return () => window.removeEventListener('pagehide', emptyTrash);
  }, [emptyTrash]);
  const numberOf = (id: string) => pages.findIndex((page) => page.id === id) + 1;
  const retaken = (view: { id: string; from: From }, taken: string) => {
    const number = session.get().pages.findIndex((page) => page.id === taken) + 1;
    // On with the scan, or a look at how the new one came out. First, because the message goes to what is in front.
    flushSync(() => setView(view.from === 'camera' ? { at: 'camera' } : { at: 'page', id: taken, from: 'pages' }));
    offerUndo(`Took page ${number} again`, () => session.bringBack(view.id, taken), view.id);
  };
  const remove = (ids?: string[]) => {
    if (ids && !session.get().pages.some((page) => ids.includes(page.id))) return; // A second tap, while it was flying off.
    // Moves on before the page goes. The list of pages is drawn at once when it changes, and the view would still show the one that is gone.
    if (ids) flushSync(() => setView((now) => afterRemoval(now, pages.map((page) => page.id), ids)));
    const undo = session.remove(ids);
    setOutcome(null);
    offerUndo(ids ? `Removed page ${numberOf(ids[0])}` : `Removed ${plural(pages.length, 'page')}`, undo, ids?.[0]);
  };
  const startNew = () => {
    forgetLastPage();
    flushSync(openCamera); // First, because the message goes to what is in front.
    remove();
  };

  const early = 'Its text was not read yet, so this copy can’t be searched.';
  const save = () => {
    if (!file) return;
    downloadFile(file);
    setOutcome({ tone: 'success', title: `Saved ${file.name}`, text: state.complete || state.unreadable ? formatBytes(file.size) : early });
  };
  const send = async () => {
    if (!file || sharing) return;
    setSharing(true);
    setOutcome(null);
    const result = await share(file);
    setSharing(false);
    if (result === 'shared') setOutcome({ tone: 'success', title: `Shared ${file.name}`, text: state.complete || state.unreadable ? formatBytes(file.size) : early });
    if (result === 'failed') setOutcome({ tone: 'danger', title: 'The PDF was not shared', text: 'Try again, or save it and send it from there.' });
  };

  const drag = useReorder((id, to) => session.move(id, to), pages.map((page) => page.id));
  const making = pages.filter((page) => !page.failed && !isCurrent(page)).length;
  const failed = pages.filter((page) => page.failed).length;
  const good = pages.length - failed;
  const { main, other } = useWaysOut();
  const buttons = {
    share: { label: 'Share a copy', icon: <ShareIcon />, onClick: () => void send() },
    save: { label: 'Save PDF', icon: undefined, onClick: save },
    both: { label: 'Save or share', icon: <ShareIcon />, onClick: () => void send() },
  };

  return (
    <>
      {[photos, phoneCamera].map((input) => (
        <input
          key={input === photos ? 'photos' : 'camera'}
          ref={input}
          type="file"
          accept="image/*,.heic,.heif"
          // Android's picker for photos has no camera in it. This one is nothing else.
          {...(input === photos ? { multiple: true } : { capture: 'environment' as const })}
          hidden
          onChange={(event) => {
            addPhotos([...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
      ))}
      {state.notice && (
        <Alert tone="warning" title="Not everything went well" onDismiss={() => session.dismissNotice()}>
          {state.notice}
        </Alert>
      )}
      {error && (
        <Alert tone="danger" title="Not added" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!pages.length ? (
        <>
          <div className="actions">
            <Button ref={start} variant="primary" size="lg" leading={<CameraIcon />} onClick={openCamera}>
              Start scanning
            </Button>
            <Button size="lg" onClick={() => choosePhotos()}>
              Choose photos
            </Button>
          </div>
          <p className="ds-muted">Hold the camera over a page. It is taken by itself once it holds still.</p>
          {!isPhone() && <OnPhone />}
          <div className="scan-drop">
            <Dropzone
              accept="image/*,.heic,.heif"
              multiple
              title="Or drop photos of pages here, or"
              hint="Pages are found, straightened and cleaned up in photos as well."
              onFiles={addPhotos}
              onReject={(files) => setError(rejectedMessage(files, 'image'))}
            />
          </div>
        </>
      ) : (
        <>
          <div className="summary scan-summary">
            <p className="ds-num" role="status">
              {making
                ? `Preparing ${plural(making, 'page')}`
                : [failed ? `${good} of ${plural(pages.length, 'page')}` : plural(pages.length, 'page'), file && formatBytes(file.size)].filter(Boolean).join(', ')}
            </p>
            <Button size="sm" variant="ghost" leading={<CameraIcon />} onClick={startNew}>
              Start new scan
            </Button>
          </div>

          <TileGrid className="scan-pages" minTileWidth="8.5rem" aria-label="Scanned pages" onDragOver={drag.onGridOver} onDrop={drag.onDrop} onDragEnd={drag.onEnd}>
            {pages.map((page, i) => (
              <Tile
                key={page.id}
                className="page-tile"
                data-page={page.id}
                title={`Page ${i + 1}`}
                badges={
                  <>
                    {page.failed && <Badge tone="danger">Failed</Badge>}
                    <IconButton
                      size="sm"
                      variant="secondary"
                      label={`Remove page ${i + 1}`}
                      onClick={() => {
                        remove([page.id]);
                        rescueFocus(() => document.querySelectorAll<HTMLElement>('.scan-pages .page-tile .ds-tile__main')[Math.min(i, pages.length - 2)] ?? start.current);
                      }}
                    >
                      <Icon name="x" />
                    </IconButton>
                  </>
                }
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
          {pages.length > 1 && !isPhone() && <p className="ds-muted">Drag a page to move it.</p>}
          <div className="actions">
            <Button leading={<CameraIcon />} onClick={openCamera}>
              Add pages
            </Button>
            <Button variant="ghost" onClick={() => choosePhotos()}>
              Add photos
            </Button>
          </div>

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
            {failed > 0 && (
              <Alert tone="danger" title={good ? `${plural(failed, 'page')} missing from the PDF` : 'No page could be made'}>
                Open a page marked Failed to see why. Then take it again or remove it.
              </Alert>
            )}
            {state.problem && (
              <Alert tone="danger" title="The PDF was not made" actions={<Button size="sm" onClick={() => session.retry()}>Try again</Button>}>
                {state.problem}
              </Alert>
            )}
            {outcome && (
              <Alert
                tone={outcome.tone}
                title={outcome.title}
                onDismiss={() => setOutcome(null)}
                actions={
                  outcome.tone === 'success' && (
                    <Button size="sm" onClick={startNew}>
                      Start new scan
                    </Button>
                  )
                }
              >
                {outcome.text}
              </Alert>
            )}
            <div className="actions">
              {[main, other].map(
                (way, i) =>
                  way && (
                    <Button key={way} size="lg" variant={i ? 'secondary' : 'primary'} leading={buttons[way].icon} loading={!file && !state.problem && good > 0} disabled={!file || sharing} onClick={buttons[way].onClick}>
                      {buttons[way].label}
                    </Button>
                  ),
              )}
            </div>
            {good > 0 && (
              <p className="ds-muted">
                {state.unreadable
                  ? 'The text could not be read, so it can’t be searched. The pages themselves are complete.'
                  : !state.complete
                    ? `Reading the text${state.unread ? ` of ${plural(state.unread, 'page')}` : ''}. Until that is done, the PDF can’t be searched.`
                    : pages.some((page) => page.text?.lines.length)
                      ? 'The text can be searched and copied.'
                      : 'No text was found on these pages.'}
                {main === 'both' && ' To keep the PDF on this device, choose Save to Files.'}
              </p>
            )}
          </div>
          <p className="ds-muted">
            {state.lasting ? 'These pages are still here if this page reloads. Save the PDF to keep them.' : 'These pages are gone if this page reloads, so save the PDF before you leave.'}
          </p>
        </>
      )}

      {hasCamera(view) && (
        <Camera
          session={session}
          replace={view.at === 'retake' ? view.id : undefined}
          paused={view.at === 'page' || view.at === 'corners'}
          onTaken={(id) => view.at === 'retake' && retaken(view, id)}
          onClose={close}
          onOpenPage={(id) => setView({ at: 'page', id, from: 'camera' })}
          onRemove={(id) => remove([id])}
          onChoosePhotos={choosePhotos}
          onUsePhoneCamera={() => {
            thenLeave.current = true;
            phoneCamera.current?.click();
          }}
        />
      )}
      {(view.at === 'page' || view.at === 'corners') && (
        <PageEditor
          session={session}
          pages={pages}
          id={view.id}
          from={view.from}
          cornering={view.at === 'corners'}
          onOpen={(id) => setView({ ...view, at: 'page', id })}
          onCorners={() => setView({ ...view, at: 'corners' })}
          onRetake={() => setView({ ...view, at: 'retake' })}
          onRemove={() => remove([view.id])}
          onBack={close}
        />
      )}
    </>
  );
}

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
