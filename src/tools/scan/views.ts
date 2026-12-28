/*
 * Where someone is in the scanner. Pages lie in a row with the camera at its end: sideways moves along the row,
 * and going back or swiping down closes what is in front, one thing at a time.
 */

/** A page opened from the camera goes back there, and the camera waits behind it. */
export type From = 'pages' | 'camera';

export type View =
  | { at: 'pages' }
  | { at: 'camera' }
  | { at: 'page'; id: string; from: From }
  | { at: 'corners'; id: string; from: From }
  | { at: 'retake'; id: string; from: From };

/** What is right behind a view, and comes forward when it closes. */
export function behind(view: View): View {
  switch (view.at) {
    case 'corners':
    case 'retake':
      return { at: 'page', id: view.id, from: view.from };
    case 'page':
      return { at: view.from };
    default:
      return { at: 'pages' };
  }
}

/** How many times one can go back from here. */
export const depth = (view: View): number => (view.at === 'pages' ? 0 : 1 + depth(behind(view)));

/** Whether the camera is on, in front or behind something. */
export const hasCamera = (view: View) => view.at === 'camera' || view.at === 'retake' || (view.at !== 'pages' && view.from === 'camera');

/**
 * Where to be once pages are gone. The next one in the row takes the place of the one that was open, and after
 * the last page comes the camera, if it is there.
 */
export function afterRemoval(view: View, before: string[], gone: string[]): View {
  if (view.at === 'pages' || view.at === 'camera' || !gone.includes(view.id)) return view;
  const stays = (id: string) => !gone.includes(id);
  const at = before.indexOf(view.id);
  const next = before.slice(at + 1).find(stays);
  if (next) return { at: 'page', id: next, from: view.from };
  if (view.from === 'camera') return { at: 'camera' };
  const previous = before.slice(0, at).findLast(stays);
  return previous ? { at: 'page', id: previous, from: view.from } : { at: 'pages' };
}
