/** Edits to the page list in the Pages tool. Pure, so that undo is only a list of earlier states. */

export type PageItem = { id: number; rotate: number };

export function rotatePages(pages: PageItem[], selected: Set<number>, by: number): PageItem[] {
  return pages.map((p) => (selected.has(p.id) ? { ...p, rotate: (((p.rotate + by) % 360) + 360) % 360 } : p));
}

export function removePages(pages: PageItem[], selected: Set<number>): PageItem[] {
  return pages.filter((p) => !selected.has(p.id));
}

/** Moves the selected pages one place, each group keeping its order. Pages at the edge stay. */
export function nudgePages(pages: PageItem[], selected: Set<number>, by: -1 | 1): PageItem[] {
  const next = by === 1 ? pages.slice().reverse() : pages.slice();
  for (let i = 1; i < next.length; i++) {
    if (selected.has(next[i].id) && !selected.has(next[i - 1].id)) [next[i - 1], next[i]] = [next[i], next[i - 1]];
  }
  return by === 1 ? next.reverse() : next;
}

/** Moves the selected pages, together, to just before the page now at `target` (or the end). */
export function movePagesTo(pages: PageItem[], selected: Set<number>, target: number): PageItem[] {
  const moving = pages.filter((p) => selected.has(p.id));
  const before = pages.slice(0, target).filter((p) => !selected.has(p.id));
  const after = pages.slice(target).filter((p) => !selected.has(p.id));
  return [...before, ...moving, ...after];
}
