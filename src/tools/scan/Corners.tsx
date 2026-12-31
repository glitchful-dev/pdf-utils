import { Button, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { distance, FULL, isConvex, toPixels, turned, type Point, type Quad } from '../../lib/scan/geometry';
import { rescueFocus } from '../../ui/focus';
import { claimTouches } from '../../ui/gesture';
import type { Page, Session } from './session';

const NAMES = ['Top left corner', 'Top right corner', 'Bottom right corner', 'Bottom left corner', 'Top edge', 'Right edge', 'Bottom edge', 'Left edge'];
const LOUPE = 132;
const KEYS: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

/** Where a spot of the photo is once the photo is turned to the right, and back. */
const turnPoint = ({ x, y }: Point, turns: number): Point => [{ x, y }, { x: 1 - y, y: x }, { x: 1 - x, y: 1 - y }, { x: y, y: 1 - x }][((turns % 4) + 4) % 4];
const turnQuad = (quad: Quad, turns: number) => turned(quad.map((p) => turnPoint(p, turns)) as Quad, turns);

/**
 * How far the photo and the page reach together, in widths and heights of the photo. Where the page goes on outside of
 * it, there is a little more room to move a corner farther out.
 */
const spanOf = (quad: Quad) => {
  const reach = (values: number[]) => {
    const [least, most] = [Math.min(...values), Math.max(...values)];
    return [least < 0 ? least - 0.08 : 0, most > 1 ? most + 0.08 : 1];
  };
  const [[left, right], [top, bottom]] = [reach(quad.map((p) => p.x)), reach(quad.map((p) => p.y))];
  return { left, right, top, bottom };
};

/** Lets the corners of the page be moved on the photo it came from. */
export function Corners({ session, page, onDone }: { session: Session; page: Page; onDone: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const [picture, setPicture] = useState<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState({ x: 0, y: 0, width: 0, height: 0 });
  // Shown and moved the way the page is turned; turned back when applied.
  const [quad, setQuad] = useState<Quad>(() => turnQuad(page.quad, page.turns));
  const [held, setHeld] = useState<number | null>(null);
  const [searching, setSearching] = useState<'idle' | 'busy' | 'nothing'>('idle');
  const found = useRef<Quad>();
  const grab = useRef<{ which: number; from: Point; quad: Quad } | null>(null);

  const { id } = page;
  // As it was when this opened. Reading the text may turn the page meanwhile, which must not move it under a finger.
  const [turns] = useState(page.turns);
  useEffect(() => rescueFocus(() => stage.current), []);
  useEffect(() => {
    let gone = false;
    void (async () => {
      const photo = await session.photo(id);
      if (!photo) throw new Error('no photo');
      const scale = Math.min(1, 2400 / Math.max(photo.width, photo.height));
      const width = Math.round(photo.width * scale);
      const height = Math.round(photo.height * scale);
      const bitmap = await createImageBitmap(new Blob([photo.bytes], { type: photo.type }), { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' });
      const upright = document.createElement('canvas');
      Object.assign(upright, turns % 2 ? { width: height, height: width } : { width, height });
      const context = upright.getContext('2d')!;
      context.translate(upright.width / 2, upright.height / 2);
      context.rotate((turns * Math.PI) / 2);
      context.drawImage(bitmap, -width / 2, -height / 2);
      bitmap.close();
      if (!gone) setPicture(upright);
    })().catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [session, id, turns]);

  // What has to fit: the photo, and the page where that goes on outside of it.
  const [span, setSpan] = useState(() => spanOf(quad));
  useEffect(() => {
    if (!picture) return;
    const place = () => {
      const { clientWidth, clientHeight } = stage.current!;
      const room = 24; // So that corners at the very edge can still be reached.
      const scale = Math.min((clientWidth - 2 * room) / (span.right - span.left) / picture.width, (clientHeight - 2 * room) / (span.bottom - span.top) / picture.height);
      const width = picture.width * scale;
      const height = picture.height * scale;
      setBox({ x: (clientWidth - (span.left + span.right) * width) / 2, y: (clientHeight - (span.top + span.bottom) * height) / 2, width, height });
      const sharp = Math.min(devicePixelRatio, picture.width / width);
      Object.assign(canvas.current!, { width: Math.round(width * sharp), height: Math.round(height * sharp) });
      const context = canvas.current!.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(picture, 0, 0, canvas.current!.width, canvas.current!.height);
    };
    const observer = new ResizeObserver(place);
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [picture, span]);

  useEffect(() => claimTouches(stage.current!), []);

  const corners = toPixels(quad, box);
  const middle = (i: number) => ({ x: (corners[i].x + corners[(i + 1) % 4].x) / 2, y: (corners[i].y + corners[(i + 1) % 4].y) / 2 });
  const spots = [...corners, ...[0, 1, 2, 3].map(middle)];

  // A finger hides the very spot it is moving, so show that spot somewhere else.
  useEffect(() => {
    if (held === null || !picture || !loupe.current) return;
    const density = Math.min(2, devicePixelRatio);
    const size = LOUPE * density;
    const view = loupe.current;
    if (view.width !== size) view.width = view.height = size;
    const context = view.getContext('2d')!;
    const zoom = 2.5 * density;
    const spot = spots[held];
    context.resetTransform();
    context.fillStyle = 'black';
    context.fillRect(0, 0, size, size);
    context.translate(size / 2 - spot.x * zoom, size / 2 - spot.y * zoom);
    context.scale(zoom, zoom);
    context.drawImage(picture, 0, 0, box.width, box.height);
    context.beginPath();
    corners.forEach((p) => context.lineTo(p.x, p.y));
    context.closePath();
    context.lineWidth = 1.2;
    context.strokeStyle = getComputedStyle(view).color;
    context.stroke();
  });

  /** Moves a corner, or both ends of an edge straight out or in. */
  const move = (from: Quad, which: number, dx: number, dy: number) => {
    const next = from.map((p) => ({ ...p })) as Quad;
    const shift = (i: number, x: number, y: number) => {
      // Within the photo, and outside of it as far as there is room for it here.
      const within = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));
      next[i] = { x: within(from[i].x + x, span.left, span.right), y: within(from[i].y + y, span.top, span.bottom) };
    };
    if (which < 4) shift(which, dx, dy);
    else {
      const [a, b] = [which - 4, (which - 3) % 4];
      const p = toPixels(from, box);
      const length = distance(p[a], p[b]) || 1;
      const out = { x: (p[b].y - p[a].y) / length, y: -(p[b].x - p[a].x) / length };
      const by = dx * box.width * out.x + dy * box.height * out.y;
      for (const i of [a, b]) shift(i, (by * out.x) / box.width, (by * out.y) / box.height);
    }
    // Crossed or dented shapes can't be a page.
    if (isConvex(next)) setQuad(next);
  };

  /** The nearest handle to where a finger came down. Nobody hits a corner exactly, so the whole photo takes hold of one. */
  const nearest = (event: PointerEvent) => {
    const place = stage.current!.getBoundingClientRect();
    const finger = { x: event.clientX - place.left - box.x, y: event.clientY - place.top - box.y };
    // An edge has to be closer than a corner to be meant, or the corners next to it would be hard to get.
    const far = spots.map((spot, i) => distance(spot, finger) * (i > 3 ? 1.6 : 1));
    return far.indexOf(Math.min(...far));
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!picture || !event.isPrimary || event.button !== 0) return;
    const which = nearest(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    stage.current!.querySelectorAll<HTMLElement>('.corners__handle')[which]?.focus({ preventScroll: true });
    grab.current = { which, from: { x: event.clientX, y: event.clientY }, quad };
    setHeld(which);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!grab.current) return;
    const { which, from, quad: start } = grab.current;
    move(start, which, (event.clientX - from.x) / box.width, (event.clientY - from.y) / box.height);
  };
  const letGo = () => {
    grab.current = null;
    setHeld(null);
  };
  const onKeyDown = (which: number) => (event: KeyboardEvent) => {
    const way = KEYS[event.key];
    if (!way) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    move(quad, which, (way.x * step) / box.width, (way.y * step) / box.height);
    setHeld(which);
  };

  const search = async () => {
    setSearching('busy');
    const quad = await session.findCorners(id).catch(() => null);
    if (quad) {
      found.current = quad;
      const next = turnQuad(quad, turns);
      setQuad(next);
      setSpan(spanOf(next));
    }
    setSearching(quad ? 'idle' : 'nothing');
  };
  const apply = () => {
    session.setCorners(id, turnQuad(quad, -turns), found.current);
    onDone();
  };

  const right = held !== null && spots[held].x < stage.current!.clientWidth / 2;
  return (
    <>
      <div
        ref={stage}
        className="corners"
        tabIndex={-1}
        data-held={held !== null || undefined}
        onMouseDown={(event) => event.preventDefault()} // Would take the focus from the handle again.
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={letGo}
        onPointerCancel={letGo}
      >
        {!picture && (failed ? <p role="alert">The photo of this page can’t be opened.</p> : <Spinner size="lg" label="Opening the photo" />)}
        <div hidden={!picture} style={{ position: 'absolute', left: box.x, top: box.y, width: box.width, height: box.height }}>
          <canvas ref={canvas} aria-hidden="true" />
          <svg viewBox={`0 0 ${box.width || 1} ${box.height || 1}`} aria-hidden="true">
            <path className="corners__shade" fillRule="evenodd" d={`M0 0H${box.width}V${box.height}H0ZM${corners.map((p) => `${p.x} ${p.y}`).join('L')}Z`} />
            <polygon className="corners__line" points={corners.map((p) => `${p.x},${p.y}`).join(' ')} />
          </svg>
          {spots.map((spot, i) => (
            <button
              key={NAMES[i]}
              type="button"
              className="corners__handle"
              data-edge={i > 3 || undefined}
              data-held={held === i || undefined}
              aria-label={NAMES[i]}
              aria-description="Move it with the arrow keys"
              style={{ left: spot.x, top: spot.y }}
              onKeyDown={onKeyDown(i)}
              onBlur={letGo}
            />
          ))}
        </div>
        {held !== null && <canvas ref={loupe} className="corners__loupe" data-side={right ? 'right' : 'left'} style={{ width: LOUPE, height: LOUPE }} aria-hidden="true" />}
        <p className="camera__hint" role="status">
          {searching === 'nothing' && 'No page found in this photo'}
        </p>
      </div>
      <div className="editor__tools">
        <Button size="lg" variant="ghost" loading={searching === 'busy'} disabled={!picture} onClick={search}>
          Find page again
        </Button>
        <Button size="lg" variant="ghost" disabled={!picture} onClick={() => setQuad(FULL)}>
          Use whole photo
        </Button>
        <span className="ds-spacer" />
        <Button size="lg" onClick={onDone}>
          Cancel
        </Button>
        <Button size="lg" variant="primary" disabled={!picture} onClick={apply}>
          Apply
        </Button>
      </div>
    </>
  );
}
