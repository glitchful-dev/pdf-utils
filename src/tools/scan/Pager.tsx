import { Icon, IconButton, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type Ref } from 'react';
import { along, atEdge, carries, claimTouches, FIT, resist, sideways, Speed, wayOf, within, zoomAt, type Spot, type Way, type Zoom } from '../../ui/gesture';
import { CameraIcon } from '../../ui/icons';
import { isCurrent, type Page } from './session';

const CLOSER = 2.6; // What a double tap zooms to: enough to read the small print of a letter.
const DOUBLE = 300;
const BARELY = 1.2; // Less than this can't be seen, but would turn every swipe into moving the picture around.

export type PagerHandle = {
  /** Lets the open page fly off, as when it is thrown away. */
  toss(): Promise<void>;
};

type Props = {
  handle: Ref<PagerHandle>;
  pages: Page[];
  at: number;
  /** The open page at full size, once it is there. */
  full: string | undefined;
  /** Whether the camera comes after the last page. */
  camera: boolean;
  /** `to` is one past the last page for the camera. */
  onTurn: (to: number) => void;
  onClose: () => void;
  /** Shown in place of a page that could not be made. */
  failed: (page: Page) => ReactNode;
};

/**
 * One page at a time, moved with fingers the way photos are on a phone: sideways for the next one, down to
 * close, two fingers or a double tap to look closer. A mouse can drag and click, and there are arrows for it.
 */
export function Pager({ handle, pages, at, full, camera, onTurn, onClose, failed }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLElement | null>(null); // The part of the open page that zooms.
  const zoom = useRef<Zoom>(FIT);
  const [zoomed, setZoomed] = useState(false);
  const last = camera ? pages.length : pages.length - 1;
  const base = `translateX(${-at * 100}%)`;
  const id = pages[at].id;

  const show = (next: Zoom, smoothly = false) => {
    const picture = sheet.current?.querySelector('img');
    const room = frame.current!;
    zoom.current = picture ? within(next, { width: room.clientWidth, height: room.clientHeight }, { width: picture.offsetWidth, height: picture.offsetHeight }) : FIT;
    if (sheet.current) {
      sheet.current.dataset.smooth = String(smoothly);
      const { scale, x, y } = zoom.current;
      sheet.current.style.transform = scale > 1 ? `translate(${x}px, ${y}px) scale(${scale})` : '';
    }
    setZoomed(zoom.current.scale > 1);
  };
  useLayoutEffect(() => {
    zoom.current = FIT;
    setZoomed(false);
    // The page that was left stays next door, and would come back zoomed.
    frame.current!.querySelectorAll<HTMLElement>('.pager__sheet').forEach((each) => void (each.style.transform = ''));
  }, [id]);
  const toggle = (spot?: Spot) => {
    const { clientWidth } = frame.current!;
    show(zoom.current.scale > 1 ? FIT : zoomAt(FIT, spot ?? { x: clientWidth / 2, y: 0 }, CLOSER), true);
  };

  useImperativeHandle(handle, () => ({
    async toss() {
      const page = sheet.current;
      if (!page || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      await page.animate([{}, { transform: 'translateY(-60%) scale(0.7)', opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {});
    },
  }));

  // A wheel, or two fingers on a touchpad. React listens to it passively, and then it can't be stopped.
  useEffect(() => {
    const box = frame.current!;
    const onWheel = (event: WheelEvent) => {
      const { scale, x, y } = zoom.current;
      if (!event.ctrlKey && scale === 1) return;
      event.preventDefault();
      const place = box.getBoundingClientRect();
      if (event.ctrlKey) show(zoomAt(zoom.current, { x: event.clientX - place.left, y: event.clientY - place.top }, scale * Math.exp(-event.deltaY / 120)));
      else show({ scale, x: x - event.deltaX, y: y - event.deltaY });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    const letGo = claimTouches(box);
    return () => {
      letGo();
      box.removeEventListener('wheel', onWheel);
    };
  }, []);

  const fingers = useRef(new Map<number, Spot>());
  const hold = useRef<{ mode: 'wait' | 'pan' | 'pinch' | 'done' | Way; edge: boolean; from: Spot; zoom: Zoom; apart: number; speed: Speed } | null>(null);
  const tapped = useRef<{ at: number; spot: Spot } | null>(null);

  const spotOf = (event: PointerEvent): Spot => {
    const place = frame.current!.getBoundingClientRect();
    return { x: event.clientX - place.left, y: event.clientY - place.top };
  };
  const middle = () => {
    const [a, b] = [...fingers.current.values()];
    return { spot: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, apart: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  const box = () => frame.current!.closest('dialog')!;
  /** Puts everything back where it belongs, gliding. */
  const rest = () => {
    delete track.current!.dataset.held;
    track.current!.style.transform = base;
    delete box().dataset.held;
    box().style.transform = '';
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('[data-still]')) return;
    fingers.current.set(event.pointerId, spotOf(event));
    if (fingers.current.size === 1) hold.current = { mode: 'wait', edge: atEdge(event), from: spotOf(event), zoom: zoom.current, apart: 0, speed: new Speed() };
    if (fingers.current.size === 2 && sheet.current?.querySelector('img')) {
      rest();
      const { spot, apart } = middle();
      hold.current = { mode: 'pinch', edge: false, from: spot, zoom: zoom.current, apart, speed: new Speed() };
      fingers.current.forEach((_, finger) => frame.current!.setPointerCapture(finger));
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const now = hold.current;
    if (!now || !fingers.current.has(event.pointerId)) return;
    const spot = spotOf(event);
    fingers.current.set(event.pointerId, spot);
    if (now.mode === 'pinch') {
      if (fingers.current.size < 2) return;
      const { spot: center, apart } = middle();
      const grown = zoomAt(now.zoom, now.from, (now.zoom.scale * apart) / now.apart);
      return show({ ...grown, x: grown.x + center.x - now.from.x, y: grown.y + center.y - now.from.y });
    }
    const [dx, dy] = [spot.x - now.from.x, spot.y - now.from.y];
    now.speed.add(spot.x, spot.y, event.timeStamp);
    if (now.mode === 'wait') {
      const way = wayOf(dx, dy);
      if (!way) return;
      now.mode = now.edge && sideways(way) ? 'done' : zoom.current.scale > 1 ? 'pan' : way === 'up' ? 'done' : way;
      tapped.current = null;
      if (now.mode !== 'done') frame.current!.setPointerCapture(event.pointerId);
    }
    if (now.mode === 'pan') show({ scale: now.zoom.scale, x: now.zoom.x + dx, y: now.zoom.y + dy });
    else if (now.mode === 'left' || now.mode === 'right') {
      const nowhere = dx < 0 ? at === last : at === 0;
      track.current!.dataset.held = '';
      track.current!.style.transform = `translateX(calc(${-at * 100}% + ${nowhere ? resist(dx) : dx}px))`;
    } else if (now.mode === 'down') {
      box().dataset.held = '';
      box().style.transform = `translateY(${dy > 0 ? dy : resist(dy)}px)`;
    }
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const now = hold.current;
    if (!fingers.current.delete(event.pointerId) || !now) return;
    if (now.mode === 'pinch') {
      if (zoom.current.scale < BARELY) show(FIT, true);
      // The finger that stays goes on moving the picture.
      const [left] = fingers.current.values();
      hold.current = left ? { mode: zoom.current.scale > 1 ? 'pan' : 'done', edge: false, from: left, zoom: zoom.current, apart: 0, speed: new Speed() } : null;
      return;
    }
    hold.current = null;
    const spot = spotOf(event);
    if (now.mode === 'wait') {
      if (event.type === 'pointercancel' || !sheet.current?.querySelector('img')) return;
      if (event.pointerType === 'mouse') return toggle(spot);
      const before = tapped.current;
      const again = before && event.timeStamp - before.at < DOUBLE && Math.hypot(before.spot.x - spot.x, before.spot.y - spot.y) < 40;
      tapped.current = again ? null : { at: event.timeStamp, spot };
      if (again) toggle(spot);
      return;
    }
    if (now.mode === 'pan' || now.mode === 'done') return;
    const [dx, dy] = [spot.x - now.from.x, spot.y - now.from.y];
    now.speed.add(spot.x, spot.y, event.timeStamp);
    const speed = now.speed.get();
    // The way it went first decides what it is; where it is now decides whether it counts.
    const way = now.mode === 'down' ? 'down' : dx < 0 ? 'left' : 'right';
    const done = event.type !== 'pointercancel' && carries(along(way, dx, dy), along(way, speed.x, speed.y), way === 'down' ? 110 : frame.current!.clientWidth * 0.3);
    if (way === 'down') {
      if (!done) return rest();
      delete box().dataset.held;
      box().style.transform = 'translateY(100%)';
      return void setTimeout(onClose, 160);
    }
    const to = at + (way === 'left' ? 1 : -1);
    if (!done || to < 0 || to > last) return rest();
    turn(to);
  };

  const turn = (to: number) => {
    if (zoom.current.scale > 1) show(FIT);
    delete track.current!.dataset.held;
    track.current!.style.transform = `translateX(${-to * 100}%)`;
    if (to < pages.length) onTurn(to);
    else setTimeout(() => onTurn(to), 200); // The camera is behind this view, so let it glide in first.
  };

  const pane = (page: Page, i: number) => {
    const open = i === at;
    return (
      <div key={page.id} className="pager__pane" style={{ left: `${i * 100}%` }} aria-hidden={!open}>
        <div className="pager__sheet" ref={open ? (node) => void (sheet.current = node) : undefined} aria-busy={!page.failed && !isCurrent(page)}>
          {page.failed ? (
            open ? <div data-still="">{failed(page)}</div> : <Icon name="alert" />
          ) : (
            page.thumb && <img src={(open && full) || page.thumb} alt={open ? `Page ${i + 1} of ${pages.length}` : ''} draggable={false} />
          )}
        </div>
        {!page.failed && !isCurrent(page) && <Spinner size="lg" label="Straightening the page" />}
      </div>
    );
  };

  return (
    <div
      ref={frame}
      className="pager"
      data-zoomed={zoomed || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <div ref={track} className="pager__track" style={{ transform: base }}>
        {pages.map((page, i) => Math.abs(i - at) < 2 && pane(page, i))}
        {camera && at === pages.length - 1 && (
          <div className="pager__pane pager__camera" style={{ left: `${pages.length * 100}%` }} aria-hidden="true">
            <CameraIcon />
            Back to the camera
          </div>
        )}
      </div>
      {!pages[at].failed && (
        <button type="button" className="pager__zoom" data-still="" onClick={() => toggle()}>
          {zoomed ? 'Zoom out' : 'Zoom in'}
        </button>
      )}
      {/* On screen for a mouse, and there for screen readers on phones too. */}
      <IconButton data-still="" className="pager__arrow" data-side="start" variant="secondary" size="lg" label="Previous page" disabled={at === 0} onClick={() => turn(at - 1)}>
        <Icon name="chevron-left" />
      </IconButton>
      <IconButton
        data-still=""
        className="pager__arrow"
        data-side="end"
        variant="secondary"
        size="lg"
        label={at < pages.length - 1 ? 'Next page' : 'Back to the camera'}
        disabled={at === last}
        onClick={() => turn(at + 1)}
      >
        <Icon name="chevron-right" />
      </IconButton>
    </div>
  );
}
