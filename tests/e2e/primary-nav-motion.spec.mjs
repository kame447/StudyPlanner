import { captureSelection, E2E_TIMEZONE, expect, expectInlineMotion, nav, seed, tab, test } from './support/primary-nav-selection.mjs';

test.use({ timezoneId: E2E_TIMEZONE, reducedMotion: 'no-preference' });

for (const width of [320, 390, 1280]) {
  test(`the real bottom tabs share space without detached or overlapping hit areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await seed(page);
    await page.goto('/');
    const home = tab(page, 'ホーム');
    const schedule = tab(page, '予定');
    await expect(home).toHaveAttribute('aria-current', 'page');
    expect(await home.evaluate(button => button.getAnimations({ subtree: true }).length)).toBe(0);
    await captureSelection(page, 'schedule');
    await schedule.press('Enter');
    await expect(schedule).toBeFocused();
    expect(await schedule.evaluate(button => button.matches(':focus-visible'))).toBe(true);
    await expect(schedule).toHaveAttribute('aria-current', 'page');
    await expectInlineMotion(page);
    const activeWidth = await schedule.evaluate(button => {
      const plate = button.querySelector('.primary-nav-accent-plate');
      return { plate: plate.offsetWidth, button: button.offsetWidth, neighbors: [...button.parentElement.querySelectorAll('button:not(.active)')].map(node => node.offsetWidth) };
    });
    if (width < 700) {
      expect(activeWidth.plate / activeWidth.button).toBeGreaterThan(.90);
      expect(activeWidth.button / activeWidth.neighbors[0]).toBeCloseTo(1.75, 1);
    }
  });
}

test('a quick reverse resumes from live button and plate geometry and ends on the last selection', async ({ page }) => {
  await seed(page);
  await page.goto('/');
  const home = tab(page, 'ホーム');
  await expect(home).toHaveAttribute('aria-current', 'page');
  const capture = await nav(page).evaluateHandle(bar => Array.from(bar.querySelectorAll('svg')));
  const schedule = tab(page, '予定');
  // Freeze actual test-side CSS timelines for a reproducible in-flight reversal,
  // rather than hoping a pair of runner round trips beats the transition.
  await captureSelection(page, 'schedule', 0.45);
  await schedule.press('Enter');
  await expect.poll(() => page.evaluate(() => Boolean(window.__primaryNavInline?.held))).toBe(true);
  const held = await page.evaluate(() => window.__primaryNavInline.held);
  await captureSelection(page, 'home');
  await home.press('Enter');
  await expect.poll(() => page.evaluate(() => Boolean(window.__primaryNavInline?.end))).toBe(true);
  const reversed = await page.evaluate(() => window.__primaryNavInline);
  expect(Math.abs(reversed.start.plate.width - held.previousPlate.width)).toBeLessThan(1);
  expect(Math.abs(reversed.start.previousPlate.width - held.plate.width)).toBeLessThan(1);
  for (const [i, box] of held.boxes.entries()) {
    expect(Math.abs(reversed.start.boxes[i].x - box.x)).toBeLessThan(1);
    expect(Math.abs(reversed.start.boxes[i].width - box.width)).toBeLessThan(1);
  }
  expect(reversed.middle.hits).toEqual(reversed.ids.map(id => [id, id]));
  await expect(home).toHaveAttribute('aria-current', 'page');
  const state = await nav(page).evaluate((bar, original) => ({
    same: Array.from(bar.querySelectorAll('svg')).every((svg, index) => svg === original[index]),
    count: bar.querySelectorAll('[aria-current="page"]').length,
    oldTravel: bar.querySelectorAll('.home-nav-active-circle').length,
  }), capture);
  expect(state).toEqual({ same: true, count: 1, oldTravel: 0 });
  await expect.poll(() => schedule.locator('.primary-nav-accent-plate').evaluate(plate => Number(getComputedStyle(plate).opacity))).toBe(0);
});

test('device reduced motion changes selection by fading only in place', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seed(page);
  await page.goto('/');
  const schedule = tab(page, '予定');
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
  const metrics = () => schedule.evaluate(button => {
    const glyph = button.querySelector('svg');
    const plate = button.querySelector('.primary-nav-accent-plate');
    return [getComputedStyle(glyph).transform, getComputedStyle(plate).transform, getComputedStyle(plate).transitionDuration];
  });
  const before = await metrics();
  await captureSelection(page, 'schedule');
  await schedule.press('Enter');
  await expect(schedule).toHaveAttribute('aria-current', 'page');
  expect(await metrics()).toEqual(before);
  expect(before[2]).toContain('0.12s');
  await expect.poll(() => page.evaluate(() => Boolean(window.__primaryNavInline?.end))).toBe(true);
  const transitions = await page.evaluate(() => window.__primaryNavInline.transitions);
  expect(transitions).toEqual([[], [], [], [{ property: 'opacity', duration: 120 }]]);
  const reduced = await page.evaluate(() => window.__primaryNavInline);
  expect(reduced.cellAnimations).toEqual([[], [], [], [], []]);
  expect(reduced.before).toEqual(reduced.end.boxes);
});

test('off changes selection immediately without glyph or plate animation', async ({ page }) => {
  await seed(page, 'off');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  const shelf = tab(page, '教材');
  await captureSelection(page, 'bookshelf');
  await shelf.press('Enter');
  await expect(shelf).toHaveAttribute('aria-current', 'page');
  const state = await shelf.evaluate(button => ({
    moving: button.getAnimations({ subtree: true }).length,
    pressed: getComputedStyle(button).transitionDuration,
    opacity: getComputedStyle(button.querySelector('.primary-nav-accent-plate')).opacity,
  }));
  expect(state).toEqual({ moving: 0, pressed: '0s', opacity: '1' });
  await expect.poll(() => page.evaluate(() => Boolean(window.__primaryNavInline?.end))).toBe(true);
  const off = await page.evaluate(() => window.__primaryNavInline);
  expect(off.before).toEqual(off.end.boxes);
});

test('the active plate never catches a pointer and the neighboring glyph remains tappable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.goto('/');
  const time = tab(page, '時間割');
  await captureSelection(page, 'timetable');
  await time.press('Enter');
  await expectInlineMotion(page);
  const pointerState = await time.evaluate(button => {
    const plate = button.querySelector('.primary-nav-accent-plate');
    const bounds = plate.getBoundingClientRect();
    return { penetrable: getComputedStyle(plate).pointerEvents, own: document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 2)?.closest('button') === button };
  });
  expect(pointerState).toEqual({ penetrable: 'none', own: true });
  const shelf = tab(page, '教材');
  await shelf.locator('svg').click();
  await expect(shelf).toHaveAttribute('aria-current', 'page');
  expect(await shelf.evaluate(button => getComputedStyle(button).webkitTapHighlightColor)).toBe('rgba(0, 0, 0, 0)');
});

test('below standard a press does not animate its dip, even when the level changes mid-press', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.goto('/');
  const press = tab(page, '予定');
  const state = () => press.evaluate(button => ({
    duration: getComputedStyle(button).transitionDuration,
    transform: getComputedStyle(button).transform,
    running: button.getAnimations().length,
  }));
  const box = await press.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect.poll(async () => (await state()).transform).toBe('matrix(0.97, 0, 0, 0.97, 0, 0)');
  expect((await state()).duration).toBe('0.15s');

  // The device asks for less motion while the press is still held: the dip
  // is released at once instead of animating back.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
  expect(await state()).toEqual({ duration: '0s', transform: 'matrix(1, 0, 0, 1, 0, 0)', running: 0 });
  await page.mouse.up();
});

test('viewport and motion preference changes cancel a moving tile without changing selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.goto('/');
  await expect(tab(page, 'ホーム')).toHaveAttribute('aria-current', 'page');
  const movingCells = () => nav(page).evaluate(bar => Array.from(bar.querySelectorAll('button'))
    .flatMap(button => button.getAnimations()).filter(animation => !animation.transitionProperty).length);
  const hold = async (id, label) => {
    await captureSelection(page, id, 0.45);
    await tab(page, label).press('Enter');
    await expect.poll(() => page.evaluate(() => Boolean(window.__primaryNavInline?.held))).toBe(true);
    await expect.poll(() => movingCells()).toBeGreaterThan(0);
  };
  await hold('schedule', '予定');
  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(() => movingCells()).toBe(0);
  await expect(tab(page, '予定')).toHaveAttribute('aria-current', 'page');
  const fitted = await nav(page).evaluate(bar => Array.from(bar.querySelectorAll('button')).every(button => {
    const r = button.getBoundingClientRect();
    return r.width >= 44 && r.left >= 0 && r.right <= window.innerWidth;
  }));
  expect(fitted).toBe(true);
  await hold('home', 'ホーム');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
  await expect.poll(() => movingCells()).toBe(0);
  await expect(tab(page, 'ホーム')).toHaveAttribute('aria-current', 'page');
});
