import { SCHEDULE_RADIAL_GESTURE_START } from '../lib/scheduleRadialGesture';
import { useEffect, useRef } from 'react';

/** End a gesture when the browser can no longer reliably deliver its release. */
export function useTimelineDragCancellation(cancelDrag: () => void, onMultitouch?: () => void) {
  const cancelDragRef = useRef(cancelDrag);
  const onMultitouchRef = useRef(onMultitouch);
  cancelDragRef.current = cancelDrag;
  onMultitouchRef.current = onMultitouch;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const cancel = () => cancelDragRef.current();
    const cancelWhenHidden = () => {
      if (document.visibilityState === 'hidden') cancel();
    };
    const cancelMultitouch = (event: TouchEvent) => {
      if (event.touches.length === 1) return;
      cancel();
      if (event.touches.length > 1) onMultitouchRef.current?.();
    };
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };

    window.addEventListener(SCHEDULE_RADIAL_GESTURE_START, cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('touchstart', cancelMultitouch, { capture: true, passive: true });
    document.addEventListener('visibilitychange', cancelWhenHidden);
    document.addEventListener('keydown', cancelOnEscape);
    return () => {
      window.removeEventListener(SCHEDULE_RADIAL_GESTURE_START, cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('touchstart', cancelMultitouch, true);
      document.removeEventListener('visibilitychange', cancelWhenHidden);
      document.removeEventListener('keydown', cancelOnEscape);
    };
  }, []);
}
