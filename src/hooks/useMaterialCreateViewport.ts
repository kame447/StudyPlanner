import { useLayoutEffect, type RefObject } from 'react';

/** Keep only the material-creation sheet above a mobile keyboard. Pinch zoom
 * continues to magnify the existing layout instead of reflowing the form. */
export function useMaterialCreateViewport(ref: RefObject<HTMLElement>, active: boolean): void {
  useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const viewport = window.visualViewport;
    const overlay = ref.current;
    if (!viewport || !overlay) return;
    let lastHeight: string | undefined;
    let lastTop: string | undefined;
    const update = () => {
      if (viewport.scale !== 1 || viewport.height <= 0 || document.visibilityState === 'hidden') return;
      const height = `${viewport.height}px`;
      const top = `${Math.max(0, viewport.offsetTop)}px`;
      if (height !== lastHeight) {
        overlay.style.setProperty('--material-create-viewport-height', height);
        lastHeight = height;
      }
      if (top !== lastTop) {
        overlay.style.setProperty('--material-create-viewport-top', top);
        lastTop = top;
      }
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('pageshow', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('pageshow', update);
      document.removeEventListener('visibilitychange', update);
      overlay.style.removeProperty('--material-create-viewport-height');
      overlay.style.removeProperty('--material-create-viewport-top');
    };
  }, [ref, active]);
}
