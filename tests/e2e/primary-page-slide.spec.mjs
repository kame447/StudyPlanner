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

async function arm(page, from, to) {
  await page.evaluate(({ from, to }) => {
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
    };
    navbar.addEventListener('click', onClick, true);
    function tick() {
      const direction = root.getAttribute('data-primary-page-slide');
      const old = getComputedStyle(root, '::view-transition-old(laplans-primary-page)');
      const live = document.querySelector('main[data-primary-slide-live]');
      const overlay = getComputedStyle(root, '::view-transition');
      const measureX = (value, width) => value === 'none' ? 0 : Number.parseFloat(value) * (value.split(' ')[0].endsWith('%') ? width / 100 : 1);
      const width = live?.getBoundingClientRect().width ?? 0;
      const incoming = live?.getAnimations().find(animation => animation.effect?.getKeyframes().some(frame => frame.translate));
      state.frames.push({ direction, oldName: old.animationName, newLive: Boolean(incoming),
        oldDuration: old.animationDuration, newDuration: incoming?.effect?.getTiming().duration, oldX: measureX(old.translate, width),
        newX: live ? measureX(getComputedStyle(live).translate, width) : 0, clip: overlay.clipPath, overlayInput: overlay.pointerEvents, nav: measure(navbar),
        header: measure(document.querySelector('.primary-app-header')),
        pendingHomeFit: Boolean(live?.querySelector('.home-dashboard[data-initial-layout-pending]')), opaque: Boolean(document.querySelector('main[data-primary-route-opaque]')) });
      if (state.frames.length < 300) raf = requestAnimationFrame(tick);
    }
    window.__primarySlideProbe = { state, stop() {
      observer.disconnect(); cancelAnimationFrame(raf); navbar.removeEventListener('click', onClick, true); return state;
    } };
    record();
    raf = requestAnimationFrame(tick);
  }, { from, to });
}

async function assertFinal(page, to) {
  await expect(tab(page, to)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.primary-bottom-nav [aria-current="page"]')).toHaveCount(1);
  await expect(page.locator(targets[to])).toBeVisible();
  await expect(page.locator(targets[to])).not.toHaveAttribute('data-initial-layout-pending');
}

async function transition(page, testInfo, from, to, direction, { keyboard = false, spatial = true } = {}) {
  await arm(page, from, to);
  if (keyboard) {
    await tab(page, to).focus();
    await page.keyboard.press('Enter');
  } else await tab(page, to).tap();
  await assertFinal(page, to);
  if (spatial) {
    await expect.poll(() => page.evaluate(() => window.__primarySlideProbe.state.frames.some(frame =>
      frame.direction && frame.oldName.startsWith('laplans-primary-page-out-') &&
      frame.newLive && frame.oldX * frame.newX < -1
    )), { message: 'The old snapshot and live destination must move simultaneously in opposite offsets' }).toBe(true);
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
  await page.evaluate(() => {
    window.__earlyBookClick = null;
    document.addEventListener('click', event => {
      const item = event.target.closest?.('.bookshelf-empty-dashboard button');
      if (!item) return;
      const live = item.closest('main');
      window.__earlyBookClick = {
        trusted: event.isTrusted, direction: document.documentElement.dataset.primaryPageSlide,
        offset: Number.parseFloat(getComputedStyle(live).translate), received: item.textContent.trim(),
      };
    }, true);
    window.__earlyBookInput = [];
    const markers = [];
    window.__earlyBookSearch = { polls: 0, firstAt: null, lastAt: null, maxGapMs: 0, percentBasisWidth: null, byReason: {}, markers };
    const recordMarkers = records => {
      if (records.length === 0 || markers.length >= 6) return;
      // Mutation records share the callback/drain time, not a per-mutation timestamp.
      const at = performance.now();
      for (const [index, { target, attributeName, oldValue }] of records.entries()) {
        if (markers.length >= 6) break;
        const next = records.find((record, i) => i > index && record.target === target && record.attributeName === attributeName);
        markers.push({ at, attribute: attributeName, from: oldValue, to: next ? next.oldValue : target.getAttribute(attributeName) });
      }
    };
    if (typeof MutationObserver === 'function') {
      try {
        const timeline = new MutationObserver(recordMarkers);
        window.__stopEarlyBookMarkers = () => {
          delete window.__stopEarlyBookMarkers;
          try { recordMarkers(timeline.takeRecords()); } finally { timeline.disconnect(); }
        };
        const observeMarker = (element, name) => {
          if (element) timeline.observe(element, { attributeFilter: [name], attributeOldValue: true });
        };
        observeMarker(document.documentElement, 'data-primary-page-slide');
        observeMarker(document.querySelector('.app-shell:not([hidden]) > main'), 'data-primary-slide-live');
      } catch {
        try { window.__stopEarlyBookMarkers?.(); } catch { /* Observer failure is only diagnostic. */ }
      }
    }
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      document.addEventListener(type, event => {
        if (window.__earlyBookInput.length >= 12) return;
        const target = event.target;
        window.__earlyBookInput.push({
          type, at: performance.now(), trusted: event.isTrusted,
          x: event.clientX, y: event.clientY,
          tag: target.tagName ?? null, id: target.id || null,
          classes: target.getAttribute?.('class') ?? null,
          navItem: target.closest?.('[data-nav-item]')?.getAttribute('data-nav-item') ?? null,
          onBookAdd: Boolean(target.closest?.('.bookshelf-empty-dashboard button')),
          direction: document.documentElement.dataset.primaryPageSlide ?? null,
        });
      }, { capture: true, passive: true });
    }
  });
  try {
    await tab(page, 'bookshelf').tap();
    const point = await page.waitForFunction(() => {
      const search = window.__earlyBookSearch, at = performance.now();
      if (search.lastAt !== null) search.maxGapMs = Math.max(search.maxGapMs, at - search.lastAt);
      if (search.polls === 0) search.firstAt = at;
      search.polls++;
      search.lastAt = at;
      const note = (reason, detail) => {
        const sample = { at, ...detail };
        const entry = search.byReason[reason];
        if (entry) { entry.count++; entry.last = sample; }
        else search.byReason[reason] = { count: 1, first: sample, last: sample };
        return false;
      };
      const button = document.querySelector('.bookshelf-empty-dashboard button');
      const live = button?.closest('main[data-primary-slide-live]');
      if (!live) return note(button ? 'not-moving' : 'no-button');
      const translate = getComputedStyle(live).translate;
      const r = button.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      const geometry = { translate, x, y };
      if (search.percentBasisWidth === null && translate.includes('%')) search.percentBasisWidth = live.offsetWidth;
      if (!(Number.parseFloat(translate) > 7)) return note('offset', geometry);
      if (x >= innerWidth - 12 || y >= innerHeight - 74) return note('bounds', geometry);
      const hit = document.elementFromPoint(x,y);
      if (!button.contains(hit)) return note('hit', { ...geometry, target: hit?.tagName ?? null, id: hit?.id || null });
      note('found', geometry);
      return {x,y, at: performance.now(), translate};
    }, null, { polling: 'raf', timeout: 1700 }).then(h => h.jsonValue()).catch(async error => {
      if (error?.name === 'TimeoutError') {
        try {
          const search = await page.evaluate(() => {
            window.__stopEarlyBookMarkers?.();
            const navClickAt = window.__earlyBookInput.find(event =>
              event.type === 'click' && event.trusted && event.navItem === 'bookshelf'
            )?.at ?? null;
            return { ...window.__earlyBookSearch, navClickAt };
          });
          await testInfo.attach('trusted-in-flight-point-search.json', {
            body: Buffer.from(JSON.stringify(search)), contentType: 'application/json',
          });
        } catch { /* Keep the original failure even if the diagnostic attachment fails. */ }
      }
      throw error;
    });
    await page.touchscreen.tap(point.x, point.y);
    const {click, input, observedAt} = await page.evaluate(() => ({
      click: window.__earlyBookClick, input: window.__earlyBookInput, observedAt: performance.now(),
    }));
    await testInfo.attach('trusted-in-flight-tool.json', { body: Buffer.from(JSON.stringify(click)), contentType:'application/json' });
    await testInfo.attach('trusted-in-flight-input-target.json', {
      body: Buffer.from(JSON.stringify({ point, input: input.filter(event => event.at >= point.at), observedAt })),
      contentType: 'application/json',
    });
    expect(click).toMatchObject({ trusted: true, direction: 'right', received: '教材を追加' });
    expect(click.offset).toBeGreaterThan(0);
    await expect(page.getByRole('dialog')).toBeVisible();
  } finally {
    await page.evaluate(() => window.__stopEarlyBookMarkers?.()).catch(() => {});
  }
});
