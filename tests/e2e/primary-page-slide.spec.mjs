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

async function boot(page, motion = 'standard', reducedMotion = 'no-preference') {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion });
  const offsite = [];
  await page.route('**/*', route => {
    if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(route.request().url()).hostname)) return route.continue();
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
  await page.goto('/');
  await expect(page.locator(targets.home)).toBeVisible({ timeout: 15_000 });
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
      const next = getComputedStyle(root, '::view-transition-new(laplans-primary-page)');
      const overlay = getComputedStyle(root, '::view-transition');
      const x = css => css.transform === 'none' ? 0 : new DOMMatrixReadOnly(css.transform).m41;
      state.frames.push({ direction, oldName: old.animationName, newName: next.animationName,
        oldDuration: old.animationDuration, newDuration: next.animationDuration, oldX: x(old), newX: x(next), clip: overlay.clipPath, overlayInput: overlay.pointerEvents, nav: measure(navbar),
        header: measure(document.querySelector('.primary-app-header')), opaque: Boolean(document.querySelector('main[data-primary-route-opaque]')) });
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
      frame.newName.startsWith('laplans-primary-page-in-') && frame.oldX * frame.newX < -1
    )), { message: 'The actual old and new route snapshots must move simultaneously in opposite offsets' }).toBe(true);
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
    expect(evidence.frames.some(frame => frame.oldName.startsWith('laplans-primary-page-') || frame.newName.startsWith('laplans-primary-page-'))).toBe(false);
    return;
  }
  expect(evidence.directions).toEqual([direction]);
  const frames = evidence.frames.filter(frame => frame.direction === direction &&
    frame.oldName.startsWith('laplans-primary-page-out-') && frame.newName.startsWith('laplans-primary-page-in-'));
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.some(frame => frame.opaque)).toBe(true);
  expect(frames.some(frame => direction === 'right' ? frame.oldX < -1 && frame.newX > 1 : frame.oldX > 1 && frame.newX < -1)).toBe(true);
  const outgoing = direction === 'right' ? 'left' : 'right';
  const positions = ['ai-planning','schedule','home','bookshelf','timetable'];
  const expectedDuration = Math.abs(positions.indexOf(to) - positions.indexOf(from)) > 1 ? '0.36s' : '0.3s';
  for (const frame of frames) {
    expect(frame.oldName).toBe(`laplans-primary-page-out-${outgoing}`);
    expect(frame.newName).toBe(`laplans-primary-page-in-${direction}`);
    expect(frame.oldDuration).toBe(expectedDuration);
    expect(frame.newDuration).toBe(expectedDuration);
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
  await transition(page, testInfo, 'home', 'bookshelf', 'right', { spatial: supportsTransitions });
  await transition(page, testInfo, 'bookshelf', 'ai-planning', 'left', { spatial: supportsTransitions });
  await transition(page, testInfo, 'ai-planning', 'timetable', 'right', { keyboard: true, spatial: supportsTransitions });
  expect(offsite).toEqual([]);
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
