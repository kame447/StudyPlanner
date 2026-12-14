import { useCallback, useEffect, useRef } from 'react';
import type { PrimaryNavItem } from '../components/PrimaryBottomNav';
import { getMotionLevel, subscribeMotion } from '../lib/motionPreference';

const PAGE_ORDER: readonly PrimaryNavItem[] = ['ai-planning', 'schedule', 'home', 'bookshelf', 'timetable'];
const PRIMARY_MAIN = '.app-shell:not([hidden]) > main';
const ROOT: Record<PrimaryNavItem, string> = {
  'ai-planning': '.ai-planning-view-shell-v2:not([hidden]) .ai-planning-view:not([hidden])',
  'schedule': '.schedule-month-view',
  'home': '.home-dashboard:not([data-initial-layout-pending])',
  'bookshelf': '.bookshelf-view',
  'timetable': '.timetable-view',
};
const OUTSIDE_ROUTE = '[hidden], [inert], [aria-hidden="true"], .route-skeleton';
const UNSAFE_OVERLAY = '.overlay, [aria-modal="true"], [role="alertdialog"], .ai-chat-drawer-layer, .ai-planning-preview-overlay';
const CSS_TOP = '--primary-page-slide-top';
const CSS_BOTTOM = '--primary-page-slide-bottom';
const CSS_DURATION = '--primary-page-slide-duration';
const MAX_READY_WAIT_MS = 75;
const SLIDE_EASE = 'cubic-bezier(.34,.08,.32,1)';

type Transition = {
  ready: Promise<unknown>;
  finished: Promise<unknown>;
  updateCallbackDone: Promise<unknown>;
  skipTransition: () => void;
};
type TransitionDocument = Omit<Document, 'startViewTransition'> & {
  startViewTransition?: (update: () => void | Promise<void>) => Transition;
};

function paintedBox(node: Element | null | undefined): DOMRect | null {
  if (!node || !node.isConnected || node.closest(OUTSIDE_ROUTE)) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && window.getComputedStyle(node).visibility === 'visible' ? box : null;
}

function targetLoading(main: HTMLElement, target: PrimaryNavItem): boolean {
  return main.dataset.primaryPage === target &&
    [...main.querySelectorAll('.route-skeleton')].some(node =>
      !node.closest('[hidden], [inert]') && node.getClientRects().length > 0);
}

function targetReady(main: HTMLElement, target: PrimaryNavItem): boolean {
  return main.dataset.primaryPage === target &&
    [...main.querySelectorAll(ROOT[target])].some(route => Boolean(paintedBox(route)));
}

function slideBounds(main: HTMLElement, source: PrimaryNavItem) {
  if (document.visibilityState === 'hidden' || getMotionLevel() !== 'standard' || !targetReady(main, source)) return null;
  if (Math.abs(window.scrollY) > 1 || Math.abs(main.scrollTop) > 1 || window.scrollX !== 0) return null;
  const focus = document.activeElement;
  if (focus instanceof HTMLElement && (focus.isContentEditable || focus.matches('input, textarea, select'))) return null;
  const viewport = window.visualViewport;
  const height = document.documentElement.clientHeight;
  if (viewport && (Math.abs(viewport.scale - 1) > 0.01 || Math.abs(viewport.offsetTop) > 1 ||
      Math.abs(viewport.offsetLeft) > 1 || height - viewport.height > 24)) return null;
  const shell = main.parentElement;
  if ([...document.querySelectorAll(UNSAFE_OVERLAY)].some(node => Boolean(paintedBox(node)))) return null;
  const header = paintedBox(shell?.querySelector(':scope > .primary-app-header'));
  const footer = paintedBox(shell?.querySelector(':scope > .primary-bottom-nav'));
  if (!header || !footer || header.bottom < 0 || footer.top <= header.bottom || footer.top > height) return null;
  return { top: Math.ceil(header.bottom), bottom: Math.ceil(height - footer.top) };
}

/** Stop suppressing the old route fade when this primary route is left. */
function markOpaque(main: HTMLElement, target: PrimaryNavItem): () => void {
  main.dataset.primaryRouteOpaque = '';
  let arrived = main.dataset.primaryPage === target;
  const check = () => {
    const current = main.dataset.primaryPage === target;
    if (arrived && !current) clear();
    else arrived ||= current;
  };
  const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(check);
  const clear = () => { observer?.disconnect(); delete main.dataset.primaryRouteOpaque; };
  observer?.observe(main, { attributes: true, attributeFilter: ['data-primary-page'] });
  return clear;
}

export function usePrimaryPageSlide(): (from: PrimaryNavItem, to: PrimaryNavItem, navigate: () => void) => void {
  const generation = useRef(0);
  const flight = useRef<{ stop: () => void; navigate: () => void } | null>(null);
  const clearOpacity = useRef<(() => void) | null>(null);
  useEffect(() => {
    const stopMotion = subscribeMotion(() => {
      if (getMotionLevel() !== 'standard') {
        const active = flight.current;
        active?.stop();
        active?.navigate(); // The browser may not have called the update yet.
      }
    });
    return () => {
      ++generation.current;
      flight.current?.stop();
      clearOpacity.current?.();
      stopMotion();
    };
  }, []);

  return useCallback((from, to, navigate) => {
    if (typeof document === 'undefined' || typeof window === 'undefined' || typeof document.querySelector !== 'function') {
      navigate();
      return;
    }
    const id = ++generation.current;
    const pending = flight.current;
    pending?.stop();
    if (from === to) {
      // The earlier navigation may not have committed yet. Pressing the tab
      // still on-screen must cancel that older intent, not let it open later.
      if (pending) {
        clearOpacity.current?.();
        const main = document.querySelector<HTMLElement>(PRIMARY_MAIN);
        clearOpacity.current = main ? markOpaque(main, to) : null;
      }
      navigate();
      return;
    }
    clearOpacity.current?.();
    clearOpacity.current = null;

    let navigated = false;
    const commit = () => {
      if (navigated || generation.current !== id) return;
      navigated = true;
      navigate();
    };
    const doc = document as TransitionDocument;
    const mainElement = doc.querySelector<HTMLElement>(PRIMARY_MAIN);
    if (!mainElement) { commit(); return; }
    const main: HTMLElement = mainElement;
    clearOpacity.current = markOpaque(main, to);
    const native = doc.startViewTransition;
    const bounds = typeof native === 'function' && typeof main.animate === 'function' ? slideBounds(main, from) : null;
    if (!native || !bounds) { commit(); return; }

    const root = doc.documentElement;
    const steps = PAGE_ORDER.indexOf(to) - PAGE_ORDER.indexOf(from);
    const forwards = steps > 0;
    const duration = Math.abs(steps) > 1 ? 360 : 300;
    root.dataset.primaryPageSlide = forwards ? 'right' : 'left';
    root.style.setProperty(CSS_DURATION, `${duration}ms`);
    root.style.setProperty(CSS_TOP, `${bounds.top}px`);
    root.style.setProperty(CSS_BOTTOM, `${bounds.bottom}px`);

    let transition: Transition | null = null;
    let incoming: Animation | null = null;
    let cancelWait: (() => void) | null = null;
    let stopped = false;
    const viewport = window.visualViewport;
    const abandonOnResize = () => {
      stop();
      commit();
    };
    const clearDirection = () => {
      if (flight.current !== active) return;
      flight.current = null;
      window.removeEventListener?.('resize', abandonOnResize);
      viewport?.removeEventListener?.('resize', abandonOnResize);
      incoming?.cancel();
      delete root.dataset.primaryPageSlide;
      delete main.dataset.primarySlideLive;
      root.style.removeProperty(CSS_TOP);
      root.style.removeProperty(CSS_BOTTOM);
      root.style.removeProperty(CSS_DURATION);
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      cancelWait?.();
      transition?.skipTransition();
      clearDirection();
    };
    const active = { stop, navigate: commit };
    flight.current = active;
    // The old pixels and the frame clipping geometry belong to the old
    // viewport. Keep the selected route but discard the slide on resizes.
    window.addEventListener?.('resize', abandonOnResize);
    viewport?.addEventListener?.('resize', abandonOnResize);
    const update = () => {
      // Retain only the departing pixels in the native transition. Capturing
      // the incoming route would suppress hit testing throughout the slide.
      if (!stopped && generation.current === id) main.dataset.primarySlideLive = '';
      commit();
      if (stopped || generation.current !== id || targetReady(main, to)) return;
      return new Promise<void>(resolve => {
        const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(check);
        let loadingFrame: number | null = null;
        const timer = window.setTimeout(() => {
          finish();
          stop(); // Let the existing cold-route skeleton / error present normally.
        }, MAX_READY_WAIT_MS);
        function finish() {
          window.clearTimeout(timer);
          if (loadingFrame !== null) window.cancelAnimationFrame(loadingFrame);
          observer?.disconnect();
          cancelWait = null;
          resolve();
        }
        function check() {
          if (targetReady(main, to)) { finish(); return; }
          // React may mount its fallback for a very short cached import. Give
          // it until the next frame; a loading view that persists then owns
          // the handoff, and its eventual real content must not slide again.
          if (loadingFrame === null && targetLoading(main, to)) {
            loadingFrame = window.requestAnimationFrame(() => {
              loadingFrame = null;
              if (targetReady(main, to)) finish();
              else if (targetLoading(main, to)) { finish(); stop(); }
            });
          }
        }
        cancelWait = finish;
        observer?.observe(main, { attributes: true, childList: true, subtree: true });
        check();
      });
    };

    try {
      transition = native.call(doc, update);
      if (stopped) transition.skipTransition();
      // Native readiness may reject even when the app update is valid.
      const nativeFinished = transition.finished;
      const liveFinished = transition.ready.then(() => {
        if (stopped || flight.current !== active) return;
        incoming = main.animate(
          [{ translate: forwards ? '100%' : '-100%' }, { translate: '0px' }],
          { duration, easing: SLIDE_EASE, fill: 'both' },
        );
        const outgoing = doc.getAnimations?.().find(animation =>
          'animationName' in animation && animation.animationName === 'laplans-primary-page-out-' + (forwards ? 'left' : 'right'));
        if (outgoing?.startTime != null) incoming.startTime = outgoing.startTime;
        return incoming.finished;
      });
      void transition.updateCallbackDone.catch(() => { stop(); });
      void Promise.all([nativeFinished, liveFinished]).then(clearDirection, () => { stop(); commit(); });
    } catch {
      stop();
      commit();
    }
  }, []);
}
