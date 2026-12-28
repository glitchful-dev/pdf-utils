import { Icon, IconButton, Spinner } from '@glitchful-dev/ds-ui';
import { useEffect, useRef } from 'react';
import { resist, useSwipe, type Way } from '../../ui/gesture';
import type { Page } from './session';

const ENOUGH = 46;

/**
 * The pages taken so far, in a row under the camera. A tap opens one, and swiping it away from the row, over
 * the picture, throws it out. The row stands upright when the phone lies on its side.
 */
export function Strip({ pages, onOpen, onRemove }: { pages: Page[]; onOpen: (id: string) => void; onRemove: (id: string) => void }) {
  const row = useRef<HTMLOListElement>(null);
  const count = useRef(pages.length);
  useEffect(() => {
    const more = pages.length > count.current;
    count.current = pages.length;
    // The newest one is at the end, next to the camera.
    if (more) row.current?.scrollTo({ left: row.current.scrollWidth, top: row.current.scrollHeight, behavior: 'smooth' });
  }, [pages.length]);

  return (
    <ol ref={row} role="list" className="strip" aria-label="Pages taken">
      {pages.map((page, i) => (
        <Small key={page.id} page={page} number={i + 1} onOpen={() => onOpen(page.id)} onRemove={() => onRemove(page.id)} />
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
  const away = (target: HTMLElement): Way => {
    const upright = getComputedStyle(target.closest('.strip')!).flexDirection === 'column';
    return upright ? 'left' : 'up';
  };
  const swipe = useSwipe({
    ways: (target) => [away(target)],
    enough: ENOUGH,
    onMove: (way, distance, target) => {
      const by = distance > ENOUGH ? ENOUGH + 40 + resist(distance - ENOUGH) / 2 : distance;
      target.style.transform = way === 'left' ? `translateX(${-by}px)` : `translateY(${-by}px)`;
      target.dataset.loose = distance > ENOUGH ? 'yes' : 'no';
    },
    onEnd: (way, target) => {
      delete target.dataset.loose;
      target.style.transform = '';
      if (way) onRemove();
    },
  });
  return (
    <li className="strip__page" data-page={page.id}>
      <button type="button" className="strip__sheet" aria-label={`Open page ${number}${page.failed ? ', which failed' : ''}`} onClick={onOpen} {...swipe}>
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
