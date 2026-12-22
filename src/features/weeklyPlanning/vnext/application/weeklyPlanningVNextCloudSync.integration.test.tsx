import { createRef, forwardRef, useImperativeHandle } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorageHarness, installWeeklyPlanningTestStorage } from '../../testUtils/weeklyPlanningApplicationTestHarness';
import { createReadyPlannerDataAvailability } from '../../testUtils/plannerDataAvailabilityTest';
import type { WeeklyPlanningApplication, UseWeeklyPlanningApplicationInput } from '../../application/useWeeklyPlanningApplication';
import { useWeeklyPlanningVNextApplication, type WeeklyPlanningVNextLocalApplicationServices } from './useWeeklyPlanningVNextApplication';
import { conversationSyncFakeServer, conversationSyncMemoryStore, SYNC_TEST_NOW } from '../sync/conversationSyncTestFixture';
import { createInMemoryWeeklyPlanningTraceRepository } from '../../trace/weeklyPlanningTraceInMemoryRepository';
import { setWeeklyPlanningTraceRepositoryForTests } from '../../trace/weeklyPlanningTraceRepository';
import { resetWeeklyPlanningStableV5TraceRuntimeForTest } from '../../trace/weeklyPlanningStableV5TraceRuntime';
import { createWeeklyPlanningApprovalMemoryState, createMemoryWeeklyPlanningApprovalPlanRepository } from '../../application/weeklyPlanningApprovalMemoryRepository';
import { createWeeklyDraftBlocksFromPreviewCandidates } from '../../preview/weeklyPlanningPreviewBlocks';
import { UserFacingError } from '../../../../lib/userFacingError';
import { validateConversationPayload, validateLocalConversationPayload } from '../sync/weeklyPlanningConversationPayload';

const OWNER = 'sync-app-owner', WEEK = '2026-11-02';
const Harness = forwardRef<WeeklyPlanningApplication, { input: UseWeeklyPlanningApplicationInput; services: WeeklyPlanningVNextLocalApplicationServices }>((props, ref) => {
  const application = useWeeklyPlanningVNextApplication(props.input, props.services);
  useImperativeHandle(ref, () => application, [application]); return null;
});
const network = { online: true };
let mounted: ReactTestRenderer | undefined;
let restore: (() => void) | undefined;
function device(server = conversationSyncFakeServer()) {
  const storage = createMemoryStorageHarness(); const local = conversationSyncMemoryStore();
  const savedPlan = vi.fn(); const savedActuals = vi.fn(); const acquired = vi.fn(async () => () => {});
  const input: UseWeeklyPlanningApplicationInput = { userId: OWNER, selectedDate: WEEK, plans: [], actuals: [], scheduleTemplates: [],
    plannerDataAvailability: createReadyPlannerDataAvailability(OWNER), isPlannerDataSnapshotCurrent: () => true,
    saveWeeklyApprovedPlan: savedPlan, saveWeeklyActualRecords: savedActuals };
  const services: WeeklyPlanningVNextLocalApplicationServices = {
    storage: storage.storage, now: () => SYNC_TEST_NOW, client: () => ({} as never),
    conversationSync: async () => ({ local, remote: server.remote, keys: () => [...storage.values.keys()],
      online: () => network.online, acquire: acquired }),
    interpret: () => async () => ({ status: 'interpreted', planningIntent: 'create_plan', answer: null, conversationActs: [],
      delta: { add: [
        { kind: 'task', localId: 'math', category: 'study', title: '数学' },
        { kind: 'workload', localId: 'math-time', taskRef: { localId: 'math' }, componentRef: null,
          quantityRole: 'remaining', amount: 60, unitCode: 'minute', unitLabel: '分', rangeStart: null, rangeEnd: null,
          perOccurrence: false, periodExpression: null },
      ], patch: [], remove: [], relate: [], defer: [] }, metrics: { calls: 1, repairs: 0, latencyMs: 1 } }),
    createRenderer: () => ({ render: async () => ({ status: 'rendered', text: '数学を60分の計画案です。', rawResponse: '' }) }),
  };
  const result = { storage, local, server, services, input, savedPlan, savedActuals, acquired };
  return result;
}
async function mount(fixture: ReturnType<typeof device>) {
  if (mounted) await act(async () => mounted!.unmount()); mounted = undefined;
  restore?.(); restore = installWeeklyPlanningTestStorage(fixture.storage.storage);
  const ref = createRef<WeeklyPlanningApplication>();
  await act(async () => { mounted = create(<Harness ref={ref} input={fixture.input} services={fixture.services} />); });
  await act(async () => { await vi.waitFor(() =>
    expect([undefined, 'disabled', 'synced', 'pending', 'offline', 'conflict', 'paused', 'locked', 'error']).toContain(ref.current?.conversationSync?.status)); });
  return ref;
}
async function waitSynced(ref: { current: WeeklyPlanningApplication | null }) {
  await act(async () => { await vi.waitFor(() => expect(ref.current?.conversationSync?.status).toBe('synced'), { timeout: 2500 }); });
}
beforeEach(() => { network.online = true; setWeeklyPlanningTraceRepositoryForTests(createInMemoryWeeklyPlanningTraceRepository()); resetWeeklyPlanningStableV5TraceRuntimeForTest(); });
afterEach(async () => {
  if (mounted) await act(async () => mounted!.unmount()); mounted = undefined; restore?.(); restore = undefined;
  setWeeklyPlanningTraceRepositoryForTests(undefined); resetWeeklyPlanningStableV5TraceRuntimeForTest();
});

describe('VNext actual application with shared conversation storage', () => {
  it.each(['not_committed', 'response_lost'] as const)('persists approval recovery locally, withholds it from cloud, and reconciles after reload (%s)', async failure => {
    const a = device();
    const memory = createWeeklyPlanningApprovalMemoryState();
    const repository = createMemoryWeeklyPlanningApprovalPlanRepository(memory);
    const save = vi.fn(repository.saveApprovedPlan).mockImplementationOnce(async draft => {
      if (failure === 'response_lost') await repository.saveApprovedPlan(draft);
      throw new Error('synthetic approval response unavailable');
    });
    a.input.saveWeeklyApprovedPlan = save;
    a.input.completeWeeklyApprovalOperation = repository.completeOperation;
    const ref = await mount(a);
    await act(async () => { await ref.current!.submitTurn('数学60分の計画'); });
    await act(async () => { ref.current!.createDraftBlocks(createWeeklyDraftBlocksFromPreviewCandidates({
      candidates: ref.current!.state.previewCandidates!, userId: OWNER, createdAt: SYNC_TEST_NOW })); });
    await act(async () => { await ref.current!.conversationSync!.enable(); }); await waitSynced(ref);
    expect(ref.current!.pendingDraftBlocks).toHaveLength(1);
    const writes = a.server.writes;
    await act(async () => { await expect(ref.current!.approveDraftBlocks()).rejects.toThrow(); });
    const recovery = ref.current!.state.approvalRecovery;
    expect(recovery).toBeDefined(); expect(memory.metrics.planWrites).toBe(failure === 'response_lost' ? 1 : 0);
    const row = (await a.local.listOwner(OWNER))[0];
    expect(JSON.parse(row.working!.ui).payload.state.approvalRecovery).toEqual(recovery);
    expect(validateLocalConversationPayload(row.scope, row.working!)).toBe(true);
    expect(validateConversationPayload(row.scope, row.working!)).toBe(false);
    expect(a.server.writes).toBe(writes);
    expect(JSON.parse(row.confirmed!.payload!.ui).payload.state.approvalRecovery).toBeUndefined();
    const reloaded = await mount(a);
    expect(reloaded.current!.state.approvalRecovery).toEqual(recovery);
    await act(async () => { await reloaded.current!.approveDraftBlocks(); });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0][0].sourceId).toEqual(expect.any(String));
    expect(save.mock.calls[1][0].sourceId).toBe(save.mock.calls[0][0].sourceId);
    expect(memory.metrics.planWrites).toBe(1); expect(memory.plans.size).toBe(1);
    expect(reloaded.current!.state.approvalRecovery).toBeUndefined();
    const completed = (await a.local.listOwner(OWNER))[0];
    expect(JSON.parse(completed.working!.ui).payload.state.approvalRecovery).toBeUndefined();
    expect(validateConversationPayload(completed.scope, completed.working!)).toBe(true);
    await waitSynced(reloaded);
  });
  it('automatically enables sync, migrates an existing local chat, and restores its facts/preview on another device', async () => {
    const a = device(); const originalSync = a.services.conversationSync;
    a.services.conversationSync = undefined;
    const localOnly = await mount(a);
    await act(async () => { expect((await localOnly.current!.submitTurn('数学を60分、この条件で予定を作って')).accepted).toBe(true); });
    const candidates = localOnly.current!.state.previewCandidates;
    expect(candidates).toHaveLength(1); expect(a.server.writes).toBe(0);
    const legacy = new Map(a.storage.values);
    a.services.conversationSync = originalSync;
    const first = await mount(a);
    await waitSynced(first);
    expect(a.acquired).toHaveBeenCalledOnce(); expect(a.server.writes).toBe(1);
    for (const [key, value] of legacy) if (key.includes('weeklyPlanning.vnext.')) expect(a.storage.storage.getItem(key)).toBe(value);
    const activeChatId = first.current!.chat.index.activeChatId;
    const rows = await a.local.listOwner(OWNER);
    expect(rows).toHaveLength(1); expect(rows[0].confirmed?.payload?.core).not.toBeNull();
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();

    const b = device(a.server); const second = await mount(b); await waitSynced(second);
    expect(second.current!.chat.index.activeChatId).toBe(activeChatId);
    expect(second.current!.state.messages.map(row => row.content)).toContain('数学を60分、この条件で予定を作って');
    expect(second.current!.state.previewCandidates).toEqual(candidates);
    expect((await b.local.listOwner(OWNER))[0].confirmed?.payload?.core).toBe(rows[0].confirmed?.payload?.core);
    expect(b.savedPlan).not.toHaveBeenCalled(); expect(b.savedActuals).not.toHaveBeenCalled();
  });
  it('starts a new chat in the selected calendar week after restoring an older conversation', async () => {
    const a = device(); const first = await mount(a); await waitSynced(first);
    await act(async () => { await first.current!.submitTurn('数学60分の計画'); }); await waitSynced(first);
    const previous = first.current!.state.messages;
    const previousId = first.current!.chat.index.activeChatId;
    const b = device(a.server); b.input.selectedDate = '2026-11-09';
    const second = await mount(b); await waitSynced(second);
    expect(second.current!.state.weekStartDate).toBe(WEEK);
    expect(second.current!.state.messages).toEqual(previous);
    await act(async () => { second.current!.startConversation(); });
    expect(second.current!.state.weekStartDate).toBe('2026-11-09');
    expect(second.current!.state.messages).toEqual([]);
    expect(second.current!.chat.index.activeChatId).not.toBe(previousId);
    expect(second.current!.chat.index.chats.some(chat => chat.id === previousId)).toBe(true);
  });
  it('binds a fresh owned conversation when a blank chat moves to the next calendar week', async () => {
    const a = device(); const ref = await mount(a); await waitSynced(ref);
    await act(async () => { await ref.current!.submitTurn('数学60分の計画'); }); await waitSynced(ref);
    const original = ref.current!.getModuleRecoveryBinding()!;
    await act(async () => { ref.current!.startConversation(); });
    const blank = ref.current!.getModuleRecoveryBinding()!;
    expect(blank.chatId).not.toBe(original.chatId);
    expect(ref.current!.chat.index.chats.find(chat => chat.id === blank.chatId)?.weekStartDate).toBeNull();
    await act(async () => { mounted!.update(<Harness ref={ref} input={{ ...a.input, selectedDate: '2026-11-09' }} services={a.services} />); });
    const moved = ref.current!.getModuleRecoveryBinding()!;
    expect(moved.chatId).toBe(blank.chatId);
    expect(moved.weekStartDate).toBe('2026-11-09');
    expect(moved.conversationId).toMatch(/^vnext-conversation-/);
    expect(moved.conversationId).not.toBe(original.conversationId);
    expect(ref.current!.state.messages).toEqual([]);
    await act(async () => { expect((await ref.current!.submitTurn('次の週も数学60分')).accepted).toBe(true); });
    await waitSynced(ref);
    const stored = (await a.local.listOwner(OWNER)).find(row => row.scope.chatId === moved.chatId);
    expect(stored?.scope.conversationId).toBe(moved.conversationId);
    expect(stored?.scope.weekStartDate).toBe(moved.weekStartDate);
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
  });
  it('persists post-migration UI changes to IndexedDB without writing the old localStorage snapshot', async () => {
    const a = device(); const ref = await mount(a);
    await act(async () => { await ref.current!.submitTurn('数学60分の計画'); });
    await act(async () => { await ref.current!.conversationSync!.enable(); }); await waitSynced(ref);
    const legacy = new Map(a.storage.values);
    await act(async () => { ref.current!.appendMessage({ id: 'extra', role: 'user', content: 'この内容を覚えて', createdAt: SYNC_TEST_NOW }); });
    await waitSynced(ref);
    expect((await a.local.listOwner(OWNER))[0].working?.ui).toContain('この内容を覚えて');
    for (const [key, value] of legacy) if (key.includes('weeklyPlanning.vnext.')) expect(a.storage.storage.getItem(key)).toBe(value);
    const reloaded = await mount(a); await waitSynced(reloaded);
    expect(reloaded.current!.state.messages.some(row => row.id === 'extra')).toBe(true);
  });
  it('authorizes a module reload only after the paused device has durably staged its latest conversation', async () => {
    const a = device(); const ref = await mount(a); await waitSynced(ref);
    await act(async () => { await ref.current!.submitTurn('数学60分の計画'); }); await waitSynced(ref);
    await act(async () => { await ref.current!.conversationSync!.pause(); });
    const writes = a.server.writes;
    await act(async () => {
      ref.current!.appendMessage({ id: 'before-reload', role: 'user', content: '未同期の追記', createdAt: SYNC_TEST_NOW });
      const checkpoint = await ref.current!.checkpointForModuleReload();
      expect(checkpoint?.isCurrent()).toBe(true);
      const row = (await a.local.listOwner(OWNER))[0];
      expect(row.working?.ui).toContain('未同期の追記');
      expect(a.server.writes).toBe(writes);
    });
    const restored = await mount(a);
    expect(restored.current!.state.messages.some(row => row.id === 'before-reload')).toBe(true);
  });
  it('does not authorize a reload for an empty synchronized chat without a durable identity', async () => {
    const a = device(); const ref = await mount(a); await waitSynced(ref);
    await act(async () => { await ref.current!.conversationSync!.pause(); });
    await act(async () => { expect(await ref.current!.checkpointForModuleReload()).toBeNull(); });
    expect(ref.current!.state.messages).toEqual([]);
    expect(await a.local.listOwner(OWNER)).toHaveLength(0);
    expect(a.server.writes).toBe(0);
  });
  it('refuses a module reload when the local durable write fails and keeps the live conversation', async () => {
    const a = device(); const ref = await mount(a); await waitSynced(ref);
    await act(async () => { await ref.current!.submitTurn('数学60分の計画'); }); await waitSynced(ref);
    await act(async () => { await ref.current!.conversationSync!.pause(); });
    const writes = a.server.writes;
    const update = vi.spyOn(a.local, 'update').mockRejectedValue(new Error('local storage unavailable'));
    await act(async () => {
      ref.current!.appendMessage({ id: 'unpersisted', role: 'user', content: '保存待ちの追記', createdAt: SYNC_TEST_NOW });
      expect(await ref.current!.checkpointForModuleReload()).toBeNull();
    });
    expect(ref.current!.state.messages.some(row => row.id === 'unpersisted')).toBe(true);
    expect(a.server.writes).toBe(writes);
    update.mockRestore();
  });
  it('follows an explicit week switch without replacing the previous week conversation', async () => {
    const a = device(); const ref = await mount(a);
    await act(async () => { await ref.current!.submitTurn('数学60分'); });
    await act(async () => { await ref.current!.conversationSync!.enable(); }); await waitSynced(ref);
    const previous = ref.current!.state.messages;
    await act(async () => { mounted!.update(<Harness ref={ref} input={{ ...a.input, selectedDate: '2026-11-09' }} services={a.services} />); });
    expect(ref.current!.state.weekStartDate).toBe('2026-11-09');
    expect(ref.current!.state.messages).toEqual([]);
    await act(async () => { mounted!.update(<Harness ref={ref} input={a.input} services={a.services} />); });
    expect(ref.current!.state.weekStartDate).toBe(WEEK);
    expect(ref.current!.state.messages).toEqual(previous);
  });
  describe('approval when the pre-approval sync does not complete', () => {
    // A real approval repository, so the unaffected paths save for real; one pending draft block in a conversation.
    async function pendingApproval(syncEnabled: boolean) {
      const a = device();
      const memory = createWeeklyPlanningApprovalMemoryState();
      const repository = createMemoryWeeklyPlanningApprovalPlanRepository(memory);
      const save = vi.fn(repository.saveApprovedPlan);
      a.input.saveWeeklyApprovedPlan = save;
      a.input.completeWeeklyApprovalOperation = repository.completeOperation;
      const ref = await mount(a);
      await act(async () => { await ref.current!.submitTurn('数学60分の計画'); });
      await act(async () => { ref.current!.createDraftBlocks(createWeeklyDraftBlocksFromPreviewCandidates({
        candidates: ref.current!.state.previewCandidates!, userId: OWNER, createdAt: SYNC_TEST_NOW })); });
      if (!syncEnabled) await act(async () => { await ref.current!.conversationSync!.pause(); });
      else await waitSynced(ref);
      expect(ref.current!.pendingDraftBlocks).toHaveLength(1);
      return { a, ref, memory, save };
    }
    const NOT_SAVED = /まだ保存していません/u;
    async function expectRefusedWithoutSaving(fixture: Awaited<ReturnType<typeof pendingApproval>>) {
      let failure: unknown;
      await act(async () => { try { await fixture.ref.current!.approveDraftBlocks(); } catch (error) { failure = error; } });
      // A rejection is what keeps the preview dialog open and shows the message (AiPlanningView.saveDrafts catch path).
      expect(failure).toBeInstanceOf(UserFacingError);
      expect((failure as Error).message).toMatch(NOT_SAVED);
      expect(fixture.save).not.toHaveBeenCalled(); expect(fixture.memory.metrics.planWrites).toBe(0);
      expect(fixture.ref.current!.pendingDraftBlocks).toHaveLength(1);
      expect(fixture.ref.current!.state.pendingApproval).toBeUndefined();
    }

    it('rejects, saves nothing and keeps the draft pending when the device is offline', async () => {
      const fixture = await pendingApproval(true);
      network.online = false;
      await expectRefusedWithoutSaving(fixture);
    });
    it('rejects the same way when the sync service is unavailable', async () => {
      const fixture = await pendingApproval(true);
      fixture.a.server.setOffline(true);
      await expectRefusedWithoutSaving(fixture);
    });
    it('rejects the same way on a sync conflict with another device', async () => {
      const fixture = await pendingApproval(true);
      // Another device committed a different revision of the same conversation, then this one edits its stale copy.
      const [key, row] = [...fixture.a.server.rows.entries()][0];
      const remote = JSON.parse(row.payload!.ui);
      remote.payload.state.messages = [...remote.payload.state.messages, { id: 'remote', role: 'user', content: '別の端末で追記', createdAt: SYNC_TEST_NOW }];
      fixture.a.server.rows.set(key, { ...row, revision: row.revision + 1, operationId: 'other-device-operation',
        payload: { ...row.payload!, ui: JSON.stringify(remote) } });
      await act(async () => { fixture.ref.current!.appendMessage({ id: 'local', role: 'user', content: 'この端末の追記', createdAt: SYNC_TEST_NOW }); });
      await expectRefusedWithoutSaving(fixture);
      expect(fixture.ref.current!.conversationSync?.status).toBe('conflict');
    });
    it('still saves with a healthy sync, and with sync disabled', async () => {
      for (const syncEnabled of [true, false]) {
        const fixture = await pendingApproval(syncEnabled);
        await act(async () => { await fixture.ref.current!.approveDraftBlocks(); });
        expect(fixture.save).toHaveBeenCalledTimes(1); expect(fixture.memory.metrics.planWrites).toBe(1);
        expect(fixture.ref.current!.pendingDraftBlocks).toHaveLength(0);
      }
    });
  });
  it('pauses only this device, keeps its local conversation through reload, and sends it after resume', async () => {
    const a = device(); const first = await mount(a); await waitSynced(first);
    await act(async () => { await first.current!.conversationSync!.pause(); });
    expect(first.current!.conversationSync?.status).toBe('paused');
    await act(async () => { expect((await first.current!.submitTurn('数学を60分')).accepted).toBe(true); });
    expect(a.server.writes).toBe(0);
    const restored = await mount(a);
    expect(restored.current!.conversationSync?.status).toBe('paused');
    expect(restored.current!.state.messages.map(row => row.content)).toContain('数学を60分');
    expect(a.server.writes).toBe(0);
    await act(async () => { await restored.current!.conversationSync!.enable(); });
    await waitSynced(restored);
    expect(a.server.writes).toBe(1);
    const b = device(a.server); const second = await mount(b); await waitSynced(second);
    expect(second.current!.state.messages.map(row => row.content)).toContain('数学を60分');
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
  });
  it('restores the paused device from IndexedDB before a different calendar week can overwrite the index', async () => {
    const a = device(); const first = await mount(a); await waitSynced(first);
    await act(async () => { await first.current!.submitTurn('数学60分の計画'); }); await waitSynced(first);
    const messages = first.current!.state.messages;
    const activeChatId = first.current!.chat.index.activeChatId;
    const rows = await a.local.listOwner(OWNER);
    const writes = a.server.writes;
    await act(async () => { await first.current!.conversationSync!.pause(); });
    a.input.selectedDate = '2026-11-09';
    a.services.now = () => '2026-11-09T03:00:00.000Z';
    const restored = await mount(a);
    expect(restored.current!.conversationSync?.status).toBe('paused');
    expect(restored.current!.chat.index.activeChatId).toBe(activeChatId);
    expect(restored.current!.state.weekStartDate).toBe(WEEK);
    expect(restored.current!.state.messages).toEqual(messages);
    expect(await a.local.listOwner(OWNER)).toEqual(rows);
    expect(a.server.writes).toBe(writes);
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
  });
  it('can pause for local-only use when auto-enable fails before the workspace opens', async () => {
    const a = device(); a.server.setOffline(true);
    const ref = await mount(a);
    expect(ref.current!.conversationSync?.status).toBe('error');
    await act(async () => { await ref.current!.conversationSync!.pause(); });
    expect(ref.current!.conversationSync?.status).toBe('paused');
    await act(async () => { expect((await ref.current!.submitTurn('英語を30分')).accepted).toBe(true); });
    expect(a.server.writes).toBe(0);
    a.server.setOffline(false);
    await act(async () => { await ref.current!.conversationSync!.enable(); });
    await waitSynced(ref);
    expect(a.server.writes).toBe(1);
    expect(ref.current!.state.messages.map(row => row.content)).toContain('英語を30分');
  });
  it.each(['absent', 'failed'] as const)('keeps a first-use replica local when paused during consent retry (%s)', async outcome => {
    const a = device();
    let completeRead!: (value: boolean) => void;
    let failRead!: (error: Error) => void;
    const check = new Promise<boolean>((resolve, reject) => { completeRead = resolve; failRead = reject; });
    const consent = vi.spyOn(a.server.remote, 'consent')
      .mockRejectedValueOnce(new Error('synthetic first consent read failed'))
      .mockReturnValueOnce(check);
    const enable = vi.spyOn(a.server.remote, 'enable');
    const ref = await mount(a);
    expect(ref.current!.conversationSync?.status).toBe('error');
    let retry!: Promise<void>;
    try {
      await act(async () => {
        retry = ref.current!.conversationSync!.retry();
        await vi.waitFor(() => expect(consent).toHaveBeenCalledTimes(2));
      });
      await act(async () => { await ref.current!.conversationSync!.pause(); });
    } finally {
      if (outcome === 'absent') completeRead(false);
      else failRead(new Error('synthetic second consent read failed'));
      await act(async () => { await retry; });
    }
    expect(ref.current!.conversationSync?.status).toBe('paused');
    expect(enable).not.toHaveBeenCalled();
    await act(async () => { expect((await ref.current!.submitTurn('数学を60分')).accepted).toBe(true); });
    expect(a.server.writes).toBe(0);
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
    await act(async () => { await ref.current!.conversationSync!.enable(); });
    await waitSynced(ref);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it('restores the active future-week conversation rather than an older empty week after paused reload', async () => {
    const a = device(); const first = await mount(a); await waitSynced(first);
    const initialChatId = first.current!.chat.index.activeChatId;
    await act(async () => { mounted!.update(<Harness ref={first} input={{ ...a.input, selectedDate: '2026-11-09' }} services={a.services} />); });
    expect(first.current!.chat.index.activeChatId).toBe(initialChatId);
    await act(async () => { expect((await first.current!.submitTurn('数学60分の計画')).accepted).toBe(true); }); await waitSynced(first);
    const messages = first.current!.state.messages;
    const rows = await a.local.listOwner(OWNER);
    const writes = a.server.writes;
    await act(async () => { await first.current!.conversationSync!.pause(); });
    const restored = await mount(a);
    expect(restored.current!.conversationSync?.status).toBe('paused');
    expect(restored.current!.chat.index.activeChatId).toBe(initialChatId);
    expect(restored.current!.state.weekStartDate).toBe('2026-11-09');
    expect(restored.current!.state.messages).toEqual(messages);
    expect(await a.local.listOwner(OWNER)).toEqual(rows);
    expect(a.server.writes).toBe(writes);
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
  });
  it('finishes an admitted local turn before installing a newly paused first-use replica', async () => {
    const a = device(); a.server.setOffline(true);
    const interpret = a.services.interpret;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    a.services.interpret = scope => async (...args) => { await gate; return interpret(scope)(...args); };
    const ref = await mount(a);
    expect(ref.current!.conversationSync?.status).toBe('error');
    let submission!: ReturnType<WeeklyPlanningApplication['submitTurn']>;
    try {
      await act(async () => {
        submission = ref.current!.submitTurn('数学を60分');
        await vi.waitFor(() => expect(ref.current!.state.pendingTurn).toBeDefined());
      });
      await act(async () => { await ref.current!.conversationSync!.pause(); });
    } finally { release(); }
    await act(async () => { expect((await submission).accepted).toBe(true); });
    await act(async () => { await vi.waitFor(() => expect(ref.current!.conversationSync?.status).toBe('paused')); });
    expect(ref.current!.state.pendingTurn).toBeUndefined();
    expect(ref.current!.state.messages.map(row => row.content)).toContain('数学を60分');
    expect(a.server.writes).toBe(0);
    expect(a.savedPlan).not.toHaveBeenCalled(); expect(a.savedActuals).not.toHaveBeenCalled();
  });
  it('shows a locked state rather than opening a second writable browser replica', async () => {
    const a = device(); a.acquired.mockRejectedValue(new Error('conversation-open-in-another-tab'));
    const ref = await mount(a); await act(async () => { await ref.current!.conversationSync!.enable(); });
    expect(ref.current!.conversationSync?.status).toBe('locked');
    expect((await ref.current!.submitTurn('数学')).accepted).toBe(false);
    expect(a.server.writes).toBe(0); expect(a.savedPlan).not.toHaveBeenCalled();
  });
});
