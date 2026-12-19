import { captureSelection, E2E_TIMEZONE, expect, expectInlineMotion, nav, seed, tab, test } from './support/primary-nav-selection.mjs';

test.use({ timezoneId: E2E_TIMEZONE, hasTouch: true, skipStartupVideo: false, skipFirstRunTutorial: false, reducedMotion: 'no-preference' });

test('trusted Home and Schedule taps open the selected plate in place after the natural intro', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.addInitScript(() => {
    localStorage.setItem('laplance-first-run-tour-v1:nav-motion-user', 'done');
    document.addEventListener('ended', event => {
      if (event.target.matches?.('video.startup-video__media')) {
        window.__primaryNavIntro = [event.isTrusted, event.target.currentTime, event.target.duration];
      }
    }, true);
  });
  await page.goto('/');
  await expect(tab(page, 'ホーム')).toHaveAttribute('aria-current', 'page', { timeout: 15_000 });
  expect(await page.evaluate(() => window.__primaryNavIntro)).toEqual([true, 5, 5]);
  for (const [id, label] of [['schedule', '予定'], ['home', 'ホーム']]) {
    await captureSelection(page, id);
    await tab(page, label).locator('svg').tap();
    await expect(tab(page, label)).toHaveAttribute('aria-current', 'page');
    await expectInlineMotion(page, true);
    // This case compares two full transitions; the desktop reversal test covers interrupting one.
    await expect.poll(() => nav(page).evaluate(bar => bar.getAnimations({ subtree: true }).length)).toBe(0);
  }
});
