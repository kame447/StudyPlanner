import { E2E_TODAY, expect, newFixedClockContext, test } from './support/fixed-clock.mjs';

async function seedDaySchedule(page) {
  await page.addInitScript(({ today }) => {
    const now = new Date().toISOString();
    const user = {
      id: 'schedule-longpress-delete-user',
      email: 'schedule-longpress-delete@example.com',
      username: 'schedule-longpress-delete',
      avatar: '',
      createdAt: now,
    };
    const basePlan = {
      id: 'held-plan',
      seriesId: 'held-plan',
      userId: user.id,
      title: '長押し削除確認',
      subject: '数学',
      type: 'study',
      date: today,
      startTime: '09:00',
      endTime: '10:00',
      repeat: 'none',
      repeatUntil: null,
      excludedDates: [],
      recurrenceRules: [],
      memo: '',
      sourceType: 'manual',
      createdAt: now,
      updatedAt: now,
    };
    const siblingPlan = {
      ...basePlan,
      id: 'sibling-plan',
      seriesId: 'sibling-plan',
      title: '残る予定',
      subject: '英語',
      startTime: '11:00',
      endTime: '12:00',
    };

    localStorage.setItem('studyplanner.users', JSON.stringify([user]));
    localStorage.setItem('studyplanner.session', user.id);
    localStorage.setItem('studyplanner.plans', JSON.stringify([basePlan, siblingPlan]));
    localStorage.setItem('studyplanner.actuals', '[]');
    localStorage.setItem('studyplanner.todos.v1', '[]');
    localStorage.setItem('studyplanner.studySubjects.v1', '[]');
    localStorage.setItem('studyplanner.studyMaterials.v1', '[]');
  }, { today: E2E_TODAY });
}

async function enableTouch(page) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 1,
  });
  return session;
}

async function dispatchTouch(session, type, x, y) {
  await session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints:
      type === 'touchEnd' || type === 'touchCancel'
        ? []
        : [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }],
  });
}

async function locatorCenter(locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Schedule item not measurable');
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

async function openDaySchedule(browser) {
  const context = await newFixedClockContext(browser, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await seedDaySchedule(page);
  await page.goto('/');
  await expect(page.locator('.primary-bottom-nav')).toBeVisible();
  await page.locator('.primary-bottom-nav button').filter({ hasText: '予定' }).click();
  await expect(page.locator('.schedule-workspace-shell')).toBeVisible();
  const dayTab = page.getByRole('tab', { name: '日', exact: true });
  if ((await dayTab.getAttribute('aria-selected')) !== 'true') {
    await dayTab.click();
  }
  // CDP below sends single physical coordinates and does not track an
  // element as it slides. Finish page entry before driving a hold gesture.
  await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
  const session = await enableTouch(page);
  return { context, page, session };
}

test('day short touch remains a normal tap', async ({ browser }) => {
  const { context, page } = await openDaySchedule(browser);
  const plan = page.locator('.timeline-plan-block').filter({ hasText: '長押し削除確認' });
  const { x, y } = await locatorCenter(plan);

  await page.touchscreen.tap(x, y);

  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: /長押し削除確認の操作/ })).toBeVisible();
  await context.close();
});

test('day held ring flick deletes only the selected item on the same touch release', async ({ browser }) => {
  const { context, page, session } = await openDaySchedule(browser);
  const plan = page.locator('.timeline-plan-block').filter({ hasText: '長押し削除確認' });
  const sibling = page.locator('.timeline-plan-block').filter({ hasText: '残る予定' });
  const { x, y } = await locatorCenter(plan);

  await dispatchTouch(session, 'touchStart', x, y);
  await page.waitForTimeout(300);

  const action = page.getByRole('menuitem', { name: '削除', exact: true });
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.locator('.schedule-week-drag-overlay')).toHaveCount(0);
  await expect(plan).toBeVisible();
  await expect(sibling).toBeVisible();

  await expect(action).toBeVisible();
  await expect(page.getByRole('menuitem')).toHaveText(['完了', '編集', '複製', '削除', '実績', '移動']);
  const destination = await locatorCenter(action);
  await dispatchTouch(session, 'touchMove', destination.x, destination.y);
  await expect(action).toHaveAttribute('data-gesture-selected', 'true');
  await expect(plan).toBeVisible(); // Selecting a direction is not a deletion yet.
  await dispatchTouch(session, 'touchEnd', destination.x, destination.y);
  await expect(plan).toHaveCount(0);
  await expect(sibling).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await context.close();
});

test('day held ring owns movement and cancellation releases scroll without deleting', async ({ browser }) => {
  const { context, page, session } = await openDaySchedule(browser);
  const plan = page.locator('.timeline-plan-block').filter({ hasText: '長押し削除確認' });
  const { x, y } = await locatorCenter(plan);
  const bodyOverflowBefore = await page.evaluate(() => getComputedStyle(document.body).overflow);
  const scrollYBefore = await page.evaluate(() => window.scrollY);

  await dispatchTouch(session, 'touchStart', x, y);
  await page.waitForTimeout(300);

  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.locator('.schedule-week-drag-overlay')).toHaveCount(0);

  await dispatchTouch(session, 'touchMove', x, y + 90);
  await page.waitForTimeout(50);

  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.locator('.schedule-week-drag-overlay')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('is-timeline-drag-interaction-locked')))
    .toBe(true);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollYBefore);

  await dispatchTouch(session, 'touchCancel', x, y + 90);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(plan).toBeVisible();
  await expect(page.locator('.timeline-plan-block').filter({ hasText: '残る予定' })).toBeVisible();
  await expect(page.locator('.schedule-week-drag-overlay')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('is-timeline-drag-interaction-locked')))
    .toBe(false);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).overflow)).toBe(bodyOverflowBefore);
  await context.close();
});

test('day action-menu deletion failure keeps the target available for retry without an unhandled error', async ({ browser }, testInfo) => {
  const { context, page } = await openDaySchedule(browser);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const readEvents = () => page.evaluate(() => JSON.parse(localStorage.getItem('studyplanner.scheduleEvents.v1') ?? '[]'));
  const before = await readEvents();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    let failures = 1;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'studyplanner.scheduleEvents.v1' && failures > 0) {
        failures -= 1;
        throw new DOMException('Fixture deletion failure', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  });
  const plan = page.locator('.timeline-plan-block').filter({ hasText: '長押し削除確認' });
  await plan.click();
  const menu = page.getByRole('dialog', { name: '長押し削除確認の操作', exact: true });
  const remove = menu.getByRole('button', { name: '予定を削除', exact: true });
  await expect(menu.locator('.schedule-action-item.danger')).toHaveCount(1);
  await remove.click();
  await expect(menu.getByRole('alert')).toContainText('もう一度');
  await expect(remove).toBeEnabled();
  expect(await readEvents()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath('day-menu-delete-recovery.png') });
  await remove.click();
  await expect(menu).toHaveCount(0);
  await expect(plan).toHaveCount(0);
  await expect(page.locator('.timeline-plan-block').filter({ hasText: '残る予定' })).toBeVisible();
  const original = before.find(event => event.id === 'plan:held-plan');
  expect(original).toBeDefined();
  // A one-off deletion removes its canonical source; Undo restores that identity.
  const expectDeleted = async () => {
    await expect.poll(async () => (await readEvents()).find(event => event.id === original.id)).toBeUndefined();
    expect((await readEvents()).filter(event => event.id !== original.id))
      .toEqual(before.filter(event => event.id !== original.id));
    expect(await readEvents()).toHaveLength(before.length - 1);
  };
  await expectDeleted();
  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expect(plan).toBeVisible();
  await expect.poll(async () => (await readEvents()).find(event => event.id === original.id))
    .toEqual({ ...original, updatedAt: expect.any(String) });
  await plan.click();
  await remove.click();
  await expect(plan).toHaveCount(0);
  await expectDeleted();
  await page.reload();
  await page.locator('.primary-bottom-nav button').filter({ hasText: '予定' }).click();
  await page.getByRole('tab', { name: '日', exact: true }).click();
  await expect(plan).toHaveCount(0);
  await expect(page.locator('.timeline-plan-block').filter({ hasText: '残る予定' })).toBeVisible();
  await expectDeleted();
  expect(pageErrors).toEqual([]);
  await context.close();
});
