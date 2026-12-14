import { expect } from '@playwright/test';

// Call after the intended route has mounted, before measuring stationary
// geometry or sending raw screen coordinates. Motion and actual taps during
// the slide are covered separately, without this wait.
export async function waitForPrimaryPageSlideToSettle(page) {
  await expect(page.locator('html[data-primary-page-slide]')).toHaveCount(0);
}
