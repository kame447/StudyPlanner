import { describe, expect, it } from 'vitest';
import {
  buildMonthlyStudySeriesInRange,
  buildWeeklyStudySeries,
  calculateTodayStudyMinutes,
} from './studyAnalytics';
import { isStudyRecordForDisplay, normalizeStudyRecordForDisplay, normalizeStudyRecordsForDisplay } from './studyRecords';
import type { MonthEvent, Plan, StudyMaterial, StudySubject, TimedActual } from '../types/domain';

const timestamp = '2026-05-01T00:00:00.000Z';

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'plan-1',
    seriesId: 'series-1',
    userId: 'user-1',
    title: '数学演習',
    subject: '数学',
    date: '2026-05-04',
    startTime: '09:00',
    endTime: '10:00',
    repeat: 'none',
    repeatUntil: null,
    excludedDates: [],
    recurrenceRules: [],
    type: 'study',
    memo: '',
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function actual(overrides: Partial<TimedActual> = {}): TimedActual {
  return {
    id: 'actual-1',
    userId: 'user-1',
    planId: null,
    occurrenceDate: '2026-05-04',
    actualStartTime: '09:00',
    actualEndTime: '10:00',
    title: '数学演習',
    subject: '数学',
    isAlignedToPlan: false,
    note: '',
    updatedAt: timestamp,
    ...overrides,
  };
}

const subjects: StudySubject[] = [
  {
    id: 'subject-math',
    userId: 'user-1',
    name: '数学',
    color: '#2f6fc2',
    createdAt: timestamp,
    updatedAt: timestamp,
  },
];

const materials: StudyMaterial[] = [
  {
    id: 'material-chart',
    userId: 'user-1',
    name: '青チャート',
    subjectId: 'subject-math',
    subjectName: '数学',
    status: 'active',
    createdAt: timestamp,
    updatedAt: timestamp,
  },
];

describe('normalizeStudyRecordsForDisplay', () => {
  it.each([
    {
      name: 'actual values before plan values',
      fields: { subject: ' 英語 ', materialId: ' actual-book ', materialName: ' 単語帳 ' },
      linkedPlan: plan({ subject: ' 数学 ', materialId: ' plan-book ', materialName: ' 問題集 ' }),
      expected: { subject: '英語', materialId: 'actual-book', materialName: '単語帳' },
    },
    {
      name: 'trimmed plan values when actual values are blank',
      fields: { subject: ' ', materialId: ' ', materialName: ' ' },
      linkedPlan: plan({ subject: ' 数学 ', materialId: ' plan-book ', materialName: ' 問題集 ' }),
      expected: { subject: '数学', materialId: 'plan-book', materialName: '問題集' },
    },
    {
      name: 'empty values without a plan',
      fields: { subject: ' ', materialId: undefined, materialName: undefined },
      linkedPlan: undefined,
      expected: { subject: '', materialId: null, materialName: '' },
    },
  ])('preserves $name', ({ fields, linkedPlan, expected }) => {
    expect(normalizeStudyRecordForDisplay({
      actual: actual(fields),
      plan: linkedPlan,
    })).toMatchObject(expected);
  });

  it('normalizes planned and standalone actuals into the same display shape', () => {
    const records = normalizeStudyRecordsForDisplay({
      plans: [
        plan({
          id: 'plan-linked',
          materialId: 'material-chart',
          materialName: '青チャート',
        }),
      ],
      actuals: [
        actual({
          id: 'actual-linked',
          planId: 'plan-linked',
          title: '',
          subject: '',
          actualStartTime: '09:10',
          actualEndTime: '09:50',
        }),
        actual({
          id: 'actual-standalone',
          planId: null,
          occurrenceDate: '2026-05-04',
          title: '英単語',
          subject: '英語',
          actualStartTime: '20:00',
          actualEndTime: '20:30',
        }),
      ],
      subjects,
      materials,
      startDate: '2026-05-04',
      endDate: '2026-05-04',
    });

    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      actualId: 'actual-linked',
      planId: 'plan-linked',
      linkKind: 'planned',
      label: '数学演習',
      subjectLabel: '数学',
      materialLabel: '青チャート',
      durationMinutes: 40,
    });
    expect(records[1]).toMatchObject({
      actualId: 'actual-standalone',
      planId: null,
      linkKind: 'standalone',
      label: '英単語',
      subjectLabel: '英語',
      durationMinutes: 30,
    });
  });

  it('uses a non-empty fallback when label and subject are missing', () => {
    const records = normalizeStudyRecordsForDisplay({
      plans: [],
      actuals: [
        actual({
          id: 'actual-empty',
          title: '',
          subject: '',
          materialId: '',
          materialName: '',
        }),
      ],
    });

    expect(records[0]).toMatchObject({
      label: '記録',
      subjectLabel: '記録',
      durationMinutes: 60,
    });
  });
});

describe('study record aggregation', () => {
  it('counts planned and planId-null records in daily, weekly, and monthly totals', () => {
    const plans = [plan({ id: 'plan-linked' })];
    const actuals = [
      actual({
        id: 'actual-linked',
        planId: 'plan-linked',
        actualStartTime: '09:00',
        actualEndTime: '09:45',
      }),
      actual({
        id: 'actual-null-plan',
        planId: null,
        occurrenceDate: '2026-05-04',
        actualStartTime: '20:00',
        actualEndTime: '20:30',
      }),
    ];

    expect(calculateTodayStudyMinutes('2026-05-04', plans, actuals)).toBe(75);
    expect(
      buildWeeklyStudySeries('2026-05-04', plans, actuals).find(
        (entry) => entry.date === '2026-05-04',
      )?.minutes,
    ).toBe(75);
    expect(
      buildMonthlyStudySeriesInRange('2026-05-01', '2026-05-01', plans, actuals)[0]
        .minutes,
    ).toBe(75);
  });
});


it('preserves occurrence-specific history metadata after its plan is canceled', () => {
  const source = plan({ recurrenceRules: [{ id: 'specific', kind: 'date', startDate: '2026-05-04', until: null, dates: ['2026-05-04'],
    weekdays: [], dayType: null, isOverride: true, startTime: '09:00', endTime: '10:00', title: '当日の特別授業', subject: 'English', type: 'school-event' }] });
  const record = actual({ planId: source.id, title: undefined, subject: '' });
  const before = normalizeStudyRecordsForDisplay({ plans: [source], actuals: [record] });
  const after = normalizeStudyRecordsForDisplay({ plans: [{ ...source, excludedDates: ['2026-05-04'] }], actuals: [record] });
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ title: '当日の特別授業', subject: 'English', type: 'school-event', durationMinutes: 60 });
  expect(after[0].title).toBe(before[0].title); expect(after[0].actual).toEqual(record);
});


it('resolves known major-event records before the unknown-source study fallback', () => {
  const event: MonthEvent = { id: 'job', userId: 'user-1', date: '2026-10-01', title: '塾バイト',
    startTime: '17:00', endTime: '21:30', repeat: 'none', repeatUntil: null, excludedDates: [],
    url: '', memo: '', checklist: [], locationTags: [], createdAt: timestamp, updatedAt: timestamp };
  const recorded = actual({ planId: event.id, title: '', subject: '', actualStartTime: '17:00', actualEndTime: '21:30' });
  const standalone = actual({ id: 'standalone', title: event.title });
  const orphan = actual({ id: 'orphan', planId: 'deleted-study' });
  const foreign = { ...event, id: orphan.planId!, userId: 'other-owner' };
  const input = { plans: [], monthEvents: [event, foreign], actuals: [recorded, standalone, orphan] };
  const snapshot = JSON.stringify(input);
  const records = normalizeStudyRecordsForDisplay(input);
  expect(records.find(record => record.actualId === recorded.id)).toMatchObject({
    linkKind: 'month-event', type: 'other', title: event.title, isLinkedToPlan: false, durationMinutes: 270,
  });
  expect(records.filter(isStudyRecordForDisplay).map(record => record.actualId).sort()).toEqual(['orphan', 'standalone']);
  expect(JSON.stringify(input)).toBe(snapshot);
  const existingPlan = plan({ id: event.id });
  const [ambiguous] = normalizeStudyRecordsForDisplay({ ...input, plans: [existingPlan], actuals: [recorded] });
  expect(ambiguous.linkKind).toBe('planned');
  expect(ambiguous.monthEvent).toBeUndefined();
  expect(isStudyRecordForDisplay(ambiguous)).toBe(true);
});

it.each([
  [undefined, undefined, ['before', 'boundary', 'after']],
  ['2026-05-04', undefined, ['boundary', 'after']],
  [undefined, '2026-05-04', ['before', 'boundary']],
  ['2026-05-04', '2026-05-04', ['boundary']],
] as const)('keeps inclusive optional date bounds %s to %s', (startDate, endDate, expected) => {
  const rows = [['before', '2026-05-03'], ['boundary', '2026-05-04'], ['after', '2026-05-05']]
    .map(([id, occurrenceDate]) => actual({ id, occurrenceDate }));
  const result = normalizeStudyRecordsForDisplay({ plans: [], actuals: rows, startDate, endDate });
  expect(result.map(row => row.id).sort()).toEqual([...expected].sort());
});

it('selects only queried days without changing record order, series fallback or stored source precedence', () => {
  const day = '2026-05-04';
  const selectRule = { id: 'special', kind: 'date' as const, startDate: day, until: null,
    dates: [day], weekdays: [], dayType: null, isOverride: true, startTime: '07:00', endTime: '08:00',
    title: '当日の特別授業' };
  const first = plan({ id: 'duplicate', title: '展開できた予定' });
  const last = plan({ id: 'duplicate', title: '除外した予定', excludedDates: [day] });
  const override = plan({ id: 'cancelled', recurrenceRules: [selectRule], excludedDates: [day] });
  const repeated = plan({ id: 'legacy', repeat: 'weekly', title: '繰り返し' });
  const monthEvent: MonthEvent = { id: 'major', userId: 'user-1', date: day, title: '主要予定',
    startTime: '15:00', endTime: '16:00', repeat: 'none', repeatUntil: null, excludedDates: [],
    url: '', memo: '', checklist: [], locationTags: [], createdAt: timestamp, updatedAt: timestamp };
  const records = [
    actual({ id: 'standalone', occurrenceDate: '2026-12-01', title: '独立', planId: null }),
    actual({ id: 'older', planId: first.id, title: '旧記録' }),
    actual({ id: 'winner', planId: first.id, title: '', subject: '', updatedAt: '2026-05-05T00:00:00.000Z' }),
    actual({ id: 'override', planId: override.id, title: '', subject: '', actualStartTime: '10:00', actualEndTime: '11:00' }),
    actual({ id: 'major-record', planId: monthEvent.id, title: '', subject: '', actualStartTime: '15:00', actualEndTime: '16:00' }),
    actual({ id: 'orphan', planId: 'unknown', title: '記録のみ', occurrenceDate: '2026-06-02' }),
    actual({ id: 'legacy-record', planId: repeated.id, title: '', subject: '', occurrenceDate: '2026-08-03' }),
  ];
  const input = { plans: [first, last, override, repeated], actuals: records, monthEvents: [monthEvent] };
  const snapshot = structuredClone(input);

  const result = normalizeStudyRecordsForDisplay(input);

  expect(result.map(({ id, title, linkKind }) => [id, title, linkKind])).toEqual([
    ['winner', '展開できた予定', 'planned'], ['override', '当日の特別授業', 'planned'],
    ['major-record', '主要予定', 'month-event'], ['orphan', '記録のみ', 'orphaned'],
    ['legacy-record', '繰り返し', 'planned'], ['standalone', '独立', 'standalone'],
  ]);
  expect(result[2].monthEvent).toBe(monthEvent);
  expect(input).toEqual(snapshot);

  const [winner] = normalizeStudyRecordsForDisplay({
    ...input, plans: [first, { ...last, excludedDates: [] }, override, repeated], startDate: day, endDate: day,
  });
  expect(winner.plan?.title).toBe('除外した予定'); // Last eligible projection wins.
});

it('does not change results on dense ranges or nonstandard stored day keys', () => {
  const source = plan({ repeat: 'daily' });
  const dates = ['2026-05-04', '2026-05-05', '2026-05-06', '2026-05-07'];
  const rows = dates.map((occurrenceDate, index) =>
    actual({ id: `dense-${index}`, occurrenceDate, planId: source.id, title: '' }));
  const dense = normalizeStudyRecordsForDisplay({ plans: [source], actuals: rows });
  expect(dense.map(({ actual, date, plan }) => [actual.id, date, plan?.occurrenceDate])).toEqual(
    dates.map((date, index) => [`dense-${index}`, date, date]),
  );

  const nonstandardDate = '2026-05-04 extra';
  const nonstandard = actual({ id: 'nonstandard', occurrenceDate: nonstandardDate, planId: source.id, title: '' });
  expect(normalizeStudyRecordsForDisplay({ plans: [source], actuals: [nonstandard], startDate: nonstandardDate, endDate: nonstandardDate })[0])
    .toMatchObject({ actual: nonstandard, date: nonstandardDate, plan: { occurrenceDate: nonstandardDate } });
});
