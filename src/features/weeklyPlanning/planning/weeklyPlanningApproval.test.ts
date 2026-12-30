import { describe, expect, it } from 'vitest';
import type { AssumptionProposalRecord } from '../intake/weeklyPlanningAssumptionProposals';
import type { WeeklyPlanDraftBlock } from '../types';
import {
  createWeeklyDraftApprovalOperation,
  executeWeeklyDraftApproval,
  parseWeeklyApprovalLedger,
  serializeWeeklyApprovalLedger,
  validateWeeklyPreviewApproval,
} from './weeklyPlanningApproval';
import type { WeeklyPreviewMetadata } from './weeklyPlanningApprovalTypes';

const metadata: WeeklyPreviewMetadata = {
  previewId: 'preview-1',
  stateRevision: 5,
  assumptionDependencies: [],
  approvalEligibility: 'eligible',
  stale: false,
  authorizedUserId: 'user-1',
};

function block(id: string, previewMetadata = metadata): WeeklyPlanDraftBlock {
  return {
    id,
    userId: 'user-1',
    date: '2026-07-14',
    startTime: '18:00',
    endTime: '19:00',
    title: '英語',
    subject: '英語',
    type: 'study',
    label: '英語',
    source: 'ai',
    status: 'draft',
    userEdited: false,
    behaviorMetadata: {
      stateRevision: 5,
      sourceFactRefs: ['task:0'],
      usedAssumptionProposalRefs: [],
      taskRef: 'task:0',
      opportunityTags: [],
      reasoningKey: 'explicit-duration',
      compatibility: {
        workItemSemantic: 'behavior_aware_task',
        schedulerInputSource: 'exam_prep_request',
        candidateSource: 'weekly_exam_prep',
      },
      previewMetadata,
    },
    createdAt: '2026-07-14T10:00:00Z',
    updatedAt: '2026-07-14T10:00:00Z',
  };
}

function proposal(status: AssumptionProposalRecord['status']): AssumptionProposalRecord {
  return {
    proposalId: 'proposal-1',
    conversationId: 'conversation-1',
    slot: 'duration',
    targetRef: 'task:0',
    proposedValue: 60,
    proposedUnit: 'minutes',
    reasonCode: 'missing_duration',
    sourceFactRefs: ['task:0'],
    createdAtTurnId: 'turn-1',
    createdFromStateRevision: 4,
    status,
  };
}

describe('weeklyPlanningApproval', () => {
  it('keeps the newest complete approval rounds within the read limit', () => {
    const operations = Array.from({ length: 200 }, (_, round) => {
      const items = Array.from({ length: 25 }, (_, item) =>
        block(`${round}-${item}-${'科"'.repeat(70)}`));
      return createWeeklyDraftApprovalOperation({
        userId: 'user-1',
        metadata: { ...metadata, previewId: `preview-${round}` },
        blocks: items,
        now: '2026-07-14T10:00:00Z',
      });
    });
    const unbounded = JSON.stringify({ version: 1, operations });
    expect(unbounded.length).toBeGreaterThan(1_000_000);
    const restored = parseWeeklyApprovalLedger(serializeWeeklyApprovalLedger(operations));
    const count = restored?.operations.length ?? 0;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(operations.length);
    expect(restored?.operations).toEqual(operations.slice(-count));
    expect(JSON.stringify({ version: 1, operations: operations.slice(-count - 1) }).length)
      .toBeGreaterThan(1_000_000);
  });

  it('does not lose other rounds if one otherwise valid record cannot fit alone', () => {
    const makeOperation = (previewId: string) => createWeeklyDraftApprovalOperation({
      userId: 'user-1',
      metadata: { ...metadata, previewId },
      blocks: [block(previewId)],
      now: '2026-07-14T10:00:00Z',
    });
    const before = makeOperation('before');
    const oversized = makeOperation('oversized');
    const after = makeOperation('after');
    const escaped = String.fromCharCode(1);
    oversized.items = Array.from({ length: 200 }, (_, index) => ({
      ...oversized.items[0]!,
      sourceDraftBlockId: `${index}:${escaped.repeat(290)}`,
      savedPlanId: `saved:${escaped.repeat(290)}`,
      lastErrorCode: `error:${escaped.repeat(290)}`,
      updatedAt: `t${escaped.repeat(99)}`,
    }));
    expect(JSON.stringify(oversized).length).toBeGreaterThan(1_000_000);
    expect(parseWeeklyApprovalLedger(serializeWeeklyApprovalLedger([before, oversized, after]))?.operations)
      .toEqual([before, after]);
  });

  it('rejects stale preview before starting a ledger', () => {
    const result = validateWeeklyPreviewApproval({
      blocks: [block('block-1')],
      currentStateRevision: 6,
      userId: 'user-1',
      proposalRecords: [],
      runtimeSnapshot: null,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.attempt.kind).toBe('stale_preview_approval_attempt');
  });

  it('rejects a preview from another supplied conversation runtime as stale', () => {
    const boundMetadata: WeeklyPreviewMetadata = {
      ...metadata,
      conversationId: 'conversation-1',
    };

    const result = validateWeeklyPreviewApproval({
      blocks: [block('block-1', boundMetadata)],
      currentStateRevision: 5,
      userId: 'user-1',
      proposalRecords: [],
      runtimeSnapshot: {
        conversationId: 'conversation-2',
        stateRevision: 5,
        proposalRecords: [],
      },
    });

    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.attempt.kind).toBe('stale_preview_approval_attempt');
  });

  it('uses the actual accepted proposal record from the supplied matching runtime', () => {
    const acceptedMetadata: WeeklyPreviewMetadata = {
      ...metadata,
      conversationId: 'conversation-1',
      assumptionDependencies: [{
        proposalId: 'proposal-1',
        targetRef: 'task:0',
        proposalCreatedFromStateRevision: 4,
      }],
    };

    const result = validateWeeklyPreviewApproval({
      blocks: [block('block-1', acceptedMetadata)],
      currentStateRevision: 0,
      userId: 'user-1',
      proposalRecords: [],
      runtimeSnapshot: {
        conversationId: 'conversation-1',
        stateRevision: 5,
        proposalRecords: [proposal('accepted')],
      },
    });

    expect(result.allowed).toBe(true);
  });

  it('rejects current preview with pending assumption separately from stale', () => {
    const pendingMetadata: WeeklyPreviewMetadata = {
      ...metadata,
      assumptionDependencies: [{
        proposalId: 'proposal-1',
        targetRef: 'task:0',
        proposalCreatedFromStateRevision: 4,
      }],
      approvalEligibility: 'blocked_pending_assumption',
    };
    const result = validateWeeklyPreviewApproval({
      blocks: [block('block-1', pendingMetadata)],
      currentStateRevision: 5,
      userId: 'user-1',
      proposalRecords: [proposal('pending')],
      runtimeSnapshot: null,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.attempt.kind).toBe('pending_assumption_preview_approval_attempt');
    }
  });

  it('saves items independently and skips duplicates on retry', async () => {
    const operation = createWeeklyDraftApprovalOperation({
      userId: 'user-1',
      metadata,
      blocks: [block('block-1'), block('block-2')],
      now: '2026-07-14T10:00:00Z',
    });
    const saved: string[] = [];
    const result = await executeWeeklyDraftApproval({
      operation,
      blocks: [block('block-1'), block('block-2')],
      dependencies: {
        async findExistingPlanId({ sourceDraftBlockId }) {
          return sourceDraftBlockId === 'block-1' ? 'plan-existing' : undefined;
        },
        async saveBlock({ block: target }) {
          saved.push(target.id);
          return { planId: `plan-${target.id}` };
        },
        now: () => '2026-07-14T10:01:00Z',
      },
    });

    expect(result.status).toBe('completed');
    expect(result.items.map((item) => item.status)).toEqual(['skipped_duplicate', 'saved']);
    expect(saved).toEqual(['block-2']);
  });

  it('round-trips generated Plan IDs up to the repository limit without widening other ledger IDs', () => {
    const operation = createWeeklyDraftApprovalOperation({
      userId: 'user-1', metadata, blocks: [block('block-1')], now: '2026-07-14T10:00:00Z',
    });
    const valid = (length: number, sourceLength = 300) => {
      const saved = { ...operation, status: 'completed' as const, items: [{
        ...operation.items[0]!, status: 'saved' as const, attemptCount: 1,
        sourceDraftBlockId: 's'.repeat(sourceLength), savedPlanId: 'p'.repeat(length),
      }] };
      return parseWeeklyApprovalLedger(serializeWeeklyApprovalLedger([operation, saved]))?.operations[1];
    };
    expect(valid(300)?.items[0]?.savedPlanId).toHaveLength(300);
    expect(valid(301)?.items[0]?.savedPlanId).toHaveLength(301);
    expect(valid(1_400)?.items[0]?.savedPlanId).toHaveLength(1_400);
    expect(valid(1_401)).toBeUndefined();
    expect(valid(300, 301)).toBeUndefined();
  });

  it('safe-discards corrupt or oversized ledger data', () => {
    expect(parseWeeklyApprovalLedger('{broken')).toBeNull();
    expect(parseWeeklyApprovalLedger('x'.repeat(1_000_001))).toBeNull();

    const operation = createWeeklyDraftApprovalOperation({
      userId: 'user-1',
      metadata,
      blocks: [block('block-1')],
      now: '2026-07-14T10:00:00Z',
    });
    expect(parseWeeklyApprovalLedger(serializeWeeklyApprovalLedger([operation]))?.operations).toHaveLength(1);
  });
});
