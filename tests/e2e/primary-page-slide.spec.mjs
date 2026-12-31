import { expect, test } from './support/startup-ready.mjs';

const tab = (page, id) => page.getByRole('navigation', { name: '主要ナビゲーション' }).locator(`button[data-nav-item="${id}"]`);
const targets = {
  home: '.home-main > .home-dashboard[aria-label="ホーム"]',
  schedule: 'main.section-stack > .schedule-month-view',
  bookshelf: 'main.section-stack > .bookshelf-view',
  timetable: 'main.section-stack > .timetable-view',
  'ai-planning': '.home-main > .ai-planning-view-shell-v2 > .ai-planning-view:not([hidden])',
};

test.use({ skipStartupVideo: false, skipFirstRunTutorial: false, timezoneId: 'Asia/Tokyo', hasTouch: true });

async function boot(page, motion = 'standard', reducedMotion = 'no-preference', height = 844) {
  await page.setViewportSize({ width: 390, height });
  await page.emulateMedia({ reducedMotion });
  const offsite = [];
  await page.route('**/*', route => {
    if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(route.request().url()).hostname)) return route.fallback();
    offsite.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  await page.addInitScript(motion => {
    const owner = 'primary-slide-synthetic', now = new Date().toISOString();
    localStorage.setItem('studyplanner.users', JSON.stringify([
      { id: owner, email: 'slide@example.test', username: 'Slide fixture', avatar: '', createdAt: now },
    ]));
    localStorage.setItem('studyplanner.session', owner);
    localStorage.setItem(`laplance-first-run-tour-v1:${owner}`, 'done');
    localStorage.setItem('study-planner-motion', motion);
    localStorage.setItem('study-planner-font-preset', 'system');
    localStorage.setItem('studyplanner.plans', JSON.stringify([
      { id: 'slide-plan', seriesId: 'slide-plan', userId: owner, title: 'スライド検証用の学習予定',
        subject: '数学', type: 'study', sourceType: 'manual', date: '2026-08-19', startTime: '14:00',
        endTime: '15:00', memo: '', repeat: 'none', repeatUntil: null, excludedDates: [],
        recurrenceRules: [], createdAt: now, updatedAt: now },
    ]));
    for (const key of ['studyplanner.actuals', 'studyplanner.todos.v1', 'studyplanner.studyMaterials.v1', 'studyplanner.studySubjects.v1']) {
      localStorage.setItem(key, '[]');
    }
    document.addEventListener('ended', event => {
      if (event.target.matches?.('.startup-video video')) {
        window.__primarySlideMedia = { trusted: event.isTrusted, time: event.target.currentTime, duration: event.target.duration };
      }
    }, true);
  }, motion);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const home = page.locator(targets.home);
  await expect(home).toBeVisible({ timeout: 15_000 });
  // Visible is not yet fitted: Home may still be calculating the header's
  // normal responsive height on its first layout frame. Require its actual
  // readiness before recording a stationary-chrome baseline. Do not pin to
  // one pixel height (that would be engine-dependent).
  await expect(home).not.toHaveAttribute('data-initial-layout-pending');
  const media = await page.evaluate(() => window.__primarySlideMedia);
  expect(media?.trusted).toBe(true);
  expect(media.time).toBeCloseTo(5, 1);
  expect(media.duration).toBeCloseTo(5, 1);
  await expect(tab(page, 'home')).toHaveAttribute('aria-current', 'page');
  return offsite;
}

let nextNativeProbeId = 0;
function observesNativeReturn(page, from, to) {
  const size = page.viewportSize();
  return size?.width === 390 && size?.height === 844 && (((from === 'ai-planning' || from === 'schedule' || from === 'timetable') && to === 'home') || (from === 'bookshelf' && to === 'ai-planning'));
}

async function arm(page, from, to, nativeProbeId = null) {
  const observeNative = nativeProbeId !== null;
  await page.evaluate(({ from, to, observeNative, nativeProbeId }) => {
    window.__primarySlideProbe?.stopNativeDiagnostics?.();
    const root = document.documentElement;
    const navbar = document.querySelector('.primary-bottom-nav');
    const header = document.querySelector('.primary-app-header');
    const measure = node => {
      if (!node?.isConnected) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      const css = getComputedStyle(node);
      return { x, y, width, height, opacity: Number(css.opacity), visibility: css.visibility };
    };
    const state = { from, to, frames: [], active: [], departures: [], routes: [], directions: [], input: [],
      baseline: { nav: measure(navbar), header: measure(header) } };
    const diagnoseReturn = (from === 'ai-planning' && to === 'home') || observeNative;
    const diagIds = new WeakMap(); let nextDiagId = 1;
    const diagId = node => { if (!node) return null; if (!diagIds.has(node)) diagIds.set(node, nextDiagId++); return diagIds.get(node); };
    const scalar = value => typeof value === 'number' ? value :
      value && typeof value.value === 'number' ? { value: value.value, unit: value.unit ?? null } : null;
    const stamp = () => ({ now: performance.now(), timeline: scalar(document.timeline?.currentTime) });
    const diagEvents = [], diagViewport = window.visualViewport;
    let diagAfterMotion = 0;
    if (diagnoseReturn) { state.diagnosticEvents = diagEvents; state.diagnosticEventsTruncated = false; }
    const addEvent = event => {
      if (diagEvents.length < 400) diagEvents.push({ ...stamp(), ...event });
      else state.diagnosticEventsTruncated = true;
    };
    const diagObserver = diagnoseReturn ? new MutationObserver(entries => {
      for (const e of entries) addEvent({ type: 'attribute', name: e.attributeName,
        targetId: diagId(e.target), oldValue: e.oldValue, callbackValue: e.target.getAttribute(e.attributeName) });
    }) : null;
    diagObserver?.observe(root, { subtree: true, attributes: true, attributeOldValue: true,
      attributeFilter: ['data-primary-page-slide', 'data-primary-slide-live', 'data-primary-page', 'data-initial-layout-pending'] });
    const onResize = () => addEvent({ type: 'window-resize' });
    const onViewportResize = () => addEvent({ type: 'visual-viewport-resize' });
    const onVisibility = () => addEvent({ type: 'visibility', visibility: document.visibilityState });
    if (diagnoseReturn) {
      window.addEventListener('resize', onResize, { passive: true });
      diagViewport?.addEventListener('resize', onViewportResize, { passive: true });
      document.addEventListener('visibilitychange', onVisibility);
    }
    let stopNativeDiagnostics = () => {};
    if (observeNative) {
      let recording = true, observed = false;
      const mark = type => { try { if (recording) addEvent({ type }); } catch { /* diagnostic only */ } };
      let restoreIncoming = () => {};
      let restoreSkip = () => {};
      let restoreReadyTimers = () => {};
      let firingReadyTimer = null;
      const observeReadyTimersDuringUpdate = () => {
        'use strict';
        // Only timers armed by this native update are candidates; delay alone does not identify the product call.
        const setDescriptor = Object.getOwnPropertyDescriptor(window, 'setTimeout');
        const clearDescriptor = Object.getOwnPropertyDescriptor(window, 'clearTimeout');
        const oldSet = window.setTimeout, oldClear = window.clearTimeout;
        if ([setDescriptor, clearDescriptor].some(d => d && (!('value' in d) || !d.writable)) ||
            typeof oldSet !== 'function' || typeof oldClear !== 'function') {
          mark('diagnostic-ready-timer-unavailable'); return () => {};
        }
        const active = new Map(), owned = new Set();
        let collecting = true, enabled = true, nextId = 0;
        const noteTimer = (type, timerId, duringFire = false) => {
          try { if (recording && enabled) addEvent({ type, timerId, duringFire }); } catch { /* diagnostic only */ }
        };
        const restoreDescriptor = (name, previous, wrapper) => {
          if (!owned.has(name)) return;
          owned.delete(name);
          try {
            if (Object.getOwnPropertyDescriptor(window, name)?.value !== wrapper) { mark('diagnostic-ready-timer-ownership-lost'); return; }
            if (previous) Object.defineProperty(window, name, previous);
            else delete window[name];
          } catch { mark('diagnostic-ready-timer-restore-unavailable'); }
        };
        const maybeRestoreClear = () => {
          if (!collecting && active.size === 0) restoreDescriptor('clearTimeout', clearDescriptor, clearAndObserve);
        };
        function setAndObserve(...timerArgs) {
          if (!collecting || !enabled || this !== window || typeof timerArgs[0] !== 'function' || timerArgs[1] !== 75)
            return Reflect.apply(oldSet, this, timerArgs);
          if (nextId >= 16) { mark('diagnostic-ready-timer-overflow'); return Reflect.apply(oldSet, this, timerArgs); }
          const id = ++nextId;
          const originalCallback = timerArgs[0];
          let handle;
          timerArgs[0] = function (...callbackArgs) {
            if (!enabled) return Reflect.apply(originalCallback, this, callbackArgs);
            const previous = firingReadyTimer;
            firingReadyTimer = id;
            noteTimer('ready-timer-fire', id);
            try { return Reflect.apply(originalCallback, this, callbackArgs); }
            finally {
              firingReadyTimer = previous;
              if (active.get(handle) === id) active.delete(handle);
              maybeRestoreClear();
            }
          };
          handle = Reflect.apply(oldSet, this, timerArgs);
          active.set(handle, id);
          noteTimer('ready-timer-armed', id);
          return handle;
        }
        function clearAndObserve(...timerArgs) {
          const id = this === window ? active.get(timerArgs[0]) : undefined;
          const result = Reflect.apply(oldClear, this, timerArgs);
          if (id !== undefined) {
            noteTimer('ready-timer-clear', id, firingReadyTimer === id);
            active.delete(timerArgs[0]);
            maybeRestoreClear();
          }
          return result;
        }
        const finishScope = () => {
          collecting = false;
          restoreDescriptor('setTimeout', setDescriptor, setAndObserve);
          maybeRestoreClear();
        };
        const stop = () => {
          enabled = false; collecting = false; active.clear();
          restoreDescriptor('setTimeout', setDescriptor, setAndObserve);
          restoreDescriptor('clearTimeout', clearDescriptor, clearAndObserve);
        };
        restoreReadyTimers = stop;
        try {
          Object.defineProperty(window, 'clearTimeout', clearDescriptor
            ? { ...clearDescriptor, value: clearAndObserve }
            : { configurable: true, writable: true, value: clearAndObserve });
          owned.add('clearTimeout');
          Object.defineProperty(window, 'setTimeout', setDescriptor
            ? { ...setDescriptor, value: setAndObserve }
            : { configurable: true, writable: true, value: setAndObserve });
          owned.add('setTimeout');
          mark('diagnostic-ready-timer-installed');
          return finishScope;
        } catch { mark('diagnostic-ready-timer-unavailable'); stop(); return () => {}; }
      };
      const observeScheduleHomeSkip = transition => {
        try {
          const descriptor = Object.getOwnPropertyDescriptor(transition, 'skipTransition');
          if (descriptor && (!('value' in descriptor) || !descriptor.writable)) { mark('diagnostic-skip-setup-unavailable'); return; }
          const originalSkip = transition.skipTransition;
          if (typeof originalSkip !== 'function') { mark('diagnostic-skip-setup-unavailable'); return; }
          const restore = () => {
            try {
              if (Object.getOwnPropertyDescriptor(transition, 'skipTransition')?.value !== skipAndObserve) return;
              if (descriptor) Object.defineProperty(transition, 'skipTransition', descriptor);
              else delete transition.skipTransition;
            } catch { mark('diagnostic-skip-restore-unavailable'); }
          };
          restoreSkip = restore;
          function skipAndObserve(...skipArgs) {
            if (this === transition && recording) {
              try {
                const main = document.querySelector('.app-shell:not([hidden]) > main');
                const home = main?.querySelector('.home-dashboard');
                addEvent({ type: 'native-skip-call', page: main?.getAttribute('data-primary-page') ?? null,
                  live: main?.hasAttribute('data-primary-slide-live') ?? false,
                  homePresent: Boolean(home), homePending: home?.hasAttribute('data-initial-layout-pending') ?? null,
                  homeInert: home?.hasAttribute('inert') ?? null, readyTimerCallbackId: firingReadyTimer });
              } catch { mark('diagnostic-skip-snapshot-unavailable'); }
            }
            try { return Reflect.apply(originalSkip, this, skipArgs); }
            catch (error) { mark('native-skip-threw'); throw error; }
            finally { if (this === transition) restore(); }
          }
          Object.defineProperty(transition, 'skipTransition', descriptor
            ? { ...descriptor, value: skipAndObserve }
            : { configurable: true, writable: true, value: skipAndObserve });
          mark('native-skip-observer-installed');
        } catch { mark('diagnostic-skip-setup-unavailable'); restoreSkip(); }
      };
      const observeHomeIncoming = () => {
        try {
          const main = document.querySelector('.app-shell:not([hidden]) > main');
          if (!main) return;
          const descriptor = Object.getOwnPropertyDescriptor(main, 'animate');
          if (descriptor && (!('value' in descriptor) || !descriptor.writable)) return;
          const originalAnimate = main.animate;
          if (typeof originalAnimate !== 'function') return;
          let observedIncoming = false;
          const restore = () => {
            try {
              if (Object.getOwnPropertyDescriptor(main, 'animate')?.value !== animateAndObserve) return;
              if (descriptor) Object.defineProperty(main, 'animate', descriptor);
              else delete main.animate;
            } catch { mark('diagnostic-incoming-restore-unavailable'); }
          };
          restoreIncoming = restore;
          function animateAndObserve(...animateArgs) {
            let matchesIncoming = false;
            try {
              const frames = animateArgs[0];
              matchesIncoming = !observedIncoming && this === main &&
                root.hasAttribute('data-primary-page-slide') && main.hasAttribute('data-primary-slide-live') &&
                Array.isArray(frames) && frames.length === 2 &&
                ['100%', '-100%'].includes(frames[0]?.translate) && frames[1]?.translate === '0px';
            } catch { /* diagnostic only */ }
            if (matchesIncoming) { observedIncoming = true; mark('incoming-animate-call'); }
            let result;
            try { result = Reflect.apply(originalAnimate, this, animateArgs); }
            catch (error) {
              if (matchesIncoming) { mark('incoming-animate-threw'); restore(); }
              throw error;
            }
            if (matchesIncoming) {
              mark('incoming-animate-return');
              restore();
              try {
                for (const key of ['ready', 'finished']) {
                  void result[key].then(() => mark('incoming-' + key + '-resolved'), () => mark('incoming-' + key + '-rejected'));
                }
              } catch { mark('diagnostic-incoming-capture-unavailable'); }
            }
            return result;
          }
          Object.defineProperty(main, 'animate', descriptor
            ? { ...descriptor, value: animateAndObserve }
            : { configurable: true, writable: true, value: animateAndObserve });
        } catch { mark('diagnostic-incoming-setup-unavailable'); restoreIncoming(); }
      };
      try {
        const previousDescriptor = Object.getOwnPropertyDescriptor(document, 'startViewTransition');
        const originalStart = document.startViewTransition;
        const restoreStart = () => {
          try {
            if (document.startViewTransition !== startAndObserve) return;
            if (previousDescriptor) Object.defineProperty(document, 'startViewTransition', previousDescriptor);
            else delete document.startViewTransition;
            mark('native-observer-restored');
          } catch { mark('diagnostic-restore-unavailable'); }
        };
        function startAndObserve(...args) {
          let matches = false;
          try { matches = !observed && root.hasAttribute('data-primary-page-slide'); } catch { /* diagnostic only */ }
          if (matches) { observed = true; mark('native-start'); }
          // Home-only observer: bound callback clock, not proof of the timeout.
          if (matches && to === 'home' && typeof args[0] === 'function') {
            observeHomeIncoming();
            const originalUpdate = args[0];
            args[0] = function (...updateArgs) {
              mark('native-update-enter');
              let finishTimerScope = () => {};
              if (recording && from === 'schedule' && to === 'home') {
                try { finishTimerScope = observeReadyTimersDuringUpdate(); }
                catch { mark('diagnostic-ready-timer-unavailable'); restoreReadyTimers(); }
              }
              let value;
              try { value = Reflect.apply(originalUpdate, this, updateArgs); }
              catch (error) { mark('native-update-threw'); restoreReadyTimers(); throw error; }
              finally { finishTimerScope(); }
              mark(value === undefined ? 'native-update-return-undefined' : 'native-update-return-value');
              return value;
            };
          }
          let result;
          try { result = Reflect.apply(originalStart, this, args); }
          catch (error) {
            if (matches) { mark('native-call-threw'); restoreStart(); restoreIncoming(); restoreReadyTimers(); }
            throw error;
          }
          if (matches) {
            restoreStart();
            if (from === 'schedule' && to === 'home') observeScheduleHomeSkip(result);
            try {
              for (const key of ['updateCallbackDone', 'ready', 'finished']) {
                void result[key].then(() => mark(key + '-resolved'), () => mark(key + '-rejected'));
              }
            } catch { mark('diagnostic-capture-unavailable'); }
          }
          return result;
        }
        stopNativeDiagnostics = () => { observed = true; restoreStart(); restoreIncoming(); restoreSkip(); restoreReadyTimers(); recording = false; };
        if (typeof originalStart === 'function') document.startViewTransition = startAndObserve;
      } catch { mark('diagnostic-setup-unavailable'); stopNativeDiagnostics(); }
    }
    let raf;
    const active = () => [...navbar.querySelectorAll('[aria-current="page"]')].map(el => el.dataset.navItem);
    const route = () => [...document.querySelectorAll('main[data-primary-page]:not([hidden])')].map(el => el.dataset.primaryPage);
    const record = () => {
      state.active.push(active());
      state.routes.push(route());
    };
    const observer = new MutationObserver(entries => {
      for (const entry of entries) {
        if (entry.attributeName === 'aria-current' && entry.oldValue === 'page') state.departures.push(entry.target.dataset.navItem);
        if (entry.attributeName === 'data-primary-page-slide') {
          const val = root.getAttribute('data-primary-page-slide');
          for (const direction of [entry.oldValue, val]) if (direction && !state.directions.includes(direction)) state.directions.push(direction);
        }
      }
      record();
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['aria-current', 'data-primary-page', 'data-primary-page-slide'] });
    const onClick = event => {
      const button = event.target.closest?.('button[data-nav-item]');
      if (button) state.input.push({ id: button.dataset.navItem, trusted: event.isTrusted });
      try { if (button && diagnoseReturn) addEvent({ type: 'nav-click', id: button.dataset.navItem, trusted: event.isTrusted, eventTimeStamp: event.timeStamp }); } catch { /* diagnostic only */ }
    };
    navbar.addEventListener('click', onClick, true);
    const diagnosticClock = () => {
      try {
        const value = performance.now();
        return Number.isFinite(value) ? value : null;
      } catch { return null; }
    };
    function tick(rafTime) {
      const entry = diagnoseReturn ? diagnosticClock() : null;
      const direction = root.getAttribute('data-primary-page-slide');
      const old = getComputedStyle(root, '::view-transition-old(laplans-primary-page)');
      const live = document.querySelector('main[data-primary-slide-live]');
      const overlay = getComputedStyle(root, '::view-transition');
      const measureX = (value, width) => value === 'none' ? 0 : Number.parseFloat(value) * (value.split(' ')[0].endsWith('%') ? width / 100 : 1);
      const liveRect = live?.getBoundingClientRect();
      const width = liveRect?.width ?? 0;
      const incoming = live?.getAnimations().find(animation => animation.effect?.getKeyframes().some(frame => frame.translate));
      state.frames.push({ direction, oldName: old.animationName, newLive: Boolean(incoming),
        oldDuration: old.animationDuration, newDuration: incoming?.effect?.getTiming().duration, oldX: measureX(old.translate, width),
        newX: live ? measureX(getComputedStyle(live).translate, width) : 0, clip: overlay.clipPath, overlayInput: overlay.pointerEvents, nav: measure(navbar),
        header: measure(document.querySelector('.primary-app-header')),
        pendingHomeFit: Boolean(live?.querySelector('.home-dashboard[data-initial-layout-pending]')), opaque: Boolean(document.querySelector('main[data-primary-route-opaque]')) });
      if (diagnoseReturn) {
        const strictEnd = diagnosticClock();
        // Observational only, after the previous frame fields were recorded.
        try {
          const main = document.querySelector('.app-shell:not([hidden]) > main');
          if (direction || live) diagAfterMotion = 6;
          const full = Boolean(direction || live || diagAfterMotion > 0 || state.frames.length <= 3);
          if (!direction && !live && diagAfterMotion > 0) diagAfterMotion--;
          const sample = { ...stamp(), rafTime, mainId: diagId(main), liveId: diagId(live),
            mainPage: main?.dataset.primaryPage ?? null, full,
            homePending: Boolean(main?.querySelector('.home-dashboard[data-initial-layout-pending]')),
            skeletonPresent: Boolean(main?.querySelector('.route-skeleton')) };
          state.frames[state.frames.length - 1].diagnostic = sample;
          const parent = full ? live?.offsetParent : null;
          const viewport = full ? window.visualViewport : null;
          const anim = animation => {
            const timing = animation.effect?.getComputedTiming?.();
            return { id: diagId(animation), name: animation.animationName ?? null,
              currentTime: scalar(animation.currentTime), startTime: scalar(animation.startTime),
              progress: timing?.progress ?? null, playState: animation.playState, pending: animation.pending,
              target: animation.effect?.target === live ? 'live-main' : animation.effect?.target ? 'other' : null };
          };
          if (full) Object.assign(sample, { offsetParentId: diagId(parent),
            liveRectX: liveRect?.x ?? null, liveWidth: liveRect?.width ?? null,
            offsetLeft: live?.offsetLeft ?? null, parentRectX: parent?.getBoundingClientRect().x ?? null,
            clientLeft: parent?.clientLeft ?? null, oldTranslate: old.translate, liveTranslate: live ? getComputedStyle(live).translate : null,
            homePending: Boolean(main?.querySelector('.home-dashboard[data-initial-layout-pending]')),
            routeSkeleton: Boolean(main && [...main.querySelectorAll('.route-skeleton')].some(node =>
              !node.closest('[hidden], [inert]') && node.getClientRects().length > 0)),
            scrollX: window.scrollX, scrollY: window.scrollY, mainScrollTop: main?.scrollTop ?? null,
            viewport: viewport ? { width: viewport.width, height: viewport.height, scale: viewport.scale, offsetLeft: viewport.offsetLeft, offsetTop: viewport.offsetTop } : null,
            incoming: (live?.getAnimations?.() ?? []).map(anim),
            outgoing: (document.getAnimations?.() ?? []).filter(x => String(x.animationName ?? '').startsWith('laplans-primary-page-out-')).map(anim)
          });
        } catch (error) { state.frames[state.frames.length - 1].diagnostic = { unavailable: error?.name ?? 'UnknownError' }; }
        finally {
          const diagEnd = diagnosticClock();
          try {
            const diagnostic = state.frames[state.frames.length - 1].diagnostic;
            if (diagnostic) Object.assign(diagnostic, { entry, strictEnd, diagEnd });
          } catch { /* diagnostic only */ }
        }
      }
      if (state.frames.length < 300) raf = requestAnimationFrame(tick);
    }
    window.__primarySlideProbe = { state, ...(observeNative ? { nativeProbeId } : {}), stopNativeDiagnostics, stop() {
      stopNativeDiagnostics(); observer.disconnect(); cancelAnimationFrame(raf); navbar.removeEventListener('click', onClick, true);
      diagObserver?.disconnect();
      if (diagnoseReturn) {
        window.removeEventListener('resize', onResize);
        diagViewport?.removeEventListener('resize', onViewportResize);
        document.removeEventListener('visibilitychange', onVisibility);
      }
      return state;
    } };
    if (diagnoseReturn) {
      try {
        const timeOrigin = performance.timeOrigin;
        const pageBefore = performance.now();
        const wall = Date.now();
        const pageAfter = performance.now();
        if ([timeOrigin, pageBefore, wall, pageAfter].every(Number.isFinite) && pageBefore <= pageAfter) {
          state.clockAnchor = { kind: 'primary-slide-arm-v1', from, to, nativeProbeId, timeOrigin, pageBefore, wall, pageAfter };
        }
      } catch { /* diagnostic only */ }
    }
    record();
    raf = requestAnimationFrame(tick);
    return diagnoseReturn ? state.clockAnchor : undefined;
  }, { from, to, observeNative, nativeProbeId });
}

async function assertFinal(page, to) {
  await expect(tab(page, to)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.primary-bottom-nav [aria-current="page"]')).toHaveCount(1);
  await expect(page.locator(targets[to])).toBeVisible();
  await expect(page.locator(targets[to])).not.toHaveAttribute('data-initial-layout-pending');
}

async function transition(page, testInfo, from, to, direction, options) {
  if (!observesNativeReturn(page, from, to)) return transitionObserved(page, testInfo, from, to, direction, options);
  const nativeProbeId = ++nextNativeProbeId;
  try {
    return await transitionObserved(page, testInfo, from, to, direction, options, nativeProbeId);
  } catch (error) {
    // Also restore a still-armed observer if tap/readiness failed before the usual probe stop.
    let timer;
    try {
      await Promise.race([
        page.evaluate(id => {
          const probe = window.__primarySlideProbe;
          if (probe?.nativeProbeId === id) probe.stop();
        }, nativeProbeId),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
      ]);
    } catch { /* keep the original failure */ }
    finally { clearTimeout(timer); }
    throw error;
  }
}

async function transitionObserved(page, testInfo, from, to, direction, { keyboard = false, spatial = true } = {}, nativeProbeId = null) {
  await arm(page, from, to, nativeProbeId);
  if (keyboard) {
    await tab(page, to).focus();
    await page.keyboard.press('Enter');
  } else await tab(page, to).tap();
  await assertFinal(page, to);
  if (spatial) {
    try {
      await expect.poll(() => page.evaluate(() => window.__primarySlideProbe.state.frames.some(frame =>
        frame.direction && frame.oldName.startsWith('laplans-primary-page-out-') &&
        frame.newLive && frame.oldX * frame.newX < -1
      )), { message: 'The old snapshot and live destination must move simultaneously in opposite offsets' }).toBe(true);
    } catch (error) {
      // Do not lose the exact failed transition's probe before the normal attachment.
      let timer;
      try {
        const evidence = await Promise.race([
          nativeProbeId === null
            ? page.evaluate(() => window.__primarySlideProbe?.stop() ?? null)
            : page.evaluate(id => {
              const probe = window.__primarySlideProbe;
              return probe?.nativeProbeId === id ? probe.stop() : null;
            }, nativeProbeId),
          new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
        ]);
        if (evidence) await testInfo.attach(`primary-slide-${from}-${to}-failed-predicate.json`, {
          body: Buffer.from(JSON.stringify(evidence)), contentType: 'application/json',
        });
      } catch {
        // Diagnostic collection must not replace the original assertion failure.
      } finally {
        clearTimeout(timer);
      }
      throw error;
    }
  }
  await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
  const evidence = await page.evaluate(() => window.__primarySlideProbe.stop());
  await testInfo.attach(`primary-slide-${from}-${to}.json`, {
    body: Buffer.from(JSON.stringify(evidence)), contentType: 'application/json',
  });
  expect(evidence.input).toEqual([{ id: to, trusted: true }]);
  expect(evidence.departures.every(id => id === from)).toBe(true);
  expect(evidence.active.flat().every(id => id === from || id === to)).toBe(true);
  expect(evidence.routes.flat().every(id => id === from || id === to)).toBe(true);
  if (keyboard) await expect(tab(page, to)).toBeFocused();
  if (!spatial) {
    expect(evidence.directions).toEqual([]);
    expect(evidence.frames.some(frame => frame.oldName.startsWith('laplans-primary-page-') || frame.newLive)).toBe(false);
    return;
  }
  expect(evidence.directions).toEqual([direction]);
  const frames = evidence.frames.filter(frame => frame.direction === direction &&
    frame.oldName.startsWith('laplans-primary-page-out-') && frame.newLive);
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.some(frame => frame.opaque)).toBe(true);
  if (to === 'home') expect(frames.every(frame => !frame.pendingHomeFit)).toBe(true);
  expect(frames.some(frame => direction === 'right' ? frame.oldX < -1 && frame.newX > 1 : frame.oldX > 1 && frame.newX < -1)).toBe(true);
  const outgoing = direction === 'right' ? 'left' : 'right';
  const positions = ['ai-planning','schedule','home','bookshelf','timetable'];
  const expectedDuration = Math.abs(positions.indexOf(to) - positions.indexOf(from)) > 1 ? '0.36s' : '0.3s';
  for (const frame of frames) {
    expect(frame.oldName).toBe(`laplans-primary-page-out-${outgoing}`);
    expect(frame.oldDuration).toBe(expectedDuration);
    expect(frame.newDuration).toBe(expectedDuration === '0.36s' ? 360 : 300);
    expect(frame.clip).toMatch(/^inset\(/);
    expect(frame.overlayInput).toBe('none');
    for (const piece of ['header', 'nav']) {
      expect(frame[piece]).toMatchObject({ opacity: 1, visibility: 'visible' });
      for (const dimension of ['x', 'y', 'width', 'height']) {
        expect(Math.abs(frame[piece][dimension] - evidence.baseline[piece][dimension])).toBeLessThanOrEqual(1);
      }
    }
  }
  await testInfo.attach(`primary-slide-${from}-${to}.png`, {
    body: await page.screenshot({ animations: 'allow' }), contentType: 'image/png',
  });
}

test('primary page slider moves adjacent and far routes once with stable chrome', async ({ page }, testInfo) => {
  const offsite = await boot(page);
  const supportsTransitions = await page.evaluate(() => typeof document.startViewTransition === 'function');
  // A fetched chunk is not a mounted React route. Exercise the far keyboard
  // slide with a real, already visited Timetable; a separate test holds the
  // cold route and asserts the loading handoff below.
  await tab(page, 'timetable').tap();
  await assertFinal(page, 'timetable');
  await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
  await tab(page, 'home').tap();
  await assertFinal(page, 'home');
  await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
  await transition(page, testInfo, 'home', 'bookshelf', 'right', { spatial: supportsTransitions });
  await transition(page, testInfo, 'bookshelf', 'ai-planning', 'left', { spatial: supportsTransitions });
  await transition(page, testInfo, 'ai-planning', 'timetable', 'right', { keyboard: true, spatial: supportsTransitions });
  expect(offsite).toEqual([]);
});

for (const height of [664, 844]) {
  test(`returning to fitted Home slides once from all primary tabs at 390x${height}`, async ({ page }, testInfo) => {
    await boot(page, 'standard', 'no-preference', height);
    const spatial = await page.evaluate(() => typeof document.startViewTransition === 'function');
    const sources = [
      ['schedule', 'right'], ['bookshelf', 'left'], ['ai-planning', 'right'], ['timetable', 'left'],
    ];
    for (const [from, direction] of sources) {
      await tab(page, from).tap();
      await assertFinal(page, from);
      await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
      await transition(page, testInfo, from, 'home', direction, { spatial });
    }
  });
}

for (const [mode, appearance] of [['light', 'standard'], ['dark', 'standard'], ['light', 'pixel']]) {
  test(`Timetable uses the same surrounding canvas as Schedule in ${mode} ${appearance}`, async ({ page }) => {
    await page.addInitScript(({ mode, appearance }) => {
      localStorage.setItem('study-planner-theme-mode', mode);
      localStorage.setItem('study-planner-theme-palette', 'sakura');
      localStorage.setItem('study-planner-appearance', appearance);
    }, { mode, appearance });
    await boot(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance);
    const canvas = () => page.locator('.app-shell:not([hidden])').evaluate(element => {
      const style = getComputedStyle(element);
      return { layers: style.backgroundImage, color: style.backgroundColor };
    });

    await tab(page, 'schedule').tap();
    await assertFinal(page, 'schedule');
    await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
    if (appearance === 'pixel') {
      await expect.poll(async () => (await canvas()).layers).toContain('repeating-conic-gradient');
    }
    const schedule = await canvas();
    expect(schedule.layers).not.toBe('none');

    await tab(page, 'timetable').tap();
    await assertFinal(page, 'timetable');
    await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
    if (mode === 'dark') {
      // Dark displays the same opaque gradient in both routes. The calendar
      // retains its legacy solid fallback under that gradient; do not copy it.
      await expect.poll(canvas).toEqual({ ...schedule, color: 'rgba(0, 0, 0, 0)' });
    } else {
      await expect.poll(canvas).toEqual(schedule);
    }
    const grid = page.locator('.timetable-grid-shell');
    await expect(grid).toBeVisible();
    await expect(page.getByLabel('6限 終了時刻', { exact: true })).toBeVisible();
    expect(await grid.evaluate(element => {
      const nav = document.querySelector('.primary-bottom-nav');
      return element.getBoundingClientRect().bottom - nav.getBoundingClientRect().top;
    })).toBeLessThanOrEqual(1);
  });
}

test('a held cold Timetable displays loading and does not start a second handoff', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    // Make this route truly cold, rather than racing the idle view prefetch.
    window.requestIdleCallback = () => 1;
    window.cancelIdleCallback = () => {};
  });
  let requested = false, release;
  const delivery = new Promise(resolve => { release = resolve; });
  await page.route('**/TimetableView-*.js', async route => {
    requested = true;
    await delivery;
    await route.continue();
  });
  const offsite = await boot(page);
  const skeleton = page.locator('.route-skeleton--timetable');
  await arm(page, 'home', 'timetable');
  try {
    await tab(page, 'timetable').tap();
    await expect.poll(() => requested).toBe(true);
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator(targets.timetable)).toHaveCount(0);
    await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
    await expect(tab(page, 'timetable')).toHaveAttribute('aria-current', 'page');
    const framesBeforeDelivery = await page.evaluate(() => window.__primarySlideProbe.state.frames.length);
    release();
    await assertFinal(page, 'timetable');
    await expect(skeleton).toHaveCount(0);
    // Sample the next actual frames to catch a delayed second animation.
    await page.evaluate(async () => {
      for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
    });
    await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
    const evidence = await page.evaluate(() => window.__primarySlideProbe.state);
    expect(evidence.input).toEqual([{ id: 'timetable', trusted: true }]);
    expect(evidence.departures).toEqual(['home']);
    expect(evidence.routes.flat().every(id => id === 'home' || id === 'timetable')).toBe(true);
    // An inactive pseudo-element can report its declared animation name
    // before the browser has captured any pixels. Require zero actual motion,
    // then make sure even the handoff marker never returns on delivery.
    expect(evidence.frames.some(frame => frame.newLive || Math.abs(frame.oldX) > 1)).toBe(false);
    const deliveredFrames = evidence.frames.slice(framesBeforeDelivery);
    expect(deliveredFrames.length).toBeGreaterThanOrEqual(8);
    expect(deliveredFrames.every(frame => frame.direction === null)).toBe(true);
    expect(offsite).toEqual([]);
  } finally {
    release();
    const evidence = await page.evaluate(() => window.__primarySlideProbe.stop());
    await testInfo.attach('held-timetable-frames.json', {
      body: Buffer.from(JSON.stringify(evidence)), contentType: 'application/json',
    });
  }
});

for (const level of ['reduced', 'off']) {
  test(`primary page slider does not move the route in ${level} motion`, async ({ page }, testInfo) => {
    // System-reduced motion intentionally skips intro media. First verify normal
    // boot, then change the media setting before testing this route gesture.
    const offsite = await boot(page, level === 'off' ? 'off' : 'standard');
    if (level === 'reduced') await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveAttribute('data-motion', level);
    await transition(page, testInfo, 'home', 'bookshelf', 'right', { keyboard: true, spatial: false });
    expect(offsite).toEqual([]);
  });
}


test('the moving destination handles an immediate trusted tap on its visible control', async ({ page }, testInfo) => {
  await boot(page);
  if (!await page.evaluate(() => typeof document.startViewTransition === 'function')) {
    // An unsupported engine is required to keep the real control operable.
    await tab(page, 'bookshelf').tap();
    await page.getByRole('button', { name: '教材を追加', exact: true }).tap();
    await expect(page.getByRole('dialog')).toBeVisible();
    return;
  }
  // Exercise a warm, live destination; the separate cold-route test covers the loading handoff.
  await tab(page, 'bookshelf').tap(); await assertFinal(page, 'bookshelf');
  await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
  await tab(page, 'home').tap(); await assertFinal(page, 'home');
  await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
  await page.evaluate(() => {
    window.__earlyBookClick = null;
    window.__earlyBookDiagnostics = {};
    document.addEventListener('click', event => {
      const item = event.target.closest?.('.bookshelf-empty-dashboard button');
      if (!item) return;
      const live = item.closest('main');
      window.__earlyBookClick = {
        trusted: event.isTrusted, direction: document.documentElement.dataset.primaryPageSlide,
        offset: Number.parseFloat(getComputedStyle(live).translate), received: item.textContent.trim(),
      };
    }, true);
    window.__earlyBookPoint = null;
    const sample = trigger => {
      // Keep first/last samples and counts only, even under repeated RAF polling.
      const observe = (reason, details = {}) => {
        const sample = { t: performance.now(), direction: document.documentElement.dataset.primaryPageSlide ?? null, trigger, ...details };
        const bucket = window.__earlyBookDiagnostics[reason];
        if (bucket) { bucket.count++; bucket.last = sample; }
        else window.__earlyBookDiagnostics[reason] = { count: 1, first: sample, last: sample };
        return false;
      };
      const button = document.querySelector('.bookshelf-empty-dashboard button');
      const live = button?.closest('main[data-primary-slide-live]');
      if (!live) return observe('no-live', { button: Boolean(button),
        route: document.querySelector('main[data-primary-page]:not([hidden])')?.dataset.primaryPage ?? null });
      const translate = getComputedStyle(live).translate.split(' ')[0];
      const offset = Number.parseFloat(translate);
      // Match the actual screen/layout coordinate space used by route-entry-fade.
      const dx = live.getBoundingClientRect().x - (live.offsetLeft
        + (live.offsetParent?.getBoundingClientRect().x ?? -window.scrollX)
        + (live.offsetParent?.clientLeft ?? 0));
      const r = button.getBoundingClientRect(), y = r.y + r.height / 2;
      // The live page is moving left. Tap its currently visible leading edge,
      // leaving room for the button to continue moving between observation and input.
      // The final-position overlap is recorded but is not required for a live tap.
      const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth - 12);
      const x = left + Math.min(8, (right - left) / 2);
      const finalOverlap = Math.min(r.right - dx, innerWidth - 12) - left;
      const sample = { translate, offset, dx, left, right, x, y, finalOverlap, buttonLeft: r.left, buttonRight: r.right };
      if (!(offset > 7)) return observe('offset-low-or-unreadable', sample);
      if (!(dx > 0)) return observe('layout-dx-not-positive', sample);
      if (x >= innerWidth - 12 || y >= innerHeight - 74) return observe('outside-viewport', sample);
      if (right - left <= 2) return observe('no-visible-area', sample);
      const hit = document.elementFromPoint(x, y);
      if (!button.contains(hit)) return observe('hit-test-miss', { ...sample, hit: hit?.tagName ?? null,
        hitClass: hit?.getAttribute('class')?.slice(0, 100) ?? null });
      observe('point-selected', sample);
      return {x,y};
    };
    // Arm in the document before navigation. A DOM change can expose the live
    // page between automation polls; use the same geometry on each render.
    let raf = 0;
    const stop = () => { observer.disconnect(); cancelAnimationFrame(raf); };
    const capture = trigger => {
      if (window.__earlyBookPoint) return;
      const point = sample(trigger);
      if (point) {
        window.__earlyBookPoint = point;
        stop();
      }
    };
    const observer = new MutationObserver(() => capture('dom'));
    observer.observe(document.documentElement, { subtree: true, childList: true,
      attributes: true, attributeFilter: ['data-primary-slide-live', 'data-primary-page-slide'] });
    const tick = () => {
      capture('raf');
      if (!window.__earlyBookPoint) raf = requestAnimationFrame(tick);
    };
    window.__stopEarlyBookProbe = stop;
    raf = requestAnimationFrame(tick);
  });
  try {
    const [pointHandle] = await Promise.all([page.waitForFunction(() => window.__earlyBookPoint ?? false,
      null, { polling: 'raf', timeout: 1700 }), tab(page, 'bookshelf').tap()]);
    const point = await pointHandle.jsonValue();
    await page.touchscreen.tap(point.x, point.y);
    const click = await page.evaluate(() => window.__earlyBookClick);
    await testInfo.attach('trusted-in-flight-tool.json', { body: Buffer.from(JSON.stringify(click)), contentType:'application/json' });
    expect(click).toMatchObject({ trusted: true, direction: 'right', received: '教材を追加' });
    expect(click.offset).toBeGreaterThan(0);
    await expect(page.getByRole('dialog')).toBeVisible();
  } catch (error) {
    const evidence = await page.evaluate(() => window.__earlyBookDiagnostics).catch(() => null);
    console.error('trusted-in-flight-probe', JSON.stringify(evidence));
    await testInfo.attach('trusted-in-flight-probe.json', { body: Buffer.from(JSON.stringify(evidence)), contentType:'application/json' }).catch(() => {});
    throw error;
  } finally {
    await page.evaluate(() => window.__stopEarlyBookProbe?.()).catch(() => {});
  }
});
