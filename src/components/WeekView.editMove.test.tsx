import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePlannerDataState, type UsePlannerDataStateResult } from '../hooks/usePlannerDataState';
import { PlanEditorPanel } from './PlanEditorPanel';
import { ScheduleMoveDialog } from './ScheduleMoveDialog';
import { ScheduleMoveModeBanner } from './ScheduleMoveModeBanner';
import { ScheduleToolbar } from './ScheduleToolbar';
import { WeekView } from './WeekView';
import type { Plan } from '../types/domain';

const repo = vi.hoisted(() => ({
  getScheduleSnapshot: vi.fn(), getActuals: vi.fn(), getDayNotes: vi.fn(), getTodos: vi.fn(),
  getStudySubjects: vi.fn(), getStudyMaterials: vi.fn(), getScheduleTemplates: vi.fn(),
  getTimetableTerms: vi.fn(), getTimetablePeriods: vi.fn(), applyTimetableMutation: vi.fn(), upsertPlan: vi.fn(),
}));
vi.mock('../repositories', () => ({ plannerRepository: repo }));
vi.mock('react-dom', async original => ({
  ...await original<typeof import('react-dom')>(), createPortal: (node: ReactNode) => node,
}));

const plan: Plan = {
  id: 'p', seriesId: 'p', userId: 'owner', title: '数学', subject: '数学', type: 'study',
  date: '2026-12-31', startTime: '10:00', endTime: '11:00', repeat: 'none', repeatUntil: null,
  excludedDates: [], recurrenceRules: [], memo: '旧メモ', createdAt: '', updatedAt: '',
};
const noop = () => undefined;
class FocusNode {
  isConnected = true;
  dataset: { scheduleOccurrenceId?: string };
  constructor(id?: string) { this.dataset = { scheduleOccurrenceId: id }; }
  closest(selector: string) { return selector === '[data-schedule-occurrence-id]' && this.dataset.scheduleOccurrenceId ? this : null; }
  getBoundingClientRect() { return { top: 60, left: 60, right: 120, bottom: 120, width: 60, height: 60 }; }
  getAttribute() { return null; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  contains(node: unknown) { return this === node; }
  focus() { dom.activeElement = this; }
}
const dom = Object.assign(new EventTarget(), { body: {}, activeElement: null as FocusNode | null });
let state: UsePlannerDataStateResult;
let renderer: ReactTestRenderer | undefined;
function Harness() {
  state = usePlannerDataState({ userId: plan.userId, showNotice: noop });
  return <>
    <ScheduleToolbar viewMode={state.viewMode} selectedDate={state.selectedDate} monthDate={state.monthDate}
      onChangeView={state.setViewMode} onChangeMonth={state.changeMonth} onChangeWeek={state.openWeek} onChangeDay={state.openDay} />
    {state.viewMode === 'week' && <WeekView selectedDate={state.selectedDate} plans={state.plans} actuals={state.actuals}
      userId={plan.userId} onOpenPlan={state.openEditPlan} onOpenDay={state.openDay}
      onChangeWeek={state.openWeek} onMovePlan={state.movePlanOccurrence} />}
    {state.editorDraft && <PlanEditorPanel draft={state.editorDraft} submitLabel="更新" heading="編集"
      onChange={state.setEditorDraft} onCancel={state.closePlanEditor} onSubmit={() => state.savePlanDraft(state.editorDraft!)} />}
  </>;
}
beforeEach(async () => {
  vi.useFakeTimers();
  dom.activeElement = null;
  for (const name of ['HTMLElement', 'Element']) vi.stubGlobal(name, FocusNode);
  vi.stubGlobal('document', dom);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 390, innerHeight: 844, setTimeout, clearTimeout,
    requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16), cancelAnimationFrame: clearTimeout,
    matchMedia: () => ({ matches: true }) }));
  for (const fn of Object.values(repo)) fn.mockReset().mockResolvedValue([]);
  repo.getScheduleSnapshot.mockResolvedValue({ plans: [structuredClone(plan)], monthEvents: [] });
  repo.upsertPlan.mockResolvedValue(undefined);
  await act(async () => {
    renderer = create(<Harness />, { createNodeMock: element =>
      element.type === 'button' || element.type === 'aside' ? new FocusNode() : null });
  });
  await act(async () => { await state.loadPlannerData(plan.userId); state.openWeek(plan.date); });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});
const root = () => renderer!.root;
const byText = (label: string) => root().findAllByType('button').find(button => button.children.join('') === label)!;
const card = () => root().findAllByType('button').find(button => button.props['data-schedule-occurrence-id'])!;
const event = { preventDefault: noop, stopPropagation: noop };
function arm() {
  const target = new FocusNode(card().props['data-schedule-occurrence-id']);
  target.focus();
  act(() => root().findByType(WeekView).findByType('section').props.onKeyDown({ ...event, target, key: 'F10', shiftKey: true }));
  act(() => root().findByProps({ 'data-action': 'move' }).props.onClick(event));
  expect(root().findAllByType(ScheduleMoveModeBanner)).toHaveLength(1);
}
function openEditor() {
  const target = new FocusNode(card().props['data-schedule-occurrence-id']);
  target.focus();
  const click = { ...event, currentTarget: target, target, stopPropagation: vi.fn() };
  act(() => {
    root().findByType(WeekView).findByType('section').props.onClickCapture(click);
    if (!click.stopPropagation.mock.calls.length) card().props.onClick(click);
  });
  expect(state.editorDraft).toMatchObject({ title: plan.title, date: plan.date });
  return target;
}
async function submitMove() {
  act(() => byText('日時で指定').props.onClick());
  const dialog = root().findByType(ScheduleMoveDialog);
  act(() => dialog.findByProps({ type: 'time' }).props.onChange({ target: { value: '13:30' } }));
  await act(async () => { await dialog.findByType('form').props.onSubmit(event); });
}
it.each(['title', 'memo'] as const)('does not revert a saved %s when using move after editing the selected day', async field => {
  arm();
  openEditor();
  const changed = { [field]: '変更後' };
  const control = field === 'title' ? root().findByProps({ placeholder: '例: 数学の勉強' }) : root().findByType('textarea');
  act(() => control.props.onChange({ target: { value: '変更後' } }));
  await act(async () => { await byText('更新').props.onClick(); });
  expect(repo.upsertPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(changed));
  expect(state.plans[0]).toMatchObject(changed);
  expect(root().findAllByType(ScheduleMoveModeBanner)).toHaveLength(1);
  await submitMove();
  expect(repo.upsertPlan).toHaveBeenCalledTimes(2);
  expect(repo.upsertPlan).toHaveBeenLastCalledWith(expect.objectContaining({ ...changed, date: plan.date, startTime: '13:30', endTime: '14:30' }));
  expect(state.plans[0]).toMatchObject({ ...changed, date: plan.date, startTime: '13:30' });
});
it('restores the opener on cancel and keeps the chosen day when opening the next week and its day', () => {
  const opener = openEditor();
  expect(document.activeElement).not.toBe(opener);
  act(() => byText('キャンセル').props.onClick());
  act(() => { vi.advanceTimersByTime(17); });
  expect(document.activeElement).toBe(opener);
  expect(state.selectedDate).toBe(plan.date);
  arm();
  act(() => root().findByProps({ 'aria-label': '次の期間へ' }).props.onClick());
  expect(state.selectedDate).toBe('2027-01-07');
  expect(state.monthDate).toBe('2027-01-01');
  expect(root().findAllByType(ScheduleMoveModeBanner)).toHaveLength(0);
  act(() => root().findByProps({ 'aria-label': '前の期間へ' }).props.onClick());
  expect(root().findAllByType(ScheduleMoveModeBanner)).toHaveLength(0);
  act(() => root().findByProps({ 'aria-label': '2027年1月1日（金）' }).props.onClick());
  expect(state.selectedDate).toBe('2027-01-01');
  expect(state.viewMode).toBe('day');
  expect(repo.upsertPlan).not.toHaveBeenCalled();
});
it('does not write when precise move is canceled and still accepts the next explicit move', async () => {
  arm();
  act(() => byText('日時で指定').props.onClick());
  act(() => byText('キャンセル').props.onClick());
  expect(root().findAllByType(ScheduleMoveDialog)).toHaveLength(0);
  expect(root().findAllByType(ScheduleMoveModeBanner)).toHaveLength(0);
  expect(repo.upsertPlan).not.toHaveBeenCalled();
  arm();
  await submitMove();
  expect(repo.upsertPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ date: plan.date, startTime: '13:30', endTime: '14:30' }));
});
it('keeps move retry available on a rejected write and leaves canceled edits untouched', async () => {
  arm();
  openEditor();
  act(() => root().findByType('textarea').props.onChange({ target: { value: '破棄する変更' } }));
  act(() => byText('キャンセル').props.onClick());
  expect(repo.upsertPlan).not.toHaveBeenCalled();
  repo.upsertPlan.mockRejectedValueOnce(new Error('offline'));
  await submitMove();
  expect(root().findAllByType(ScheduleMoveDialog)).toHaveLength(1);
  expect(root().findByProps({ role: 'alert' }).children.join('')).toMatch(/移動/);
  expect(state.plans[0]).toMatchObject({ memo: plan.memo, startTime: plan.startTime });
  await act(async () => { await root().findByType(ScheduleMoveDialog).findByType('form').props.onSubmit(event); });
  expect(repo.upsertPlan).toHaveBeenCalledTimes(2);
  expect(state.plans[0]).toMatchObject({ memo: plan.memo, startTime: '13:30' });
  expect(root().findAllByType(ScheduleMoveDialog)).toHaveLength(0);
});
