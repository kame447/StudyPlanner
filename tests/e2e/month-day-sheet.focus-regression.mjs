import { expect, test } from '@playwright/test';

const ORGANIC_TIMEOUT = 17_000;

async function seedReturnedLocalProfile(page) {
  await page.addInitScript(() => {
    const now = new Date();
    const before = new Date(now);
    before.setDate(before.getDate() - 1);
    const date = [before.getFullYear(), before.getMonth() + 1, before.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
    const at = now.toISOString();
    const user = { id:'month-focus-local-synthetic', email:'month-focus@example.invalid', username:'month-focus', avatar:'', createdAt:at };
    const savedPlan = {
      id:'past-plan', seriesId:'past-plan', userId:user.id, title:'事前に保存した学習予定', date,
      startTime:'09:00', endTime:'10:00', subject:'数学', type:'study', repeat:'none', repeatUntil:null,
      excludedDates:[], recurrenceRules:[], memo:'', sourceType:'manual', createdAt:at, updatedAt:at,
    };
    localStorage.setItem('studyplanner.users', JSON.stringify([user]));
    localStorage.setItem('studyplanner.session', user.id);
    localStorage.setItem('studyplanner.plans', JSON.stringify([savedPlan]));
    for (const key of ['actuals','monthEvents','todos.v1','studySubjects.v1','studyMaterials.v1']) {
      localStorage.setItem('studyplanner.' + key, '[]');
    }
    // Observe the real browser event only. Do not click/skip, alter media, or mark startup/tour state complete.
    window.__monthNaturalEnded = null;
    document.addEventListener('ended', (event) => {
      const video = event.target;
      if (video instanceof HTMLVideoElement && video.closest('.startup-splash')) {
        window.__monthNaturalEnded = { trusted:event.isTrusted, duration:video.duration, time:video.currentTime };
      }
    }, true);
  });
}

test.use({viewport:{width:390,height:844}, reducedMotion:'no-preference', timezoneId:'Asia/Tokyo', locale:'ja-JP'});

test('Month sheet retains the original keyboard contract after genuine intro and independent first forward Tab', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    return /^https?:$/.test(url.protocol) && url.origin !== origin ? route.abort() : route.continue();
  });
  await seedReturnedLocalProfile(page);
  await page.goto('/');
  await expect(page.locator('.home-main:visible')).toBeVisible({timeout:ORGANIC_TIMEOUT});
  await expect(page.locator('.startup-splash:visible')).toHaveCount(0);
  const ended = await page.evaluate(() => window.__monthNaturalEnded);
  expect(ended?.trusted, 'genuine browser media ended; no skip or fallback accepted as completion').toBe(true);
  expect(ended?.duration).toBeCloseTo(5,1);
  expect(ended?.time).toBeCloseTo(ended?.duration,1);
  await test.info().attach('natural-intro', {contentType:'application/json', body:JSON.stringify(ended)});
  await expect(page.locator('.primary-bottom-nav')).toBeVisible();
  await page.locator('.primary-bottom-nav button').filter({hasText:'予定'}).click();
  await expect(page.locator('.schedule-month-view')).toBeVisible();
  const selected = page.getByRole('grid',{name:'月間カレンダー'}).locator('[aria-selected="true"]');
  await selected.focus();
  const screen=()=>page.evaluate(()=>{
    const dialog=document.querySelector('.month-day-sheet');
    const element=document.activeElement;
    return { inside:!!dialog?.contains(element),
      selected:element?.getAttribute('aria-selected'),
      focus:element?.getAttribute('aria-label') ?? element?.textContent?.trim().slice(0,45),
      scroll:Array.from(document.querySelectorAll('.schedule-main, .schedule-week-preview-scroll')).map(node=>node.scrollTop),
      modalOpen:!!dialog };
  });
  const start = await screen();
  expect(start.selected).toBe('true');
  // Space activates the existing button without changing Enter-to-edit.
  await page.keyboard.press('Space');
  const sheet=page.locator('.month-day-sheet');
  await expect(sheet).toBeVisible();
  const opened=await screen();
  await page.keyboard.press('Shift+Tab');
  const backward=await screen();
  await page.keyboard.press('Tab');
  const wrapped=await screen();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(320);
  const end=await screen();
  await test.info().attach('month-day-sheet-keyboard', {contentType:'application/json',
    body:JSON.stringify({start,opened,backward,wrapped,end})});
  expect.soft(opened.inside, 'modal owns initial focus').toBe(true);
  expect.soft(backward.inside, 'Shift+Tab stays in the sheet').toBe(true);
  expect.soft(wrapped.inside, 'Tab wraps in the sheet').toBe(true);
  expect.soft(end.modalOpen, 'Escape closes after existing motion').toBe(false);
  expect.soft(end.selected, 'opener focus restored').toBe('true');
  expect.soft(end.scroll, 'focus changes do not move the schedule scroller').toEqual(start.scroll);

  // Independent forward-first opening. The six retained original assertions above are unchanged.
  await selected.focus();
  await page.keyboard.press('Space');
  await expect(sheet).toBeVisible();
  const secondOpened = await screen();
  await page.keyboard.press('Tab');
  const firstForward = await screen();
  await page.keyboard.press('Shift+Tab');
  const reverseFromForward = await screen();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  const secondEnd = await screen();
  await test.info().attach('month-first-forward-keyboard', {contentType:'application/json',
    body:JSON.stringify({secondOpened,firstForward,reverseFromForward,secondEnd})});
  expect.soft(secondOpened.inside, 'second opening owns focus').toBe(true);
  expect.soft(firstForward.inside, 'first forward Tab stays in the sheet').toBe(true);
  expect.soft(reverseFromForward.inside, 'subsequent reverse Tab stays in the sheet').toBe(true);
  expect.soft(secondEnd.selected, 'second Escape restores opener').toBe('true');
});

test('Month Add transfers keyboard focus to the editor and restores the exact day without saving', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    return /^https?:$/.test(url.protocol) && url.origin !== origin ? route.abort() : route.continue();
  });
  await seedReturnedLocalProfile(page);
  await page.goto('/');
  await expect(page.locator('.home-main:visible')).toBeVisible({ timeout: ORGANIC_TIMEOUT });
  await expect(page.locator('.startup-splash:visible')).toHaveCount(0);
  const ended = await page.evaluate(() => window.__monthNaturalEnded);
  expect(ended?.trusted, 'real intro completion').toBe(true);
  expect(ended?.duration).toBeCloseTo(5, 1);
  expect(ended?.time).toBeCloseTo(ended?.duration, 1);
  await page.locator('.primary-bottom-nav button').filter({ hasText: '予定' }).click();
  await expect(page.locator('.schedule-month-view')).toBeVisible();
  const selected = page.getByRole('grid', { name: '月間カレンダー' }).locator('[aria-selected="true"]');
  const originalCell = await selected.elementHandle();
  const previousMonthEvents = await page.evaluate(() => localStorage.getItem('studyplanner.monthEvents'));
  await selected.focus();
  await page.keyboard.press('Space');
  const sheet = page.locator('.month-day-sheet');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('button', { name: '予定を追加', exact: true })).toBeFocused();

  await page.evaluate(() => {
    const focusChange = [];
    window.__monthEditorHandoffFocus = focusChange;
    document.addEventListener('focusin', ({ target }) => {
      if (!(target instanceof HTMLElement) || focusChange.length >= 20) return;
      focusChange.push({
        editor: Boolean(target.closest('.month-event-modal')),
        sheet: Boolean(target.closest('.month-day-sheet')),
        selected: target.getAttribute('aria-selected'),
        oldClosing: Boolean(document.querySelector('.month-day-sheet-overlay[data-state="closing"]')),
      });
    });
  });
  await page.keyboard.press('Enter');
  const editor = page.locator('.month-event-modal');
  await expect(editor).toBeVisible();
  const focusedSurface = () => page.evaluate(() => ({
    editor: Boolean(document.activeElement?.closest('.month-event-modal')),
    selected: document.activeElement?.getAttribute('aria-selected'),
    oldSheet: Boolean(document.querySelector('.month-day-sheet')),
  }));
  const opened = await focusedSurface();
  await expect(sheet).toHaveCount(0);
  const settled = await focusedSurface();
  await page.keyboard.press('Tab');
  const forward = await focusedSurface();
  await page.keyboard.press('Shift+Tab');
  const backward = await focusedSurface();
  await editor.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const restored = await originalCell.evaluate(node => node === document.activeElement);
  const trace = await page.evaluate(() => window.__monthEditorHandoffFocus);
  await test.info().attach('month-editor-handoff', {
    contentType: 'application/json', body: JSON.stringify({ ended, opened, settled, forward, backward, restored, trace }),
  });

  expect.soft(opened.editor, 'editor owns focus immediately after opening').toBe(true);
  expect.soft(settled.editor, 'old sheet exit must not take focus back from the editor').toBe(true);
  expect.soft(forward.editor, 'forward Tab stays in the editor').toBe(true);
  expect.soft(backward.editor, 'reverse Tab stays in the editor').toBe(true);
  expect.soft(restored, 'closing restores the exact launching day').toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('studyplanner.monthEvents'))).toBe(previousMonthEvents);
});

// Native nested date-picker regression: both real app entry points share the editor.
for (const entry of ['Month', 'Home']) {
  test(`${entry} date picker owns keyboard focus and Escape restores its exact launcher`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url());
      return /^https?:$/.test(url.protocol) && url.origin !== origin ? route.abort() : route.continue();
    });
    await seedReturnedLocalProfile(page);
    await page.goto('/');
    await expect(page.locator('.home-main:visible')).toBeVisible({ timeout: ORGANIC_TIMEOUT });
    await expect(page.locator('.startup-splash:visible')).toHaveCount(0);
    const ended = await page.evaluate(() => window.__monthNaturalEnded);
    expect(ended?.trusted, 'real intro completion').toBe(true);
    expect(ended?.duration).toBeCloseTo(5, 1);
    expect(ended?.time).toBeCloseTo(ended?.duration, 1);

    if (entry === 'Month') {
      await page.locator('.primary-bottom-nav button').filter({ hasText: '予定' }).click();
      await expect(page.locator('.schedule-month-view')).toBeVisible();
      const selected = page.getByRole('grid', { name: '月間カレンダー' }).locator('[aria-selected="true"]');
      await selected.focus();
      await page.keyboard.press('Space');
      const sheet = page.locator('.month-day-sheet');
      await expect(sheet).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(sheet.getByRole('button', { name: '予定を追加', exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(sheet).toHaveCount(0);
    } else {
      const row = page.getByRole('group', { name: '今日の予定の追加', exact: true });
      await row.getByRole('button', { name: '今日の予定に追加', exact: true }).click();
      await row.getByRole('button', { name: '予定を追加', exact: true }).click();
    }

    const editor = page.locator('.month-event-modal');
    await expect(editor).toBeVisible();
    const opener = editor.getByRole('button', { name: entry === 'Month' ? '開始日' : '終了日', exact: true });
    const originalOpener = await opener.elementHandle();
    const originalLabel = await opener.textContent();
    const previousMonthEvents = await page.evaluate(() => localStorage.getItem('studyplanner.monthEvents'));
    await opener.focus();
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    const picker = page.locator('.day-calendar-modal');
    await expect(picker).toBeVisible();
    const inside = () => picker.evaluate(card => card.contains(document.activeElement));
    const openedInside = await inside();
    const first = picker.getByRole('button', { name: '前月', exact: true });
    const last = picker.getByRole('button', { name: '今日', exact: true });
    await last.focus();
    await page.keyboard.press('Tab');
    const forwardInside = await inside();
    const forwardAtFirst = await first.evaluate(node => node === document.activeElement);
    await first.focus();
    await page.keyboard.press('Shift+Tab');
    const backwardInside = await inside();
    const backwardAtLast = await last.evaluate(node => node === document.activeElement);
    await page.keyboard.press('Escape');

    await test.info().attach('nested-date-picker-focus', { contentType: 'application/json', body: JSON.stringify({
      entry, ended, openedInside, forwardInside, forwardAtFirst, backwardInside, backwardAtLast,
    }) });
    expect.soft(openedInside, 'nested picker owns focus immediately upon keyboard opening').toBe(true);
    expect.soft(forwardInside && forwardAtFirst, 'Tab from final picker control wraps to its first').toBe(true);
    expect.soft(backwardInside && backwardAtLast, 'Shift+Tab from first picker control wraps to its last').toBe(true);
    await expect.soft(picker, 'Escape closes only the nested picker').toHaveCount(0, { timeout: 1000 });
    await expect(editor, 'the calendar event editor remains open').toBeVisible();
    await expect.soft(opener, 'Escape restores the exact date trigger').toBeFocused({ timeout: 1000 });
    expect.soft(await originalOpener.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await opener.textContent(), 'cancel leaves draft date unchanged').toBe(originalLabel);
    expect(await page.evaluate(() => localStorage.getItem('studyplanner.monthEvents'))).toBe(previousMonthEvents);
  });
}
