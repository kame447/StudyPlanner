import { E2E_TODAY, expect, test } from './support/fixed-clock.mjs';

const roots = {
  home: '.home-main > .home-dashboard[aria-label="ホーム"]',
  month: 'main.section-stack > .schedule-month-view',
  week: 'main.section-stack > .schedule-week-view',
  day: 'main.section-stack > .swipe-view',
  todo: 'main.section-stack > .todo-view',
  bookshelf: 'main.section-stack > .bookshelf-view',
  report: 'main.section-stack > .learning-report-view',
  timetable: 'main.section-stack > .timetable-view',
  ai: '.home-main > .ai-planning-view-shell-v2 > .ai-planning-view:not([hidden])',
};
const nav = (page, name) => page.getByRole('navigation', { name: '主要ナビゲーション' }).getByRole('button', { name, exact: true });

for (const { width, level } of [{ width: 390, level: 'standard' }, { width: 1280, level: 'standard' },
  { width: 390, level: 'reduced' }, { width: 390, level: 'off' }]) {
  for (const scenario of ['route entries and retained state', 'rapid navigation and overlays']) {
  const runCase = async ({ page, isMobile, hasTouch, deviceScaleFactor }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: level === 'reduced' ? 'reduce' : 'no-preference' });
    await page.addInitScript(({ today, level, roots, width, scenario }) => {
      const now = '2026-10-29T00:00:00Z';
      const user = { id: 'entry-fade-owner', email: 'entry@example.test', username: 'Entry fixture', avatar: '', createdAt: now };
      localStorage.setItem('studyplanner.users', JSON.stringify([user]));
      localStorage.setItem('studyplanner.session', user.id);
      localStorage.setItem('study-planner-motion', level === 'off' ? 'off' : 'standard');
      localStorage.setItem('study-planner-font-preset', 'system');
      localStorage.setItem('studyplanner.plans', JSON.stringify([{ id: 'entry-plan', seriesId: 'entry-plan', userId: user.id,
        title: '合成の学習予定', subject: '数学', type: 'study', sourceType: 'manual', date: today,
        startTime: '14:00', endTime: '15:00', memo: '', repeat: 'none', repeatUntil: null, excludedDates: [], recurrenceRules: [], createdAt: now, updatedAt: now }]));
      for (const key of ['studyplanner.actuals', 'studyplanner.todos.v1', 'studyplanner.studyMaterials.v1', 'studyplanner.studySubjects.v1']) localStorage.setItem(key, '[]');
      // Keep the ordinary flowing fake clock: pausing it before mount would stop
      // Home's real rAF fitter as well as the intended animation observation.
      const samples = [], entries = [], ids = new WeakMap(), probeIds = new WeakMap(); let nextId = 1, nextProbeId = 1, phase = 'initial', active = true, frame;
      const id = node => { if (!ids.has(node)) ids.set(node, nextId++); return ids.get(node); };
      const probeId = node => { if (!node) return null; if (!probeIds.has(node)) probeIds.set(node, nextProbeId++); return probeIds.get(node); };
      const nativeLifecycles = []; let lifecycle = null;
      const openLifecycle = () => {
        const evidence = { phase, events: [], truncated: false };
        nativeLifecycles.push(evidence);
        let recording = true, observed = false, hasHandle = false;
        const seen = new WeakSet(), markerIds = new WeakMap(); let nextMarkerId = 1;
        const markerId = node => { if (!markerIds.has(node)) markerIds.set(node, nextMarkerId++); return markerIds.get(node); };
        const scalar = value => typeof value === 'number' ? value :
          value && typeof value.value === 'number' ? { value: value.value, unit: value.unit ?? null } : null;
        const mark = (type, fields = {}) => {
          try {
            if (!recording) return;
            if (evidence.events.length >= 400) { evidence.truncated = true; return; }
            evidence.events.push({ type, t: performance.now(), timeline: scalar(document.timeline?.currentTime), ...fields });
          } catch { /* diagnostic only */ }
        };
        const observe = (role, animation) => {
          try {
            if (!recording || !hasHandle || seen.has(animation)) return;
            seen.add(animation);
            const animationId = probeId(animation);
            const snapshot = type => {
              if (!recording) return;
              try {
                mark(type, { role, id: animationId, name: animation.animationName ?? null,
                  currentTime: scalar(animation.currentTime), startTime: scalar(animation.startTime),
                  pending: animation.pending, playState: animation.playState });
              } catch { mark('animation-snapshot-unavailable', { role, id: animationId }); }
            };
            snapshot('animation-seen');
            for (const key of ['ready', 'finished']) {
              try {
                void animation[key].then(() => snapshot('animation-' + key + '-resolved'), () => snapshot('animation-' + key + '-rejected'));
              } catch { mark('animation-observer-unavailable', { role, id: animationId, key }); }
            }
          } catch { mark('animation-observer-unavailable', { role }); }
        };
        let stop = () => { recording = false; };
        try {
          const root = document.documentElement;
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
            try {
              matches = !observed && root.getAttribute('data-primary-page-slide') === 'left' &&
                document.querySelector('.app-shell:not([hidden]) > main')?.dataset.primaryPage === 'timetable';
            } catch { /* diagnostic only */ }
            if (matches) { observed = true; mark('native-start', { from: 'timetable', direction: 'left' }); }
            let result;
            try { result = Reflect.apply(originalStart, this, args); }
            catch (error) {
              if (matches) { mark('native-call-threw'); restoreStart(); }
              throw error;
            }
            if (matches) {
              hasHandle = true;
              restoreStart();
              try {
                for (const key of ['updateCallbackDone', 'ready', 'finished']) {
                  void result[key].then(() => mark('native-' + key + '-resolved'), () => mark('native-' + key + '-rejected'));
                }
              } catch { mark('diagnostic-capture-unavailable'); }
            }
            return result;
          }
          const viewport = window.visualViewport;
          const onResize = event => mark(event.currentTarget === window ? 'window-resize' : 'visual-viewport-resize');
          const observer = new MutationObserver(entries => {
            for (const entry of entries) mark('marker', { name: entry.attributeName, markerId: markerId(entry.target),
              old: entry.oldValue, current: entry.target.getAttribute(entry.attributeName) });
          });
          stop = () => {
            observed = true;
            try { observer.disconnect(); } catch { /* diagnostic only */ }
            try { window.removeEventListener('resize', onResize); } catch { /* diagnostic only */ }
            try { viewport?.removeEventListener('resize', onResize); } catch { /* diagnostic only */ }
            restoreStart();
            recording = false;
          };
          if (typeof originalStart === 'function') document.startViewTransition = startAndObserve;
          else mark('native-unavailable');
          observer.observe(root, { subtree: true, attributes: true, attributeOldValue: true,
            attributeFilter: ['data-primary-page-slide', 'data-primary-slide-live', 'data-initial-layout-pending'] });
          window.addEventListener('resize', onResize, { passive: true });
          viewport?.addEventListener('resize', onResize, { passive: true });
        } catch { mark('diagnostic-setup-unavailable'); stop(); }
        return { observe, stop };
      };
      const started = event => {
        const route = Object.entries(roots).find(([, selector]) => event.target.matches?.(selector));
        if (!route || event.animationName !== 'ui-surface-fade') return;
        const style = getComputedStyle(event.target);
        const animation = event.target.getAnimations().find(a => a.animationName === event.animationName);
        // A queued animationstart can arrive after a short CSSAnimation is no
        // longer returned by getAnimations(). Require the actual loaded rule,
        // and retain the live effect as additional evidence when still present.
        const declaredKeyframes = [...document.styleSheets]
          .filter(sheet => !sheet.href || new URL(sheet.href).origin === location.origin)
          .flatMap(sheet => [...sheet.cssRules])
          .filter(rule => rule.type === CSSRule.KEYFRAMES_RULE && rule.name === event.animationName)
          .map(rule => ({ properties: [...new Set([...rule.cssRules].flatMap(frame => [...frame.style]))].sort(),
            opacities: [...rule.cssRules].map(frame => frame.style.getPropertyValue('opacity')) }));
        entries.push({ phase, route: route[0], id: id(event.target), t: performance.now(), pending: event.target.hasAttribute('data-initial-layout-pending'),
          duration: style.animationDuration, delay: style.animationDelay, fill: style.animationFillMode, declaredKeyframes, liveEffectAvailable: Boolean(animation),
          properties: animation ? [...new Set(animation.effect.getKeyframes().flatMap(f => Object.keys(f)))].filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)).sort() : [] });
      };
      document.addEventListener('animationstart', started, true);
      const tick = rafTime => {
        if (!active) return;
        for (const [route, selector] of Object.entries(roots)) {
          const node = document.querySelector(selector);
          if (!node?.getClientRects().length) continue;
          const style = getComputedStyle(node);
          const diagnoseEntryMotion = (route === 'ai' && phase === 'warm-ai')
            || (route === 'home' && (phase === 'cold-home' || phase === 'warm-home'));
          const beforeMain = diagnoseEntryMotion ? node.closest('main') : null;
          const beforeLive = diagnoseEntryMotion ? node.closest('main[data-primary-slide-live]') : null;
          const beforeOffsetParent = beforeLive?.offsetParent ?? null;
          const beforeOffsetLeft = beforeLive?.offsetLeft ?? null;
          const beforeOffsetParentX = beforeLive ? beforeOffsetParent?.getBoundingClientRect().x ?? -window.scrollX : null;
          const beforeClientLeft = beforeLive ? beforeOffsetParent?.clientLeft ?? 0 : null;
          const beforeOffsetParentScrollLeft = beforeOffsetParent?.scrollLeft ?? null;
          const beforeScrollX = diagnoseEntryMotion ? window.scrollX : null;
          const beforeDirection = diagnoseEntryMotion ? document.documentElement.getAttribute('data-primary-page-slide') : null;
          const beforeReadStart = diagnoseEntryMotion ? performance.now() : null;
          const beforeLiveRect = beforeLive?.getBoundingClientRect() ?? null;
          const beforeLiveX = beforeLiveRect?.x ?? null;
          const beforeReadEnd = diagnoseEntryMotion ? performance.now() : null;
          const bodyReadStart = diagnoseEntryMotion ? performance.now() : null;
          const rect = node.getBoundingClientRect();
          const bodyReadEnd = diagnoseEntryMotion ? performance.now() : null;
          // The real primary route can slide now. Verify that its local
          // layout is still stable by removing only the ancestor's measured
          // horizontal motion. Keep the screen coordinate as evidence.
          const live = node.closest('main[data-primary-slide-live]');
          // Sample the live ancestor and body in the same coordinate space.
          // WebKit can report computed animation values from a different
          // compositor tick; use layout offsets for the unmoved ancestor.
          let liveProbe = null, lifecycleAnimations = null;
          const parentX = diagnoseEntryMotion ? (() => {
            const afterReadStart = performance.now();
            const afterLiveRect = live?.getBoundingClientRect() ?? null;
            const afterLiveX = afterLiveRect?.x ?? null;
            const afterReadEnd = performance.now();
            const offsetLeft = live?.offsetLeft ?? 0, offsetParent = live?.offsetParent;
            const offsetParentX = live ? offsetParent?.getBoundingClientRect().x ?? -window.scrollX : 0;
            const clientLeft = offsetParent?.clientLeft ?? 0;
            const rectFields = r => r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
            liveProbe = { beforeMainId: probeId(beforeMain), afterMainId: probeId(node.closest('main')),
              beforeLiveId: probeId(beforeLive), afterLiveId: probeId(live),
              beforeOffsetParentId: probeId(beforeOffsetParent), offsetParentId: probeId(offsetParent),
              beforeOffsetLeft, beforeOffsetParentX, beforeClientLeft, beforeOffsetParentScrollLeft, beforeScrollX,
              beforeDirection, afterDirection: document.documentElement.getAttribute('data-primary-page-slide'),
              rects: { before: rectFields(beforeLiveRect), body: rectFields(rect), after: rectFields(afterLiveRect) },
              readTimes: { before: [beforeReadStart, beforeReadEnd], body: [bodyReadStart, bodyReadEnd], after: [afterReadStart, afterReadEnd] },
              beforeLiveX, afterLiveX, offsetLeft, offsetParentX, clientLeft, offsetParentScrollLeft: offsetParent?.scrollLeft ?? null,
              bodyOffsetLeft: node.offsetLeft, bodyOffsetParentId: probeId(node.offsetParent), scrollX: window.scrollX,
              slideDirectionActive: document.documentElement.hasAttribute('data-primary-page-slide') };
            // Snapshot the animation clock after the existing geometry reads.
            // These signals are evidence only, never a substitute for a sampled move.
            try {
              const scalar = value => typeof value === 'number' ? value :
                value && typeof value.value === 'number' ? { value: value.value, unit: value.unit ?? null } : null;
              const signal = animation => {
                const timing = animation.effect?.getComputedTiming?.();
                return { id: probeId(animation), name: animation.animationName ?? null, type: animation.constructor?.name ?? null,
                  target: animation.effect?.target === live ? 'live-main' : animation.effect?.target ? 'other' : null,
                  pseudoElement: animation.effect?.pseudoElement ?? null,
                  currentTime: scalar(animation.currentTime), startTime: scalar(animation.startTime),
                  progress: timing?.progress ?? null, localTime: scalar(timing?.localTime),
                  duration: scalar(timing?.duration), playState: animation.playState, pending: animation.pending,
                  playbackRate: animation.playbackRate };
              };
              const liveStyle = live ? getComputedStyle(live) : null;
              const outgoing = (document.getAnimations?.() ?? []).filter(a =>
                a.animationName === 'laplans-primary-page-out-left' || a.animationName === 'laplans-primary-page-out-right');
              let sampledIncoming;
              liveProbe.animationClock = { now: performance.now(), rafTime, timeline: scalar(document.timeline?.currentTime),
                incoming: (sampledIncoming = live?.getAnimations?.() ?? []).map(signal), outgoing: outgoing.map(signal),
                liveTranslate: liveStyle?.translate ?? null, liveTransform: liveStyle?.transform ?? null,
                viewport: window.visualViewport ? { width: window.visualViewport.width, height: window.visualViewport.height, scale: window.visualViewport.scale, offsetLeft: window.visualViewport.offsetLeft, offsetTop: window.visualViewport.offsetTop } : null };
              if (lifecycle && route === 'ai' && phase === 'warm-ai' && live && liveProbe.slideDirectionActive) lifecycleAnimations = { incoming: sampledIncoming, outgoing };
            } catch (error) { liveProbe.animationClock = { unavailable: error?.name ?? 'UnknownError' }; }
            return live ? afterLiveX - (offsetLeft + offsetParentX + clientLeft) : 0;
          })() : live ? live.getBoundingClientRect().x - (live.offsetLeft
            + (live.offsetParent?.getBoundingClientRect().x ?? -window.scrollX)
            + (live.offsetParent?.clientLeft ?? 0)) : 0;
          const chrome = ['.app-shell', '.primary-app-header', '.primary-bottom-nav'].map(selector => {
            const el = document.querySelector(selector); if (!el) return null;
            const s = getComputedStyle(el), r = el.getBoundingClientRect(), matrix = new DOMMatrixReadOnly(s.transform);
            return { selector, opacity: s.opacity, transform: s.transform, matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f], x: r.x, y: r.y, width: r.width, height: r.height };
          });
          samples.push({ phase, route, id: id(node), t: performance.now(), opacity: Number(style.opacity), transform: style.transform,
            overlayOpen: Boolean(node.querySelector('.ai-chat-drawer-layer')), visible: node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), pending: node.hasAttribute('data-initial-layout-pending'),
            x: rect.x - parentX, screenX: rect.x, parentX, y: rect.y, width: rect.width, chrome, ...(diagnoseEntryMotion ? { liveProbe } : {}),
            // Root stability does not imply stationary descendants. Keep these
            // observations separate: schedule CRUD/period motion is unchanged.
            descendants: ['month', 'week', 'day'].includes(route) ? [...node.querySelectorAll('[data-motion-key]')].map(child => {
              const s = getComputedStyle(child), r = child.getBoundingClientRect();
              return { id: id(child), key: child.dataset.motionKey, x: r.x, y: r.y, width: r.width, height: r.height,
                transform: s.transform, translate: s.translate, scale: s.scale, rotate: s.rotate, opacity: s.opacity };
            }) : [] });
          if (lifecycleAnimations && lifecycle) {
            for (const animation of lifecycleAnimations.incoming) lifecycle.observe('incoming', animation);
            for (const animation of lifecycleAnimations.outgoing) lifecycle.observe('outgoing', animation);
          }
        }
        if (samples.length < 6000) frame = requestAnimationFrame(tick);
      };
      window.__entryFade = { samples, entries, nativeLifecycles,
        arm(name) {
          lifecycle?.stop(); lifecycle = null; phase = name;
          if (width === 1280 && level === 'standard' && scenario === 'route entries and retained state' && name === 'warm-ai') lifecycle = openLifecycle();
        },
        stop() {
          lifecycle?.stop(); lifecycle = null; active = false; cancelAnimationFrame(frame);
          document.removeEventListener('animationstart', started, true);
        },
      };
      frame = requestAnimationFrame(tick);
    }, { today: E2E_TODAY, level, roots, width, scenario });

    async function settled(route, phase, action) {
      if (action) { await page.evaluate(name => window.__entryFade.arm(name), phase); await action(); }
      const body = page.locator(roots[route]);
      await expect(body).toBeVisible();
      await expect(body).not.toHaveAttribute('data-initial-layout-pending');
      const css = await body.evaluate(node => { const s = getComputedStyle(node); return { name: s.animationName, duration: s.animationDuration, delay: s.animationDelay, fill: s.animationFillMode }; });
      const opaque = phase !== 'initial' && ['home', 'month', 'bookshelf', 'timetable', 'ai'].includes(route);
      if (opaque) {
        await expect(body.locator('xpath=ancestor::main')).toHaveAttribute('data-primary-route-opaque', '');
        expect(css.name).toBe('none');
      } else {
        expect(css).toEqual({ name: 'ui-surface-fade', duration: level === 'off' ? '0s' : level === 'reduced' ? '0.12s' : '0.3s', delay: '0s', fill: 'backwards' });
      }
      // Only completion is awaited here; the recorder has already captured from
      // before the click, including transparent/partial-opacity entry frames.
      await expect.poll(() => body.evaluate(node => node.getAnimations().filter(a => a.animationName === 'ui-surface-fade').length)).toBe(0);
      await expect(body).toHaveCSS('opacity', '1');
      await expect.poll(() => page.evaluate(({ route, phase }) => window.__entryFade.samples.filter(s => s.route === route && s.phase === phase && s.visible && !s.pending).length, { route, phase })).toBeGreaterThan(0);
      // Diagnostic-only coverage: an opaque warm AI route can be recorded
      // before the slide starts. Keep the same phase until genuine movement
      // and a later frame without either slide marker have both been observed.
      if (phase === 'warm-ai' && level === 'standard') {
        await expect.poll(() => page.evaluate(({ route, phase }) => {
          const visible = window.__entryFade.samples.filter(s => s.route === route && s.phase === phase && s.visible && !s.pending);
          const moving = s => s.liveProbe?.afterLiveId != null &&
            s.liveProbe.beforeLiveId === s.liveProbe.afterLiveId &&
            s.liveProbe.slideDirectionActive && Math.abs(s.parentX) > 1;
          const firstIndex = visible.findIndex(moving), first = visible[firstIndex];
          const progressedIndex = firstIndex < 0 ? -1 : visible.findIndex((s, n) => n > firstIndex &&
            moving(s) && s.id === first.id && s.liveProbe.afterLiveId === first.liveProbe.afterLiveId &&
            Math.abs(first.parentX) - Math.abs(s.parentX) >= 8);
          const settled = progressedIndex >= 0 && visible.slice(progressedIndex + 1).some(s => s.id === first.id &&
            s.liveProbe?.beforeLiveId === null && s.liveProbe?.afterLiveId === null &&
            !s.liveProbe.slideDirectionActive && s.parentX === 0);
          return { motion: progressedIndex >= 0, settled, visible: visible.length, live: visible.filter(moving).length };
        }, { route, phase }), { timeout: 1500, intervals: [50, 100, 200],
          message: 'warm AI diagnostic: actual primary movement and a later settled frame must be observed' })
          .toMatchObject({ motion: true, settled: true });
      }
      const data = await page.evaluate(({ route, phase }) => ({ samples: window.__entryFade.samples.filter(s => s.route === route && s.phase === phase), entries: window.__entryFade.entries.filter(e => e.route === route && e.phase === phase) }), { route, phase });
      if (opaque) {
        expect(data.entries).toHaveLength(0);
        expect(data.samples.filter(s => !s.pending).every(s => s.opacity === 1)).toBe(true);
      } else if (level !== 'off') {
        expect(data.entries).toHaveLength(1);
        expect(data.entries[0].declaredKeyframes.length).toBeGreaterThan(0);
        for (const rule of data.entries[0].declaredKeyframes) {
          expect(rule.properties).toEqual(['opacity']);
          expect(rule.opacities).toEqual(['0', '1']);
        }
        if (data.entries[0].liveEffectAvailable) expect(data.entries[0].properties).toEqual(['opacity']);
        expect(data.entries[0].pending).toBe(false);
      }
      // Validate every recorded frame in one assertion. Per-frame Playwright
      // assertions add reporting overhead to this cold-and-warm route journey.
      const unstableFrames = data.samples.filter(sample => sample.transform !== 'none' || sample.chrome.filter(Boolean).some(chrome => {
        if (chrome.opacity !== '1') return true;
        if (chrome.selector !== '.primary-bottom-nav') return chrome.transform !== 'none';
        // Existing fixed navigation is centered with translateX(-50%).
        // Permit only that static translation, never entry motion.
        return [1, 0, 0, 1].some((value, index) => !Object.is(chrome.matrix[index], value))
          || !Object.is(chrome.matrix[5], 0)
          || !(Math.abs(chrome.matrix[4] + chrome.width / 2) <= 0.01)
          || chrome.transform !== data.samples[0].chrome.find(c => c?.selector === '.primary-bottom-nav').transform;
      }));
      expect(unstableFrames).toEqual([]);
      const visible = data.samples.filter(s => s.visible && !s.pending);
      expect(new Set(visible.map(s => s.id)).size).toBe(1);
      for (const dimension of ['x', 'y', 'width']) {
        const values = visible.map(s => s[dimension]);
        const min = Math.min(...values), max = Math.max(...values);
        expect(max - min, `${route}/${phase} ${dimension}: min=${min}, max=${max}`).toBeLessThanOrEqual(1);
      }
      const bars = visible.map(s => s.chrome.find(c => c?.selector === '.primary-bottom-nav'));
      expect(bars.every(Boolean)).toBe(true);
      for (const dimension of ['x', 'y', 'width', 'height']) expect(Math.max(...bars.map(b => b[dimension])) - Math.min(...bars.map(b => b[dimension]))).toBeLessThanOrEqual(1);
      return body;
    }
    try {
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-motion', level);
      await settled('home', 'initial');
      if (scenario === 'route entries and retained state') {
      const routeRounds = level === 'standard' ? ['cold', 'warm'] : ['preference'];
      let aiNode;
      for (const round of routeRounds) {
        await settled('month', `${round}-month`, () => nav(page, '予定').click());
        for (const [route, label] of [['week', '週'], ['day', '日'], ['todo', 'Todo']]) {
          await settled(route, `${round}-${route}`, () => page.getByRole('tablist', { name: '予定表示' }).getByRole('tab', { name: label, exact: true }).click());
        }
        await settled('bookshelf', `${round}-bookshelf`, () => nav(page, '教材').click());
        await settled('timetable', `${round}-timetable`, () => nav(page, '時間割').click());
        const ai = await settled('ai', `${round}-ai`, () => nav(page, 'AI計画').click());
        if (aiNode) expect(await aiNode.evaluate(node => node === document.querySelector('.ai-planning-view-shell-v2 > .ai-planning-view'))).toBe(true);
        else aiNode = await ai.elementHandle();
        await settled('home', `${round}-home`, () => nav(page, 'ホーム').click());
        await settled('report', `${round}-report`, () => page.locator('.home-progress-panel').getByRole('button', { name: '詳細を見る', exact: true }).click());
        await settled('home', `${round}-report-home`, () => nav(page, 'ホーム').click());
      }
      } else {
      // Do not wait for either route's fade before the next real tap.
      await page.evaluate(() => window.__entryFade.arm('rapid'));
      await nav(page, '時間割').click();
      await nav(page, 'AI計画').click();
      // WebKit may not focus buttons on pointer clicks. Test focus retention
      // through native keyboard activation without dropping the rapid clicks.
      await nav(page, 'ホーム').press('Enter');
      await expect(nav(page, 'ホーム')).toHaveAttribute('aria-current', 'page');
      await expect(nav(page, 'ホーム')).toBeFocused();
      await expect(page.getByRole('navigation', { name: '主要ナビゲーション' }).locator('[aria-current="page"]')).toHaveCount(1);
      await expect(page.locator(roots.home)).toBeVisible();
      await expect(page.locator(roots.home)).not.toHaveAttribute('inert');
      // A retained AI drawer can open during entry. Guarding the overlay must
      // end only this entry fade, not replay it when the drawer closes.
      await page.evaluate(() => window.__entryFade.arm('ai-overlay'));
      await nav(page, 'AI計画').click();
      await page.getByRole('button', { name: 'チャット一覧を開く', exact: true }).click();
      const ai = page.locator(roots.ai);
      await expect(ai).toHaveCSS('animation-duration', '0s');
      const starts = await page.evaluate(() => window.__entryFade.entries.filter(e => e.phase === 'ai-overlay').length);
      await page.evaluate(() => window.__entryFade.arm('ai-overlay-close'));
      await page.getByRole('button', { name: 'チャット一覧を閉じる', exact: true }).click();
      await expect(page.locator('.ai-chat-drawer-layer')).toHaveCount(0);
      await expect(ai).toHaveCSS('opacity', '1');
      expect(await page.evaluate(() => window.__entryFade.entries.filter(e => e.phase === 'ai-overlay').length)).toBe(starts);
      await expect.poll(() => page.evaluate(() => window.__entryFade.samples.filter(s => s.phase === 'ai-overlay-close' && s.route === 'ai' && !s.overlayOpen).length)).toBeGreaterThanOrEqual(2);
      const closed = await page.evaluate(() => ({ frames: window.__entryFade.samples.filter(s => s.phase === 'ai-overlay-close' && s.route === 'ai' && !s.overlayOpen), entries: window.__entryFade.entries.filter(e => e.phase === 'ai-overlay-close') }));
      expect(closed.entries).toEqual([]);
      expect(closed.frames.every(frame => frame.opacity === 1)).toBe(true);
      }
      expect(await page.evaluate(() => window.__entryFade.samples.length), 'Recorder cap means incomplete evidence').toBeLessThan(6000);
    } finally {
      // Serialize the unchanged evidence in-page rather than cloning all nested frames across the protocol.
      const contextOptions = { isMobile, hasTouch, deviceScaleFactor };
      const evidenceJson = await page.evaluate(({ width, level, scenario, contextOptions }) => {
        window.__entryFade.stop();
        const browserContext = { ...contextOptions, userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints,
          devicePixelRatio, innerWidth, innerHeight, screenWidth: screen.width, screenHeight: screen.height };
        return JSON.stringify({ width, level, scenario, browserContext, evidence: {
          samples: window.__entryFade.samples, entries: window.__entryFade.entries,
          ...(window.__entryFade.nativeLifecycles.length ? { nativeLifecycles: window.__entryFade.nativeLifecycles } : {}),
        } });
      }, { width, level, scenario, contextOptions }).catch(() => JSON.stringify({ width, level, scenario, browserContext: contextOptions, evidence: null }));
      await testInfo.attach('route-entry-fade-frames.json', { body: Buffer.from(evidenceJson), contentType: 'application/json' });
    }
  };
  test(`route body entry ${width}px ${level}: ${scenario}`, runCase);
  if (width === 1280 && level === 'standard' && scenario === 'route entries and retained state') {
    // Diagnostic-only: change one emulation option, not the device preset.
    test.describe('diagnostic isMobile=false', () => {
      test.use({ isMobile: false });
      test(`route body entry ${width}px ${level}: ${scenario} [diagnostic isMobile=false]`, runCase);
    });
  }
}
}
