import { Icon, IconButton, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useRef } from 'react';
import { rescueFocus } from '../../ui/focus';
import { resist, useSwipe, type Way } from '../../ui/gesture';
import type { Page } from './session';

const ENOUGH = 46;
const GLIDE = 350; // Milliseconds that the row goes on for after a flick, at the speed it had.

/**
 * The pages taken so far, in a row under the camera. A tap opens one, and swiping it away from the row, over
 * the picture, throws it out. Along the row, swipes scroll it. That is done by hand: an iPhone neither scrolls
 * a row that lets touches through to the picture, nor leaves a slightly slanted swipe to the page.
 * The row stands upright when the phone lies on its side.
 */
export function Strip({ pages, onOpen, onRemove }: { pages: Page[]; onOpen: (id: string) => void; onRemove: (id: string) => void }) {
  const row = useRef<HTMLOListElement>(null);
  const count = useRef(0);
  useEffect(() => {
    const [before, now] = [count.current, pages.length];
    count.current = now;
    // The newest one is at the end, next to the camera.
    if (now > before) row.current?.scrollTo({ left: row.current.scrollWidth, top: row.current.scrollHeight, behavior: before ? 'smooth' : 'auto' });
  }, [pages.length]);

  return (
    <ol ref={row} role="list" className="strip" aria-label="Pages taken">
      {pages.map((page, i) => (
        <Small
          key={page.id}
          page={page}
          number={i + 1}
          onOpen={() => onOpen(page.id)}
          onRemove={() => {
            const list = row.current!;
            onRemove(page.id);
            rescueFocus(
              () =>
                list.querySelectorAll<HTMLElement>('.strip__sheet')[Math.min(i, pages.length - 2)] ??
                list.closest('dialog')?.querySelector<HTMLElement>('.camera__shutter'),
            );
          }}
        />
      ))}
      {pages.length < 4 && (
        <li className="strip__tip ds-muted" aria-hidden="true">
          {!pages.length ? 'Pages you take line up here' : matchMedia('(pointer: coarse)').matches && 'Swipe a page off the row to remove it'}
        </li>
      )}
    </ol>
  );
}

function Small({ page, number, onOpen, onRemove }: { page: Page; number: number; onOpen: () => void; onRemove: () => void }) {
  const away = (item: HTMLElement): Way => (getComputedStyle(item.parentElement!).flexDirection === 'column' ? 'left' : 'up');
  const scrolledFrom = useRef<number | null>(null);
  const swipe = useSwipe({
    ways: (item) => (away(item) === 'left' ? ['left', 'up', 'down'] : ['up', 'left', 'right']),
    enough: ENOUGH,
    onMove: (way, distance, item) => {
      if (way !== away(item)) {
        const row = item.parentElement!;
        const side = away(item) === 'left' ? 'scrollTop' : 'scrollLeft';
        scrolledFrom.current ??= row[side];
        row[side] = scrolledFrom.current + (way === 'left' || way === 'up' ? distance : -distance);
        return;
      }
      const sheet = item.firstElementChild as HTMLElement;
      const by = distance > ENOUGH ? ENOUGH + 40 + resist(distance - ENOUGH) / 2 : Math.max(0, distance);
      sheet.style.transform = way === 'left' ? `translateX(${-by}px)` : `translateY(${-by}px)`;
      sheet.dataset.loose = distance > ENOUGH ? 'yes' : 'no';
    },
    onEnd: (way, item, speed) => {
      if (scrolledFrom.current !== null) {
        scrolledFrom.current = null;
        const upright = away(item) === 'left';
        item.parentElement!.scrollBy({ [upright ? 'top' : 'left']: -(upright ? speed.y : speed.x) * GLIDE, behavior: 'smooth' });
        return;
      }
      const sheet = item.firstElementChild as HTMLElement;
      delete sheet.dataset.loose;
      sheet.style.transform = '';
      if (way) onRemove();
    },
  });
  return (
    <li className="strip__page" data-page={page.id} {...swipe}>
      <button type="button" className="strip__sheet" aria-label={`Open page ${number}${page.failed ? ', which failed' : ''}`} onClick={onOpen}>
        {page.failed ? <Icon name="alert" /> : page.thumb ? <img src={page.thumb} alt="" draggable={false} /> : <Spinner label="Straightening the page" />}
        <span className="strip__number ds-num" aria-hidden="true">
          {number}
        </span>
        <span className="strip__bin" aria-hidden="true">
          <Icon name="trash" />
        </span>
      </button>
      {/* For a mouse, which has nothing to swipe with. */}
      <IconButton size="sm" variant="secondary" className="strip__remove" label={`Remove page ${number}`} onClick={onRemove}>
        <Icon name="x" />
      </IconButton>
    </li>
  );
}
