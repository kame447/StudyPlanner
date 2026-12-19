import { expect, test } from './support/startup-ready.mjs';

async function seedAuthenticatedUser(page) {
  await page.addInitScript(() => {
    const now = new Date().toISOString();
    const user = {
      id: 'primary-nav-color-user',
      email: 'primary-nav-color@example.com',
      username: 'primary-nav-color',
      avatar: '',
      createdAt: now,
    };

    localStorage.setItem('studyplanner.users', JSON.stringify([user]));
    localStorage.setItem('studyplanner.session', user.id);
    localStorage.setItem('studyplanner.plans', '[]');
    localStorage.setItem('studyplanner.actuals', '[]');
    localStorage.setItem('studyplanner.todos.v1', '[]');
    localStorage.setItem('studyplanner.studySubjects.v1', '[]');
    localStorage.setItem('studyplanner.studyMaterials.v1', '[]');
  });
}

async function expectActiveNavColorContract(page, label, glyph = 'rgb(255, 255, 255)') {
  const metrics = await page.evaluate((expectedLabel) => {
    const nav = document.querySelector('.primary-bottom-nav');
    const buttons = Array.from(nav?.querySelectorAll('button') ?? []);
    const activeButton = buttons.find((button) => button.classList.contains('active'));
    const inactiveButton = buttons.find((button) => !button.classList.contains('active'));
    const circle = activeButton?.querySelector('.primary-nav-accent-plate');
    const icon = activeButton?.querySelector('.primary-nav-icon-slot > svg');
    const activeLabel = activeButton?.querySelector('span:last-child');
    const inactiveIcon = inactiveButton?.querySelector('svg');

    if (
      !(activeButton instanceof HTMLElement) ||
      !(inactiveButton instanceof HTMLElement) ||
      !(circle instanceof HTMLElement) ||
      !(icon instanceof SVGElement) ||
      !(activeLabel instanceof HTMLElement) ||
      !(inactiveIcon instanceof SVGElement)
    ) {
      throw new Error('primary navigation color audit elements are missing');
    }

    return {
      activeText: activeLabel.textContent?.trim() ?? '',
      activeColor: getComputedStyle(activeButton).color,
      labelColor: getComputedStyle(activeLabel).color,
      circleBackground: getComputedStyle(circle).backgroundColor,
      circleColor: getComputedStyle(circle).color,
      iconColor: getComputedStyle(icon).color,
      iconStroke: getComputedStyle(icon).stroke,
      iconFill: getComputedStyle(icon).fill,
      inactiveColor: getComputedStyle(inactiveButton).color,
      inactiveIconStroke: getComputedStyle(inactiveIcon).stroke,
      expectedLabel,
    };
  }, label);

  expect(metrics.activeText).toBe(label);
  expect(metrics.activeColor).toBe(metrics.circleBackground);
  expect(metrics.labelColor).toBe(metrics.activeColor);
  expect(metrics.circleColor).toBe(glyph);
  expect(metrics.iconColor).toBe(glyph);
  expect(metrics.iconStroke).toBe(glyph);
  expect(metrics.iconFill).toBe('none');
  expect(metrics.inactiveColor).not.toBe(metrics.activeColor);
  expect(metrics.inactiveIconStroke).toBe(metrics.inactiveColor);
}

test('Home, Bookshelf and Timetable use green active chrome with a white outline glyph', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedAuthenticatedUser(page);
  await page.goto('/');

  await expect(page.locator('.primary-bottom-nav')).toBeVisible();
  await expectActiveNavColorContract(page, 'ホーム');

  await page.locator('.primary-bottom-nav button').filter({ hasText: '教材' }).click();
  await expect(page.locator('.bookshelf-view')).toBeVisible();
  await expectActiveNavColorContract(page, '教材');

  await page.locator('.primary-bottom-nav button').filter({ hasText: '時間割' }).click();
  await expect(page.locator('.timetable-view')).toBeVisible();
  await expectActiveNavColorContract(page, '時間割');
});

test('the plate follows a dark Sakura palette with the same active and inactive color contract', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedAuthenticatedUser(page);
  await page.addInitScript(() => {
    localStorage.setItem('study-planner-theme-mode', 'dark');
    localStorage.setItem('study-planner-theme-palette', 'sakura');
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--accent').trim())).toBe('#ef94ba');
  await expect(page.locator('.primary-bottom-nav')).toBeVisible();
  await expectActiveNavColorContract(page, 'ホーム', 'rgb(20, 36, 42)');
  await page.getByRole('navigation', { name: '主要ナビゲーション' }).getByRole('button', { name: '予定', exact: true }).click();
  await expect(page.locator('.schedule-main')).toBeVisible();
  await expectActiveNavColorContract(page, '予定', 'rgb(20, 36, 42)');
});

test('pixel appearance keeps the inline plate squared while the selected glyph remains outlined', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedAuthenticatedUser(page);
  await page.addInitScript(() => localStorage.setItem('study-planner-appearance', 'pixel'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'pixel');
  const active = page.locator('.primary-bottom-nav button[aria-current="page"]');
  await expect(active.locator('.primary-nav-accent-plate')).toHaveCSS('border-radius', '0px');
  await expect(active.locator('svg')).toHaveCSS('fill', 'none');
});
