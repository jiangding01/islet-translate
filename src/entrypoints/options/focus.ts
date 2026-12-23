import { type RefObject, useEffect, useRef } from 'react';

// Where the focus goes when the button that has it leaves the page or turns disabled (batch E).

/** Moves the focus on from `from`, or from nowhere; one that has gone elsewhere stays there. */
export function moveFocus(from: HTMLElement | null, to: HTMLElement | null) {
  const active = document.activeElement;
  if (!active || active === document.body || active === from) to?.focus();
}

/**
 * For a button replaced by its confirmation in place: the focus goes to Cancel when it is asked,
 * and back to the button (or `fallback`, when the button is disabled by then) once it is over.
 */
export function useConfirmFocus(
  confirming: boolean,
  cancel: RefObject<HTMLButtonElement | null>,
  button: RefObject<HTMLButtonElement | null>,
  fallback?: RefObject<HTMLElement | null>,
) {
  const shown = useRef(confirming);
  useEffect(() => {
    // Not on mount: opening the page takes no focus.
    if (shown.current === confirming) return;
    shown.current = confirming;
    const next = (confirming ? cancel : button).current;
    moveFocus(null, next && !next.disabled ? next : (fallback?.current ?? null));
  }, [confirming, cancel, button, fallback]);
}
