import { E2E_TIMEZONE } from './support/fixed-clock.mjs';
import { expect, test } from './support/startup-ready.mjs';
import { expectSettled, nav, seed, tab } from './support/primary-nav-motion.mjs';

// On touch, only the decoration may travel. The selected glyph stays with its
// own button even while the decoration is over the previously selected button.
test.describe('primary navigation on touch', () => {
  // Sample actual CSS and Web Animations frames; this case has no date-dependent assertions.
  test.use({ timezoneId: E2E_TIMEZONE, hasTouch: true, skipStartupVideo: false, skipFirstRunTutorial: false, reducedMotion: 'no-preference' });

  test('Home and Schedule glyphs stay on their own buttons during indicator travel', async ({ page }) => {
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
      await nav(page).evaluate((element, target) => {
        function center(box) { return box.left + box.width / 2; }
        const incoming = element.querySelector(`[data-nav-item="${target}"] svg`);
        const outgoing = element.querySelector('[aria-current="page"] svg');
        const probe = {
          touch: false,
          frames: [],
          incomingWidth: incoming.getBoundingClientRect().width,
          outgoingWidth: outgoing.getBoundingClientRect().width,
        };
        window.__primaryNavTapProbe = probe;
        element.addEventListener('pointerdown', event => {
          probe.touch = event.isTrusted && event.pointerType === 'touch'
            && event.target.closest('[data-nav-item]')?.dataset.navItem === target;
        }, { passive: true, once: true });
        function sample() {
          const selected = Array.from(element.querySelectorAll('[aria-current="page"]'));
          const button = selected[0];
          if (button?.dataset.navItem === target) {
            const buttonX = center(button.getBoundingClientRect());
            const glyph = button.querySelector('svg');
            const circle = button.querySelector('.home-nav-active-circle');
            probe.frames.push({
              count: selected.length,
              sameGlyph: glyph === incoming,
              incomingWidth: glyph.getBoundingClientRect().width,
              outgoingWidth: outgoing.getBoundingClientRect().width,
              glyphOff: Math.abs(center(glyph.getBoundingClientRect()) - buttonX),
              circleOff: Math.abs(center(circle.getBoundingClientRect()) - buttonX),
            });
          }
          if (probe.frames.length < 36) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      }, id);
      await tab(page, label).locator('svg').tap();
      await expect(tab(page, label)).toHaveAttribute('aria-current', 'page');
      await expect.poll(async () => page.evaluate(() => window.__primaryNavTapProbe?.frames.length ?? 0)).toBeGreaterThan(5);
      await expectSettled(page);
      const probe = await page.evaluate(() => window.__primaryNavTapProbe);
      expect(probe.touch).toBe(true);
      expect(probe.frames.some(frame => frame.circleOff > 6)).toBe(true);
      expect(probe.frames.map(frame => frame.count).every(count => count === 1)).toBe(true);
      expect(Math.max(...probe.frames.map(frame => frame.glyphOff))).toBeLessThan(1);
      // Both glyphs change size in place, rather than jumping or swapping DOM
      // nodes. The sample after the badge lands is the eventual rest size.
      expect(probe.frames.every(frame => frame.sameGlyph)).toBe(true);
      const rest = probe.frames.at(-1);
      expect(probe.incomingWidth - rest.incomingWidth).toBeGreaterThan(2);
      expect(rest.outgoingWidth - probe.outgoingWidth).toBeGreaterThan(2);
      expect(probe.frames.some(frame =>
        frame.incomingWidth < probe.incomingWidth - 0.15 && frame.incomingWidth > rest.incomingWidth + 0.15
      )).toBe(true);
      expect(probe.frames.some(frame =>
        frame.outgoingWidth > probe.outgoingWidth + 0.15 && frame.outgoingWidth < rest.outgoingWidth - 0.15
      )).toBe(true);
    }
  });
});
