import { beforeAll, describe, expect, it } from 'vitest';
import { createMemoryStorageHarness } from '../../testUtils/weeklyPlanningApplicationTestHarness';
import { createWeeklyPlanningVNextProviderInterpreter } from '../semantic/weeklyPlanningVNextProvider';
import type { VNextAddFact } from '../weeklyPlanningVNextTypes';
import { createWeeklyPlanningVNextLocalSession } from './weeklyPlanningVNextLocalSession';
import { submitWeeklyPlanningVNextExperimentalTurn, type WeeklyPlanningVNextExperimentalPorts,
  type WeeklyPlanningVNextExperimentalScope } from './weeklyPlanningVNextExperimentalSession';
import { parseWeeklyPlanningVNextSessionCheckpoint as parseOldCheckpoint } from './weeklyPlanningVNextSessionCheckpoint.f27b3a66.fixture';
import { parseWeeklyPlanningVNextSessionCheckpoint as parseExpandCheckpoint } from './weeklyPlanningVNextSessionCheckpoint.8413f709.fixture';

const OWNER = 'stage-a-provider-owner';
const WEEK = '2026-11-02';
const scope: WeeklyPlanningVNextExperimentalScope = {
  ownerId: OWNER, weekStartDate: WEEK, conversationId: 'stage-a-provider-conversation', notBeforeTime: '09:00',
  clock: { currentDate: WEEK, weekStartsOn: 'monday', timeZone: 'Asia/Tokyo',
    planningStartDate: WEEK, planningEndDate: '2026-11-08' },
};
const EMPTY = { add: [], patch: [], remove: [], relate: [], defer: [] };
const planFacts: VNextAddFact[] = [
  { kind: 'task', localId: 'math', category: 'study', title: '数学' },
  { kind: 'workload', localId: 'math-minutes', taskRef: { localId: 'math' }, componentRef: null,
    quantityRole: 'remaining', amount: 60, unitCode: 'minute', unitLabel: '分', rangeStart: null, rangeEnd: null,
    perOccurrence: false, periodExpression: null },
];
const reading = (intent: 'create_plan' | 'discuss', add: VNextAddFact[] = []) => ({
  planningIntent: intent, conversationActs: [], delta: { ...EMPTY, add }, answer: null,
});

function harness(script: Array<unknown | Error>) {
  const memory = createMemoryStorageHarness();
  const local = createWeeklyPlanningVNextLocalSession({ ownerId: OWNER, weekStartDate: WEEK, storage: memory.storage });
  const savedPlans: unknown[] = [];
  let sequence = 0;
  const ports: WeeklyPlanningVNextExperimentalPorts = {
    checkpoint: local.checkpoint, legacyV5Checkpoint: { read: () => null },
    interpret: createWeeklyPlanningVNextProviderInterpreter(),
    client: { async createChatCompletion() {
      const next = script.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error('synthetic script exhausted');
      return JSON.stringify(next);
    } },
    approvalLedger: { read: () => null, write: () => { throw new Error('unexpected approval write'); } },
    plans: { findExistingPlanId: async () => undefined, async saveBlock(block) {
      savedPlans.push(block); return { planId: `plan:${block.id}` };
    } },
    calendar: () => ({ plans: [], actuals: [], monthEvents: [], scheduleTemplates: [] }),
    now: () => '2026-11-02T00:00:00.000Z',
    createRenderer: () => ({ async render() {
      return { status: 'rendered', text: '仮の予定案を確認してください。まだ保存していません。', rawResponse: '' };
    } }),
  };
  const turn = (userText: string) => submitWeeklyPlanningVNextExperimentalTurn({
    scope, ports, userText, turnId: `turn-${++sequence}`,
    shownRevision: local.readCheckpoint()?.vnext.presentedQuestion?.graphRevision ?? null,
  });
  const stored = () => local.readCheckpoint()!.vnext;
  return { turn, stored, rawCheckpoint: () => local.checkpoint.read(), savedPlans };
}

async function prepared(rest: Array<unknown | Error>) {
  const h = harness([reading('create_plan', planFacts), ...rest]);
  const first = await h.turn('今週の数学を60分、この条件で予定を作ってください。');
  expect(first.outcome).toBe('applied');
  expect(first.preview).not.toBeNull();
  expect(h.stored().state.graph.workloads).toHaveLength(1);
  return h;
}

describe('Stage A P1: provider failure after an unsaved VNext plan', () => {
  describe('expand-first checkpoint compatibility after a provider failure', () => {
    let h: Awaited<ReturnType<typeof prepared>>;
    let raw: string;

    beforeAll(async () => {
      h = await prepared([new Error('synthetic provider unavailable'), reading('discuss')]);
      const failed = await h.turn('数学を90分に変えてください。');
      expect(failed.outcome).toBe('interpretation_failed');
      expect(h.stored().failureRecovery).toMatchObject({ reason: 'provider_error', consecutiveCount: 1 });
      const checkpoint = h.rawCheckpoint();
      expect(checkpoint).not.toBeNull();
      // Both real parsers receive the same bytes sent by the durable gateway on the next utterance.
      raw = checkpoint!;
    });

    it('records that the f27b3a66 parser rejects the extended checkpoint', () => {
      expect(parseOldCheckpoint({ raw, ownerId: OWNER, weekStartDate: WEEK })).toBeNull();
    });

    it('accepts the same checkpoint with the expand parser shared by Pages and Worker', async () => {
      // Release gate: #991 must be live on both Pages and Worker before #985 ships.
      expect(parseExpandCheckpoint({ raw, ownerId: OWNER, weekStartDate: WEEK })).not.toBeNull();
      const next = await h.turn('今の仮案を見せてください。');
      expect(next.outcome).toBe('noop');
    });
  });

  it('keeps accepted facts and the unsaved preview, and accepts the next utterance', async () => {
    const h = await prepared([new Error('synthetic provider unavailable'), reading('discuss')]);
    const before = structuredClone(h.stored());
    const failed = await h.turn('数学を90分に変えてください。');
    expect(failed.outcome).toBe('interpretation_failed');
    expect(failed.interpretation).toMatchObject({ status: 'failed', reason: 'provider_error' });
    expect(h.stored().state.graph).toEqual(before.state.graph);
    expect(h.stored().preview).toEqual(before.preview);
    expect(h.stored().state.draftGenerationIntent).toBe('user_authorized');
    expect(failed.reply).not.toMatch(/保存しました|更新しました/u);
    expect(h.savedPlans).toEqual([]);
    const next = await h.turn('今の仮案を見せてください。');
    expect(next.outcome).toBe('noop');
    expect(next.preview).toEqual(before.preview);
    expect(h.stored().failureRecovery).toBeUndefined();
    expect(h.savedPlans).toEqual([]);
  });

  it('classifies a provider outage and does not blame the user wording', async () => {
    const h = await prepared([new Error('synthetic provider unavailable')]);
    const failed = await h.turn('数学を90分に変えてください。');
    expect(failed.interpretation).toMatchObject({ status: 'failed', reason: 'provider_error' });
    expect(failed.reply).not.toMatch(/言い方を変えて|説明し直して/u);
  });

  it('explicitly says that the failed input was not applied', async () => {
    const h = await prepared([new Error('synthetic provider unavailable')]);
    const failed = await h.turn('数学を90分に変えてください。');
    expect(failed.reply).toMatch(/今回.*(?:反映|適用).*ません/u);
  });

  it('does not count outages as consecutive when a successful record-only turn intervenes', async () => {
    const h = await prepared([
      new Error('synthetic provider unavailable'),
      { ...reading('discuss'), studyRecords: [{ dateExpression: '2026-11-02', subject: '英語', minutes: 20 }] },
      new Error('synthetic provider unavailable'),
    ]);
    const before = structuredClone(h.stored());
    const first = await h.turn('数学を90分に変えてください。');
    expect(first.outcome).toBe('interpretation_failed');
    expect(h.stored().failureRecovery).toEqual({ reason: 'provider_error', consecutiveCount: 1 });

    const record = await h.turn('今日は英語を20分勉強しました。');
    expect(record.outcome).toBe('applied');
    expect(record.actualRecords).toEqual([expect.objectContaining({ subject: '英語', minutes: 20, status: 'pending' })]);
    const afterSuccessfulRecord = h.stored().failureRecovery;

    const next = await h.turn('数学を45分に変えてください。');
    expect(next.outcome).toBe('interpretation_failed');
    expect({
      afterSuccessfulRecord, atNextFailure: h.stored().failureRecovery, nextReply: next.reply,
    }).toEqual({
      afterSuccessfulRecord: undefined, atNextFailure: { reason: 'provider_error', consecutiveCount: 1 }, nextReply: first.reply,
    });
    expect(h.stored().state.graph).toEqual(before.state.graph);
    expect(h.stored().preview).toEqual(before.preview);
    expect(h.stored().actualRecords).toEqual(record.actualRecords);
    expect(h.savedPlans).toEqual([]);
  });

  it('records repeated technical failures and offers a route from retained state', async () => {
    const h = await prepared([new Error('synthetic provider unavailable'), new Error('synthetic provider unavailable')]);
    const first = await h.turn('数学を90分に変えてください。');
    const second = await h.turn('数学を90分に変えてください。');
    expect(second.outcome).toBe('interpretation_failed');
    expect(h.stored()).toMatchObject({ failureRecovery: { reason: 'provider_error', consecutiveCount: 2 } });
    expect(second.reply).not.toBe(first.reply);
    expect(second.reply).toMatch(/(?:仮|予定案|プレビュー).*確認/u);
    expect(h.stored().preview).not.toBeNull();
    expect(h.savedPlans).toEqual([]);
  });
});
