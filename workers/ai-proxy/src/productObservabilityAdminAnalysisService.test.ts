import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ObservabilityOverviewReadModel } from '../../../shared/productObservabilityReadModel';
import {
  createEmptyDailyRollup,
  recordLatency,
} from './productObservabilityReadModelProjection';
import { ProductObservabilityAdminAnalysisService } from './productObservabilityAdminAnalysisService';

const env = {
  FIREBASE_PROJECT_ID: 'test',
  FIREBASE_SERVICE_ACCOUNT_EMAIL: 'service@example.com',
  FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: 'unused',
  OBSERVABILITY_IDENTITY_SECRET: '0123456789abcdef0123456789abcdef',
};

function overview(): ObservabilityOverviewReadModel {
  const day1 = createEmptyDailyRollup({
    environment: 'production',
    localDate: '2026-08-28',
    nowIso: '2026-08-28T01:00:00.000Z',
  });
  const day2 = createEmptyDailyRollup({
    environment: 'production',
    localDate: '2026-08-29',
    nowIso: '2026-08-29T01:00:00.000Z',
  });
  const modelAggregate = {
    ...day1.ai,
    requestCount: 2,
    successCount: 1,
    failureCount: 1,
    statusCounts: { success: 1, provider_error: 1 },
    promptTokens: 80,
    completionTokens: 20,
    totalTokens: 100,
    cachedTokens: 40,
    estimatedCostMicros: 2_000,
    latency: recordLatency(recordLatency(day1.ai.latency, 100), 2_000),
  };
  day1.ai = modelAggregate;
  day1.aiByModel = [{ key: 'gpt-test', aggregate: modelAggregate }];
  day1.aiByPurpose = [{ key: 'weekly_planning_semantic_normalizer', aggregate: modelAggregate }];
  day1.aiByPhase = [{ key: 'initial', aggregate: modelAggregate }];
  day1.aiByOperationKind = [{ key: 'chat_completion', aggregate: modelAggregate }];
  day1.planning = {
    ...day1.planning,
    outcomeCounts: { session_started: 1, turn_started: 2 },
  };

  const secondAggregate = {
    ...day2.ai,
    requestCount: 1,
    successCount: 1,
    statusCounts: { success: 1 },
    promptTokens: 20,
    completionTokens: 30,
    totalTokens: 50,
    cachedTokens: 0,
    estimatedCostMicros: 1_000,
    latency: recordLatency(day2.ai.latency, 500),
  };
  day2.ai = secondAggregate;
  day2.aiByModel = [{ key: 'gpt-test', aggregate: secondAggregate }];
  day2.aiByPurpose = [{ key: 'weekly_planning_semantic_normalizer', aggregate: secondAggregate }];
  day2.aiByPhase = [{ key: 'repair', aggregate: secondAggregate }];
  day2.aiByOperationKind = [{ key: 'chat_completion', aggregate: secondAggregate }];

  return {
    schemaVersion: 1,
    fromDate: '2026-08-28',
    toDate: '2026-08-29',
    reportingTimeZone: 'Asia/Tokyo',
    registeredUsers: {
      total: 0,
      newInPeriod: 0,
      registrationIndexReady: true,
      scope: 'firebase_project',
    },
    period: {
      processedEventCount: 3,
      firstOccurredAt: null,
      lastOccurredAt: null,
      productActivity: { eventCount: 0, actionCounts: {} },
      ai: {
        ...modelAggregate,
        requestCount: 3,
        successCount: 2,
        failureCount: 1,
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        cachedTokens: 40,
        estimatedCostMicros: 3_000,
        latency: recordLatency(secondAggregate.latency, 2_000),
      },
      planning: {
        outcomeCounts: { session_started: 1, turn_started: 2 },
        previewCountSum: 0,
        previewCountUnknownCount: 0,
        unscheduledCountSum: 0,
        unscheduledCountUnknownCount: 0,
      },
    },
    daily: [day1, day2],
    activeUsers: null,
    aiLatencyP50Ms: 500,
    aiLatencyP95Ms: 2_000,
    rollupCheckpoint: {
      schemaVersion: 1,
      cursor: null,
      processedEventCount: 3,
      activeUserDirtySources: [],
      lastRunStartedAt: null,
      lastSuccessfulRunAt: '2026-08-29T01:00:00.000Z',
      lastFailureAt: null,
      lastFailureCategory: null,
      updatedAt: '2026-08-29T01:00:00.000Z',
    },
  };
}

class FakeReadModel {
  async getDailyRollups() {
    return overview().daily;
  }

  async getRollupCheckpoint() {
    return overview().rollupCheckpoint;
  }

  async getOverview() {
    return overview();
  }

  async getUserSummary(actorSubjectId: string) {
    return {
      schemaVersion: 1 as const,
      actorSubjectId,
      firstActivityAt: '2026-08-28T00:00:00.000Z',
      lastActivityAt: '2026-08-29T00:00:00.000Z',
      firstActivityDate: '2026-08-28',
      lastActivityDate: '2026-08-29',
      eventCount: 2,
      productActivityCount: 1,
      aiRequestCount: 1,
      planningOutcomeCount: 0,
      lastProductAction: 'plan_created' as const,
      lastPlanningOutcome: null,
      userEnrichmentVersion: 1 as const,
      activeDayCount: 2,
      latestErrorAt: '2026-08-29T00:30:00.000Z',
      latestErrorCategory: 'provider_error',
      userEnrichmentUpdatedAt: '2026-08-29T00:31:00.000Z',
      updatedAt: '2026-08-29T00:00:01.000Z',
    };
  }

  async getUserSummaries(actorSubjectIds: readonly string[]) {
    return await Promise.all(actorSubjectIds.map((actorSubjectId) =>
      this.getUserSummary(actorSubjectId)));
  }

  async getUserTrend() {
    return { daily: overview().daily, activeUsers: null };
  }
}

const profile = {
  id: 'firebase-user-1',
  documentName: 'projects/test/databases/(default)/documents/profiles/firebase-user-1',
  email: 'user@example.com',
  username: 'Kame User',
  registeredAt: '2026-08-20T00:00:00.000Z',
};

class FakeFirestore {
  timelineDurationMs: unknown = 800;
  queryCallCount = 0;
  profilePageLimits: number[] = [];
  getCallCount = 0;
  countCollections: string[] = [];
  enrichmentReady = true;

  async getDocument(collection: string, id: string) {
    this.getCallCount += 1;
    if (collection === 'observability_user_enrichment_backfill_state' && id === 'main') {
      return this.enrichmentReady ? {
        schemaVersion: 1,
        environmentIndex: 1,
        cursorDocumentName: null,
        pendingRecentErrorScan: null,
        completedEnvironments: ['production'],
        processedUsers: 1,
        enrichedUsers: 1,
        completed: false,
        updatedAt: '2026-08-29T00:31:00.000Z',
      } : null;
    }
    return collection === 'profiles' && id === profile.id ? { ...profile } : null;
  }

  async countDocuments(collection: string) {
    this.countCollections.push(collection);
    return 2;
  }

  async queryDocumentsByNameAfter(params: { collection: string; limit?: number }) {
    this.queryCallCount += 1;
    this.profilePageLimits.push(params.limit ?? 0);
    return params.collection === 'profiles' ? [{ ...profile }] : [];
  }

  async queryDocumentsAfter(params: {
    collection: string;
    filters?: Array<{ field: string; value: string }>;
    direction?: 'ASCENDING' | 'DESCENDING';
  }) {
    this.queryCallCount += 1;
    if (params.collection === 'profiles') {
      const matches = params.filters?.every((filter) => String(profile[filter.field as keyof typeof profile]) === filter.value) ?? true;
      return matches ? [{ ...profile }] : [];
    }
    if (params.direction === 'DESCENDING') {
      return [{
        id: 'event-error',
        documentName: 'projects/test/databases/(default)/documents/observability_events/event-error',
        eventId: 'ai-request-error',
        eventType: 'ai_request_metric',
        occurredAt: '2026-08-29T00:30:00.000Z',
        appVersion: '1.0.0',
        payload: {
          purpose: 'weekly_planning_semantic_normalizer',
          phase: 'repair',
          provider: 'openai',
          model: 'gpt-test',
          status: 'provider_error',
          errorCategory: 'provider_error',
        },
        correlation: { requestId: 'ai-request-error' },
      }];
    }
    return [
      {
        id: 'event-1',
        documentName: 'projects/test/databases/(default)/documents/observability_events/event-1',
        eventId: 'product-activity-1',
        eventType: 'product_activity',
        occurredAt: '2026-08-28T00:00:00.000Z',
        appVersion: '1.0.0',
        payload: { action: 'plan_created' },
        correlation: { featureSessionId: 'feature-1' },
      },
      {
        id: 'event-2',
        documentName: 'projects/test/databases/(default)/documents/observability_events/event-2',
        eventId: 'ai-request-1',
        eventType: 'ai_request_metric',
        occurredAt: '2026-08-29T00:00:00.000Z',
        appVersion: '1.0.0',
        payload: {
          purpose: 'weekly_planning_semantic_normalizer',
          phase: 'initial',
          provider: 'openai',
          model: 'gpt-test',
          status: 'success',
          totalTokens: 50,
          cachedTokens: 20,
          cacheWriteTokens: 5,
          reasoningTokens: 12,
          estimatedCostMicros: null,
          durationMs: this.timelineDurationMs,
        },
        correlation: { requestId: 'ai-request-1', traceSessionId: 'trace-1' },
      },
    ];
  }
}

class FakeIdentityStore {
  lookupCount = 0;

  async lookupActorSubjectId(firebaseUid: string) {
    this.lookupCount += 1;
    return firebaseUid === profile.id ? 'actor-aaaaaaaa' : null;
  }

  async lookupActorSubjectIds(firebaseUids: readonly string[]) {
    return await Promise.all(firebaseUids.map((firebaseUid) =>
      this.lookupActorSubjectId(firebaseUid)));
  }
}

describe('ProductObservabilityAdminAnalysisService', () => {
  it.each([
    [0, 0],
    [12.5, 12.5],
    [800, 800],
    [-1, 0],
    [NaN, 0],
    [Infinity, 0],
    [-Infinity, 0],
    ['800', 0],
    [null, 0],
    [undefined, 0],
  ])('preserves the timeline duration boundary for %s', async (durationMs, expected) => {
    const firestore = new FakeFirestore();
    firestore.timelineDurationMs = durationMs;
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      new FakeReadModel() as never,
    );
    const result = await service.getUserInvestigation({
      actorSubjectId: 'actor-aaaaaaaa',
      environment: 'production',
      limit: 50,
    });

    expect(result.timeline[1]?.ai?.durationMs).toBe(expected);
  });

  it.each([
    ['planning_outline', true],
    ['weekly_planning', true],
    ['weekly_planningExtra', true],
    ['xplanning_outline', false],
    ['xweekly_planning', false],
    ['planning', false],
    ['Weekly_planning', false],
  ] as const)('classifies planning purpose %s by its exact prefix', async (key, included) => {
    const readModel = new FakeReadModel();
    readModel.getDailyRollups = async () => overview().daily.map((day) => ({
      ...day,
      aiByPurpose: [{ key, aggregate: day.ai }],
    }));
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      new FakeFirestore() as never,
      readModel as never,
    );

    const analysis = await service.getAiAnalysis({
      environment: 'production',
      fromDate: '2026-08-28',
      toDate: '2026-08-29',
    });

    expect(analysis.planningEfficiency.requestCount).toBe(included ? 3 : 0);
  });

  it('keeps empty analysis ratios unknown and preserves the checkpoint', async () => {
    const checkpoint = overview().rollupCheckpoint;
    const service = new ProductObservabilityAdminAnalysisService(env, new FakeFirestore() as never, {
      getDailyRollups: async () => [],
      getRollupCheckpoint: async () => checkpoint,
    } as never);
    const result = await service.getAiAnalysis({ environment: 'production', fromDate: '2026-08-28', toDate: '2026-08-29' });
    expect(result.byModel).toEqual([]);
    expect(result.byOperationKind).toEqual([]);
    expect(result.latencyP50Ms).toBeNull();
    expect(result.latencyP95Ms).toBeNull();
    expect(result.planningEfficiency).toMatchObject({
      turnCount: 0, requestCount: 0, repairRate: null, requestsPerTurn: null,
      estimatedCostPerTurnMicros: null, cacheHitTokenRatio: null,
    });
    expect(result.rollupCheckpoint).toBe(checkpoint);
  });

  it('preserves unknown costs and tokens, tied dimension order and legacy missing operation kinds', async () => {
    const daily = overview().daily;
    for (const day of daily) {
      day.ai = { ...day.ai, promptTokensUnknownCount: 1, estimatedCostUnknownCount: 1 };
      day.aiByPurpose = [{ key: 'weekly_planning', aggregate: day.ai }];
      day.aiByModel = [{ key: 'z-model', aggregate: day.ai }, { key: 'a-model', aggregate: day.ai }];
      delete day.aiByOperationKind;
    }
    const before = structuredClone(daily);
    const service = new ProductObservabilityAdminAnalysisService(env, new FakeFirestore() as never, {
      getDailyRollups: async () => daily,
      getRollupCheckpoint: async () => overview().rollupCheckpoint,
    } as never);
    const result = await service.getAiAnalysis({ environment: 'production', fromDate: '2026-08-28', toDate: '2026-08-29' });
    expect(result.byModel.map((entry) => entry.key)).toEqual(['a-model', 'z-model']);
    expect(result.byOperationKind).toEqual([]);
    expect(result.planningEfficiency).toMatchObject({
      turnCount: 2, requestCount: 3, estimatedCostMicros: 3_000,
      estimatedCostUnknownCount: 2, estimatedCostPerTurnMicros: null,
      promptTokens: 100, cacheHitTokenRatio: null,
    });
    expect(daily).toEqual(before);
  });

  it('starts both reads before either resolves and propagates the original read error', async () => {
    const calls: unknown[] = [];
    let rejectDaily!: (error: Error) => void;
    const daily = new Promise<never>((_resolve, reject) => { rejectDaily = reject; });
    const service = new ProductObservabilityAdminAnalysisService(env, new FakeFirestore() as never, {
      getDailyRollups: (params: unknown) => { calls.push(params); return daily; },
      getRollupCheckpoint: () => { calls.push('checkpoint'); return Promise.resolve(overview().rollupCheckpoint); },
    } as never);
    const params = { environment: 'production' as const, fromDate: '2026-08-28', toDate: '2026-08-29' };
    const pending = service.getAiAnalysis(params);
    expect(calls).toEqual([params, 'checkpoint']);
    const error = new Error('read failure');
    rejectDaily(error);
    await expect(pending).rejects.toBe(error);
  });

  it('merges daily AI dimensions and derives planning efficiency per turn server-side', async () => {
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      new FakeFirestore() as never,
      new FakeReadModel() as never,
    );
    const analysis = await service.getAiAnalysis({
      environment: 'production',
      fromDate: '2026-08-28',
      toDate: '2026-08-29',
    });

    expect(analysis.byModel).toHaveLength(1);
    expect(analysis.byModel[0]).toMatchObject({
      key: 'gpt-test',
      aggregate: {
        requestCount: 3,
        successCount: 2,
        failureCount: 1,
        promptTokens: 100,
        totalTokens: 150,
        cachedTokens: 40,
        estimatedCostMicros: 3_000,
      },
    });
    expect(analysis.byPhase.map((entry) => entry.key)).toEqual(['initial', 'repair']);
    expect(analysis.byOperationKind).toEqual([
      expect.objectContaining({
        key: 'chat_completion',
        aggregate: expect.objectContaining({ requestCount: 3 }),
      }),
    ]);
    expect(analysis.latencyP50Ms).toBe(500);
    expect(analysis.latencyP95Ms).toBe(2_000);
    expect(analysis.planningEfficiency).toMatchObject({
      turnCount: 2,
      requestCount: 3,
      repairRequestCount: 1,
      requestsPerTurn: 1.5,
      estimatedCostMicros: 3_000,
      estimatedCostUnknownCount: 0,
      estimatedCostPerTurnMicros: 1_500,
      cachedTokens: 40,
      promptTokens: 100,
    });
    expect(analysis.planningEfficiency.repairRate).toBeCloseTo(1 / 3);
    expect(analysis.planningEfficiency.cacheHitTokenRatio).toBeCloseTo(0.4);
  });

  it('returns only allowlisted timeline fields and exact actor-day count', async () => {
    const firestore = new FakeFirestore();
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      new FakeReadModel() as never,
    );
    const result = await service.getUserInvestigation({
      actorSubjectId: 'actor-aaaaaaaa',
      environment: 'production',
      limit: 50,
    });

    expect(result.activeDayCount).toBe(2);
    expect(firestore.countCollections).toEqual(['observability_actor_day']);
    expect(result.summary?.actorSubjectId).toBe('actor-aaaaaaaa');
    expect(result.timeline).toEqual([
      expect.objectContaining({
        eventType: 'product_activity',
        productAction: 'plan_created',
        featureSessionId: 'feature-1',
      }),
      expect.objectContaining({
        eventType: 'ai_request_metric',
        ai: expect.objectContaining({
          model: 'gpt-test',
          status: 'success',
          cachedTokens: 20,
          cacheWriteTokens: 5,
          reasoningTokens: 12,
        }),
        requestId: 'ai-request-1',
        traceSessionId: 'trace-1',
      }),
    ]);
    expect(result.timeline[1]).not.toHaveProperty('payload');
  });

  it('lists profile-backed users with bounded joins and no raw profile identity', async () => {
    const firestore = new FakeFirestore();
    const identityStore = new FakeIdentityStore();
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      new FakeReadModel() as never,
      identityStore,
      () => new Date('2026-08-29T12:00:00.000Z'),
    );
    const page = await service.listUsers({ environment: 'production', limit: 100 });

    expect(firestore.profilePageLimits).toEqual([25]);
    expect(firestore.countCollections).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(page.users).toHaveLength(1);
    expect(page.users[0]).toMatchObject({
      actorSubjectId: 'actor-aaaaaaaa',
      registeredAt: '2026-08-20T00:00:00.000Z',
      activeDayCount: 2,
      eventCount: 2,
      productActivityCount: 1,
      aiRequestCount: 1,
      planningOutcomeCount: 0,
      recentErrorState: 'present',
      recentErrorAt: '2026-08-29T00:30:00.000Z',
      recentErrorCategory: 'provider_error',
    });
    expect(page.users[0].profileSubjectId).toMatch(/^profile-/);
    expect(page.users[0].profileSubjectId).not.toContain(profile.id);
    expect(page.users[0]).not.toHaveProperty('firebaseUid');
    expect(page.users[0]).not.toHaveProperty('email');
  });

  it.each([0, 1, 25])('derives %i profile subjects with one page-local key and unchanged signatures', async (size) => {
    const firestore = new FakeFirestore();
    const profiles = Array.from({ length: size }, (_, index) => ({ ...profile, id: `synthetic-user-${index}` }));
    firestore.queryDocumentsByNameAfter = async () => profiles;
    const service = new ProductObservabilityAdminAnalysisService(
      env, firestore as never, new FakeReadModel() as never, new FakeIdentityStore(),
    );
    const importKey = vi.spyOn(crypto.subtle, 'importKey');
    const sign = vi.spyOn(crypto.subtle, 'sign');
    try {
      const page = await service.listUsers({ environment: 'production', includeTrend: false });
      expect(page.users.map((user) => user.profileSubjectId)).toEqual(profiles.map(({ id }) =>
        `profile-${createHmac('sha256', env.OBSERVABILITY_IDENTITY_SECRET).update(`admin-profile\n${id}`).digest('base64url')}`,
      ));
      expect(importKey).toHaveBeenCalledTimes(size === 0 ? 0 : 1);
      expect(sign).toHaveBeenCalledTimes(size);
    } finally {
      importKey.mockRestore();
      sign.mockRestore();
    }
  });

  it('uses the capped legacy path before readiness and keeps the continuation cursor', async () => {
    const firestore = new FakeFirestore();
    firestore.enrichmentReady = false;
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      new FakeReadModel() as never,
      new FakeIdentityStore(),
      () => new Date('2026-08-29T12:00:00.000Z'),
    );

    const page = await service.listUsers({ environment: 'production', limit: 25 });

    expect(firestore.profilePageLimits).toEqual([9]);
    expect(firestore.countCollections).toEqual(['observability_actor_day']);
    expect(page.enrichmentReady).toBe(false);
    expect(page.users[0].activeDayCount).toBe(2);
  });

  it('keeps missing ready-state summaries unknown instead of fabricating zero enrichment', async () => {
    const firestore = new FakeFirestore();
    const readModel = new FakeReadModel();
    readModel.getUserSummaries = async () => [null];
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      readModel as never,
      new FakeIdentityStore(),
      () => new Date('2026-08-29T12:00:00.000Z'),
    );

    const page = await service.listUsers({ environment: 'production', limit: 25 });

    expect(page.enrichmentReady).toBe(true);
    expect(page.users[0]).toMatchObject({
      actorSubjectId: 'actor-aaaaaaaa',
      activeDayCount: null,
      recentErrorState: 'unknown',
      recentErrorAt: null,
      recentErrorCategory: null,
    });
  });

  it('resolves identity only on an explicit bounded exact lookup', async () => {
    const firestore = new FakeFirestore();
    const identityStore = new FakeIdentityStore();
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      firestore as never,
      new FakeReadModel() as never,
      identityStore,
      undefined,
      {
        lookupByEmail: async () => [{ firebaseUid: profile.id, email: profile.email }],
        lookupByUids: async () => [{ firebaseUid: profile.id, email: profile.email }],
      },
    );

    await expect(service.resolveUserIdentity('us')).rejects.toThrow(
      'observability_identity_search_invalid',
    );
    expect(firestore.queryCallCount).toBe(0);
    expect(firestore.getCallCount).toBe(0);

    const byEmail = await service.resolveUserIdentity('user@example.com');
    expect(byEmail).toEqual([{
      firebaseUid: 'firebase-user-1',
      email: 'user@example.com',
      username: 'Kame User',
      registeredAt: '2026-08-20T00:00:00.000Z',
      actorSubjectId: 'actor-aaaaaaaa',
    }]);
    expect(identityStore.lookupCount).toBe(1);

    const byUid = await service.resolveUserIdentity('firebase-user-1');
    expect(byUid[0]?.actorSubjectId).toBe('actor-aaaaaaaa');
    expect(firestore.getCallCount).toBe(2);
  });

  it('rejects forged event and profile cursors before storage work', async () => {
    const service = new ProductObservabilityAdminAnalysisService(
      env,
      new FakeFirestore() as never,
      new FakeReadModel() as never,
    );
    await expect(service.getUserInvestigation({
      actorSubjectId: 'actor-aaaaaaaa',
      environment: 'production',
      cursor: {
        orderedValue: 'not-a-time',
        documentName: 'projects/test/databases/(default)/documents/other/event-1',
      },
    })).rejects.toThrow('observability_cursor_invalid');
    await expect(service.listUsers({
      environment: 'production',
      cursor: {
        orderedValue: 'profile',
        documentName: 'projects/test/databases/(default)/documents/other/firebase-user-1',
      },
    })).rejects.toThrow('observability_cursor_invalid');
  });
});
