import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true';
}

/** Give a keyboard-opened dialog an anchor without activating a text control. */
export function focusKeyboardDialogHost(host: HTMLDivElement | null, keyboardOpened: boolean): void {
  if (!keyboardOpened || !host?.isConnected || host.tagName !== 'DIV' ||
      host.getAttribute('role') !== 'dialog' || host.tabIndex !== -1 ||
      host.isContentEditable || !isVisible(host)) return;
  host.focus({ preventScroll: true });
}

export function useDialogFocus<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
  {
    requireHostOnOpen = false,
    keyboardLauncher = null,
    returnViaParentHost = null,
    skipKeyboardRestoreRef,
  }: {
    requireHostOnOpen?: boolean;
    keyboardLauncher?: HTMLButtonElement | null;
    returnViaParentHost?: HTMLElement | null;
    skipKeyboardRestoreRef?: RefObject<boolean>;
  } = {},
) {
  const dialogRef = useRef<T | null>(null);
  const initialFocusRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const returnFocusFrameRef = useRef<number | null>(null);
  const keyboardFocusGeneration = useRef(0);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    // Retain late-host behavior by default. A dialog which guarantees that
    // its open state and host commit together can require that host.
    const hostAtOpen = dialogRef.current;
    if (requireHostOnOpen && !hostAtOpen) return undefined;
    const openedGeneration = ++keyboardFocusGeneration.current;

    if (returnFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(returnFocusFrameRef.current);
      returnFocusFrameRef.current = null;
    }
    // Some browsers move activeElement during activation of a native button.
    // A keyboard launcher's event target is more reliable than the commit-time activeElement.
    if (keyboardLauncher) {
      previousFocusRef.current = keyboardLauncher;
    } else if (!dialogRef.current?.contains(document.activeElement)) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    // Own focus before the visible dialog can be followed by history navigation.
    const target = initialFocusRef.current ?? dialogRef.current;
    if (target && isVisible(target)) target.focus();

    function handleKeyDown(event: KeyboardEvent) {
      const dialog = dialogRef.current;
      // A retained screen may be hidden while another full-screen surface is open.
      if (!dialog || !isVisible(dialog)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter(isVisible);

      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === dialog || active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const previousFocus = previousFocusRef.current;
      const focusAtClose = document.activeElement;
      if (keyboardLauncher) {
        // Restore after this DOM commit, without depending on a paint callback.
        // WebKit may postpone one long enough for a newer dialog to have closed.
        if (skipKeyboardRestoreRef?.current) return;
        window.queueMicrotask(() => {
          if (keyboardFocusGeneration.current !== openedGeneration || skipKeyboardRestoreRef?.current) return;
          const active = document.activeElement;
          const inClosingContext = (element: Element | null) =>
            element === null || element === document.body || element === document.documentElement ||
            element === keyboardLauncher || element === returnViaParentHost ||
            hostAtOpen?.contains(element);
          if (!inClosingContext(focusAtClose) || !inClosingContext(active)) return;
          if (active !== keyboardLauncher && keyboardLauncher.isConnected && !keyboardLauncher.disabled &&
              isVisible(keyboardLauncher)) keyboardLauncher.focus({ preventScroll: true });
        });
        return;
      }
      returnFocusFrameRef.current = window.requestAnimationFrame(() => {
        returnFocusFrameRef.current = null;
        // A newer dialog or deliberate user focus wins over an old cleanup.
        const active = document.activeElement;
        if (active !== focusAtClose && active !== document.body) return;
        if (previousFocus?.isConnected && isVisible(previousFocus)) previousFocus.focus();
      });
    };
  }, [open, requireHostOnOpen, keyboardLauncher, returnViaParentHost, skipKeyboardRestoreRef]);

  return { dialogRef, initialFocusRef };
}

// Opt in only on dialogs that must include their enabled controls even when
// the browser's native Tab order skips buttons. Escape/restoration still use
// the shared dialog-focus lifecycle.
export function handleExplicitDialogTab(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;

  const dialog = event.currentTarget;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
  const index = controls.findIndex((control) => control === document.activeElement);
  const direction = event.shiftKey ? -1 : 1;
  const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) :
    (index + direction + controls.length) % controls.length;

  event.preventDefault();
  event.stopPropagation();
  (controls[next] ?? dialog).focus();
}
