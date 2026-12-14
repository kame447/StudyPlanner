import { E2E_TODAY, expect } from './fixed-clock.mjs';

export async function seed(page, motion) {
  await page.addInitScript(({ today, motion }) => {
    if (localStorage.getItem('nav-motion-seeded')) return;
    const now = new Date().toISOString();
    const user = { id: 'nav-motion-user', email: 'nav@example.test', username: 'ナビ', avatar: '', createdAt: now };
    localStorage.setItem('studyplanner.users', JSON.stringify([user]));
    localStorage.setItem('studyplanner.session', user.id);
    for (const key of ['studyplanner.plans', 'studyplanner.actuals', 'studyplanner.todos.v1', 'studyplanner.studySubjects.v1', 'studyplanner.studyMaterials.v1']) {
      localStorage.setItem(key, '[]');
    }
    if (motion) localStorage.setItem('study-planner-motion', motion);
    localStorage.setItem('nav-motion-seeded', today);
  }, { today: E2E_TODAY, motion });
}

export const nav = page => page.getByRole('navigation', { name: '主要ナビゲーション' });
export const tab = (page, name) => nav(page).getByRole('button', { name, exact: true });

/** Animations on the selected circle, with the start offset of any travel. */
export const circleMotion = page => nav(page).evaluate(element => {
  const circle = element.querySelector('.home-nav-active-circle');
  return (circle?.getAnimations() ?? []).map(animation => {
    const frames = animation.effect.getKeyframes();
    return {
      properties: [...new Set(frames.flatMap(frame => Object.keys(frame)))]
        .filter(key => ['opacity', 'scale', 'translate', 'transform'].includes(key)).sort(),
      fromX: Number.parseFloat(String(frames[0].translate ?? '0')),
    };
  });
});

/** Where the circle is drawn, and where the selected item is. */
const landing = page => nav(page).evaluate(element => {
  const circle = element.querySelector('.home-nav-active-circle')?.getBoundingClientRect();
  const button = element.querySelector('[aria-current="page"]')?.getBoundingClientRect();
  return { circle: circle.left + circle.width / 2, button: button.left + button.width / 2 };
});

export async function expectSettled(page) {
  await expect.poll(async () => (await circleMotion(page)).length, { timeout: 2_000 }).toBe(0);
  const { circle, button } = await landing(page);
  expect(Math.abs(circle - button)).toBeLessThan(1);
}
