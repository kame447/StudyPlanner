import { expect, test } from './support/startup-ready.mjs';

// Diagnostic branch only. No behavior in ordinary suites or triggers.
if (process.env.UI_EVENT_NAME === 'workflow_dispatch' && process.env.UI_PROJECT === 'webkit-mobile' &&
    process.env.UI_SPEC === 'primary-page-slide-tap-observation.spec.mjs') {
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

  test('the moving destination handles an immediate trusted tap on its visible control', async ({ page }, testInfo) => {
    await boot(page);
    if (!await page.evaluate(() => typeof document.startViewTransition === 'function')) {
      // An unsupported engine is required to keep the real control operable.
      await tab(page, 'bookshelf').tap();
      await page.getByRole('button', { name: '教材を追加', exact: true }).tap();
      await expect(page.getByRole('dialog')).toBeVisible();
      return;
    }
    await page.evaluate(() => {
      window.__earlyBookClick = null;
      // This is a diagnostic on synthetic fixtures only. Never record text or arbitrary attributes.
      const trace = window.__bookTapTrace = { samples: [], events: [], phases: [] };
      // An independent page callback: no DOM reads, style calculation, input or waits.
      // Both timestamps stay on this document's clock. This is not a compositor probe.
      const heartbeat = trace.heartbeat = { startedAt: performance.now(), frames: [], capped: false };
      const frame = stamp => {
        heartbeat.frames.push([stamp, performance.now()]);
        if (heartbeat.frames.length < 1024) frameId = requestAnimationFrame(frame);
        else heartbeat.capped = true;
      };
      let frameId = requestAnimationFrame(frame);
      window.__stopBookTapHeartbeat = () => {
        cancelAnimationFrame(frameId);
        heartbeat.stoppedAt = performance.now();
        delete window.__stopBookTapHeartbeat;
      };
      const observe = event => {
        if (trace.events.length >= 64) return;
        const now = performance.now();
        const point = event.changedTouches?.[0] ?? event;
        const isBookTab = Boolean(event.target.closest?.('button[data-nav-item="bookshelf"]'));
        const isTarget = Boolean(event.target.closest?.('.bookshelf-empty-dashboard button'));
        const entry = { ms: now, timestamp: event.timeStamp, event: event.type, trusted: event.isTrusted,
          x: point.clientX, y: point.clientY, tag: event.target.tagName, isBookTab, isTarget,
          direction: document.documentElement.dataset.primaryPageSlide ?? null };
        trace.events.push(entry);
        // Sample geometry only after the browser picked the touch target, never adjust the point.
        if (!isBookTab && (event.type === 'pointerdown' || event.type === 'click')) {
          const button = document.querySelector('.bookshelf-empty-dashboard button');
          const live = button?.closest('main[data-primary-slide-live]');
          if (button) {
            const box = button.getBoundingClientRect();
            entry.bounds = { x: box.x, y: box.y, width: box.width, height: box.height };
            entry.rawAtEvent = live ? getComputedStyle(live).translate : null;
          }
        }
      };
      for (const type of ['pointerdown','pointerup','pointercancel','touchstart','touchend','touchcancel','click']) {
        document.addEventListener(type, observe, { capture: true, passive: true });
      }
      const root = document.documentElement;
      const stage = () => {
        if (trace.phases.length >= 64) return;
        const main = document.querySelector('main[data-primary-page]');
        const sample = { ms: performance.now(), live: !!main?.hasAttribute('data-primary-slide-live'),
          route: main?.dataset.primaryPage ?? null, direction: root.dataset.primaryPageSlide ?? null,
          skeleton: !!main?.querySelector('.route-skeleton'), button: !!main?.querySelector('.bookshelf-empty-dashboard button') };
        const last = trace.phases.at(-1);
        if (!last || ['live','route','direction','skeleton','button'].some(k => last[k] !== sample[k])) {
          trace.phases.push(sample);
        }
      };
      new MutationObserver(stage).observe(root, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['data-primary-page-slide','data-primary-slide-live','data-primary-page'] });
      stage();
      document.addEventListener('click', event => {
        const item = event.target.closest?.('.bookshelf-empty-dashboard button');
        if (!item) return;
        const live = item.closest('main');
        window.__earlyBookClick = {
          trusted: event.isTrusted, direction: document.documentElement.dataset.primaryPageSlide,
          offset: Number.parseFloat(getComputedStyle(live).translate), received: item.textContent.trim(),
        };
      }, true);
    });
    await tab(page, 'bookshelf').tap();
    let dispatchAttempted = false;
    let immediateNull = false;
    try {
      const point = await page.waitForFunction(() => {
        const button = document.querySelector('.bookshelf-empty-dashboard button');
        const live = button?.closest('main[data-primary-slide-live]');
        const sample = { ms: performance.now(), button: !!button, live: !!live, hit: null };
        const { samples } = window.__bookTapTrace;
        if (samples.length < 512) samples.push(sample);
        if (!live) return false;
        const translate = getComputedStyle(live).translate;
        const r = button.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        Object.assign(sample, { raw: translate, x, y, buttonWidth: r.width, buttonHeight: r.height,
          width: live.getBoundingClientRect().width, viewportX: innerWidth, viewportY: innerHeight });
        if (!(Number.parseFloat(translate) > 7) || x >= innerWidth - 12 || y >= innerHeight - 74) return false;
        const element = document.elementFromPoint(x,y);
        sample.hit = button.contains(element);
        sample.hitTag = element?.tagName ?? null;
        return sample.hit ? {x,y} : false;
      }, null, { polling: 'raf', timeout: 1700 }).then(h => h.jsonValue());
      dispatchAttempted = true;
      await page.touchscreen.tap(point.x, point.y);
      const click = await page.evaluate(() => window.__earlyBookClick);
      immediateNull = click === null;
      await testInfo.attach('trusted-in-flight-tool.json', { body: Buffer.from(JSON.stringify(click)), contentType:'application/json' });
      expect(click).toMatchObject({ trusted: true, direction: 'right', received: '教材を追加' });
      expect(click.offset).toBeGreaterThan(0);
      await expect(page.getByRole('dialog')).toBeVisible();
    } finally {
      // Preserve the exact initial assertion. The delayed snapshot runs only once that
      // assertion has already rejected null. Never substitute a late event for a pass.
      try {
        const trace = await page.evaluate(async watchLate => {
          const log = window.__bookTapTrace;
          log.retrievedAt = performance.now();
          if (watchLate) await new Promise(resolve => setTimeout(resolve, 350));
          log.endAt = performance.now();
          log.lateClickPresent = Boolean(window.__earlyBookClick);
          log.dialogPresent = Boolean(document.querySelector('[role="dialog"],dialog[open]'));
          window.__stopBookTapHeartbeat?.();
          return log;
        }, dispatchAttempted && immediateNull);
        await testInfo.attach('trusted-in-flight-observations.json', {
          body: Buffer.from(JSON.stringify({ dispatchAttempted, immediateNull, ...trace })), contentType:'application/json',
        });
      } catch (error) {
        // Never mask a primary failure or expose unrelated page data.
        console.warn('Trusted-tap diagnostics unavailable:', error?.name ?? 'unknown');
      }
    }
  });
}
