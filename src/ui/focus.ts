/**
 * Puts keyboard focus somewhere useful after the control that had it went away or was switched off.
 * Does nothing when the person is already somewhere else.
 */
export function rescueFocus(find: () => HTMLElement | null | undefined) {
  requestAnimationFrame(() => {
    const at = document.activeElement;
    if (at && at !== document.body && !(at as HTMLButtonElement).disabled) return;
    find()?.focus({ preventScroll: true });
  });
}

/** The browse button of the tool on screen: the way in when nothing is open. */
export const browseButton = () => document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) .ds-dropzone__browse');
