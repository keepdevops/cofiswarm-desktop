import { useEffect, useRef } from 'react';

/**
 * While `active`, Escape calls onDismiss and focus sits inside the dialog; focus
 * returns to the element that opened it. Attach the returned ref to the dialog
 * element, which needs tabIndex={-1} to take focus.
 */
export default function useDialogDismiss(active, onDismiss) {
  const dialogRef = useRef(null);
  const latestDismiss = useRef(onDismiss);
  latestDismiss.current = onDismiss;

  useEffect(() => {
    if (!active) return undefined;
    const opener = document.activeElement;
    dialogRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') latestDismiss.current?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus?.();
    };
  }, [active]);

  return dialogRef;
}
