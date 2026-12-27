import { Button, Icon, IconButton, readToken, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { plural } from '../../lib/format';
import { Follower, type Hint, type Sighting, type View } from '../../lib/scan/follow';
import { mix, type Quad } from '../../lib/scan/geometry';
import { LightIcon } from '../../ui/icons';
import { ScanWorker } from '../../worker/scan';
import { cameraProblem, hasTorch, openCamera, setTorch, stopCamera, takePicture } from './camera';
import type { Session } from './session';

type Props = {
  session: Session;
  /** Page to take again, instead of adding one. */
  replace?: string;
  onClose: () => void;
  onOpenPage: (id: string) => void;
  onChoosePhotos: () => void;
};

const AUTO = 'scan-auto';
const SEE_EVERY = 70; // Milliseconds between looks. More would only warm the phone.
const GIVE_UP = 4000; // Without a page for this long, say what might help.

type Shown = Hint | 'lost';

export function Camera({ session, replace, onClose, onOpenPage, onChoosePhotos }: Props) {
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
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO) !== 'off');
  const [torch, setTorchState] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);

  const latest = useRef({ auto, replace, onClose });
  latest.current = { auto, replace, onClose };

  useEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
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
          auto: () => latest.current.auto,
          replace: () => latest.current.replace,
          onLive: () => setStatus('live'),
          onHint: setHint,
          onShooting: setShooting,
          onTaken: () => latest.current.replace && latest.current.onClose(),
          onLost: () => setAttempt((n) => n + 1),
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

  const toggleAuto = () => {
    localStorage.setItem(AUTO, auto ? 'off' : 'on');
    setAuto(!auto);
  };
  const toggleTorch = async () => {
    const [track] = (video.current?.srcObject as MediaStream | null)?.getVideoTracks() ?? [];
    if (!track) return;
    // Phones misreport whether the light is on, so this keeps its own account of it.
    await setTorch(track, !torch).then(() => setTorchState(!torch), () => setTorchState(null));
  };

  const newest = pages.at(-1);
  const taken = pages.length;
  const hints: Record<Shown, string> = {
    search: 'Point the camera at a page',
    lost: 'No page found. Try a darker surface, or tap the shutter',
    dark: torch === false ? 'Too dark. Turn on the light' : 'Too dark. Find more light',
    closer: 'Move closer',
    cut: 'Move back to fit the whole page',
    tap: 'Tap the shutter to take the page',
    hold: auto ? 'Hold still' : 'Tap the shutter to take the page',
    next: replace ? 'Turn to the page to take again' : `Page ${taken} added. Turn to the next page`,
  };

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
        <IconButton size="lg" label="Close the camera" onClick={onClose}>
          <Icon name="x" />
        </IconButton>
        <span className="ds-spacer" />
        <Button variant="ghost" aria-pressed={auto} title={auto ? 'Pause taking pages by itself' : 'Take pages by itself'} onClick={toggleAuto}>
          {auto ? 'Auto' : 'Auto off'}
        </Button>
        {torch !== null && (
          <IconButton size="lg" label={torch ? 'Turn off the light' : 'Turn on the light'} aria-pressed={torch} onClick={toggleTorch}>
            <LightIcon />
          </IconButton>
        )}
      </div>

      <div className="camera__stage">
        {/* Behind the canvas and never hidden: an iPhone stops sending pictures to a video nobody can see. */}
        <video ref={video} playsInline muted autoPlay aria-hidden="true" />
        <canvas ref={canvas} aria-hidden="true" />
        {status === 'starting' && <Spinner size="lg" label="Starting the camera" />}
        {problem ? (
          <div className="camera__problem" role="alert">
            <h2>{problem.title}</h2>
            <p className="ds-muted">{problem.message}</p>
            <div className="actions">
              <Button variant="primary" size="lg" autoFocus onClick={onChoosePhotos}>
                Choose photos
              </Button>
              <Button size="lg" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          </div>
        ) : (
          <p className="camera__hint" role="status">
            {status === 'live' && hints[hint]}
          </p>
        )}
      </div>

      <div className="camera__controls">
        {newest && !replace ? (
          <button type="button" className="camera__last" onClick={() => onOpenPage(newest.id)} aria-label={`Open page ${taken}. ${plural(taken, 'page')} so far`}>
            {newest.thumb ? <img key={newest.id} src={newest.thumb} alt="" /> : <Spinner label="Straightening the page" />}
            <span className="camera__count ds-num" aria-hidden="true">
              {taken}
            </span>
          </button>
        ) : (
          <span />
        )}
        <button ref={shutter} type="button" className="camera__shutter" aria-label="Take the page" aria-busy={shooting} disabled={status !== 'live'} onClick={() => void live.current?.shoot()}>
          <svg viewBox="0 0 72 72" aria-hidden="true">
            <circle className="camera__ring" cx="36" cy="36" r="33" />
            <circle className="camera__steady" cx="36" cy="36" r="33" pathLength="1" />
            <circle className="camera__button" cx="36" cy="36" r="27" />
          </svg>
        </button>
        {!replace && (
          <Button size="lg" variant="primary" disabled={!taken} onClick={onClose}>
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
  replace: () => string | undefined;
  onLive: () => void;
  onHint: (hint: Shown) => void;
  onShooting: (shooting: boolean) => void;
  onTaken: () => void;
  onLost: () => void;
};

/**
 * Everything that happens many times a second, kept away from React: paints the camera with the border
 * of the page over it, looks for the page, and takes the picture when it holds still.
 */
function startView({ stream, video, canvas, shutter, session, auto, replace, onLive, onHint, onShooting, onTaken, onLost }: ViewOptions) {
  const [track] = stream.getVideoTracks();
  const context = canvas.getContext('2d', { alpha: false })!;
  const eyes = new ScanWorker();
  const follower = new Follower();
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
  let foundAt = performance.now();
  let hint: { now: Shown; since: number; next: Shown; nextSince: number } = { now: 'search', since: 0, next: 'search', nextSince: 0 };

  const say = (next: Shown, now: number) => {
    if (next !== hint.next) hint = { ...hint, next, nextSince: now };
    // Long enough to read, and not for something that lasts a single frame.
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
      if (stopped || shooting) return;
      const at = performance.now();
      sighting = seen;
      view = follower.see(seen, at);
      if (view.quad) foundAt = at;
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
    if (!vw || !vh) return;
    const now = performance.now();
    if (!paintedAt) onLive();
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
      const holding = view.steady > 0;
      if (now < flash) {
        context.globalAlpha = (flash - now) / 350;
        context.fillStyle = light;
        context.fill();
      }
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
    if (!looking && !shooting && now - lookedAt > SEE_EVERY) void look(now);
  };

  const schedule = () => {
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(paint);
    else requestAnimationFrame(paint);
  };

  const shoot = async () => {
    if (shooting || stopped || !paintedAt) return;
    shooting = true;
    onShooting(true);
    try {
      flash = performance.now() + 350;
      navigator.vibrate?.(15);
      const print = view.quad ? sighting?.print : undefined;
      // A phone has room for a few photos at once. More have to wait until those are put away.
      while (session.intake >= 3 && !stopped) await new Promise((go) => setTimeout(go, 50));
      const picture = await takePicture(video, track);
      session.add(picture, replace());
      follower.taken(print);
      view = { ...view, hint: 'next', steady: 0 };
      foundAt = performance.now();
      shutter.style.setProperty('--steady', '0');
      if (print) say('next', foundAt);
      onTaken();
    } catch (error) {
      console.warn('Taking the picture:', error);
    } finally {
      shooting = false;
      onShooting(false);
    }
  };

  // A call, another app or a locked screen stops the camera. Carry on if it comes back by itself, or open it again.
  let lock: WakeLockSentinel | null = null;
  const awake = () => navigator.wakeLock?.request('screen').then((next) => (stopped ? void next.release() : void (lock = next)), () => {});
  const back = () => {
    if (document.hidden) return;
    void awake();
    void video.play().catch(() => {});
    const before = paintedAt;
    setTimeout(() => {
      if (!stopped && !document.hidden && (track.readyState === 'ended' || paintedAt === before)) onLost();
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
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', back);
      track.removeEventListener('ended', back);
      video.removeEventListener('resize', turnedPhone);
      void lock?.release().catch(() => {});
      eyes.close();
      stopCamera(stream);
      video.srcObject = null;
    },
  };
}
