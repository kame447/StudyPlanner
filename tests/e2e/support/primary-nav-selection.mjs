import { E2E_TIMEZONE } from './fixed-clock.mjs';
import { expect, test } from './startup-ready.mjs';

export { expect, test, E2E_TIMEZONE };

export async function seed(page, motion) {
  await page.addInitScript(motion => {
    if (localStorage.getItem('nav-selection-seeded')) return;
    const user = { id: 'nav-motion-user', email: 'nav@example.test', username: 'ナビ', avatar: '', createdAt: new Date().toISOString() };
    localStorage.setItem('studyplanner.users', JSON.stringify([user]));
    localStorage.setItem('studyplanner.session', user.id);
    for (const key of ['studyplanner.plans', 'studyplanner.actuals', 'studyplanner.todos.v1', 'studyplanner.studySubjects.v1', 'studyplanner.studyMaterials.v1']) localStorage.setItem(key, '[]');
    if (motion) localStorage.setItem('study-planner-motion', motion);
    localStorage.setItem('nav-selection-seeded', 'yes');
  }, motion);
}

export const nav = page => page.getByRole('navigation', { name: '主要ナビゲーション' });
export const tab = (page, name) => nav(page).getByRole('button', { name, exact: true });

export async function captureSelection(page, target, holdAt = null) {
  await nav(page).evaluate((bar, { target, holdAt }) => {
    const buttons = Array.from(bar.querySelectorAll('button'));
    const intended = buttons.find(button => button.dataset.navItem === target);
    const previous = buttons.find(button => button.ariaCurrent === 'page');
    const pieces = buttons.map(button => [button.querySelector('svg'), button.querySelector('.primary-nav-accent-plate')]);
    const measure = element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, x: box.x + box.width / 2, y: box.y + box.height / 2, left: box.left, right: box.right };
    };
    const bounds = () => buttons.map(measure);
    const probe = window.__primaryNavInline = {
      trustedTouch: false, before: bounds(), nativeClock: !globalThis.__pwClock,
    };
    bar.addEventListener('pointerdown', event => {
      probe.trustedTouch = event.isTrusted && event.pointerType === 'touch'
        && event.target.closest('button') === intended;
    }, { once: true, passive: true });

    // Actual View Transitions suppress hit testing while the DOM callback
    // updates the route. Observe the native handle so hit checks run on the
    // first painted frame, never on the document-only suppression phase.
    const previousDescriptor = Object.getOwnPropertyDescriptor(document, 'startViewTransition');
    const originalStart = document.startViewTransition;
    let pageTransition;
    function startAndObserve(...args) {
      const result = Reflect.apply(originalStart, this, args);
      if (document.documentElement.hasAttribute('data-primary-page-slide')) {
        pageTransition = result;
        restoreStart();
      }
      return result;
    }
    const restoreStart = () => {
      if (document.startViewTransition !== startAndObserve) return;
      if (previousDescriptor) Object.defineProperty(document, 'startViewTransition', previousDescriptor);
      else delete document.startViewTransition;
    };
    if (typeof originalStart === 'function') document.startViewTransition = startAndObserve;
    const change = new MutationObserver(async () => {
      if (intended.ariaCurrent !== 'page') return;
      change.disconnect();
      restoreStart();
      const index = buttons.indexOf(intended);
      const [glyph, plate] = pieces[index];
      const [previousGlyph, previousPlate] = pieces[buttons.indexOf(previous)];
      // Read and sample the browser-created transitions, not a fabricated
      // animation. Seek only in this oracle, then resume their actual clocks.
      const animated = [glyph, plate, previousGlyph, previousPlate];
      const animations = bar.getAnimations({ subtree: true });
      const animationsWithTiming = animations.map(animation => ({
        animation, time: animation.currentTime, duration: animation.effect.getComputedTiming().duration,
      }));
      if (pageTransition) {
        for (const { animation } of animationsWithTiming) animation.pause();
        const beforePaint = measure(glyph);
        probe.beforePagePaint = document.elementFromPoint(beforePaint.x, beforePaint.y)?.tagName;
        let started = true;
        try {
          await pageTransition.ready;
        } catch {
          // Cancelled native snapshots leave a genuine direct route change.
          started = false;
          await pageTransition.updateCallbackDone.catch(() => {});
        }
        await new Promise(requestAnimationFrame);
        probe.pagePaint = started ? 'moving' : 'cancelled';
        probe.pageAnimationNames = document.getAnimations().map(animation => animation.animationName)
          .filter(name => name?.startsWith('laplans-primary-page-'));
        probe.livePageAnimation = Boolean(document.querySelector('main[data-primary-slide-live]')?.getAnimations()
          .some(animation => animation.effect?.getKeyframes().some(frame => frame.translate)));
      }
      const positionAt = ratio => {
        for (const { animation, duration } of animationsWithTiming) {
          animation.pause();
          animation.currentTime = duration * ratio;
        }
        const boxes = bounds();
        const hits = boxes.map(({ left, right, y }) => [left + 3, right - 3].map(x =>
          document.elementFromPoint(x, y)?.closest('button')?.dataset.navItem,
        ));
        return {
          boxes, hits, bar: measure(bar),
          glyph: measure(glyph), plate: measure(plate), previousGlyph: measure(previousGlyph),
          previousPlate: measure(previousPlate), opacity: Number(getComputedStyle(plate).opacity),
          previousOpacity: Number(getComputedStyle(previousPlate).opacity),
        };
      };
      probe.transitions = animated.map(element => element.getAnimations().filter(animation => animation.transitionProperty).map(animation => ({
        property: animation.transitionProperty, duration: animation.effect.getComputedTiming().duration,
      })));
      probe.cellAnimations = buttons.map(button => button.getAnimations().map(animation => ({
        duration: animation.effect.getComputedTiming().duration,
        properties: Object.keys(animation.effect.getKeyframes()[0]),
      })));
      probe.ids = buttons.map(button => button.dataset.navItem);
      probe.start = positionAt(0);
      probe.middle = positionAt(0.5);
      probe.end = positionAt(1);
      if (holdAt === null) {
        for (const { animation, time } of animationsWithTiming) {
          animation.currentTime = time ?? 0;
          animation.play();
        }
      } else {
        probe.held = positionAt(holdAt);
      }
      probe.hit = pieces.map(([icon]) => {
        const point = measure(icon);
        return document.elementFromPoint(point.x, point.y)?.closest('button')?.dataset.navItem;
      });
      probe.ids = buttons.map(button => button.dataset.navItem);
      probe.next = bounds();
      probe.sameGlyphs = pieces.every(([icon], i) => buttons[i].querySelector('svg') === icon);
      probe.active = buttons.filter(button => button.ariaCurrent === 'page').length;
    });
    change.observe(bar, { attributes: true, attributeFilter: ['aria-current'], subtree: true });
  }, { target, holdAt });
}

export async function expectInlineMotion(page, touch = false) {
  await expect.poll(async () => page.evaluate(() => Boolean(window.__primaryNavInline?.end))).toBe(true);
  const p = await page.evaluate(() => window.__primaryNavInline);
  if (touch) expect(p.trustedTouch).toBe(true);
  expect(p.nativeClock).toBe(true);
  expect(p.active).toBe(1);
  expect(p.sameGlyphs).toBe(true);
  if (p.pagePaint === 'moving') {
    // Check during the visible page transition, not after it settles.
    expect(p.pageAnimationNames).toHaveLength(1);
    expect(p.pageAnimationNames[0]).toMatch(/^laplans-primary-page-out-/);
    expect(p.livePageAnimation).toBe(true);
  }
  expect(p.hit).toEqual(p.ids);
  for (const [i, box] of p.before.entries()) {
    expect(Math.abs(box.x - p.start.boxes[i].x)).toBeLessThan(1);
    expect(Math.abs(box.width - p.start.boxes[i].width)).toBeLessThan(3.5);
  }
  const target = p.end.boxes.findIndex(box => Math.abs(box.x - p.end.plate.x) < 1);
  expect(target).toBeGreaterThanOrEqual(0);
  expect(p.cellAnimations[target]).toContainEqual(expect.objectContaining({
    duration: 300, properties: expect.arrayContaining(['translate', 'scale']),
  }));
  expect(Math.abs(p.middle.plate.x - p.start.plate.x)).toBeGreaterThan(4);
  expect(Math.abs(p.end.plate.x - p.middle.plate.x)).toBeGreaterThan(2);
  expect(p.middle.boxes.some((box, i) => i !== target && Math.abs(box.x - p.start.boxes[i].x) > 4)).toBe(true);
  expect(p.transitions[0]).toContainEqual({ property: 'transform', duration: 300 });
  expect(p.transitions[2]).toContainEqual({ property: 'transform', duration: 300 });
  expect(p.transitions[3]).toContainEqual({ property: 'opacity', duration: 300 });
  expect(p.middle.plate.width - p.start.plate.width).toBeGreaterThan(1);
  expect(p.end.plate.width - p.middle.plate.width).toBeGreaterThan(1);
  expect(p.middle.glyph.width - p.start.glyph.width).toBeGreaterThan(.15);
  expect(p.end.glyph.width - p.middle.glyph.width).toBeGreaterThan(.15);
  expect(p.start.previousGlyph.width - p.middle.previousGlyph.width).toBeGreaterThan(.15);
  expect(p.middle.previousGlyph.width - p.end.previousGlyph.width).toBeGreaterThan(.15);
  expect(p.start.glyph.y - p.end.glyph.y).toBeGreaterThan(3);
  expect(Math.abs(p.end.glyph.y - p.end.plate.y)).toBeLessThan(1);
  expect(p.start.previousPlate.width - p.middle.previousPlate.width).toBeGreaterThan(1);
  expect(p.middle.previousPlate.width - p.end.previousPlate.width).toBeGreaterThan(1);
  expect([p.start.opacity, p.middle.opacity, p.end.opacity]).toEqual([1, 1, 1]);
  expect(p.middle.previousOpacity).toBeGreaterThan(0);
  expect(p.middle.previousOpacity).toBeLessThan(1);
  for (const f of [p.start, p.middle, p.end]) {
    expect(Math.abs(f.glyph.x - f.plate.x)).toBeLessThan(1);
    expect(Math.abs(f.plate.x - f.boxes[target].x)).toBeLessThan(1);
    expect(Math.abs(f.bar.x - p.start.bar.x)).toBeLessThan(1);
    expect(Math.abs(f.bar.width - p.start.bar.width)).toBeLessThan(1);
    expect(f.hits).toEqual(p.ids.map(id => [id, id]));
    for (const [i, box] of f.boxes.entries()) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      if (i > 0) expect(box.left - f.boxes[i - 1].right).toBeGreaterThanOrEqual(-1);
    }
  }
}
