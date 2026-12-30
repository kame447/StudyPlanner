import { describe, expect, it } from 'vitest';
import type {
  AiRequestMetricPayload,
  PlanningOutcomeMetricPayload,
  ProductActivityTelemetryDraft,
} from '../../../shared/productObservabilityContract';
import {
  createEmptyDailyRollup,
  createEmptyLatencyHistogram,
  latencyPercentileMs,
  mergeLatencyHistograms,
  observabilityReportingDate,
  projectActorDay,
  projectDailyRollup,
  projectUserSummary,
  recordLatency,
  type StoredProductObservabilityEvent,
} from './productObservabilityReadModelProjection';

function event<TPayload>(params: {
  eventType: 'product_activity' | 'ai_request_metric' | 'planning_outcome';
  payload: TPayload;
  occurredAt?: string;
  actorSubjectId?: string;
}): StoredProductObservabilityEvent {
  return {
    schemaVersion: 1,
    eventId: `event-${params.eventType}-12345678`,
    eventType: params.eventType,
    occurredAt: params.occurredAt ?? '2026-08-28T00:00:00.000Z',
    observedAt: '2026-08-28T00:00:01.000Z',
    actorSubjectId: params.actorSubjectId ?? 'actor-12345678',
    environment: 'production',
    appVersion: '1.0.0',
    source: params.eventType === 'ai_request_metric'
      ? 'ai_proxy'
      : params.eventType === 'planning_outcome'
        ? 'weekly_planning'
        : 'web_app',
    correlation: {},
    payload: params.payload,
    expireAt: '2026-11-26T00:00:01.000Z',
  } as StoredProductObservabilityEvent;
}

function aiPayload(overrides: Partial<AiRequestMetricPayload> = {}): AiRequestMetricPayload {
  return {
    operationKind: 'chat_completion',
    purpose: 'weekly_planning_semantic_normalizer',
    phase: 'initial',
    provider: 'openai',
    model: 'gpt-5.6-luna',
    status: 'success',
    errorCategory: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cachedTokens: null,
    durationMs: 420,
    requestBytes: 1000,
    responseBytes: 200,
    pricingVersion: null,
    estimatedCostMicros: null,
    ...overrides,
  };
}

function planningPayload(
  overrides: Partial<PlanningOutcomeMetricPayload> = {},
): PlanningOutcomeMetricPayload {
  return {
    outcomeType: 'preview_generated',
    turnIndex: 1,
    stateRevision: 2,
    previewCount: 4,
    unscheduledCount: 0,
    fallbackUsed: false,
    repairUsed: false,
    staleObserved: false,
    approvalFailureObserved: false,
    schedulerVersion: 'scheduler-v1',
    promptVersion: null,
    model: 'gpt-5.6-luna',
    ...overrides,
  };
}

describe('reporting date boundary compatibility', () => {
  it('keeps the Worker invalid-timestamp error at the public boundary', () => {
    expect(() => observabilityReportingDate('invalid')).toThrow('Observability occurredAt is invalid.');
  });
});

describe('product observability read model projection', () => {
  it('uses Asia/Tokyo as the canonical reporting date', () => {
    expect(observabilityReportingDate('2026-08-27T15:30:00.000Z')).toBe('2026-08-28');
  });

  it('counts an actor once per day while preserving every event', () => {
    const activity = event<ProductActivityTelemetryDraft['payload']>({
      eventType: 'product_activity',
      payload: { action: 'plan_created' },
    });
    const firstActorDay = projectActorDay({ current: null, event: activity, nowIso: activity.observedAt });
    const firstDaily = projectDailyRollup({
      current: null,
      event: activity,
      actorDayWasNew: true,
      nowIso: activity.observedAt,
    });
    const secondDaily = projectDailyRollup({
      current: firstDaily,
      event: activity,
      actorDayWasNew: false,
      nowIso: activity.observedAt,
    });

    expect(firstActorDay.eventCount).toBe(1);
    expect(firstDaily.activeActorCount).toBe(1);
    expect(secondDaily.activeActorCount).toBe(1);
    expect(secondDaily.processedEventCount).toBe(2);
    expect(secondDaily.productActivity.actionCounts.plan_created).toBe(2);
  });

  it('keeps unknown AI usage and cost separate from known zero', () => {
    const unknown = event<AiRequestMetricPayload>({
      eventType: 'ai_request_metric',
      payload: aiPayload(),
    });
    const known = event<AiRequestMetricPayload>({
      eventType: 'ai_request_metric',
      payload: aiPayload({
        promptTokens: 100,
        completionTokens: 25,
        totalTokens: 125,
        cachedTokens: 40,
        estimatedCostMicros: 625,
        durationMs: 1400,
      }),
    });
    const first = projectDailyRollup({
      current: null,
      event: unknown,
      actorDayWasNew: true,
      nowIso: unknown.observedAt,
    });
    const second = projectDailyRollup({
      current: first,
      event: known,
      actorDayWasNew: false,
      nowIso: known.observedAt,
    });

    expect(second.ai.requestCount).toBe(2);
    expect(second.ai.totalTokens).toBe(125);
    expect(second.ai.totalTokensUnknownCount).toBe(1);
    expect(second.ai.estimatedCostMicros).toBe(625);
    expect(second.ai.estimatedCostUnknownCount).toBe(1);
    expect(second.aiByModel[0]?.key).toBe('gpt-5.6-luna');
    expect(second.aiByPurpose[0]?.aggregate.requestCount).toBe(2);
    expect(second.aiByOperationKind?.[0]?.key).toBe('chat_completion');
    expect(second.aiByOperationKind?.[0]?.aggregate.requestCount).toBe(2);
  });

  it('aggregates cache-write tokens and counts requests recorded before it existed as unknown, not zero', () => {
    const empty = createEmptyDailyRollup({ environment: 'production', localDate: '2026-11-08', nowIso: '2026-11-08T00:00:00.000Z' });
    const { cacheWriteTokens: _w, cacheWriteTokensUnknownCount: _u, ...legacyAi } = empty.ai;
    const legacy = { ...empty, processedEventCount: 3, ai: { ...legacyAi, requestCount: 3, successCount: 3 } };
    const withWrite = event<AiRequestMetricPayload>({ eventType: 'ai_request_metric', payload: aiPayload({ cacheWriteTokens: 120 }) });
    const withoutWrite = event<AiRequestMetricPayload>({ eventType: 'ai_request_metric', payload: aiPayload({ cacheWriteTokens: null }) });
    const once = projectDailyRollup({ current: legacy, event: withWrite, actorDayWasNew: false, nowIso: withWrite.observedAt });
    const twice = projectDailyRollup({ current: once, event: withoutWrite, actorDayWasNew: false, nowIso: withoutWrite.observedAt });

    expect(twice.ai).toMatchObject({ requestCount: 5, cacheWriteTokens: 120, cacheWriteTokensUnknownCount: 4 });
    expect(twice.aiByModel[0]?.aggregate).toMatchObject({ requestCount: 2, cacheWriteTokens: 120, cacheWriteTokensUnknownCount: 1 });
  });

  it('keeps decision calls out of headline AI totals and breakdowns while retaining the operation dimension', () => {
    const chat = event<AiRequestMetricPayload>({
      eventType: 'ai_request_metric',
      payload: aiPayload({ estimatedCostMicros: 100, totalTokens: 20 }),
    });
    const decision = event<AiRequestMetricPayload>({
      eventType: 'ai_request_metric',
      payload: aiPayload({
        operationKind: 'decision', provider: 'openrouter', model: 'typesafe/jev-1.13',
        purpose: 'weekly_planning_focused_authorization', phase: 'single',
        status: 'provider_error', errorCategory: 'provider_error',
        estimatedCostMicros: 50, totalTokens: 5,
      }),
    });
    const first = projectDailyRollup({
      current: null, event: chat, actorDayWasNew: true, nowIso: chat.observedAt,
    });
    const second = projectDailyRollup({
      current: first, event: decision, actorDayWasNew: false, nowIso: decision.observedAt,
    });

    expect(second.ai).toMatchObject({
      requestCount: 1, failureCount: 0, totalTokens: 20, estimatedCostMicros: 100,
    });
    expect(second.aiByModel.map((value) => value.key)).toEqual(['gpt-5.6-luna']);
    expect(second.aiByPurpose.map((value) => value.key)).toEqual(['weekly_planning_semantic_normalizer']);
    expect(second.aiByPhase.map((value) => value.key)).toEqual(['initial']);
    expect(second.aiByOperationKind).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'chat_completion', aggregate: expect.objectContaining({ requestCount: 1 }) }),
      expect.objectContaining({ key: 'decision', aggregate: expect.objectContaining({ requestCount: 1, failureCount: 1 }) }),
    ]));
  });

  it('derives percentiles from mergeable latency buckets instead of averaging daily p95', () => {
    const first = projectDailyRollup({
      current: null,
      event: event({ eventType: 'ai_request_metric', payload: aiPayload({ durationMs: 90 }) }),
      actorDayWasNew: true,
      nowIso: '2026-08-28T00:00:02.000Z',
    });
    const second = projectDailyRollup({
      current: null,
      event: event({
        eventType: 'ai_request_metric',
        payload: aiPayload({ durationMs: 8_000 }),
        occurredAt: '2026-08-29T00:00:00.000Z',
      }),
      actorDayWasNew: true,
      nowIso: '2026-08-29T00:00:02.000Z',
    });
    const merged = mergeLatencyHistograms([first.ai.latency, second.ai.latency]);

    expect(merged.sampleCount).toBe(2);
    expect(latencyPercentileMs(merged, 0.5)).toBe(100);
    expect(latencyPercentileMs(merged, 0.95)).toBe(10_000);
  });

  it('merges repeated inputs without borrowing their buckets or losing zero or overflow', () => {
    const empty = createEmptyLatencyHistogram();
    const sample = recordLatency(recordLatency(empty, 0), 60_000.5);
    Object.freeze(sample.bucketCounts);
    Object.freeze(sample);

    const merged = mergeLatencyHistograms([empty, sample, sample, empty]);
    expect(merged).toEqual({
      ...sample,
      bucketCounts: sample.bucketCounts.map(value => value * 2),
      sampleCount: 4,
      sumMs: 120_001,
      minMs: 0,
      maxMs: 60_000.5,
    });
    expect(latencyPercentileMs(merged, 0.95)).toBe(60_000.5);
    expect(merged.bucketCounts).not.toBe(sample.bucketCounts);
    merged.bucketCounts[0] = 42;
    expect(mergeLatencyHistograms([sample]).bucketCounts[0]).toBe(1);
    expect(mergeLatencyHistograms([])).toEqual(empty);
  });

  it('uses the current bucket width, zero-filling short inputs and ignoring extra slots', () => {
    const sample = recordLatency(createEmptyLatencyHistogram(), 100);
    const short = { ...sample, bucketCounts: [1] };
    const long = { ...sample, bucketCounts: [...sample.bucketCounts, 42] };
    expect(mergeLatencyHistograms([short, long])).toEqual(recordLatency(sample, 100));
  });

  it('aggregates planning outcomes from typed outcome payloads only', () => {
    const preview = event<PlanningOutcomeMetricPayload>({
      eventType: 'planning_outcome',
      payload: planningPayload(),
    });
    const failed = event<PlanningOutcomeMetricPayload>({
      eventType: 'planning_outcome',
      payload: planningPayload({
        outcomeType: 'failed',
        previewCount: null,
        unscheduledCount: null,
        schedulerVersion: null,
      }),
    });
    const first = projectDailyRollup({
      current: null,
      event: preview,
      actorDayWasNew: true,
      nowIso: preview.observedAt,
    });
    const second = projectDailyRollup({
      current: first,
      event: failed,
      actorDayWasNew: false,
      nowIso: failed.observedAt,
    });

    expect(second.planning.outcomeCounts.preview_generated).toBe(1);
    expect(second.planning.outcomeCounts.failed).toBe(1);
    expect(second.planning.previewCountSum).toBe(4);
    expect(second.planning.previewCountUnknownCount).toBe(0);
    expect(second.planningBySchedulerVersion[0]?.key).toBe('scheduler-v1');
  });

  it('updates user summaries without storing raw identity or content', () => {
    const activity = event<ProductActivityTelemetryDraft['payload']>({
      eventType: 'product_activity',
      payload: { action: 'actual_recorded' },
    });
    const summary = projectUserSummary({
      current: null,
      event: activity,
      actorDayWasNew: true,
      nowIso: activity.observedAt,
    });

    expect(summary.actorSubjectId).toBe('actor-12345678');
    expect(summary.productActivityCount).toBe(1);
    expect(summary.activeDayCount).toBe(1);
    expect(summary.lastProductAction).toBe('actual_recorded');
    expect(JSON.stringify(summary)).not.toContain('firebase');
    expect(JSON.stringify(summary)).not.toContain('userText');
  });

  it('increments enriched active days only for a new actor-day and keeps the latest typed error', () => {
    const firstEvent = event<ProductActivityTelemetryDraft['payload']>({
      eventType: 'product_activity',
      payload: { action: 'plan_created' },
    });
    const first = projectUserSummary({
      current: null,
      event: firstEvent,
      actorDayWasNew: true,
      nowIso: '2026-08-28T00:00:01.000Z',
    });
    const failed = event<AiRequestMetricPayload>({
      eventType: 'ai_request_metric',
      payload: aiPayload({ status: 'provider_error', errorCategory: 'provider_error' }),
      occurredAt: '2026-08-28T01:00:00.000Z',
    });
    const second = projectUserSummary({
      current: first,
      event: failed,
      actorDayWasNew: false,
      nowIso: '2026-08-28T01:00:01.000Z',
    });
    const nextDay = event<ProductActivityTelemetryDraft['payload']>({
      eventType: 'product_activity',
      payload: { action: 'actual_recorded' },
      occurredAt: '2026-08-29T01:00:00.000Z',
    });
    const third = projectUserSummary({
      current: second,
      event: nextDay,
      actorDayWasNew: true,
      nowIso: '2026-08-29T01:00:01.000Z',
    });

    expect(second).toMatchObject({
      activeDayCount: 1,
      latestErrorAt: '2026-08-28T01:00:00.000Z',
      latestErrorCategory: 'provider_error',
    });
    expect(third).toMatchObject({
      activeDayCount: 2,
      latestErrorAt: '2026-08-28T01:00:00.000Z',
      latestErrorCategory: 'provider_error',
    });
  });

  it('does not mark a legacy summary ready from one new event', () => {
    const legacy = {
      ...projectUserSummary({
        current: null,
        event: event<ProductActivityTelemetryDraft['payload']>({
          eventType: 'product_activity',
          payload: { action: 'plan_created' },
        }),
        actorDayWasNew: true,
        nowIso: '2026-08-28T00:00:01.000Z',
      }),
    };
    delete legacy.userEnrichmentVersion;
    delete legacy.activeDayCount;
    delete legacy.latestErrorAt;
    delete legacy.latestErrorCategory;
    delete legacy.userEnrichmentUpdatedAt;

    const next = projectUserSummary({
      current: legacy,
      event: event<AiRequestMetricPayload>({
        eventType: 'ai_request_metric',
        payload: aiPayload({ status: 'timeout', errorCategory: 'timeout' }),
      }),
      actorDayWasNew: false,
      nowIso: '2026-08-28T02:00:01.000Z',
    });

    expect(next.userEnrichmentVersion).toBeUndefined();
    expect(next.activeDayCount).toBeUndefined();
    expect(next.latestErrorAt).toBeUndefined();
  });
});

describe('typed question and rejection counts (Stage B SB11)', () => {
  const day = (current: ReturnType<typeof createEmptyDailyRollup> | null, payload: PlanningOutcomeMetricPayload) =>
    projectDailyRollup({ current, event: event({ eventType: 'planning_outcome', payload }), actorDayWasNew: false, nowIso: '2026-08-28T00:00:02.000Z' });
  const empty = () => createEmptyDailyRollup({ environment: 'production', localDate: '2026-08-28', nowIso: '2026-08-28T00:00:00.000Z' });
  const asked = (questionCode: PlanningOutcomeMetricPayload['questionCode']) => planningPayload({ outcomeType: 'question_asked', questionCode, previewCount: null, unscheduledCount: null });

  it('counts a question by its typed code and a failure by its typed reason, on their own events', () => {
    let rollup = day(empty(), asked('missing_effort_estimate'));
    rollup = day(rollup, asked('missing_effort_estimate'));
    rollup = day(rollup, asked('duplicate_quantity'));
    rollup = day(rollup, planningPayload({ outcomeType: 'failed', rejectionReason: 'rejected_after_repair' }));
    rollup = day(rollup, planningPayload({ outcomeType: 'failed' }));
    expect(rollup.planning.questionCodeCounts).toEqual({ missing_effort_estimate: 2, duplicate_quantity: 1 });
    expect(rollup.planning.rejectionReasonCounts).toEqual({ rejected_after_repair: 1 });
    expect(rollup.planning.outcomeCounts).toMatchObject({ question_asked: 3, failed: 2 });
  });

  it('drops a value outside the closed lists instead of storing it under its own key', () => {
    const rollup = day(day(empty(), asked('予定を作って' as never)), planningPayload({ outcomeType: 'failed', rejectionReason: 'stack trace' as never }));
    expect(rollup.planning.questionCodeCounts).toEqual({});
    expect(rollup.planning.rejectionReasonCounts).toEqual({});
    expect(JSON.stringify(rollup.planning)).not.toMatch(/予定を作って|stack trace/u);
  });

  it('ignores the dimension on an event that is not its own', () => {
    const rollup = day(empty(), planningPayload({ outcomeType: 'preview_generated', questionCode: 'duplicate_quantity', rejectionReason: 'provider_error' }));
    expect(rollup.planning.questionCodeCounts).toEqual({});
    expect(rollup.planning.rejectionReasonCounts).toEqual({});
  });

  it('starts counting on a rollup recorded before these counts existed, without inventing zeros for it', () => {
    const legacy = empty();
    delete (legacy.planning as { questionCodeCounts?: unknown }).questionCodeCounts;
    delete (legacy.planning as { rejectionReasonCounts?: unknown }).rejectionReasonCounts;
    const unchanged = day(legacy, planningPayload({ outcomeType: 'preview_generated' }));
    expect(unchanged.planning.questionCodeCounts).toEqual({});
    expect(day(legacy, asked('same_or_distinct_work')).planning.questionCodeCounts).toEqual({ same_or_distinct_work: 1 });
  });

  it('keeps a question count out of the user\'s last planning outcome', () => {
    const summary = projectUserSummary({ current: null, event: event({ eventType: 'planning_outcome', payload: planningPayload({ outcomeType: 'preview_generated' }) }), nowIso: '2026-08-28T00:00:02.000Z' });
    const after = projectUserSummary({ current: summary, event: event({ eventType: 'planning_outcome', payload: asked('duplicate_quantity'), occurredAt: '2026-08-28T00:00:05.000Z' }), nowIso: '2026-08-28T00:00:06.000Z' });
    expect(after.lastPlanningOutcome).toBe('preview_generated');
  });
});
