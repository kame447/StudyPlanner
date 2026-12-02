import { describe, expect, it } from 'vitest';
import { startOfCalendarWeek } from '../../semantic/weeklyPlanningCalendarResolver';
import { applyWeeklyPlanningVNextTurn, createEmptyWeeklyPlanningVNextState } from '../semantic/weeklyPlanningVNextTransaction';
import { projectWeeklyPlanningVNext } from '../projection/weeklyPlanningVNextProjection';
import { compileWeeklyPlanningVNextSchedulerInput, createWeeklyPlanningVNextSchedulerContext } from '../projection/weeklyPlanningVNextSchedulerGraph';
import { scheduleWeeklyPlanningStableV5Preview } from '../weeklyPlanningVNextV5Boundary';
import type { VNextAddFact, WeeklyPlanningVNextState } from '../weeklyPlanningVNextTypes';

// c-6: "N times this week" is recorded as a recurrence (`times_per_week`, count N). Once each session's amount is known, the
// plan has N sessions, not one: the count says how many, placement chooses the days. Week of 2026-11-02 (7 days).
const CURRENT = '2026-11-02';
const empty = { patch: [], remove: [], relate: [], defer: [] };

function state(options: { kind: string; count: number | null; perOccurrence?: boolean; start?: string; end?: string; weekStartsOn?: 'monday' | 'sunday' }): WeeklyPlanningVNextState {
  const add: VNextAddFact[] = [
    { kind: 'task', localId: 'kobun', category: 'study', title: '古文単語の暗記' },
    { kind: 'workload', localId: 'w', taskRef: { localId: 'kobun' }, componentRef: null, quantityRole: 'target', amount: 30, unitCode: 'minute',
      unitLabel: '分', rangeStart: null, rangeEnd: null, perOccurrence: options.perOccurrence ?? true, periodExpression: null },
    { kind: 'recurrence', localId: 'r', taskRef: { localId: 'kobun' }, targetRef: { localId: 'kobun' }, recurrenceKind: options.kind as never,
      count: options.count, days: [] },
  ];
  if (options.start && options.end) {
    const { start, end } = options;
    add.push({ kind: 'planning_window', localId: 'window', windowKind: 'absolute', value: `${start}/${end}`, start, end,
      yearBasis: { start: { origin: 'explicit', source: 'user_text', reference: start }, end: { origin: 'explicit', source: 'user_text', reference: end } } });
  }
  const result = applyWeeklyPlanningVNextTurn(createEmptyWeeklyPlanningVNextState(), { ...empty, add }, {
    expectedRevision: 0, acceptedDate: CURRENT, weekStartsOn: options.weekStartsOn ?? 'monday', planningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' },
    defaultPlanningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' }, conversationId: 'times', turnId: 't', turnKey: 't', sourceText: options.start && options.end ? `${options.start}から${options.end}まで` : 'synthetic' });
  if (result.status !== 'applied') throw new Error(JSON.stringify(result));
  return result.state;
}

function plan(s: WeeklyPlanningVNextState, weekStartsOn: 'monday' | 'sunday' = 'monday', notBeforeDate = CURRENT) {
  const projection = projectWeeklyPlanningVNext(s);
  const context = createWeeklyPlanningVNextSchedulerContext({ state: s, ownerId: 'owner', selectedDate: CURRENT,
    requestContext: { currentDate: CURRENT, currentTime: '09:00', notBeforeDate: CURRENT, notBeforeTime: '09:00', timeZone: 'Asia/Tokyo',
      weekStartsOn, startedAtIso: `${CURRENT}T00:00:00.000Z` } });
  const compiled = compileWeeklyPlanningVNextSchedulerInput({ state: s, projection, context });
  if (compiled.status !== 'compiled' || !compiled.compilation.input) throw new Error(`not compiled: ${compiled.status}`);
  const scheduled = scheduleWeeklyPlanningStableV5Preview({ input: compiled.compilation.input, graph: compiled.placementGraph, plans: [], monthEvents: [],
    scheduleTemplates: [], notBefore: { date: notBeforeDate, time: '09:00' } });
  if (scheduled.status !== 'ready') throw new Error(`not scheduled: ${scheduled.status}`);
  return { items: compiled.compilation.input.movableWorkItems, candidates: scheduled.candidates };
}

describe('"N times a week" with a known amount per session reaches the plan', () => {
  it.each([2, 3, 4, 5])('plans %i sessions of the stated amount, each on a different day', count => {
    const { items, candidates } = plan(state({ kind: 'times_per_week', count }));
    expect(items).toHaveLength(count);
    expect(new Set(items.map(item => item.id)).size).toBe(count);
    expect(candidates).toHaveLength(count);
    expect(candidates.every(candidate => candidate.durationMinutes === 30)).toBe(true);
    expect(new Set(candidates.map(candidate => candidate.date)).size).toBe(count);
  });

  it('keeps the single item when the count says one or is not a whole number (a missing count is rejected earlier, at input)', () => {
    for (const count of [1, 2.5]) {
      const { items } = plan(state({ kind: 'times_per_week', count }));
      expect(items).toHaveLength(1);
      expect(items[0].id).not.toContain(':recurrence:');
    }
    expect(() => state({ kind: 'times_per_week', count: null })).toThrow();
  });

  it('never makes more sessions than there are days in the period', () => {
    const { items, candidates } = plan(state({ kind: 'times_per_week', count: 9 }));
    expect(items).toHaveLength(7);
    expect(candidates.length).toBeLessThanOrEqual(7);
  });

  it('leaves a quantity that is not per occurrence alone, and the other recurrences as they were', () => {
    expect(plan(state({ kind: 'times_per_week', count: 4, perOccurrence: false })).items).toHaveLength(1);
    expect(plan(state({ kind: 'daily', count: null })).items).toHaveLength(7);
    expect(plan(state({ kind: 'weekdays', count: null })).items).toHaveLength(5);
  });
});

describe('each calendar week owns its own recurring occurrences (#1149)', () => {
  it.each([
    { end: '2026-11-15', weeks: 2 },
    { end: '2026-11-29', weeks: 4 },
  ])('places four 30-minute sessions in every week of a $weeks-week window', ({ end, weeks }) => {
    const { items, candidates } = plan(state({ kind: 'times_per_week', count: 4, start: CURRENT, end }));
    expect(items).toHaveLength(4 * weeks);
    expect(new Set(items.map(item => item.id)).size).toBe(items.length);
    expect(candidates).toHaveLength(4 * weeks);
    expect(candidates.every(candidate => candidate.durationMinutes === 30)).toBe(true);
    const counts = new Map<string | null, number>();
    for (const candidate of candidates) {
      const week = startOfCalendarWeek(candidate.date);
      counts.set(week, (counts.get(week) ?? 0) + 1);
    }
    expect([...counts.values()]).toEqual(Array(weeks).fill(4));
  });

  it('keeps a weekly count of one across multiple weeks', () => {
    const { candidates } = plan(state({ kind: 'times_per_week', count: 1, start: CURRENT, end: '2026-11-15' }));
    expect(candidates.map(candidate => startOfCalendarWeek(candidate.date))).toEqual(['2026-11-02', '2026-11-09']);
  });

  it('does not reschedule occurrences in an already elapsed week into the next week', () => {
    const { candidates } = plan(state({ kind: 'times_per_week', count: 4, start: CURRENT, end: '2026-11-15' }),
      'monday', '2026-11-09');
    expect(candidates).toHaveLength(4);
    expect(candidates.every(candidate => startOfCalendarWeek(candidate.date) === '2026-11-09')).toBe(true);
  });

  it('uses the configured Sunday week boundary and clamps a partial week as before', () => {
    const { candidates } = plan(state({ kind: 'times_per_week', count: 4, start: '2026-11-05', end: '2026-11-14',
      weekStartsOn: 'sunday' }), 'sunday');
    const counts = new Map<string | null, number>();
    for (const candidate of candidates) {
      const week = startOfCalendarWeek(candidate.date, 'sunday');
      counts.set(week, (counts.get(week) ?? 0) + 1);
    }
    expect([...counts.entries()]).toEqual([['2026-11-01', 3], ['2026-11-08', 4]]);
  });
});
