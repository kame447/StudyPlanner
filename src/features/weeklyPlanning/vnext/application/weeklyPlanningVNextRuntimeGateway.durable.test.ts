import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserPlanningContextRecordV1 } from '../../../userPlanningContext/userPlanningContextTypes';
import { saveDurableWeeklyTurnReceipt } from '../../application/weeklyPlanningDurableTurnClient';
import { durableReceipt } from '../../application/weeklyPlanningDurableTurn.testUtils';
import { createMemoryStorageHarness, installWeeklyPlanningTestStorage } from '../../testUtils/weeklyPlanningApplicationTestHarness';
import { createWeeklyPlanningVNextRuntimeGateway, readWeeklyPlanningVNextDurableReceipt } from './weeklyPlanningVNextRuntimeGateway';
import type { WeeklyPlanningVNextDurableTurnInput } from './weeklyPlanningVNextDurableTurn';

vi.mock('../../../../lib/firebaseClient', () => ({ getFirebaseAuth: () => ({
  currentUser: { uid: 'alice', getIdToken: async () => 'synthetic-token' },
}) }));

const memory: UserPlanningContextRecordV1 = {
  id: 'goal', ownerId: 'alice', kind: 'study_goal', label: '志望校', value: '合格', dateExpression: null,
  observedDate: '2026-10-13', resolvedDate: null, sourceText: 'original utterance',
  sourceConversationId: 'conversation', sourceTurnId: 'turn', recordedAt: '2026-10-13T09:00:00.000Z',
  status: 'active', origin: 'user_confirmed',
};

function harness() {
  const base = durableReceipt();
  const payload: WeeklyPlanningVNextDurableTurnInput = {
    core: 'vnext', checkpoint: null, legacyV5Checkpoint: null, weekStartDate: base.payload.weekStartDate,
    input: base.payload.input,
  };
  const receipt = { ...base, payload };
  const userContextRecords = vi.fn(() => [memory]);
  const legacyRead = vi.fn(() => null);
  const approvalOperations = vi.fn(() => []);
  const savingActualRecordIds = vi.fn(() => new Set<string>());
  const ports = vi.fn(() => { throw new Error('durable execution must not use local ports'); });
  const { runtimeGateway } = createWeeklyPlanningVNextRuntimeGateway({
    session: { checkpoint: { read: () => null, write: vi.fn(), remove: vi.fn() }, legacyV5Checkpoint: { read: legacyRead } },
    userContextRecords, approvalOperations, savingActualRecordIds, ports,
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    identity: { ownerId: base.ownerId, conversationId: base.pending.conversationId, requestId: base.pending.requestId,
      baseRevision: base.pending.baseRevision, startedAt: Date.parse(base.pending.startedAt) },
    status: 'completed', result: JSON.stringify({ core: 'vnext', checkpointBefore: null, checkpointAfter: null,
      result: { message: '確認しました。', state: {}, draftCandidates: [] }, stagedContextFacts: [], observedDate: '2026-10-14' }),
  }));
  vi.stubGlobal('fetch', fetch);
  const input = { ...base.payload.input, userId: base.ownerId, snapshot: base.snapshot, pending: base.pending, timeZone: 'Asia/Tokyo' };
  return { receipt, userContextRecords, legacyRead, approvalOperations, savingActualRecordIds, ports, runtimeGateway, fetch, input };
}

let restore: () => void;
beforeEach(() => {
  vi.stubEnv('VITE_DURABLE_WEEKLY_TURNS', 'enabled');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-10-13T20:05:00.000Z'));
  restore = installWeeklyPlanningTestStorage(createMemoryStorageHarness().storage);
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('VNext durable gateway separates new submission from receipt recovery', () => {
  it('resumes the saved request with GET only and without reading fresh context', async () => {
    const h = harness();
    saveDurableWeeklyTurnReceipt(h.receipt);
    h.userContextRecords.mockImplementation(() => { throw new Error('memory read is unavailable'); });

    expect(await h.runtimeGateway.execute({ ...h.input, resumeDurable: true })).toMatchObject({ message: '確認しました。' });

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.fetch.mock.calls[0][1]).toMatchObject({ method: 'GET' });
    expect(h.fetch.mock.calls[0][1]?.body).toBeUndefined();
    expect(readWeeklyPlanningVNextDurableReceipt('alice')).toEqual(h.receipt);
    expect(h.userContextRecords).not.toHaveBeenCalled();
    expect(h.legacyRead).not.toHaveBeenCalled();
    expect(h.approvalOperations).not.toHaveBeenCalled();
    expect(h.savingActualRecordIds).not.toHaveBeenCalled();
    expect(h.ports).not.toHaveBeenCalled();
  });

  it('reads confirmed memory once on new submission and persists exactly the submitted payload', async () => {
    const h = harness();
    await h.runtimeGateway.execute(h.input);

    expect(h.userContextRecords).toHaveBeenCalledTimes(1);
    expect(h.legacyRead).toHaveBeenCalledTimes(1);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.fetch.mock.calls[0][1]?.method).toBe('POST');
    const { payload } = JSON.parse(String(h.fetch.mock.calls[0][1]?.body));
    expect(payload.confirmedUserContext.records).toEqual([expect.objectContaining({ id: memory.id, value: memory.value })]);
    expect(payload.confirmedUserContext.records[0]).not.toHaveProperty('sourceText');
    expect(readWeeklyPlanningVNextDurableReceipt('alice')?.payload).toEqual(payload);
    expect(h.ports).not.toHaveBeenCalled();
  });

  it('rejects recovery without a receipt instead of reading fresh memory or creating a request', async () => {
    const h = harness();
    await expect(h.runtimeGateway.execute({ ...h.input, resumeDurable: true })).rejects.toThrow('receipt does not match');
    expect(h.userContextRecords).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
