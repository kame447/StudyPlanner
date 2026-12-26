import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createScheduleOccurrenceProjection } from '../domain/scheduleOccurrence';
import type { Plan } from '../types/domain';
import { useScheduleOccurrenceActions } from './useScheduleOccurrenceActions';
const plan: Plan = { id: 'p', seriesId: 'p', userId: 'u', title: '数学', subject: '数学', type: 'study', date: '2026-10-05',
  startTime: '11:00', endTime: '12:00', repeat: 'none', repeatUntil: null, excludedDates: [], recurrenceRules: [], memo: '', createdAt: '', updatedAt: '' };
const occurrences = createScheduleOccurrenceProjection({ ownerId: 'u', startDate: plan.date, endDate: plan.date, plans: [plan] }).occurrences;
let state: ReturnType<typeof useScheduleOccurrenceActions>;
let renderer: ReactTestRenderer | undefined;
const save = vi.fn(async () => undefined);
function Harness({ source = plan }: { source?: Plan }) {
  const currentOccurrences = createScheduleOccurrenceProjection({ ownerId: 'u', startDate: plan.date, endDate: plan.date, plans: [source] }).occurrences;
  state = useScheduleOccurrenceActions({ contextKey: 'same-context', viewedDate: plan.date, plans: [source], monthEvents: [], actuals: [], occurrences: currentOccurrences, onSaveActual: save,
    onDismissMenu() {}, canMove: true, canDelete: () => true, onDelete: async () => undefined, onOpenDetail() {}, onOpenPreparedRecord() {} });
  return null;
}
beforeEach(() => { vi.stubGlobal('window', { setTimeout, clearTimeout }); save.mockClear(); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
it('移動 arms a direct drag of that event; the dialog is only an explicit fallback', async () => {
  act(() => { renderer = create(<Harness />); });
  await act(async () => { await state.select('move', occurrences[0]); });
  expect(state.movingPlan).toBeNull();
  expect(state.armedMove).toMatchObject({ occurrenceId: occurrences[0].id, title: '数学', plan: { id: 'p' } });
  act(() => { state.openMoveDialog(); });
  expect(state.armedMove).toBeNull();
  expect(state.movingPlan).toMatchObject({ id: 'p' });
  act(() => { state.closeMove(); });
  expect(state.movingPlan).toBeNull();
  expect(state.armedMove).toBeNull();
});

it('disarms drag mode when the armed event leaves the view', async () => {
  act(() => { renderer = create(<Harness />); });
  await act(async () => { await state.select('move', occurrences[0]); });
  expect(state.armedMove).not.toBeNull();
  act(() => { renderer!.update(<Harness source={{ ...plan, excludedDates: [plan.date] }} />); });
  expect(state.armedMove).toBeNull();
});

it('a retained close callback cannot clear a newer move session in the same context', async () => {
  act(() => { renderer = create(<Harness />); });
  await act(async () => { await state.select('move', occurrences[0]); });
  const oldClose = state.closeMove;
  const first = state.armedMove;
  await act(async () => { await state.select('move', occurrences[0]); });
  act(() => { state.openMoveDialog(); });
  const next = state.movingPlan;
  expect(next).not.toBe(first?.plan);
  act(() => { oldClose(); });
  expect(state.movingPlan).toBe(next);
  act(() => { state.closeMove(); });
  expect(state.movingPlan).toBeNull();
});

it('disables every action for a missing current occurrence and rechecks a retained handler', async () => {
  act(() => { renderer = create(<Harness />); });
  const oldSelect = state.select;
  act(() => { renderer!.update(<Harness source={{ ...plan, excludedDates: [plan.date] }} />); });
  const actions = state.actionsFor(occurrences[0]);
  expect(actions).toHaveLength(6);
  expect(actions.every(action => action.disabledReason?.includes('予定が変更されました'))).toBe(true);
  await act(async () => { await oldSelect('complete', occurrences[0]); });
  expect(save).not.toHaveBeenCalled();
});

it('keeps the latest plan and duration when a retained move button opens the dialog', async () => {
  act(() => { renderer = create(<Harness />); });
  await act(async () => { await state.select('move', occurrences[0]); });
  const previousOpen = state.openMoveDialog;
  const edit = { ...plan, title: '数学演習', memo: '新版', endTime: '12:30' };
  act(() => { renderer!.update(<Harness source={edit} />); });
  expect(state.armedMove?.title).toBe(edit.title);
  act(() => { previousOpen(); });
  expect(state.movingPlan).toMatchObject({ title: edit.title, memo: edit.memo, endTime: edit.endTime });
});

it('does not revive the old move or a retained button when a plan leaves and returns', async () => {
  act(() => { renderer = create(<Harness />); });
  await act(async () => { await state.select('move', occurrences[0]); });
  const previousOpen = state.openMoveDialog;
  act(() => { renderer!.update(<Harness source={{ ...plan, excludedDates: [plan.date] }} />); });
  act(() => { renderer!.update(<Harness />); });
  expect(state.armedMove).toBeNull();
  act(() => { previousOpen(); });
  expect(state.movingPlan).toBeNull();
});

it('does not transfer a move to a replacement Plan sharing a timetable occurrence key', async () => {
  const original: Plan = { ...plan, sourceType: 'timetable', sourceId: 'slot-1', sourceDate: plan.date };
  const replacement = { ...original, id: 'replacement' };
  const project = (source: Plan) => createScheduleOccurrenceProjection({
    ownerId: plan.userId, startDate: plan.date, endDate: plan.date, plans: [source],
  }).occurrences[0];
  const target = project(original);
  expect(project(replacement).id).toBe(target.id);
  act(() => { renderer = create(<Harness source={original} />); });
  await act(async () => { await state.select('move', target); });
  expect(state.armedMove?.plan.id).toBe(original.id);
  const previousOpen = state.openMoveDialog;
  act(() => { renderer!.update(<Harness source={replacement} />); });
  act(() => { previousOpen(); });
  expect(state.movingPlan).toBeNull();
  expect(state.armedMove).toBeNull();
});
