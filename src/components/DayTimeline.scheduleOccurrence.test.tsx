import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createScheduleOccurrenceProjection, type ScheduleOccurrence } from '../domain/scheduleOccurrence';
import { expandPlansForDate } from '../lib/planRecurrence';
import type { Plan } from '../types/domain';
import { DayTimeline } from './DayTimeline';

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'timed-plan',
    seriesId: 'timed-plan',
    userId: 'user-1',
    title: '通常予定',
    subject: '数学',
    date: '2026-08-25',
    startTime: '09:00',
    endTime: '10:00',
    repeat: 'none',
    repeatUntil: null,
    excludedDates: [],
    recurrenceRules: [],
    type: 'study',
    memo: '',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function occurrence(
  sourcePlan: Plan,
  endDate = sourcePlan.date,
  endTime = sourcePlan.endTime,
): ScheduleOccurrence {
  return {
    id: `plan:${sourcePlan.id}:${sourcePlan.date}`,
    ownerId: sourcePlan.userId,
    title: sourcePlan.title,
    subject: sourcePlan.subject,
    category: 'study',
    busy: true,
    start: { date: sourcePlan.date, time: sourcePlan.startTime },
    end: { date: endDate, time: endTime },
    source: {
      kind: 'plan',
      id: sourcePlan.id,
      backingKind: 'plan',
      backingId: sourcePlan.id,
    },
    planSourceType: sourcePlan.sourceType,
  };
}

describe('DayTimeline schedule occurrence presentation', () => {
  it.each([
    ['2026-08-24', '2026年8月24日', false],
    ['2026-08-25', '2026年8月25日', true],
  ] as const)('shows the moved timetable plan only on its destination (%s)', (date, dateLabel, destination) => {
    const weekly = plan({ id: 'a-weekly', date: '2026-08-17', repeat: 'weekly',
      sourceType: 'timetable', sourceId: 'class-1', sourceDate: '2026-08-17', title: '情報学演習' });
    const moved = plan({ id: 'z-moved', date: '2026-08-25',
      sourceType: 'timetable', sourceId: 'class-1', sourceDate: '2026-08-24', title: '情報学演習',
      startTime: '16:00', endTime: '17:00' });
    const ordinary = plan({ date });
    const allPlans = [weekly, moved, ordinary];
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<DayTimeline dateLabel={dateLabel}
        plans={expandPlansForDate(allPlans, date)} monthEvents={[]}
        scheduleOccurrences={createScheduleOccurrenceProjection({
          ownerId: 'user-1', startDate: date, endDate: date, plans: allPlans,
        }).occurrences}
        actuals={[]} onSelectEntry={vi.fn()} onPreviousDay={vi.fn()} onNextDay={vi.fn()} onPrint={vi.fn()} />);
    });
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain('通常予定');
    if (!destination) {
      expect(text).not.toContain('情報学演習');
      return;
    }
    const timetableBlocks = renderer.root.findAll(
      node => node.type === 'button' && node.props['aria-label']?.startsWith('情報学演習、'),
    );
    expect(timetableBlocks).toHaveLength(1);
    expect(timetableBlocks[0].props['aria-label']).toContain('16:00から17:00');
    expect(timetableBlocks[0].props['data-schedule-occurrence-id']).toBe('timetable:class-1:2026-08-24');
  });

  it('keeps timed plans in the hourly grid and moves all-day plans to the top strip', () => {
    const timedPlan = plan();
    const allDayPlan = plan({
      id: 'all-day-plan',
      seriesId: 'all-day-plan',
      title: '終日予定',
      startTime: '00:00',
      endTime: '24:00',
    });
    const onSelectEntry = vi.fn();
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        <DayTimeline
          dateLabel="2026年8月25日"
          plans={[timedPlan, allDayPlan]}
          monthEvents={[]}
          scheduleOccurrences={[
            occurrence(timedPlan),
            occurrence(allDayPlan, '2026-08-26', '00:00'),
          ]}
          actuals={[]}
          onSelectEntry={onSelectEntry}
          onPreviousDay={vi.fn()}
          onNextDay={vi.fn()}
          onPrint={vi.fn()}
        />,
      );
    });

    const topStrip = renderer.root.find(
      (node) => node.props['data-day-spanning-events'] === 'true',
    );
    const allDayButton = renderer.root.find(
      (node) => node.props['data-day-spanning-event'] === 'true',
    );
    const hourlyScheduleBlocks = renderer.root.findAll(
      (node) =>
        typeof node.props.className === 'string' &&
        node.props.className.split(' ').includes('timeline-plan-block') &&
        !node.props.className.includes('timeline-draft-block'),
    );

    expect(topStrip).toBeTruthy();
    expect(allDayButton.props['data-schedule-occurrence-id']).toBe(
      'plan:all-day-plan:2026-08-25',
    );
    expect(hourlyScheduleBlocks).toHaveLength(1);
    expect(
      hourlyScheduleBlocks[0].findByProps({ className: 'timeline-entry-title' }).children,
    ).toContain('通常予定');

    act(() => {
      allDayButton.props.onClick();
    });
    expect(onSelectEntry).toHaveBeenCalledWith({ kind: 'plan', id: 'all-day-plan', occurrenceId: 'plan:all-day-plan:2026-08-25' });
  });
});
