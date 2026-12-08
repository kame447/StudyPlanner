import type {
  ProductActivityAction,
} from '../../../shared/productObservabilityContract';
import {
  type ObservabilityAiAggregate,
  type ObservabilityDailyRollup,
  type ObservabilityPeriodAggregate,
  type ObservabilityPlanningAggregate,
} from '../../../shared/productObservabilityReadModel';
import {
  createEmptyAiAggregate,
  mergeAiAggregate,
} from './productObservabilityReadModelProjection';

function addCountRecord<T extends string>(
  target: Partial<Record<T, number>>,
  source: Partial<Record<T, number>>,
): Partial<Record<T, number>> {
  const result = { ...target };
  for (const [key, value] of Object.entries(source) as Array<[T, number | undefined]>) {
    if (value === undefined) continue;
    result[key] = (result[key] ?? 0) + value;
  }
  return result;
}

function mergeAiAggregates(
  values: readonly ObservabilityAiAggregate[],
): ObservabilityAiAggregate {
  return values.reduce(mergeAiAggregate, createEmptyAiAggregate());
}

/** Counts by typed key; undefined when no rollup carries them (unmeasured), otherwise the sum over those that do. */
function mergeOptionalCounts<T extends string>(
  values: ReadonlyArray<Partial<Record<T, number>> | undefined>,
): Partial<Record<T, number>> | undefined {
  const present = values.filter((value): value is Partial<Record<T, number>> => value !== undefined);
  return present.length === 0 ? undefined : present.reduce<Partial<Record<T, number>>>((sum, value) => addCountRecord(sum, value), {});
}

function mergePlanningAggregates(
  values: readonly ObservabilityPlanningAggregate[],
): ObservabilityPlanningAggregate {
  const merged = values.reduce<ObservabilityPlanningAggregate>((merged, value) => ({
    outcomeCounts: addCountRecord(merged.outcomeCounts, value.outcomeCounts),
    previewCountSum: merged.previewCountSum + value.previewCountSum,
    previewCountUnknownCount: merged.previewCountUnknownCount + value.previewCountUnknownCount,
    unscheduledCountSum: merged.unscheduledCountSum + value.unscheduledCountSum,
    unscheduledCountUnknownCount:
      merged.unscheduledCountUnknownCount + value.unscheduledCountUnknownCount,
  }), {
    outcomeCounts: {},
    previewCountSum: 0,
    previewCountUnknownCount: 0,
    unscheduledCountSum: 0,
    unscheduledCountUnknownCount: 0,
  });
  const questionCodeCounts = mergeOptionalCounts(values.map(value => value.questionCodeCounts));
  const rejectionReasonCounts = mergeOptionalCounts(values.map(value => value.rejectionReasonCounts));
  return {
    ...merged,
    ...(questionCodeCounts ? { questionCodeCounts } : {}),
    ...(rejectionReasonCounts ? { rejectionReasonCounts } : {}),
    // Days that carry the counts: the period's counts cover only those; the rest are unmeasured, not zero.
    ...(questionCodeCounts ? { questionCountDays: values.filter(value => value.questionCodeCounts !== undefined).length } : {}),
  };
}

function firstTimestamp(values: readonly (string | null)[]): string | null {
  const timestamps = values.filter((value): value is string => value !== null);
  return timestamps.length > 0
    ? timestamps.reduce((earliest, value) => value < earliest ? value : earliest)
    : null;
}

function lastTimestamp(values: readonly (string | null)[]): string | null {
  const timestamps = values.filter((value): value is string => value !== null);
  return timestamps.length > 0
    ? timestamps.reduce((latest, value) => value > latest ? value : latest)
    : null;
}

export function aggregateOverviewPeriod(
  daily: readonly ObservabilityDailyRollup[],
): ObservabilityPeriodAggregate {
  return {
    processedEventCount: daily.reduce((sum, entry) => sum + entry.processedEventCount, 0),
    firstOccurredAt: firstTimestamp(daily.map((entry) => entry.firstOccurredAt)),
    lastOccurredAt: lastTimestamp(daily.map((entry) => entry.lastOccurredAt)),
    productActivity: {
      eventCount: daily.reduce((sum, entry) => sum + entry.productActivity.eventCount, 0),
      actionCounts: daily.reduce<Partial<Record<ProductActivityAction, number>>>(
        (counts, entry) => addCountRecord(counts, entry.productActivity.actionCounts),
        {},
      ),
    },
    ai: mergeAiAggregates(daily.map((entry) => entry.ai)),
    planning: mergePlanningAggregates(daily.map((entry) => entry.planning)),
  };
}
