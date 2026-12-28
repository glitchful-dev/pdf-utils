import { Button, Icon, IconButton, readToken, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Follower, type Hint, type Sighting, type View } from '../../lib/scan/follow';
import { mix, type Quad } from '../../lib/scan/geometry';
import { DialogToasts } from '../../ui/DialogToasts';
import { rescueFocus } from '../../ui/focus';
import { claimTouches, resist, useSwipe } from '../../ui/gesture';
import { LightIcon } from '../../ui/icons';
import { cameraProblem, hasTorch, isApple, openCamera, setTorch, stopCamera, takePicture } from './camera';
import { eyes } from './current';
import type { Session } from './session';
import { Strip } from './Strip';

type Props = {
  session: Session;
  /** Page to take again, instead of adding one. */
  replace?: string;
  /** Something else is in front. The camera stays on, because an iPhone may ask for it again otherwise. */
  paused: boolean;
  onTaken: (id: string) => void;
  onClose: () => void;
  onOpenPage: (id: string) => void;
  onRemove: (id: string) => void;
  /** `leave` when the camera is of no use and there is nothing to come back to. */
  onChoosePhotos: (leave: boolean) => void;
  onUsePhoneCamera: () => void;
};

const AUTO = 'scan-auto';
const SEE_EVERY = 70; // Milliseconds between looks. More would only warm the phone.
const GIVE_UP = 4000; // Without a page for this long, say what might help.
const IDLE = 180_000; // Without a page for this long nobody is scanning, and the camera only warms the phone.
const FRESH = 4000; // How long a page that was just taken can be taken back with one tap.
const BEHIND = 60_000; // How long the camera stays on while a page is open in front of it.

/** The page taken last, what it took the place of, and what it looks like. It may still lie there when the camera is opened again. */
let last: { id: string; instead?: string; print?: Float32Array } | undefined;
let scan = 0;
/** For a new scan, which may well begin with the page that the last one ended with. */
export const forgetLastPage = () => {
  last = undefined;
  scan++;
};

const remembered = () => {
  try {
    return localStorage.getItem(AUTO) !== 'off';
  } catch {
    return true; // Storage is blocked. The scanner works without it.
  }
};

type Shown = Hint | 'lost';

export function Camera({ session, replace, paused, onTaken, onClose, onOpenPage, onRemove, onChoosePhotos, onUsePhoneCamera }: Props) {
  const { pages } = useSyncExternalStore(session.subscribe, session.get);
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shutter = useRef<HTMLButtonElement>(null);
  const live = useRef<ReturnType<typeof startView> | null>(null);
  const [status, setStatus] = useState<'starting' | 'live' | 'off'>('starting');
  const [problem, setProblem] = useState<ReturnType<typeof cameraProblem> | null>(null);
  const [hint, setHint] = useState<Shown>('search');
  const [shooting, setShooting] = useState(false);
  const [auto, setAuto] = useState(remembered);
  const [torch, setTorchState] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [taken, setTaken] = useState<{ id: string; instead?: string; number: number; fresh: boolean } | null>(
    () => last ? { id: last.id, instead: last.instead, number: 0, fresh: false } : null,
  );

  // Taking a page again throws the old one out, so that is never done without a tap.
  const byItself = auto && !replace;
  const latest = useRef({ byItself, replace, paused, onTaken });
  latest.current = { byItself, replace, paused, onTaken };

  useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    // Zooming is off here, but a page zoomed in before would leave the shutter out of reach. Then it may be zoomed out.
    const free = () => void (box.style.touchAction = (visualViewport?.scale ?? 1) > 1.01 ? 'auto' : '');
    free();
    visualViewport?.addEventListener('resize', free);
    const letGo = claimTouches(box);
    return () => {
      letGo();
      visualViewport?.removeEventListener('resize', free);
      box.close();
    };
  }, []);

  useEffect(() => {
    let gone = false;
    setStatus('starting');
    setProblem(null);
    openCamera().then(
      (stream) => {
        if (gone) return stopCamera(stream);
        const [track] = stream.getVideoTracks();
        setTorchState(hasTorch(track) ? false : null);
        live.current = startView({
          stream,
          video: video.current!,
          canvas: canvas.current!,
          shutter: shutter.current!,
          session,
          auto: () => latest.current.byItself,
          paused: () => latest.current.paused,
          replace: () => latest.current.replace,
          onLive: (live) => setStatus(live ? 'live' : 'starting'),
          onHint: setHint,
          onShooting: setShooting,
          onTaken: (id) => {
            const instead = latest.current.replace;
            setTaken({ id, instead, number: session.get().pages.length, fresh: !instead }); // Taking one again has an Undo of its own.
            latest.current.onTaken(id);
          },
          onLost: () => setAttempt((n) => n + 1),
          onIdle: () => {
            live.current?.stop();
            live.current = null;
            setProblem({ title: 'The camera is paused', message: 'It saw no page for a while.' });
            setStatus('off');
          },
        });
      },
      (error) => {
        if (gone) return;
        console.warn('Camera:', error);
        setProblem(cameraProblem(error));
        setStatus('off');
      },
    );
    return () => {
      gone = true;
      live.current?.stop();
      live.current = null;
    };
  }, [session, attempt]);

  // The camera may have stopped while something else was in front.
  useEffect(() => {
    if (!paused) live.current?.wake();
  }, [paused]);

  // A swipe down slid it away, but behind a page it stays for when it is needed again.
  useLayoutEffect(() => {
    dialog.current!.style.transform = '';
  }, [paused, replace]);

  const toggleAuto = () => {
    try {
      localStorage.setItem(AUTO, auto ? 'off' : 'on');
    } catch {
      // Not remembered, then.
    }
    setAuto(!auto);
  };
  const toggleTorch = async () => {
    const [track] = (video.current?.srcObject as MediaStream | null)?.getVideoTracks() ?? [];
    if (!track) return;
    // Phones misreport whether the light is on, so this keeps its own account of it.
    await setTorch(track, !torch).then(() => setTorchState(!torch), () => setTorchState(null));
  };

  useEffect(() => {
    if (!taken?.fresh) return;
    const timer = setTimeout(() => setTaken((now) => now && { ...now, fresh: false }), FRESH);
    return () => clearTimeout(timer);
  }, [taken]);

  const gone = taken && !pages.some((page) => page.id === taken.id || page.id === taken.instead);
  const fresh = !replace && status === 'live' && taken?.fresh && !gone ? taken : null;
  const throwOut = (id: string) => {
    setTaken((now) => now && { ...now, fresh: false }); // Numbers have changed, and there is an Undo for this one now.
    onRemove(id);
  };
  const hints: Record<Shown, string> = {
    search: 'Point the camera at a page',
    lost: 'No page found. Try a darker surface, or tap the shutter',
    dark: torch === false ? 'Too dark. Turn on the light' : 'Too dark. Find more light',
    closer: 'Move closer',
    cut: 'Move back to fit the whole page',
    tap: 'Tap the shutter to take the page',
    hold: byItself ? 'Hold still' : 'Tap the shutter to take the page',
    // The same page is never taken twice by itself, also not after it was thrown out.
    next: replace ? (taken && taken.id !== replace && taken.instead !== replace ? 'Turn to the page to take again' : 'Tap the shutter to take the page') : gone ? 'Removed. Tap the shutter to take it again' : 'Turn to the next page',
  };

  // Down closes, as it does for a page. The pages lie to the left of the camera, so a swipe to the right brings the last one.
  const newest = pages.at(-1);
  const swipe = useSwipe({
    ways: newest && !replace ? ['down', 'right'] : ['down'],
    onMove: (way, distance) => {
      dialog.current!.dataset.held = '';
      dialog.current!.style.transform = way === 'down' ? `translateY(${Math.max(0, distance)}px)` : `translateX(${resist(Math.max(0, distance))}px)`;
    },
    onEnd: (way) => {
      const box = dialog.current!;
      delete box.dataset.held;
      box.style.transform = '';
      if (way === 'right') onOpenPage(newest!.id);
      if (way !== 'down') return;
      if (replace) return onClose(); // The page comes back in front of it.
      box.style.transform = 'translateY(100%)';
      setTimeout(onClose, 160);
    },
  });

  return (
    <dialog
      ref={dialog}
      className="camera"
      data-theme="dark"
      aria-label={replace ? 'Take the page again' : 'Scan pages'}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="camera__bar">
        {/* With pages in the row, Finish is the way out. A second one beside it would only raise the question what it does to them. */}
        {(replace || !pages.length) && (
          <IconButton size="lg" label={replace ? 'Keep the page as it is' : 'Close the camera'} onClick={onClose}>
            <Icon name="x" />
          </IconButton>
        )}
        {replace ? (
          <h2 className="editor__title">Take page {pages.findIndex((page) => page.id === replace) + 1} again</h2>
        ) : (
          <Button size="lg" variant="ghost" onClick={toggleAuto}>
            {auto ? 'Pause auto' : 'Resume auto'}
          </Button>
        )}
        <span className="ds-spacer" />
        {torch !== null && (
          <IconButton size="lg" label={torch ? 'Turn off the light' : 'Turn on the light'} aria-pressed={torch} onClick={toggleTorch}>
            <LightIcon />
          </IconButton>
        )}
      </div>

      <div className="camera__stage" {...swipe}>
        {/* Behind the canvas and never hidden: an iPhone stops sending pictures to a video nobody can see. */}
        <video ref={video} playsInline muted autoPlay aria-hidden="true" />
        <canvas ref={canvas} aria-hidden="true" hidden={!!problem} />
        {status === 'starting' && <Spinner size="lg" label="Starting the camera" />}
        {problem ? (
          <div className="camera__problem" role="alert">
            <h2>{problem.title}</h2>
            <p className="ds-muted">{problem.message}</p>
            <div className="actions">
              <Button variant="primary" size="lg" autoFocus onClick={() => onChoosePhotos(true)}>
                Choose photos
              </Button>
              {/* An iPhone offers its camera among the photos already, and a computer has none. */}
              {!isApple && matchMedia('(pointer: coarse)').matches && (
                <Button size="lg" onClick={onUsePhoneCamera}>
                  Use the phone’s camera
                </Button>
              )}
              <Button size="lg" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          </div>
        ) : (
          <div className="camera__hint">
            <span role="status">{status === 'live' && (fresh ? `Page ${fresh.number} added` : hints[hint])}</span>
            {fresh && (
              // Not the same button for the next page: that one may be taken just before a finger lands on this.
              <Button
                key={fresh.id}
                variant="ghost"
                onClick={() => {
                  throwOut(fresh.id);
                  rescueFocus(() => shutter.current);
                }}
              >
                Undo
              </Button>
            )}
          </div>
        )}
        {/* What can be undone may be the very page that is taken again. */}
        {!replace && <DialogToasts />}
      </div>

      {!replace && (
        <Strip
          pages={pages}
          onOpen={onOpenPage}
          onRemove={throwOut}
        />
      )}

      <div className="camera__controls">
        {replace ? (
          <span />
        ) : (
          <Button size="lg" variant="ghost" onClick={() => onChoosePhotos(false)}>
            Photos
          </Button>
        )}
        <button ref={shutter} type="button" className="camera__shutter" aria-label="Take the page" aria-busy={shooting} disabled={status !== 'live'} onClick={() => void live.current?.shoot(true)}>
          <svg viewBox="0 0 72 72" aria-hidden="true">
            <circle className="camera__ring" cx="36" cy="36" r="33" />
            <circle className="camera__steady" cx="36" cy="36" r="33" pathLength="1" />
            <circle className="camera__button" cx="36" cy="36" r="27" />
          </svg>
        </button>
        {!replace && pages.length > 0 && (
          <Button size="lg" variant="primary" onClick={onClose}>
            Finish
          </Button>
        )}
      </div>
    </dialog>
  );
}

type ViewOptions = {
  stream: MediaStream;
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  shutter: HTMLElement;
  session: Session;
  auto: () => boolean;
  paused: () => boolean;
  replace: () => string | undefined;
  onLive: (live: boolean) => void;
  onHint: (hint: Shown) => void;
  onShooting: (shooting: boolean) => void;
  onTaken: (id: string) => void;
  onLost: () => void;
  onIdle: () => void;
};

/**
 * Everything that happens many times a second, kept away from React: paints the camera with the border
 * of the page over it, looks for the page, and takes the picture when it holds still.
 */
function startView({ stream, video, canvas, shutter, session, auto, paused, replace, onLive, onHint, onShooting, onTaken, onLost, onIdle }: ViewOptions) {
  const [track] = stream.getVideoTracks();
  const context = canvas.getContext('2d', { alpha: false })!;
  const follower = new Follower();
  follower.taken(last?.print);
  const color = readToken('accent', canvas);
  const light = readToken('fg-on-media', canvas);
  const dark = readToken('scrim-media', canvas);

  let stopped = false;
  let looking = false;
  let shooting = false;
  let lookedAt = 0;
  let paintedAt = 0;
  let sighting: Sighting | null = null;
  let view: View = { quad: null, hint: 'search', steady: 0 };
  let border: Quad | null = null;
  let flash = 0;
  let takenAt = -Infinity;
  let behindSince = performance.now();
  let foundAt = performance.now();
  let hint: { now: Shown; since: number; next: Shown; nextSince: number } = { now: 'search', since: 0, next: 'search', nextSince: 0 };

  const say = (next: Shown, now: number) => {
    if (next !== hint.next) hint = { ...hint, next, nextSince: now };
    // Long enough to read, and not for something that lasts a single frame.
    if (now - takenAt < 1500 && next !== 'next') return;
    if (hint.next === hint.now || now - hint.nextSince < 200 || now - hint.since < 900) return;
    hint = { ...hint, now: next, since: now };
    onHint(next);
  };

  const look = async (now: number) => {
    looking = true;
    lookedAt = now;
    try {
      const { videoWidth: w, videoHeight: h } = video;
      const scale = 640 / Math.max(w, h);
      const frame = await createImageBitmap(video, { resizeWidth: Math.round(w * scale), resizeHeight: Math.round(h * scale), resizeQuality: 'medium' });
      const seen = await eyes.run({ op: 'see', frame }, [frame]);
      if (stopped || shooting || paused()) return;
      const at = performance.now();
      sighting = seen;
      view = follower.see(seen, at);
      if (view.quad) foundAt = at;
      if (at - foundAt > IDLE) return onIdle();
      say(view.hint === 'search' && at - foundAt > GIVE_UP ? 'lost' : view.hint, at);
      shutter.style.setProperty('--steady', String(auto() ? view.steady : 0));
      if (view.steady >= 1 && auto() && session.intake < 2) void shoot();
    } catch (error) {
      if (!stopped) console.warn('Looking for the page:', error);
    } finally {
      looking = false;
    }
  };

  const paint = () => {
    if (stopped) return;
    schedule();
    const { videoWidth: vw, videoHeight: vh } = video;
    const now = performance.now();
    if (!paused()) behindSince = now;
    else if (now - behindSince > BEHIND) {
      stopCamera(stream);
      sleep();
    }
    if (!vw || !vh || paused() || document.hidden) return;
    if (!paintedAt) onLive(true);
    paintedAt = now;

    const density = Math.min(2, devicePixelRatio);
    const width = Math.round(canvas.clientWidth * density);
    const height = Math.round(canvas.clientHeight * density);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    // All of the picture, so that what is on screen is what gets taken.
    const scale = Math.min(width / vw, height / vh);
    const w = vw * scale;
    const h = vh * scale;
    const x = (width - w) / 2;
    const y = (height - h) / 2;
    context.fillStyle = 'black';
    context.fillRect(0, 0, width, height);
    context.drawImage(video, x, y, w, h);

    border = view.quad && border ? mix(border, view.quad, 0.45) : view.quad;
    if (border) {
      context.beginPath();
      for (const p of border) context.lineTo(x + p.x * w, y + p.y * h);
      context.closePath();
      context.lineJoin = 'round';
      const holding = view.steady > 0 && auto();
      context.globalAlpha = 0.16;
      context.fillStyle = color;
      context.fill();
      context.globalAlpha = 1;
      // A dark line under a bright one shows on any table.
      context.strokeStyle = dark;
      context.lineWidth = (holding ? 8 : 6) * density;
      context.stroke();
      context.strokeStyle = holding ? color : light;
      context.lineWidth = (holding ? 5 : 3) * density;
      context.stroke();
    }
    if (now < flash) {
      context.globalAlpha = (flash - now) / 350;
      context.fillStyle = light;
      if (border) context.fill();
      else context.fillRect(x, y, w, h);
      context.globalAlpha = 1;
    }
    if (!looking && !shooting && now - lookedAt > SEE_EVERY) void look(now);
  };

  const schedule = () => {
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(paint);
    else requestAnimationFrame(paint);
  };

  const shoot = async (byHand = false) => {
    if (shooting || stopped || paused() || !paintedAt) return;
    shooting = true;
    onShooting(true);
    const instead = replace(); // Taking the picture may last a while, and this is what was asked for.
    const mine = scan;
    try {
      const print = view.quad ? sighting?.print : undefined;
      const picture = await takePicture(video, track);
      if (!stopped && replace() === instead) {
        // Only now: whoever sees the flash turns the page.
        flash = performance.now() + 350;
        navigator.vibrate?.(15);
      }
      // A phone has room for a few photos at once. This one waits until others are put away.
      while (session.intake >= 3 && !stopped) await new Promise((go) => setTimeout(go, 50));
      if (stopped || replace() !== instead) {
        // Finish was tapped before the photo was there, or a page to take again. Whoever tapped the shutter wants this one too.
        if (byHand && !instead && mine === scan) {
          last = { id: session.add(picture), print };
          follower.taken(print);
        }
        return;
      }
      const now = performance.now();
      const id = session.add(picture, instead);
      last = { id, instead, print };
      follower.taken(print);
      view = { ...view, hint: 'next', steady: 0 };
      foundAt = now;
      hint = { now: 'next', since: now, next: 'next', nextSince: now };
      takenAt = now;
      onHint('next');
      shutter.style.setProperty('--steady', '0');
      onTaken(id);
    } catch (error) {
      console.warn('Taking the picture:', error);
    } finally {
      shooting = false;
      onShooting(false);
    }
  };

  let lock: WakeLockSentinel | null = null;
  const awake = () => navigator.wakeLock?.request('screen').then((next) => (stopped || lock ? void next.release() : void (lock = next)), () => {});
  const sleep = () => {
    void lock?.release().catch(() => {});
    lock = null;
  };
  // A call, another app or a locked screen stops the camera. Carry on if it comes back by itself, or open it again.
  const back = () => {
    sleep();
    if (document.hidden) {
      paintedAt = 0; // What is on screen now is old by the time someone looks again.
      return onLive(false);
    }
    if (paused()) return; // It is looked after when it is needed again.
    if (track.readyState === 'ended') return onLost();
    foundAt = performance.now();
    void awake();
    void video.play().catch(() => {});
    const before = paintedAt;
    setTimeout(() => {
      if (!stopped && !document.hidden && !paused() && (track.readyState === 'ended' || paintedAt === before)) onLost();
    }, 1500);
  };
  const turnedPhone = () => {
    view = { quad: null, hint: 'search', steady: 0 };
    border = null;
  };
  document.addEventListener('visibilitychange', back);
  track.addEventListener('ended', back);
  video.addEventListener('resize', turnedPhone);

  video.srcObject = stream;
  void video.play().catch(() => {});
  void awake();
  schedule();

  return {
    shoot,
    wake: () => !document.hidden && back(),
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', back);
      track.removeEventListener('ended', back);
      video.removeEventListener('resize', turnedPhone);
      sleep();
      stopCamera(stream);
      video.srcObject = null;
    },
  };
}
