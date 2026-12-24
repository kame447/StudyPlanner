import { expect, test } from './support/fixed-clock.mjs';
import { clickPrimaryNav, seedRegressionUser } from './support/ui-regression.mjs';
import { installWeeklyConversationSeeder } from './support/weekly-conversation-seed.mjs';

// Desktop automation cannot open an iOS keyboard. Simulate its VisualViewport
// boundary while keeping the full App, persisted messages and DOM layout real.
// Actual Safari keyboard/pinch interaction remains a separate device check.
async function seedConversationAndViewport(page, withPreview = false) {
  await seedRegressionUser(page);
  await installWeeklyConversationSeeder(page);
  const initialViewport = page.viewportSize();
  if (!initialViewport) throw new Error('The visual-viewport fixture requires an explicit browser viewport');
  await page.addInitScript(({ withPreview, viewportHeight }) => {
    const viewport = window.visualViewport;
    // Init scripts run before the viewport meta tag. Mobile innerHeight can
    // still describe the default 980px layout viewport here, not the configured
    // device viewport. Use the runner's size until the test explicitly resizes.
    const metrics = { height: viewportHeight, offsetTop: 0, scale: 1 };
    for (const key of Object.keys(metrics)) {
      Object.defineProperty(viewport, key, { configurable: true, get: () => metrics[key] });
    }
    window.__aiComposerViewport = {
      set(next, event = 'resize') {
        Object.assign(metrics, next);
        if (event) viewport.dispatchEvent(new Event(event));
      },
      visibility(state) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
      },
    };
    const ownerId = 'ui-regression-user';
    const weekStartDate = '2026-08-17';
    const now = new Date().toISOString();
    const messages = Array.from({ length: 24 }, (_, index) => ({
      id: `viewport-message-${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `会話履歴 ${index + 1}。入力中もこれまでの相談を読み返せます。`,
      createdAt: now,
    }));
    const draftBlocks = withPreview ? [{
      id: 'viewport-preview', userId: ownerId, date: '2026-08-19',
      startTime: '09:00', endTime: '10:00', title: 'プレビュー確認', subject: '数学',
      type: 'study', label: '数学', source: 'ai', status: 'draft', userEdited: false,
      createdAt: now, updatedAt: now,
    }] : [];
    window.__seedWeeklyConversation({ ownerId, weekStartDate, state: {
      weekStartDate, revision: 1, conversationRequestSequence: 0,
      mode: withPreview ? 'draft_created' : 'collecting_tasks',
      draftBlocks, previewCandidates: [], messages, updatedAt: now,
    } });
  }, { withPreview, viewportHeight: initialViewport.height });
}

async function changeViewport(page, metrics, event = 'resize') {
  await page.evaluate(({ metrics, event }) => window.__aiComposerViewport.set(metrics, event), { metrics, event });
}

async function scrollConversationToStart(page, conversation, { browserName, isMobile }) {
  await expect(conversation).toHaveCSS('overflow-y', 'auto');
  expect(await conversation.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
  if (browserName === 'webkit' && isMobile) {
    // Playwright mobile WebKit does not support mouse.wheel. Establish the
    // reader-position boundary directly, then exercise the real DOM/layout
    // retention checks below. Chromium still verifies the native wheel path;
    // neither this nor the viewport fixture substitutes for an iOS touch test.
    await conversation.evaluate(element => { element.scrollTop = 0; });
  } else {
    const rect = await conversation.boundingBox();
    if (!rect) throw new Error('Conversation scroll surface is not measurable');
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.wheel(0, -10000);
  }
  await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBe(0);
}

async function readLayout(page) {
  return page.evaluate(() => {
    const conversation = document.querySelector('.ai-planning-conversation');
    const box = selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height };
    };
    return {
      top: visualViewport.offsetTop, bottom: visualViewport.offsetTop + visualViewport.height,
      shell: box('.app-shell'), header: box('.primary-app-header'),
      conversation: box('.ai-planning-conversation'),
      composer: box('.ai-planning-composer'), send: box('.ai-planning-send-button'),
      nav: box('.primary-bottom-nav'), scrollTop: conversation.scrollTop,
      endGap: conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop,
      windowScroll: window.scrollY,
    };
  });
}

async function expectReadableLayout(page) {
  await expect.poll(async () => {
    const layout = await readLayout(page);
    return layout.conversation.height;
  }).toBeGreaterThan(80);
  const layout = await readLayout(page);
  expect(layout.shell.top).toBeGreaterThanOrEqual(layout.top - 1);
  expect(layout.shell.bottom).toBeLessThanOrEqual(layout.bottom + 1);
  expect(layout.conversation.top).toBeGreaterThanOrEqual(layout.top);
  expect(layout.header.bottom).toBeLessThanOrEqual(layout.conversation.top + 1);
  expect(layout.conversation.bottom).toBeLessThanOrEqual(layout.composer.top + 1);
  expect(layout.composer.bottom).toBeLessThanOrEqual(layout.nav.top + 1);
  expect(layout.send.top).toBeGreaterThanOrEqual(layout.top);
  expect(layout.send.bottom).toBeLessThanOrEqual(layout.bottom);
  expect(layout.nav.bottom).toBeLessThanOrEqual(layout.bottom + 1);
}

test.describe('AI conversation stays readable with a reduced visual viewport', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const { width, height, keyboardHeight } of [
    { width: 320, height: 568, keyboardHeight: 400 },
    { width: 360, height: 640, keyboardHeight: 400 },
    { width: 390, height: 844, keyboardHeight: 460 },
    { width: 402, height: 874, keyboardHeight: 480 },
  ]) {
    test(`keeps history and composer visible during keyboard resize/pan at ${width}px`, async ({ page, browserName, isMobile }, testInfo) => {
      await page.setViewportSize({ width, height });
      await seedConversationAndViewport(page);
      await page.goto('/');
      await clickPrimaryNav(page, 'AI計画');
      const input = page.locator('.ai-planning-composer textarea');
      const conversation = page.locator('.ai-planning-conversation');
      const messages = conversation.locator('.ai-planning-message-row');
      await expect(messages).toHaveCount(24);
      await expect(input).not.toBeFocused();
      const initial = await readLayout(page);
      expect(initial.shell.height).toBe(height);
      await expectReadableLayout(page);
      await expect.poll(async () => (await readLayout(page)).endGap).toBeLessThanOrEqual(2);

      await input.tap();
      await expect(input).toBeFocused();
      await changeViewport(page, { height: keyboardHeight, offsetTop: 76 });
      await input.fill('前の相談を確認しながら入力\n2行目も保持');
      await expectReadableLayout(page);
      if (width === 320) {
        const headerLayout = await page.locator('.home-topbar').evaluate(header => {
          const plaque = header.querySelector('.home-date-paper').getBoundingClientRect();
          const streak = header.querySelector('.home-streak-card').getBoundingClientRect();
          const clippedValues = [...header.querySelectorAll('.home-date-value')].filter(value => {
            const range = document.createRange();
            range.selectNodeContents(value);
            const text = range.getBoundingClientRect();
            const cell = value.getBoundingClientRect();
            return text.left < cell.left - 0.75 || text.right > cell.right + 0.75
              || value.scrollWidth > value.clientWidth + 1;
          }).map(value => value.textContent);
          return { plaqueTop: plaque.top, streakBottom: streak.bottom, clippedValues };
        });
        expect(headerLayout.plaqueTop).toBeGreaterThanOrEqual(headerLayout.streakBottom - 1);
        expect(headerLayout.clippedValues).toEqual([]);
      }
      await expect.poll(async () => (await readLayout(page)).endGap).toBeLessThanOrEqual(2);
      await expect(messages.last()).toBeInViewport();
      await expect(page.getByRole('button', { name: '送信', exact: true })).toBeEnabled();
      const screenshotPath = testInfo.outputPath(`ai-composer-keyboard-${width}.png`);
      await page.screenshot({ path: screenshotPath });
      await testInfo.attach(`ai-composer-keyboard-${width}`, {
        path: screenshotPath, contentType: 'image/png',
      });

      // Scroll old messages while input remains focused. Neither typing nor
      // visual-viewport panning may put the user back at the conversation end.
      await scrollConversationToStart(page, conversation, { browserName, isMobile });
      await expect.poll(async () => (await readLayout(page)).scrollTop).toBe(0);
      await expect(input).toBeFocused();
      await expect(messages.first()).toBeInViewport();
      await changeViewport(page, { offsetTop: 110 }, 'scroll');
      await input.press('End');
      await input.press('a');
      expect((await readLayout(page)).scrollTop).toBe(0);
      await expect(messages.first()).toBeInViewport();
      await expectReadableLayout(page);
      await expect(messages).toHaveCount(24);

      // Dismissal restores full layout, including navigation, without losing
      // the draft or the reader position. Repeat to catch retained listeners.
      for (let cycle = 0; cycle < 2; cycle += 1) {
        await input.evaluate(element => element.blur());
        await changeViewport(page, { height, offsetTop: 0 });
        await expect(input).not.toBeFocused();
        await expectReadableLayout(page);
        expect((await readLayout(page)).scrollTop).toBe(0);
        await input.tap();
        await changeViewport(page, { height: keyboardHeight, offsetTop: 76 });
        await expectReadableLayout(page);
      }
      await expect(input).toHaveValue('前の相談を確認しながら入力\n2行目も保持a');
      expect((await readLayout(page)).windowScroll).toBe(initial.windowScroll);

      await input.evaluate(element => element.blur());
      await changeViewport(page, { height, offsetTop: 0 });
      await clickPrimaryNav(page, 'ホーム');
      await expect(page.locator('.ai-planning-view')).toBeHidden();
      await expect(page.getByRole('region', { name: 'AI計画', exact: true })).toHaveCount(0);
      await expect(page.locator('.app-shell')).not.toHaveCSS('position', 'fixed');
      expect(await page.locator('.app-shell').evaluate(element => ({
        height: element.style.getPropertyValue('--ai-planning-viewport-height'),
        top: element.style.getPropertyValue('--ai-planning-viewport-top'),
      }))).toEqual({ height: '', top: '' });
      await clickPrimaryNav(page, 'AI計画');
      await expect(messages).toHaveCount(24);
      await expect(input).toHaveValue('前の相談を確認しながら入力\n2行目も保持a');
      expect((await readLayout(page)).scrollTop).toBe(0);
      await expect(input).not.toBeFocused();
      await expectReadableLayout(page);
    });
  }

  test('does not reflow the chat during pinch zoom and restores geometry afterward', async ({ page }) => {
    await seedConversationAndViewport(page); await page.goto('/');
    await clickPrimaryNav(page, 'AI計画');
    await expect(page.locator('.ai-planning-message-row')).toHaveCount(24);
    const original = (await readLayout(page)).shell;
    await changeViewport(page, { scale: 1.5, height: 560, offsetTop: 160 });
    expect((await readLayout(page)).shell).toEqual(original);
    await changeViewport(page, { offsetTop: 220 }, 'scroll');
    expect((await readLayout(page)).shell).toEqual(original);
    await changeViewport(page, { scale: 1, height: 844, offsetTop: 0 });
    await expectReadableLayout(page);
  });

  for (const returnEvent of ['visibilitychange', 'pageshow']) {
    for (const followsEnd of [true, false]) {
      test(`restores full height after ${returnEvent} without resize (follows end: ${followsEnd})`, async ({ page, browserName, isMobile }, testInfo) => {
        await seedConversationAndViewport(page); await page.goto('/');
        await clickPrimaryNav(page, 'AI計画');
        const input = page.locator('.ai-planning-composer textarea');
        const conversation = page.locator('.ai-planning-conversation');
        await expect(conversation.locator('.ai-planning-message-row')).toHaveCount(24);
        await input.fill('別のアプリから戻っても下書きを保持');
        await input.evaluate(element => element.blur());
        await expect.poll(async () => (await readLayout(page)).endGap).toBeLessThanOrEqual(2);
        if (!followsEnd) {
          // Exercise viewport restoration on a real, readable conversation,
          // not a midpoint that has not moved onto the screen yet.
          await expect(page.locator('html')).not.toHaveAttribute('data-primary-page-slide', /.+/);
          await scrollConversationToStart(page, conversation, { browserName, isMobile });
        }
        const before = await readLayout(page);

        for (let cycle = 0; cycle < 2; cycle += 1) {
          await changeViewport(page, { height: 430, offsetTop: 80 });
          await expect.poll(async () => (await readLayout(page)).shell.height).toBe(430);
          // Explicitly synthetic lifecycle/geometry ordering: the return signal
          // arrives with the old keyboard size; metrics settle before paint and
          // no resize follows. This is not a physical iOS app-switch test.
          await page.evaluate(returnEvent => {
            if (returnEvent === 'visibilitychange') {
              window.__aiComposerViewport.visibility('hidden');
              window.__aiComposerViewport.visibility('visible');
            } else {
              window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            }
            window.__aiComposerViewport.set({ height: 844, offsetTop: 0 }, null);
          }, returnEvent);
          await expect.poll(async () => (await readLayout(page)).shell.height).toBe(844);
          await expectReadableLayout(page);
          const after = await readLayout(page);
          expect(Math.abs(after.nav.bottom - after.bottom)).toBeLessThanOrEqual(1);
          expect(after.windowScroll).toBe(before.windowScroll);
          if (followsEnd) expect(after.endGap).toBeLessThanOrEqual(2);
          else expect(after.scrollTop).toBe(before.scrollTop);
          await expect(input).toHaveValue('別のアプリから戻っても下書きを保持');
          await expect(input).not.toBeFocused();
        }
        await testInfo.attach(`ai-viewport-return-${returnEvent}-${followsEnd}`, {
          body: await page.screenshot(), contentType: 'image/png',
        });

        await clickPrimaryNav(page, 'ホーム');
        await page.evaluate(async () => {
          window.__aiComposerViewport.set({ height: 430, offsetTop: 80 }, null);
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          window.__aiComposerViewport.visibility('visible');
          await new Promise(resolve => requestAnimationFrame(resolve));
        });
        expect(await page.locator('.app-shell').evaluate(element => ({
          height: element.style.getPropertyValue('--ai-planning-viewport-height'),
          top: element.style.getPropertyValue('--ai-planning-viewport-top'),
        }))).toEqual({ height: '', top: '' });
        await expect(page.locator('.app-shell')).not.toHaveCSS('position', 'fixed');
      });
    }
  }

  test('respects the preview scroll lock while the viewport changes and releases both owners on close', async ({ page, browserName, isMobile }) => {
    await seedConversationAndViewport(page, true); await page.goto('/');
    await clickPrimaryNav(page, 'AI計画');
    await expect(page.locator('.ai-planning-message-row')).toHaveCount(24);
    await page.getByRole('button', { name: '計画プレビューを確認' }).click();
    const preview = page.getByRole('dialog', { name: '計画プレビュー' });
    await expect(preview).toBeVisible();
    const conversation = page.locator('.ai-planning-conversation');
    const pinnedTop = await conversation.evaluate(element => element.scrollTop);
    await changeViewport(page, { height: 460, offsetTop: 80 });
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBe(pinnedTop);
    await changeViewport(page, { offsetTop: 100 }, 'scroll');
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBe(pinnedTop);
    await changeViewport(page, { height: 844, offsetTop: 0 });
    await preview.getByRole('button', { name: '閉じる' }).click();
    await expect(preview).toBeHidden();
    await expect(conversation).toHaveCSS('overflow-y', 'auto');
    expect(await page.evaluate(() => ({
      root: document.documentElement.style.overflow,
      body: document.body.style.overflow, position: document.body.style.position,
    }))).toEqual({ root: '', body: '', position: '' });
    await expect(page.locator('.ai-planning-composer textarea')).not.toBeFocused();
    await expectReadableLayout(page);
    await scrollConversationToStart(page, conversation, { browserName, isMobile });
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBe(0);
    await expect(conversation.locator('.ai-planning-message-row').first()).toBeInViewport();
  });

});

test.describe('AI composer on desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  test('keeps desktop geometry and keyboard navigation intact', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await seedConversationAndViewport(page); await page.goto('/');
    await clickPrimaryNav(page, 'AI計画');
    const input = page.locator('.ai-planning-composer textarea');
    await expect(input).not.toBeFocused();
    await input.click();
    await input.fill('入力途中');
    await input.press('Shift+Enter');
    await input.press('a');
    await expect(input).toHaveValue('入力途中\na');
    await input.press('Tab');
    await expect(page.getByRole('button', { name: '音声入力', exact: true })).toBeFocused();
    await expectReadableLayout(page);
  });
});


for (const width of [390, 1280]) {
  test(`exposes the production composer by its accessible name at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await seedConversationAndViewport(page);
    await page.goto('/');
    await clickPrimaryNav(page, 'AI計画');

    // The placeholder changes during voice input, so the name must not rely on it.
    const composer = page.getByRole('textbox', { name: '週間計画にしたいこと', exact: true });
    await expect(composer).toBeVisible();
    await expect(composer).toHaveAttribute('placeholder', '予定や目標を入力...');
    await composer.fill('名前で入力欄を特定できる');
    await expect(composer).toHaveValue('名前で入力欄を特定できる');
  });

  test(`retains AI draft, attachment and DOM across navigation and settings history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await seedConversationAndViewport(page); await page.goto('/');
    await clickPrimaryNav(page, 'AI計画');
    const input = page.locator('.ai-planning-composer textarea');
    await input.fill('保存前の入力\n2行目');
    await page.locator('.ai-planning-attachment-input').setInputFiles({
      name: 'draft.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=', 'base64'),
    });
    const firstInput = await input.elementHandle();
    const originalConversation = await page.locator('.ai-planning-conversation').textContent();
    await page.evaluate(() => {
      window.__navigationSplashCount = 0;
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('.splash-screen') || node.querySelector('.splash-screen'))) window.__navigationSplashCount += 1;
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    for (const label of ['ホーム', '予定', '教材', '時間割', 'ホーム']) {
      await clickPrimaryNav(page, label);
      await expect(page.locator('.ai-planning-view')).toBeHidden();
      await expect(page.getByRole('region', { name: 'AI計画', exact: true })).toHaveCount(0);
      await expect(page.locator('.app-shell')).not.toHaveCSS('position', 'fixed');
      await expect(page.locator('.splash-screen')).toHaveCount(0);
      await page.evaluate(() => { window.__navigationSplashCount = 0; });
      await clickPrimaryNav(page, 'AI計画');
      await expect(input).toHaveValue('保存前の入力\n2行目');
      expect(await page.evaluate(() => window.__navigationSplashCount)).toBe(0);
      await expect(page.getByLabel('添付画像 draft.png')).toBeVisible();
      expect(await firstInput.evaluate(node => node === document.querySelector('.ai-planning-composer textarea'))).toBe(true);
      expect(await page.locator('.ai-planning-conversation').textContent()).toBe(originalConversation);
    }
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await expect(page.getByRole('main', { name: 'アプリ設定' })).toBeVisible();
    await expect(page.locator('.ai-planning-view')).toBeHidden();
    await page.goBack();
    await expect(input).toBeVisible(); await expect(input).toHaveValue('保存前の入力\n2行目');
    await page.goForward();
    await expect(page.getByRole('main', { name: 'アプリ設定' })).toBeVisible();
    await page.getByRole('button', { name: '戻る', exact: true }).click();
    await expect(input).toBeVisible(); await expect(page.getByLabel('添付画像 draft.png')).toBeVisible();
    expect(await page.evaluate(() => window.__navigationSplashCount)).toBe(0);
    expect(await page.evaluate(() => ({ root: document.documentElement.style.overflow,
      body: document.body.style.overflow, position: document.body.style.position })))
      .toEqual({ root: '', body: '', position: '' });
  });
}

test('late AI code loading never overrides a newer navigation or restarts the app splash', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let requested;
  const seen = new Promise(resolve => { requested = resolve; });
  await page.route(/\/assets\/AiPlanningView-[^/]+\.js$/, async route => {
    requested(); await gate; await route.continue();
  });
  await seedConversationAndViewport(page); await page.goto('/');
  await clickPrimaryNav(page, 'AI計画');
  await seen;
  const loading = page.getByRole('region', { name: 'AI計画を読み込み中', exact: true });
  const loadingStatus = page.getByRole('status').filter({ hasText: 'AI計画を読み込んでいます' });
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute('aria-busy', 'true');
  await expect(loadingStatus).toHaveCount(1);
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await clickPrimaryNav(page, 'ホーム');
  await expect(loading).toHaveCount(0);
  await expect(loadingStatus).toHaveCount(0);
  release();
  await expect(page.locator('.ai-planning-view')).toHaveCount(1);
  await expect(page.locator('.ai-planning-view')).toBeHidden();
  await expect(page.getByRole('navigation', { name: '主要ナビゲーション' })
    .getByRole('button', { name: 'ホーム', exact: true })).toHaveAttribute('aria-current', 'page');
  await clickPrimaryNav(page, 'AI計画');
  await expect(page.locator('.ai-planning-message-row')).toHaveCount(24);
  await expect(page.locator('.splash-screen')).toHaveCount(0);
});
