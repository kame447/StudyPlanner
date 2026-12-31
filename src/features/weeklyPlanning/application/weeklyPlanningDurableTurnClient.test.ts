import { describe, expect, it, vi } from 'vitest';
import { executeDurableWeeklyTurn, cancelDurableWeeklyTurn, readDurableWeeklyTurnReceipt, saveDurableWeeklyTurnReceipt, durableReceiptKey, DURABLE_CLIENT_TIMING, type DurableTurnClientPorts } from './weeklyPlanningDurableTurnClient';
import { createMemoryStorageHarness, installWeeklyPlanningTestStorage } from '../testUtils/weeklyPlanningApplicationTestHarness';
import { durableReceipt } from './weeklyPlanningDurableTurn.testUtils';
vi.mock('../../../lib/firebaseClient', () => ({ getFirebaseAuth: () => ({ currentUser: {
  uid: durableReceipt().ownerId, getIdToken: async () => 'owner-token',
} }) }));
function harness() {
  const receipt = durableReceipt(); let now = Date.parse(receipt.pending.startedAt);
  const fetch = vi.fn<typeof globalThis.fetch>(); const token = vi.fn(async () => 'owner-token');
  const ports: DurableTurnClientPorts = { fetch, token, endpoint: 'https://proxy.test/weekly-planning/turns',
    now: () => now, wait: async (ms) => { now += ms; } };
  const identity = { ownerId: receipt.ownerId, conversationId: receipt.pending.conversationId,
    requestId: receipt.pending.requestId, baseRevision: receipt.pending.baseRevision, startedAt: now };
  const completed = { result: { message: 'reply', state: {}, draftCandidates: [] }, stagedContextFacts: [], observedDate: '2026-10-14' };
  const response = (status: string, extra = {}) => Response.json({ identity, status, expiresAt: now + 86_400_000,
    ...(status === 'completed' ? { result: JSON.stringify(completed) } : {}), ...extra });
  return { receipt, fetch, ports, response, completed, identity };
}

describe('durable browser turn transport', () => {
  it('calls native fetch without binding it to the transport ports object', async () => {
    const h = harness(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(h.identity.startedAt);
    let receiver: unknown;
    vi.stubGlobal('fetch', function (this: unknown) { receiver = this; return Promise.resolve(h.response('completed')); });
    try {
      expect(await executeDurableWeeklyTurn(h.receipt)).toEqual(h.completed);
      expect(receiver === undefined || receiver === globalThis).toBe(true);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
  it('polls a healthy turn at the base interval so a turn finishing at 8 s is seen at 8 s, not 9 s or later', async () => {
    const h = harness(); const waits: number[] = []; const wait = h.ports.wait;
    h.ports.wait = async (ms) => { waits.push(ms); await wait(ms); };
    h.fetch.mockResolvedValueOnce(h.response('queued'));
    for (let i = 0; i < 3; i += 1) h.fetch.mockResolvedValueOnce(h.response('running'));
    h.fetch.mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports });
    expect(waits).toEqual([2000, 2000, 2000, 2000]);
  });
  it('keeps the steady interval for about 30 s, then backs off to the old ceiling', async () => {
    const h = harness(); const waits: number[] = []; const wait = h.ports.wait;
    h.ports.wait = async (ms) => { waits.push(ms); await wait(ms); };
    h.fetch.mockResolvedValueOnce(h.response('queued'));
    for (let i = 0; i < 24; i += 1) h.fetch.mockResolvedValueOnce(h.response('running'));
    h.fetch.mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports });
    expect(waits.slice(0, 15)).toEqual(Array(15).fill(2000));
    expect(waits.slice(15)).toEqual([3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000, 10_000, 10_000]);
  });
  it('leaves the failure backoff exactly as before, including after healthy polls', async () => {
    const h = harness(); const waits: number[] = []; const wait = h.ports.wait;
    h.ports.wait = async (ms) => { waits.push(ms); await wait(ms); };
    h.fetch.mockResolvedValueOnce(h.response('queued')).mockResolvedValueOnce(h.response('running'))
      .mockRejectedValueOnce(new TypeError('offline')).mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports });
    expect(waits).toEqual([2000, 2000, 4000, 5000]);
  });
  it('accepts once and only polls afterward', async () => {
    const h = harness(); h.fetch.mockResolvedValueOnce(h.response('queued')).mockResolvedValueOnce(h.response('running')).mockResolvedValueOnce(h.response('completed'));
    expect(await executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).toEqual(h.completed);
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET']);
  });
  it('reconciles an accepted but lost POST response without submitting again', async () => {
    const h = harness(); h.fetch.mockRejectedValueOnce(new TypeError('connection closed')).mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports });
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET']);
  });
  it('honors the polling retry delay without a visibility wake or another submission', async () => {
    const h = harness();
    const wait = vi.fn(h.ports.wait); h.ports.wait = wait;
    h.fetch.mockResolvedValueOnce(h.response('queued'))
      .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '20' } }))
      .mockResolvedValueOnce(h.response('completed'));
    expect(await executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).toEqual(h.completed);
    expect(wait.mock.calls).toEqual([[2000], [20_000, false]]);
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET']);
  });
  it('keeps reconciling the same turn after a transient polling limit, even if POST response was lost', async () => {
    const h = harness();
    const wait = vi.fn(h.ports.wait); h.ports.wait = wait;
    h.fetch.mockRejectedValueOnce(new TypeError('connection closed'))
      .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': 'invalid' } }))
      .mockResolvedValueOnce(h.response('completed'));
    expect(await executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).toEqual(h.completed);
    expect(wait.mock.calls).toEqual([[2000], [3000, false]]);
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET']);
  });
  it('only resends the same identity after status proves the first POST was not accepted', async () => {
    const h = harness(); h.fetch.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(h.response('queued')).mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports });
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
    expect(h.fetch.mock.calls[0][1]?.body).toEqual(h.fetch.mock.calls[2][1]?.body);
  });
  it('resumes a reload using only GET, including temporary fetch failures', async () => {
    const h = harness(); h.fetch.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(h.response('running')).mockResolvedValueOnce(h.response('completed'));
    await executeDurableWeeklyTurn(h.receipt, { ports: h.ports, resumeOnly: true });
    expect(h.fetch.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('keeps status-only 503 retries bounded by the existing receipt deadline', async () => {
    const h = harness();
    const waits: number[] = [];
    const now = h.ports.now();
    h.ports.wait = async (ms) => { waits.push(ms); };
    h.ports.now = () => now + DURABLE_CLIENT_TIMING.retentionMs - (waits.length ? 0 : 1);
    h.fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports, resumeOnly: true })).rejects.toThrow('保存期限');
    expect(waits).toEqual([DURABLE_CLIENT_TIMING.pollBaseMs]);
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
  });
  it('does not retry an unavailable admission or an unavailable status after an uncertain admission', async () => {
    for (const uncertain of [false, true]) {
      const h = harness();
      if (uncertain) h.fetch.mockRejectedValueOnce(new TypeError('connection closed'));
      h.fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
      await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).rejects.toThrow('受け付けられません');
      expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(uncertain ? ['POST', 'GET'] : ['POST']);
    }
  });
  it('does not create a replacement when a resumed request is missing or failed', async () => {
    for (const response of [new Response(null, { status: 404 }), harness().response('failed')]) {
      const h = harness(); h.fetch.mockResolvedValueOnce(response);
      await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports, resumeOnly: true })).rejects.toThrow();
      expect(h.fetch).toHaveBeenCalledTimes(1); expect(h.fetch.mock.calls[0][1]?.method).toBe('GET');
    }
  });
  it('rejects wrong owner, conversation, request or revision results', async () => {
    for (const change of [{ ownerId: 'bob' }, { conversationId: 'other' }, { requestId: 'other' }, { baseRevision: 9 }]) {
      const h = harness(); h.fetch.mockResolvedValueOnce(h.response('completed', { identity: { ...h.identity, ...change } }));
      await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports, resumeOnly: true })).rejects.toThrow('識別');
    }
  });
  it('does not touch the server after local ownership changes', async () => {
    const h = harness(); await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports, isCurrent: () => false })).rejects.toThrow();
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it('does not dispatch a turn replaced while its token is pending', async () => {
    const h = harness();
    let current = true;
    let releaseToken!: (value: string) => void;
    h.ports.token = vi.fn(() => new Promise<string>(resolve => { releaseToken = resolve; }));
    h.fetch.mockResolvedValueOnce(h.response('completed'));
    const done = executeDurableWeeklyTurn(h.receipt, { ports: h.ports, isCurrent: () => current })
      .then(() => 'reply', (error: Error) => error.message);
    expect(h.ports.token).toHaveBeenCalledOnce();
    expect(h.fetch).not.toHaveBeenCalled();
    current = false;
    releaseToken('synthetic-token');
    const result = await done;
    expect(h.fetch.mock.calls.map(([, options]) => options?.method)).toEqual([]);
    expect(result).toBe('会話が切り替わったため、古い返信の反映を止めました。');
  });
  it('retains the in-flight status read on a resume-only request when the conversation changes', async () => {
    const h = harness();
    let current = true;
    let releaseToken!: (value: string) => void;
    h.ports.token = vi.fn(() => new Promise<string>(resolve => { releaseToken = resolve; }));
    h.fetch.mockResolvedValueOnce(h.response('completed'));
    const result = executeDurableWeeklyTurn(h.receipt, { ports: h.ports, resumeOnly: true, isCurrent: () => current });
    expect(h.ports.token).toHaveBeenCalledOnce();
    expect(h.fetch).not.toHaveBeenCalled();
    current = false;
    releaseToken('synthetic-token');
    await expect(result).resolves.toEqual(h.completed);
    expect(h.fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET']);
    expect(h.fetch.mock.calls[0][1]?.body).toBeUndefined();
  });
  it('ends on rejected acceptance, unknown state or malformed completion without polling', async () => {
    for (const response of [Response.json({}, { status: 409 }), Response.json({}, { status: 429 }),
      Response.json({}, { status: 422 }), harness().response('unknown'), harness().response('completed', { result: null })]) {
      const h = harness(); h.fetch.mockResolvedValueOnce(response);
      await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).rejects.toThrow();
      expect(h.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('treats JSON null and scalar protocol values as terminal validation failures', async () => {
    for (const response of [Response.json(null), Response.json(42), Response.json('queued'),
      harness().response('completed', { result: 'null' }), harness().response('completed', { result: '42' })]) {
      const h = harness(); h.fetch.mockResolvedValueOnce(response);
      h.ports.wait = vi.fn(async () => { throw new Error('unexpected retry'); });
      await expect(executeDurableWeeklyTurn(h.receipt, { ports: h.ports })).rejects.toThrow('形式');
      expect(h.fetch).toHaveBeenCalledTimes(1); expect(h.ports.wait).not.toHaveBeenCalled();
    }
  });

  it('keeps a VNext receipt under its own key that the Stable V5 reader never sees, and cancels it there', async () => {
    const h = harness(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(h.identity.startedAt);
    const memory = createMemoryStorageHarness();
    const restore = installWeeklyPlanningTestStorage(memory.storage);
    try {
      const vnext = { ...h.receipt, payload: { ...h.receipt.payload, core: 'vnext' as const } };
      saveDurableWeeklyTurnReceipt(vnext);
      expect(memory.storage.getItem(durableReceiptKey(h.receipt.ownerId))).toBeNull();
      expect(memory.storage.getItem(durableReceiptKey(h.receipt.ownerId, 'vnext'))).not.toBeNull();
      // A build that only knows the Stable V5 key (an older release) reads nothing and so resumes nothing.
      expect(readDurableWeeklyTurnReceipt(h.receipt.ownerId)).toBeNull();
      expect(readDurableWeeklyTurnReceipt(h.receipt.ownerId, 'vnext')?.pending.requestId).toBe(h.receipt.pending.requestId);
      // The Stable V5 path stays on the unchanged key.
      saveDurableWeeklyTurnReceipt({ ...h.receipt, ownerId: h.receipt.ownerId });
      expect(memory.storage.getItem(durableReceiptKey(h.receipt.ownerId))).not.toBeNull();
      expect(durableReceiptKey('alice')).toBe('studyplanner.durableWeeklyTurn.v1:alice');
      h.fetch.mockResolvedValueOnce(h.response('failed', { failure: 'cancelled' }));
      expect(await cancelDurableWeeklyTurn(h.receipt.ownerId, h.receipt.pending.requestId, h.ports, 'vnext')).toBe(true);
      expect(readDurableWeeklyTurnReceipt(h.receipt.ownerId, 'vnext')).toBeNull();
      expect(readDurableWeeklyTurnReceipt(h.receipt.ownerId)).not.toBeNull();
    } finally { restore(); vi.useRealTimers(); }
  });

  it('retains an unacknowledged explicit cancellation and never resumes it as work', async () => {
    const h = harness(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(h.identity.startedAt);
    const restore = installWeeklyPlanningTestStorage(createMemoryStorageHarness().storage);
    try {
      saveDurableWeeklyTurnReceipt(h.receipt); h.fetch.mockRejectedValueOnce(new TypeError('offline'));
      expect(await cancelDurableWeeklyTurn(h.receipt.ownerId, h.receipt.pending.requestId, h.ports)).toBe(false);
      const receipt = readDurableWeeklyTurnReceipt(h.receipt.ownerId)!; expect(receipt.cancelRequested).toBe(true);
      await expect(executeDurableWeeklyTurn(receipt, { ports: h.ports, resumeOnly: true })).rejects.toThrow('キャンセル');
      h.fetch.mockResolvedValueOnce(h.response('failed', { failure: 'cancelled' }));
      expect(await cancelDurableWeeklyTurn(h.receipt.ownerId, h.receipt.pending.requestId, h.ports)).toBe(true);
      expect(readDurableWeeklyTurnReceipt(h.receipt.ownerId)).toBeNull();
      expect(h.fetch.mock.calls.every(([, init]) => init?.method === 'DELETE')).toBe(true);
    } finally { restore(); vi.useRealTimers(); }
  });

});
