import { expect, test } from '@playwright/test';

for (const reduced of [false, true]) {
  test('actual confirmation owns native keyboard and never writes (reduced=' + reduced + ')', async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort();
    });
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const failed = [];
    page.on('pageerror', error => failed.push(error.message));
    await page.goto('/real-weekly.html?actualFocus=1');
    const launcher = page.getByRole('button', { name: '実績を確認', exact: true });
    await expect(launcher).toBeVisible();
    const originalLauncher = await launcher.elementHandle();
    await launcher.focus();
    await expect(launcher).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', {name:'仮実績の確認'});
    const close = dialog.getByRole('button', {name:'閉じる', exact:true});
    const save = dialog.getByRole('button', {name:'この内容で実績を保存', exact:true});
    await expect(dialog).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(dialog).toBeFocused();
    await expect(dialog).toHaveAttribute('aria-modal','true');
    await expect(dialog.getByRole('listitem')).toHaveText(/数学 35分/);
    await expect(page.getByRole('dialog', {name:'計画プレビュー'})).toHaveCount(0);

    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(save).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toBeFocused();
    expect(await originalLauncher.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await page.evaluate(() => window.__realWeeklyEvents.filter(e => /actual-save|approved-plan/.test(e.type)))).toEqual([]);
    expect(failed).toEqual([]);
  });
}
