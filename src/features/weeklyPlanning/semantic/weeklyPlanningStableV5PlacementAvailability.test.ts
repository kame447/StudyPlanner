import { buildDayTimetableTimeEdit } from '../../../domain/dayTimetableTimeEdit';
import { createScheduleOccurrenceProjection } from '../../../domain/scheduleOccurrence';
import { createPlanFromDraft } from '../../../domain/planner';
import { buildDayOccurrenceCancellation } from '../../../domain/dayOccurrenceCancellation';
import { getEntryDurationMinutes } from '../../../lib/entryTimeRange';
import type { Plan, ScheduleTemplate } from '../../../types/domain';
import { describe, expect, it } from 'vitest';
import type { GenericSchedulerInput } from './weeklyPlanningGenericSchedulerInput';
import { buildPlacementWindowsByDate, buildPlacementBusyIntervals } from './weeklyPlanningStableV5PlacementAvailability';

function input(): GenericSchedulerInput {
  return {
    version: 'weekly-planning-generic-scheduler-input-v2',
    graphRevision: 1,
    ownerId: 'owner-1',
    horizon: {
      startDate: '2026-09-09',
      endDate: '2026-09-10',
      timeZone: 'Asia/Tokyo',
      planningWindowFactIds: [],
    },
    movableWorkItems: [],
    fixedTaskReservations: [],
    taskDateEligibilities: [],
    availabilityWindows: [{
      id: 'available-wednesday',
      kind: 'available',
      start: { date: '2026-09-09', time: '21:00' },
      end: { date: '2026-09-09', time: '23:00' },
      timeZone: 'Asia/Tokyo',
      constraintLevel: 'hard',
      sourceKind: 'user_declaration',
      sourceRef: 'availability-wednesday',
      ownerId: 'owner-1',
      graphRevision: 1,
    }],
    sourceSelections: [],
    relations: [],
    hardDateBounds: [],
    preferredPlacements: [],
    sourceFactRefs: [],
  };
}

describe('Stable V5 explicit hard availability ownership', () => {
  it('uses an explicit 21:00-23:00 availability window even though the fallback day ends at 22:00', () => {
    const windows = buildPlacementWindowsByDate({
      input: input(),
      dates: ['2026-09-09', '2026-09-10'],
      dayStartTime: '09:00',
      dayEndTime: '22:00',
    });

    expect(windows.get('2026-09-09')).toEqual([{ start: 21 * 60, end: 23 * 60 }]);
    expect(windows.get('2026-09-10')).toEqual([{ start: 9 * 60, end: 22 * 60 }]);
  });
});


it('canceled Plan and timetable occurrences do not remain busy through direct placement inputs', () => {
  const date = '2026-09-09', timestamp = `${date}T00:00:00Z`;
  const plan: Plan = { id: 'p', seriesId: 'p', userId: 'owner-1', title: 'Canceled', subject: '', date,
    startTime: '09:00', endTime: '10:00', type: 'study', repeat: 'none', repeatUntil: null, recurrenceRules: [],
    excludedDates: [date], memo: '', createdAt: timestamp, updatedAt: timestamp };
  const template: ScheduleTemplate = { id: 't', userId: 'owner-1', title: 'Canceled class', subject: '', type: 'school-event',
    weekday: 'wed', startTime: '12:00', endTime: '13:00', active: true, excludedDates: [date], memo: '', createdAt: timestamp, updatedAt: timestamp };
  const graph = input(); graph.availabilityWindows = [];
  const params = { input: graph, dates: [date], plans: [plan], scheduleTemplates: [template] };
  expect(buildPlacementBusyIntervals(params)).toEqual([]);
  expect(buildPlacementBusyIntervals({ ...params, plans: [{ ...plan, excludedDates: [] }] })).toHaveLength(1);
});

it('does not revive an imported timetable source after its saved Plan is canceled', () => {
  const date = '2026-09-09', timestamp = `${date}T00:00:00Z`;
  const template: ScheduleTemplate = { id: 't', userId: 'owner-1', title: 'Class', subject: '', type: 'school-event',
    weekday: 'wed', startTime: '12:00', endTime: '13:00', active: true, memo: '', createdAt: timestamp, updatedAt: timestamp };
  const plan: Plan = { id: 'p', seriesId: 'p', userId: 'owner-1', title: 'Imported', subject: '', date,
    startTime: '12:00', endTime: '13:00', type: 'school-event', repeat: 'none', repeatUntil: null, recurrenceRules: [],
    sourceType: 'timetable', sourceId: template.id, sourceDate: date, excludedDates: [date], memo: '', createdAt: timestamp, updatedAt: timestamp };
  const graph = input(); graph.availabilityWindows = [];
  expect(buildPlacementBusyIntervals({ input: graph, dates: [date], plans: [plan], scheduleTemplates: [template] })).toEqual([]);
  expect(buildPlacementBusyIntervals({ input: graph, dates: [date], plans: [], scheduleTemplates: [template] })).toHaveLength(1);
});

it('uses only the edited grouped class interval and restores it after single-day cancellation', () => {
  const date = '2026-09-09', timestamp = `${date}T00:00:00Z`;
  const template: ScheduleTemplate = { id: 't1', userId: 'owner-1', title: 'Class', subject: '', type: 'school-event',
    weekday: 'wed', startTime: '12:00', endTime: '13:00', periodNumber: 1, active: true, memo: '', createdAt: timestamp, updatedAt: timestamp };
  const data = { ownerId: 'owner-1', plans: [] as Plan[], monthEvents: [], timetableTerms: [],
    scheduleTemplates: [template, { ...template, id: 't2', periodNumber: 2, startTime: '13:00', endTime: '14:00' }] };
  const original = createScheduleOccurrenceProjection({ ...data, startDate: date, endDate: date }).occurrences[0];
  const saved = createPlanFromDraft(buildDayTimetableTimeEdit({ ...data, occurrence: original }, { startTime: '16:00', endTime: '17:30' }).draft);
  expect(saved.sourceDate).toBe(date); expect(saved.sourceId).toBe(original.source.backingId);
  data.plans = [saved];
  const graph = input(); graph.availabilityWindows = [];
  const busy = () => buildPlacementBusyIntervals({ input: graph, dates: [date], plans: data.plans, scheduleTemplates: data.scheduleTemplates });
  expect(busy()).toEqual([{ date, start: 15 * 60 + 50, end: 17 * 60 + 40 }]);
  const projection = createScheduleOccurrenceProjection({ ...data, startDate: date, endDate: date });
  expect(projection.occurrences).toHaveLength(1);
  const canceled = buildDayOccurrenceCancellation({ ...data, occurrence: projection.occurrences[0] });
  if (canceled.kind !== 'plan') throw Error('expected saved override');
  data.plans = [canceled.after]; expect(busy()).toEqual([]);
  data.plans = [canceled.before]; expect(busy()).toEqual([{ date, start: 15 * 60 + 50, end: 17 * 60 + 40 }]);
  const midnight = buildDayTimetableTimeEdit({ ...data, plans: [], occurrence: original }, { startTime: '23:00', endTime: '00:00' });
  data.plans = [createPlanFromDraft(midnight.draft)];
  expect(busy()).toEqual([{ date, start: 22 * 60 + 50, end: 24 * 60 }]);
});

function overnightOrdinaryPlan(): Plan {
  const date = '2026-09-09', timestamp = `${date}T00:00:00Z`;
  return { id: 'manual-night', seriesId: 'manual-night', userId: 'owner-1', title: '夜間予定', subject: '', date,
    startTime: '23:00', endTime: '00:30', type: 'other', sourceType: 'manual', busy: true, repeat: 'none',
    repeatUntil: null, excludedDates: [], recurrenceRules: [], memo: '', createdAt: timestamp, updatedAt: timestamp };
}

it('clips the overnight Plan only at day boundaries and buffers only its outer endpoints', () => {
  const plan = overnightOrdinaryPlan();
  const nextDate = '2026-09-10', graph = input();
  graph.availabilityWindows = [];
  const busy = (dates: string[]) => buildPlacementBusyIntervals({ input: graph, dates, plans: [plan], scheduleTemplates: [] });
  const first = { date: plan.date, start: 1370, end: 1440 };
  const tail = { date: nextDate, start: 0, end: 40 };
  expect(busy([plan.date, nextDate])).toEqual([first, tail]);
  expect(busy([plan.date])).toEqual([first]);
  expect(busy([nextDate])).toEqual([tail]);
});

it('retains the overnight Plan busy even when the external existing-plans source is stopped', () => {
  const plan = overnightOrdinaryPlan();
  const nextDate = '2026-09-10', graph = input();
  const busy = () => buildPlacementBusyIntervals({ input: graph, dates: [plan.date, nextDate], plans: [plan], scheduleTemplates: [] });
  const raw = [{ date: plan.date, start: 1370, end: 1440 }, { date: nextDate, start: 0, end: 40 }];
  graph.availabilityWindows = [{
    id: 'hard-from-source', kind: 'occupied', start: { date: plan.date, time: plan.startTime },
    end: { date: nextDate, time: plan.endTime }, timeZone: 'Asia/Tokyo', constraintLevel: 'hard',
    sourceKind: 'existing_plan', sourceRef: plan.id, ownerId: plan.userId, graphRevision: graph.graphRevision,
  }];
  graph.sourceSelections = [{
    id: 'selected', requestFactId: 'chosen-existing-plans', kind: 'existing_plans', selector: 'active',
    status: 'selected', sourceId: 'studyplanner-existing-plans', ownerId: plan.userId, graphRevision: graph.graphRevision,
  }];
  expect(busy()).toEqual([{ date: plan.date, start: 1380, end: 1440 }, { date: nextDate, start: 0, end: 30 }, ...raw]);
  graph.availabilityWindows = [];
  graph.sourceSelections = [{ ...graph.sourceSelections[0], id: 'deselected', status: 'deselected', sourceId: null }];
  expect(busy()).toEqual(raw);
});

it('does not add overnight busy time for excluded, free, invalid or class/registry Plan rows', () => {
  const plan = overnightOrdinaryPlan();
  const nextDate = '2026-09-10', graph = input();
  graph.availabilityWindows = [];
  for (const control of [
    { ...plan, occurrenceDate: plan.date, excludedDates: [plan.date] },
    { ...plan, busy: false },
    { ...plan, startTime: '23:00:00' },
    { ...plan, classTemplateId: 'class' },
    { ...plan, sourceType: 'timetable' as const, sourceId: 'imported' },
  ]) {
    expect(buildPlacementBusyIntervals({ input: graph, dates: [plan.date, nextDate], plans: [control], scheduleTemplates: [] })).toEqual([]);
  }
  for (const endTime of ['00:00', '24:00']) {
    expect(buildPlacementBusyIntervals({ input: graph, dates: [nextDate], plans: [{ ...plan, endTime }], scheduleTemplates: [] })).toEqual([]);
  }
  expect(buildPlacementBusyIntervals({
    input: graph, dates: [plan.date, nextDate], plans: [{ ...plan, endTime: '24:00' }], scheduleTemplates: [],
  })).toEqual([{ date: plan.date, start: 1370, end: 1440 }]);
});

it('splits only the owning Plan and only into eligible dates without changing legacy same-day rows', () => {
  // Sunday to Monday, also the first day of the next month.
  const date = '2027-02-01', previousDate = '2027-01-31';
  const plan = { ...overnightOrdinaryPlan(), date: previousDate };
  const foreign = { ...plan, userId: 'other-owner' };
  const graph = input();
  graph.horizon = { ...graph.horizon, startDate: date, endDate: date };
  graph.availabilityWindows = [];
  const busy = (row: Plan, dates = [date]) => buildPlacementBusyIntervals({ input: graph, dates, plans: [row], scheduleTemplates: [] });

  expect({
    foreignTail: busy(foreign),
    foreignBothDays: busy(foreign, [previousDate, date]),
    ownedTail: busy(plan),
    olderRecoverableShape: busy({ ...plan, date: '2027-01-30' }),
    legacyForeignSameDay: busy({ ...foreign, date, startTime: '09:00', endTime: '10:00' }),
    legacyForeignMidnight00: busy({ ...foreign, date, endTime: '00:00' }),
    legacyForeignMidnight24: busy({ ...foreign, date, endTime: '24:00' }),
  }).toEqual({
    foreignTail: [],
    foreignBothDays: [],
    ownedTail: [{ date, start: 0, end: 40 }],
    olderRecoverableShape: [],
    legacyForeignSameDay: [{ date, start: 530, end: 610 }],
    legacyForeignMidnight00: [],
    legacyForeignMidnight24: [{ date, start: 1370, end: 1440 }],
  });
});

it('does not treat a malformed start beyond 24:00 as an overnight busy interval', () => {
  const valid = overnightOrdinaryPlan();
  const malformed = { ...valid, startTime: '25:00' };
  const nextDate = '2026-09-10';
  const graph = input();
  graph.horizon = { ...graph.horizon, startDate: nextDate, endDate: nextDate };
  graph.availabilityWindows = [{
    ...graph.availabilityWindows[0]!,
    start: { date: nextDate, time: '00:00' },
    end: { date: nextDate, time: '02:00' },
  }];
  const dates = [nextDate];
  expect(buildPlacementWindowsByDate({ input: graph, dates, dayStartTime: '09:00', dayEndTime: '22:00' })
    .get(nextDate)).toEqual([{ start: 0, end: 120 }]);
  const busy = (plan: Plan) => buildPlacementBusyIntervals({
    input: graph, dates, plans: [plan], scheduleTemplates: [],
  });

  expect(getEntryDurationMinutes(valid.startTime, valid.endTime)).toBe(90);
  expect(busy(valid)).toEqual([{ date: nextDate, start: 0, end: 40 }]);
  expect(getEntryDurationMinutes(malformed.startTime, malformed.endTime)).toBe(0);
  expect(busy(malformed)).toEqual([]);
});
