import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePrimaryPageSlide } from './usePrimaryPageSlide';

const motion = vi.hoisted(() => ({ level: 'standard', listener: null as null | (() => void) }));
vi.mock('../lib/motionPreference', () => ({
  getMotionLevel: () => motion.level,
  subscribeMotion: (listener: () => void) => { motion.listener = listener; return () => { motion.listener = null; }; },
}));
const never = () => new Promise<never>(() => undefined);
function signal() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const changed = new Set<() => void>();
const viewportResized = new Set<() => void>();
const route = (ready = true) => ({
  isConnected: true, closest: () => ready ? null : {},
  getBoundingClientRect: () => ({ width: 400, height: 640 }),
});
const chrome = (top: number, bottom: number) => ({
  ...route(), getBoundingClientRect: () => ({ top, bottom, width: 400, height: bottom - top }),
});
let main: ReturnType<typeof mockMain>;
let root: { dataset: Record<string, string>; style: {setProperty: (key: string, value: string) => void; removeProperty: (key: string) => void}; clientHeight: number };
let properties: Map<string, string>;
let doc: { documentElement: typeof root; visibilityState: string; querySelector: () => typeof main; querySelectorAll: () => unknown[]; activeElement: null; startViewTransition?: (fn: () => void | Promise<void>) => unknown };
let renderer: ReactTestRenderer;
let run: ReturnType<typeof usePrimaryPageSlide>;
function mockMain() {
  return {
    ...route(),
    dataset: { primaryPage: 'home' } as Record<string, string>,
    scrollTop: 0,
    animate: vi.fn(() => ({ finished: Promise.resolve(), startTime: null, cancel: vi.fn() })),
    loaded: true,
    showSkeleton: false,
    parentElement: { querySelector: (selector: string) => selector.includes('header') ? chrome(0, 58) : chrome(744, 820) },
    querySelectorAll(selector: string) {
      if (selector === '.route-skeleton') return this.showSkeleton ? [{closest: () => null, getClientRects: () => [{}]}] : [];
      return [route(this.loaded)];
    },
  };
}
function createFlight() {
  const flights: Array<{
    fn: () => void | Promise<void>; ready: ReturnType<typeof signal>; finished: ReturnType<typeof signal>;
    skipTransition: ReturnType<typeof vi.fn>;
  }> = [];
  doc.startViewTransition = (fn) => {
    const ready = signal(), finished = signal(), skipTransition = vi.fn();
    flights.push({ fn, ready, finished, skipTransition });
    return { ready: ready.promise, updateCallbackDone: never(), finished: finished.promise, skipTransition };
  };
  return flights;
}
function arrive(target: string, loaded = true) {
  main.dataset.primaryPage = target;
  main.loaded = loaded;
  for (const callback of [...changed]) callback();
}
beforeEach(() => {
  vi.useFakeTimers();
  main = mockMain();
  properties = new Map();
  root = { clientHeight: 820, dataset: {}, style: {
    setProperty: (key, value) => { properties.set(key, value); },
    removeProperty: key => { properties.delete(key); },
  } };
  doc = { documentElement: root, visibilityState: 'visible', querySelector: () => main, querySelectorAll: () => [], activeElement: null };
  vi.stubGlobal('window', { scrollX: 0, scrollY: 0, setTimeout, clearTimeout,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
    cancelAnimationFrame: clearTimeout,
    getComputedStyle: () => ({ visibility: 'visible' }),
    addEventListener: (event: string, callback: () => void) => { if (event === 'resize') viewportResized.add(callback); },
    removeEventListener: (event: string, callback: () => void) => { if (event === 'resize') viewportResized.delete(callback); },
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('MutationObserver', class {
    constructor(private callback: () => void) {}
    observe() { changed.add(this.callback); }
    disconnect() { changed.delete(this.callback); }
  });
  motion.level = 'standard';
  function Probe() { run = usePrimaryPageSlide(); return null; }
  act(() => { renderer = create(<Probe />); });
});
afterEach(() => {
  act(() => renderer.unmount());
  expect(changed.size).toBe(0);
  expect(viewportResized.size).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('sets direction/chrome geometry only for real changes and waits for the painted target', async () => {
  const [from, to] = ['home', 'bookshelf'] as const;
  const flights = createFlight(), navigate = vi.fn(() => arrive(to, false));
  run(from, to, navigate);
  expect(navigate).not.toHaveBeenCalled();
  expect(root.dataset.primaryPageSlide).toBe('right');
  expect(Object.fromEntries(properties)).toEqual({ '--primary-page-slide-top': '58px', '--primary-page-slide-bottom': '76px', '--primary-page-slide-duration': '300ms' });
  expect(main.dataset).toHaveProperty('primaryRouteOpaque');
  const f = flights[0];
  let settled = false;
  const result = Promise.resolve(f.fn()).then(() => { settled = true; });
  await Promise.resolve();
  expect(navigate).toHaveBeenCalledOnce();
  expect(settled).toBe(false);
  arrive(to);
  await result;
  f.ready.resolve();
  await Promise.resolve();
  expect(main.animate).toHaveBeenCalledOnce();
  expect(main.dataset).toHaveProperty('primarySlideLive');
  f.finished.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.dataset).not.toHaveProperty('primaryPageSlide');
  expect(properties.size).toBe(0);
  expect(main.dataset).toHaveProperty('primaryRouteOpaque');
  arrive('timetable');
  expect(main.dataset).not.toHaveProperty('primaryRouteOpaque');
});
it('ends a cold transition without waiting for the network or navigating twice', async () => {
  const flights = createFlight(), navigate = vi.fn(() => arrive('schedule', false));
  run('home', 'schedule', navigate);
  expect(root.dataset.primaryPageSlide).toBe('left');
  const f = flights[0];
  const pending = f.fn();
  vi.advanceTimersByTime(75);
  await pending;
  expect(f.skipTransition).toHaveBeenCalledOnce();
  expect(root.dataset).not.toHaveProperty('primaryPageSlide');
  expect(navigate).toHaveBeenCalledOnce();
  expect(main.dataset).toHaveProperty('primaryRouteOpaque');
});
it('cancels older clicks, never replays them, and reacts to preference changes', async () => {
  const flights = createFlight();
  const old = vi.fn(), latest = vi.fn(() => arrive('timetable'));
  run('home', 'schedule', old);
  run('home', 'timetable', latest);
  expect(properties.get('--primary-page-slide-duration')).toBe('360ms');
  expect(flights[0].skipTransition).toHaveBeenCalledOnce();
  await flights[0].fn();
  expect(old).not.toHaveBeenCalled();
  motion.level = 'reduced';
  motion.listener?.();
  expect(flights[1].skipTransition).toHaveBeenCalledOnce();
  expect(latest).toHaveBeenCalledOnce();
  await flights[1].fn();
  expect(latest).toHaveBeenCalledOnce();
  expect(properties.size).toBe(0);
});
it('dismisses obsolete viewport snapshots without dropping or replaying the intended route', async () => {
  const flights = createFlight(), navigate = vi.fn(() => arrive('schedule'));
  run('home', 'schedule', navigate);
  expect(viewportResized.size).toBe(1);
  for (const listener of [...viewportResized]) listener();
  expect(flights[0].skipTransition).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledOnce();
  await flights[0].fn();
  expect(navigate).toHaveBeenCalledOnce();
  expect(properties.size).toBe(0);
  expect(viewportResized.size).toBe(0);
});
it('keeps the selected page when its tab is pressed before an older departure commits', async () => {
  const flights = createFlight(), old = vi.fn(), retap = vi.fn();
  run('home', 'schedule', old);
  run('home', 'home', retap);
  expect(flights).toHaveLength(1);
  expect(flights[0].skipTransition).toHaveBeenCalledOnce();
  expect(retap).toHaveBeenCalledOnce();
  await flights[0].fn();
  expect(old).not.toHaveBeenCalled();
});
it.each(['reduced', 'off', 'unsupported', 'hidden', 'scrolled', 'keyboard', 'modal'] as const)(
  'uses immediate ordinary navigation without a transition: %s',
  (reason) => {
    const flights = createFlight();
    if (reason === 'reduced' || reason === 'off') motion.level = reason;
    if (reason === 'unsupported') delete doc.startViewTransition;
    if (reason === 'hidden') doc.visibilityState = 'hidden';
    if (reason === 'scrolled') main.scrollTop = 44;
    if (reason === 'keyboard') Object.assign(window, { visualViewport: { scale: 1, offsetTop: 0, offsetLeft: 0, height: 500 } });
    if (reason === 'modal') doc.querySelectorAll = () => [route()];
    const navigate = vi.fn();
    run('home', 'bookshelf', navigate);
    expect(navigate).toHaveBeenCalledOnce();
    expect(flights).toHaveLength(0);
    expect(root.dataset).not.toHaveProperty('primaryPageSlide');
    expect(main.dataset).toHaveProperty('primaryRouteOpaque');
  },
);
it('directs navigation once even when native capture fails before its callback', async () => {
  const flights = createFlight(), navigate = vi.fn();
  run('home', 'bookshelf', navigate);
  expect(navigate).not.toHaveBeenCalled();
  flights[0].ready.reject(new Error('Capture failed'));
  await vi.advanceTimersByTimeAsync(0);
  expect(navigate).toHaveBeenCalledOnce();
  await flights[0].fn();
  expect(navigate).toHaveBeenCalledOnce();
  expect(root.dataset).not.toHaveProperty('primaryPageSlide');
});


it('gives a mounted loading view a direct handoff and never animates the later ready view', async () => {
  const flights = createFlight();
  const navigate = vi.fn(() => arrive('timetable', false));
  run('home', 'timetable', navigate);
  const pending = flights[0].fn();
  main.showSkeleton = true;
  arrive('timetable', false);
  await vi.advanceTimersByTimeAsync(16);
  await pending;
  expect(flights[0].skipTransition).toHaveBeenCalledOnce();
  expect(root.dataset.primaryPageSlide).toBeUndefined();
  expect(main.dataset.primarySlideLive).toBeUndefined();
  main.showSkeleton = false;
  arrive('timetable', true);
  flights[0].ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(main.animate).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledOnce();
});


it('still slides if a cached destination is ready before a loading frame', async () => {
  const flights = createFlight();
  run('home', 'timetable', () => arrive('timetable', false));
  const pending = flights[0].fn();
  main.showSkeleton = true;
  arrive('timetable', false);
  main.showSkeleton = false;
  arrive('timetable');
  await pending;
  flights[0].ready.resolve();
  await vi.advanceTimersByTimeAsync(16);
  expect(flights[0].skipTransition).not.toHaveBeenCalled();
  expect(main.animate).toHaveBeenCalledOnce();
});
