import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWeeklyPlanningStableV5DialoguePrompt } from '../dialogue/weeklyPlanningStableV5DialoguePrompt';
import { createWeeklyPlanningStableV5DialogueRendererCore } from '../dialogue/weeklyPlanningStableV5AiDialogueRendererCore';
import type { WeeklyPlanningStableV5DialogueRenderInput } from '../dialogue/weeklyPlanningStableV5DialogueContracts';
import type { OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';
import { createRoleHistoryRendererMessages } from '../evals/__tests__/weeklyPlanningRendererRoleHistory';
import { rendererTraceMessages } from '../testUtils/__tests__/weeklyPlanningRendererTraceMessages';
import { prepareWeeklyPlanningTraceServerWrite } from '../../../../workers/ai-proxy/src/weeklyPlanningTracePrivacy';
import {
  WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS,
  measureWeeklyPlanningTraceJsonBytes,
} from '../../../../shared/weeklyPlanningTraceContract';
import {
  createMemoryStorageHarness,
  installWeeklyPlanningTestStorage,
} from '../testUtils/weeklyPlanningApplicationTestHarness';
import {
  boundWeeklyPlanningDialogueRendererTraceForTransport,
  resetWeeklyPlanningDialogueRendererPromptContextsForTest,
  type WeeklyPlanningDialogueRendererTrace,
} from './weeklyPlanningDialogueRendererTrace';
import {
  recordWeeklyPlanningStableV5TurnTrace,
  resetWeeklyPlanningStableV5TraceRuntimeForTest,
  resetWeeklyPlanningStableV5TraceRuntimeMemoryForTest,
} from './weeklyPlanningStableV5TraceRuntime';
import { setWeeklyPlanningTraceRepositoryForTests } from './weeklyPlanningTraceRepository';
import { listWeeklyPlanningTraceOutboxItems } from './weeklyPlanningTraceOutbox';
import type {
  WeeklyPlanningTraceEntry,
  WeeklyPlanningTraceRepository,
  WeeklyPlanningTraceSession,
} from './weeklyPlanningTraceTypes';

const FUTURE_FIELD_SENTINEL = 'renderer-prompt-field-added-after-trace-contract';

function createRepositoryHarness() {
  const writes: Array<{
    session: WeeklyPlanningTraceSession;
    entries: WeeklyPlanningTraceEntry[];
  }> = [];
  let failuresRemaining = 0;
  const repository: WeeklyPlanningTraceRepository = {
    async upsertSession() {},
    async appendEntries(params) {
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error('injected trace transport failure');
      }
      writes.push(structuredClone(params));
    },
    async listSessions() { return []; },
    async listSessionsForAdmin() { return []; },
    async archiveSessionForAdmin() {},
    async getSession() { return null; },
    async listEntries() { return []; },
  };
  return {
    repository,
    writes,
    failNext(count = 1) {
      failuresRemaining = count;
    },
  };
}

function rendererTrace(promptContext: unknown): WeeklyPlanningDialogueRendererTrace {
  return {
    actionId: 'stable-v5:storage-contract:quantity_role_unresolved',
    actionKind: 'question',
    questionCode: 'quantity_role_unresolved',
    request: {
      purpose: 'weekly_planning_renderer',
      requiredLabels: ['院試', '第2分野'],
      fallbackText: '第2分野の3時間は、今回進める量ですか、それとも残っている全体量ですか？',
      previewCount: 0,
      promptContext,
    },
    response: {
      status: 'rendered',
      reason: null,
      rawResponse: '{"actionId":"stable-v5:storage-contract:quantity_role_unresolved","text":"確認しています。"}',
      renderedText: '確認しています。',
    },
    decision: {
      branch: 'ai_rendered',
      responseSource: 'ai',
      finalMessage: '確認しています。',
    },
  };
}

function traceInput(requestId: string, promptContext: unknown) {
  return {
    userId: 'owner-1',
    conversationId: 'conversation-1',
    requestId,
    userText: 'どういうこと？',
    assistantMessage: '確認しています。',
    responseSource: 'ai' as const,
    dialogueRendererTrace: boundWeeklyPlanningDialogueRendererTraceForTransport(
      rendererTrace(promptContext),
    ),
    outcome: 'revision_pending',
    previewCount: 0,
    debugTraceEvents: [],
  };
}

function promptContextFromEntry(entry: WeeklyPlanningTraceEntry): unknown {
  if (entry.kind !== 'turn_diagnostic') throw new Error('expected turn diagnostic');
  const diagnostics = entry.diagnostics as Record<string, unknown>;
  const renderer = diagnostics.dialogueRenderer as Record<string, unknown>;
  const request = renderer.request as Record<string, unknown>;
  return request.promptContext;
}

let restoreStorage: (() => void) | undefined;

describe('renderer prompt trace storage contract', () => {
  beforeEach(() => {
    restoreStorage = installWeeklyPlanningTestStorage(createMemoryStorageHarness().storage);
    resetWeeklyPlanningStableV5TraceRuntimeForTest();
    resetWeeklyPlanningDialogueRendererPromptContextsForTest();
  });

  afterEach(() => {
    resetWeeklyPlanningStableV5TraceRuntimeForTest();
    resetWeeklyPlanningDialogueRendererPromptContextsForTest();
    setWeeklyPlanningTraceRepositoryForTests(undefined);
    restoreStorage?.();
    restoreStorage = undefined;
  });

  it('preserves newly added prompt fields while keeping the client document bounded', async () => {
    const harness = createRepositoryHarness();
    setWeeklyPlanningTraceRepositoryForTests(harness.repository);

    await recordWeeklyPlanningStableV5TurnTrace(traceInput('conversation-1:request:1', {
      messages: [
        { role: 'system', content: '返答を考えてください。' },
        { role: 'user', content: '{"currentUserMessage":"どういうこと？"}' },
      ],
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    }));

    expect(harness.writes).toHaveLength(1);
    const entry = harness.writes[0].entries[0];
    expect(promptContextFromEntry(entry)).toMatchObject({
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    });
    expect(measureWeeklyPlanningTraceJsonBytes(entry)).toBeLessThanOrEqual(
      WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.clientDocumentTargetBytes,
    );
  });

  it('keeps prompt context in the persistent outbox and restores it on retry', async () => {
    const harness = createRepositoryHarness();
    harness.failNext();
    setWeeklyPlanningTraceRepositoryForTests(harness.repository);
    const firstInput = traceInput('conversation-1:request:1', {
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    });

    await recordWeeklyPlanningStableV5TurnTrace(firstInput);
    const pending = listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId,
      conversationId: firstInput.conversationId,
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].input.dialogueRendererTrace?.request?.promptContext).toMatchObject({
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    });

    resetWeeklyPlanningStableV5TraceRuntimeMemoryForTest();
    await recordWeeklyPlanningStableV5TurnTrace(traceInput(
      'conversation-1:request:2',
      { secondRequest: true },
    ));

    expect(harness.writes).toHaveLength(2);
    const replayed = harness.writes[0].entries[0];
    expect(replayed.requestId).toBe(firstInput.requestId);
    expect(promptContextFromEntry(replayed)).toMatchObject({
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    });
    expect(listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId,
      conversationId: firstInput.conversationId,
    })).toEqual([]);
  });

  it('persists bounded historical examples through provider prompt, outbox and Worker without private notes', async () => {
    const referenceContext = {
      referenceDate: '2026-10-15',
      pastActivities: [{ source: 'completed' as const, label: '数学の復習', date: '2026-10-13' }],
      targetDateCommitments: [{
        source: 'existing_commitment' as const, label: 'バイト', category: 'other' as const,
        startTime: '19:00', endTime: '21:00',
      }],
    };
    const prompt = createWeeklyPlanningStableV5DialoguePrompt({
      actionId: 'stable-v5:storage-contract:quantity_role_unresolved',
      currentUserMessage: '今日の予定立てて',
      recentConversation: [],
      planningInformation: null,
      referenceContext,
      actionKind: 'question',
      questionCode: 'quantity_role_unresolved',
      requiredLabels: [],
      fallbackText: '返信を作れませんでした。',
      previewCount: 0,
    });
    const messages = [
      { role: 'system', content: prompt.systemPrompt },
      { role: 'user', content: prompt.userPrompt },
    ];
    const promptContext = {
      messages,
      requestBytes: new TextEncoder().encode(JSON.stringify(messages)).byteLength,
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
    };
    const harness = createRepositoryHarness();
    harness.failNext();
    setWeeklyPlanningTraceRepositoryForTests(harness.repository);
    const firstInput = traceInput('conversation-1:request:1', promptContext);
    await recordWeeklyPlanningStableV5TurnTrace(firstInput);
    expect(harness.writes).toHaveLength(0);
    const pending = listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId, conversationId: firstInput.conversationId,
    });
    expect(pending).toHaveLength(1);
    const captured = pending[0].input.dialogueRendererTrace?.request?.promptContext as typeof promptContext;
    expect(JSON.parse(captured.messages[1].content).conversationReferences).toEqual(referenceContext);
    expect(JSON.stringify(captured)).not.toContain('private');

    resetWeeklyPlanningStableV5TraceRuntimeMemoryForTest();
    await recordWeeklyPlanningStableV5TurnTrace(
      traceInput('conversation-1:request:2', { replay: true }),
    );
    expect(harness.writes).toHaveLength(2);
    expect(listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId, conversationId: firstInput.conversationId,
    })).toEqual([]);
    const replayed = harness.writes[0].entries[0];
    const stored = promptContextFromEntry(replayed) as typeof promptContext;
    expect(JSON.parse(stored.messages[1].content).conversationReferences).toEqual(referenceContext);
    expect(stored.futurePromptFieldAddedWithoutTraceSchemaChange).toBe(FUTURE_FIELD_SENTINEL);
    expect(measureWeeklyPlanningTraceJsonBytes(replayed))
      .toBeLessThanOrEqual(WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.clientDocumentTargetBytes);

    const prepared = prepareWeeklyPlanningTraceServerWrite({
      session: harness.writes[0].session as unknown as Record<string, unknown>,
      entries: harness.writes[0].entries as unknown as Record<string, unknown>[],
    }, { token: `wpt_${'f'.repeat(43)}`, epoch: '691' }, {
      sessionId: 'weekly-trace-323e4567-e89b-52d3-a456-426614174000',
      logicalConversationId: 'weekly-conversation-323e4567-e89b-52d3-a456-426614174000',
    }, '2026-10-15T00:00:00.000Z');
    expect(prepared.entries).toHaveLength(1);
    expect(JSON.stringify(prepared.entries[0])).toContain('conversationReferences');
    expect(measureWeeklyPlanningTraceJsonBytes(prepared.entries[0]))
      .toBeLessThanOrEqual(WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.maxDocumentBytes);
  });

  it.each([false, true])('persists actual role-history requests and repair through retry and Worker (oversized=%s)', async (oversized) => {
    const previousQuestion = '数学の30ページは、今回進める量ですか、それとも残っている全体量ですか？';
    const renderInput: WeeklyPlanningStableV5DialogueRenderInput = {
      actionId: 'stable-v5:storage-contract:quantity_role_unresolved',
      currentUserMessage: 'どういうこと？',
      recentConversation: [
        { role: 'user', content: '数学を30ページ進めたい' },
        { role: 'assistant', content: previousQuestion },
      ],
      planningInformation: { tasks: [{ id: 'task-math', title: '数学' }] },
      actionKind: 'question',
      questionCode: 'quantity_role_unresolved',
      requiredLabels: ['数学'],
      fallbackText: previousQuestion,
      previewCount: 0,
    };
    type Request = Parameters<OpenAiCompatibleClient['createChatCompletion']>[0];
    const sent: Request[] = [];
    let captured: Record<string, unknown> = {};
    const client: OpenAiCompatibleClient = {
      async createChatCompletion(request) {
        sent.push(structuredClone(request));
        return JSON.stringify({
          actionId: renderInput.actionId,
          actionKind: renderInput.actionKind,
          questionCode: renderInput.questionCode,
          groundingAcknowledgement: null,
          text: sent.length === 1 ? previousQuestion
            : '数学の予定に入れる範囲を確認しています。30ページは今回の目標ですか、残り全部の量ですか？',
        });
      },
    };
    const renderer = createWeeklyPlanningStableV5DialogueRendererCore(client, {
      createMessages: createRoleHistoryRendererMessages,
      rememberPrompt: (_actionId, context) => { captured = context; },
    });
    expect(await renderer.render(renderInput)).toMatchObject({ status: 'rendered' });
    expect(sent).toHaveLength(2);
    expect(captured.messages).toEqual(rendererTraceMessages(sent[0].messages));
    const repair = captured.repair as { appendedMessages: Request['messages']; requestBytes: number };
    expect([...sent[0].messages, ...repair.appendedMessages]).toEqual(sent[1].messages);
    expect(repair.requestBytes).toBe(new TextEncoder().encode(JSON.stringify(sent[1].messages)).byteLength);
    const promptContext = {
      ...captured,
      futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
      ...(oversized ? { largeFutureField: 'renderer-role-history-large-value-'.repeat(8_000) } : {}),
    };
    const harness = createRepositoryHarness();
    harness.failNext();
    setWeeklyPlanningTraceRepositoryForTests(harness.repository);
    const firstInput = traceInput('conversation-1:request:role-history', promptContext);
    await recordWeeklyPlanningStableV5TurnTrace(firstInput);
    expect(harness.writes).toHaveLength(0);
    const pending = listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId, conversationId: firstInput.conversationId,
    });
    expect(pending).toHaveLength(1);
    const expected = firstInput.dialogueRendererTrace.request?.promptContext;
    expect(pending[0].input.dialogueRendererTrace?.request?.promptContext).toEqual(expected);
    if (oversized) {
      expect(expected).toMatchObject({ traceTruncated: true, originalBytes: expect.any(Number) });
    } else {
      expect(expected).toMatchObject({
        messages: rendererTraceMessages(sent[0].messages),
        repair,
        futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
      });
    }
    resetWeeklyPlanningStableV5TraceRuntimeMemoryForTest();
    await recordWeeklyPlanningStableV5TurnTrace(traceInput('conversation-1:request:after-role-history', { replay: true }));
    expect(harness.writes).toHaveLength(2);
    expect(listWeeklyPlanningTraceOutboxItems({
      userId: firstInput.userId, conversationId: firstInput.conversationId,
    })).toEqual([]);
    const replayed = harness.writes[0].entries[0];
    expect(replayed.requestId).toBe(firstInput.requestId);
    expect(promptContextFromEntry(replayed)).toEqual(expected);
    expect(measureWeeklyPlanningTraceJsonBytes(replayed))
      .toBeLessThanOrEqual(WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.clientDocumentTargetBytes);
    const prepared = prepareWeeklyPlanningTraceServerWrite({
      session: harness.writes[0].session as unknown as Record<string, unknown>,
      entries: harness.writes[0].entries as unknown as Record<string, unknown>[],
    }, { token: `wpt_${'f'.repeat(43)}`, epoch: '691' }, {
      sessionId: 'weekly-trace-323e4567-e89b-52d3-a456-426614174000',
      logicalConversationId: 'weekly-conversation-323e4567-e89b-52d3-a456-426614174000',
    }, '2026-12-03T00:00:00.000Z');
    expect(prepared.entries).toHaveLength(1);
    const stored = JSON.stringify(prepared.entries[0]);
    expect(stored).toContain(oversized ? 'traceTruncated' : FUTURE_FIELD_SENTINEL);
    if (!oversized) {
      expect(prepared.entries[0]).toMatchObject({
        diagnostics: { dialogueRenderer: { request: { promptContext: {
          messages: rendererTraceMessages(sent[0].messages),
          repair,
          futurePromptFieldAddedWithoutTraceSchemaChange: FUTURE_FIELD_SENTINEL,
        } } } },
      });
    }
    expect(measureWeeklyPlanningTraceJsonBytes(prepared.entries[0]))
      .toBeLessThanOrEqual(WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.maxDocumentBytes);
  });

  it('compacts oversized future fields instead of making the whole turn unsavable', async () => {
    const harness = createRepositoryHarness();
    setWeeklyPlanningTraceRepositoryForTests(harness.repository);

    await recordWeeklyPlanningStableV5TurnTrace(traceInput(
      'conversation-1:request:oversized',
      {
        futurePromptFieldAddedWithoutTraceSchemaChange: 'large-field-segment-'.repeat(8_000),
        tailSentinel: 'end-of-future-field',
      },
    ));

    expect(harness.writes).toHaveLength(1);
    const entry = harness.writes[0].entries[0];
    expect(promptContextFromEntry(entry)).toMatchObject({
      traceTruncated: true,
      originalBytes: expect.any(Number),
      jsonHead: expect.any(String),
      jsonTail: expect.any(String),
    });
    expect(measureWeeklyPlanningTraceJsonBytes(entry)).toBeLessThanOrEqual(
      WEEKLY_PLANNING_TRACE_TRANSPORT_LIMITS.clientDocumentTargetBytes,
    );
  });
});
