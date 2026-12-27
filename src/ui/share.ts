/** Whether this browser can hand a file to other apps. Firefox and some desktop browsers can't. */
export function canShare(file: File): boolean {
  try {
    return !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * Opens the system's share sheet with the file and nothing else: an iPhone would send a title or text
 * along as a message of its own. Must be called straight from a tap, with the file already made.
 */
export async function share(file: File): Promise<'shared' | 'dismissed' | 'failed'> {
  try {
    await navigator.share({ files: [file] });
    return 'shared';
  } catch (error) {
    const { name } = error as DOMException;
    // Closing the sheet is a choice, not an error. So is tapping again while it is open.
    return name === 'AbortError' || name === 'InvalidStateError' ? 'dismissed' : 'failed';
  }
}
