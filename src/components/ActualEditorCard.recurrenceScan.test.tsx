import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { expandPlansForDate } from '../lib/planRecurrence';
import type { Actual, Plan } from '../types/domain';
import { ActualEditorCard } from './ActualEditorCard';

vi.mock('../lib/planRecurrence', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/planRecurrence')>();
  return { ...original, expandPlansForDate: vi.fn(original.expandPlansForDate) };
});

const DATE = '2026-08-14';
const NEXT = '2026-08-15';
const NOW = '2026-08-14T09:30:00.000Z';
const plan: Plan = {
  id: 'plan-a', seriesId: 'plan-a', userId: 'owner-a', title: '英語', subject: '英語', date: DATE,
  startTime: '18:00', endTime: '18:30', repeat: 'none', repeatUntil: null, excludedDates: [],
  recurrenceRules: [], type: 'study', memo: '', createdAt: NOW, updatedAt: NOW,
};
const actual: Actual = {
  id: 'actual-a', userId: plan.userId, planId: plan.id, occurrenceDate: DATE,
  actualStartTime: plan.startTime, actualEndTime: plan.endTime, title: plan.title,
  subject: plan.subject, note: '', updatedAt: NOW,
};
const next = { ...plan, id: 'plan-b', seriesId: 'plan-b', date: NEXT, title: '移動先の予定' };
const additional = { ...next, id: 'plan-c', seriesId: 'plan-c', title: '追加の予定' };
const noop = () => undefined;
const noopAsync = async () => undefined;
let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.clearAllMocks();
});

function render(plans: Plan[], edited?: Actual) {
  const editor = <ActualEditorCard plan={plan} plans={plans} actual={edited} actuals={edited ? [edited] : []}
    onEditPlan={noop} onDeletePlan={noopAsync} onSaveActual={noopAsync} onDeleteActual={noopAsync}
    forceOpen hideToggleButton hidePlanActions />;
  act(() => { if (renderer) renderer.update(editor); else renderer = create(editor); });
}
function changeDate(value: string) {
  act(() => renderer!.root.findByProps({ type: 'date' }).props.onChange({ target: { value } }));
}
const candidates = () => renderer!.root.findAllByProps({ className: 'actual-editor-section standalone-link-section' });
function hasCandidateTitle(title: string) {
  return candidates().some(section => section.findAllByType('strong').some(node => node.children.join('').includes(title)));
}

it('does not expand recurrences while creating a record or refreshing the plans list', () => {
  render([plan, next]);
  render([plan, next, additional]);
  changeDate(NEXT);
  expect(renderer!.root.findByProps({ type: 'date' }).props.value).toBe(NEXT);
  expect(candidates()).toHaveLength(0);
  expect(expandPlansForDate).not.toHaveBeenCalled();
});

it('expands fresh candidates only while an existing record has moved to another date', () => {
  const originalPlans = [plan, next];
  const revisedPlans = [plan, next, additional];
  render(originalPlans, actual);
  render(originalPlans.slice(), actual);
  expect(expandPlansForDate).not.toHaveBeenCalled();
  expect(candidates()).toHaveLength(0);

  changeDate(NEXT);
  expect(expandPlansForDate).toHaveBeenCalledTimes(1);
  expect(expandPlansForDate).toHaveBeenLastCalledWith(originalPlans, NEXT);
  expect(hasCandidateTitle(next.title)).toBe(true);
  expect(hasCandidateTitle(additional.title)).toBe(false);

  render(revisedPlans, actual);
  expect(expandPlansForDate).toHaveBeenCalledTimes(2);
  expect(expandPlansForDate).toHaveBeenLastCalledWith(revisedPlans, NEXT);
  expect(hasCandidateTitle(additional.title)).toBe(true);

  changeDate(DATE);
  expect(candidates()).toHaveLength(0);
  expect(expandPlansForDate).toHaveBeenCalledTimes(2);
  changeDate(NEXT);
  expect(expandPlansForDate).toHaveBeenCalledTimes(3);
  expect(expandPlansForDate).toHaveBeenLastCalledWith(revisedPlans, NEXT);
  expect(hasCandidateTitle(additional.title)).toBe(true);
});
