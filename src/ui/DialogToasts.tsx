import { ToastView, useToasts, type ToastItem } from '@glitchful-dev/ds-ui';
import { useEffect, useState } from 'react';

const SHOWN = 7000;

/**
 * Messages inside a full-screen dialog, which covers the ones of the page. They leave after a moment, because
 * there is a picture under them, and are still on the page when the dialog closes.
 */
export function DialogToasts() {
  const toasts = useToasts();
  const newest = toasts.at(-1);
  const [passed, setPassed] = useState<ToastItem | undefined>(newest); // Not those from before the dialog opened.
  useEffect(() => {
    if (!newest) return;
    const timer = setTimeout(() => setPassed(newest), SHOWN);
    return () => clearTimeout(timer);
  }, [newest]);
  return (
    <div className="dialog-toasts" role="status">
      {newest && newest !== passed && <ToastView item={newest} />}
    </div>
  );
}
