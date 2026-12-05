import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// Execute the shared reader and its browser callback, without importing Playwright.
import { capturedActualSaveAttempt, readVNextActualCheckpoint, readVNextChatIndex, readVNextChatStorage } from '../e2e/support/vnext-conversation-store.mjs';

const owner = 'emulator-owner', chat = 'ai-chat-current';
const oldWeek = '2026-11-02', targetWeek = '2026-11-09';
const text = '11月11日の10:30から12:00まで部活があります。その予定を登録したいです。';
const key = (week: string, suffix = 'ui') => `studyplanner.weeklyPlanning.vnext.${owner}.${week}.${chat}.${suffix}`;
const messages = [{ role: 'user', content: text }, { role: 'assistant', content: '登録候補を確認できます。' }];
const ui = (week: string, rows = messages, preview = false) => JSON.stringify({ ownerId: owner, conversationId: 'conversation',
  payload: { version: 2, state: { weekStartDate: week, messages: rows,
    previewCandidates: preview ? [{ source: 'fixed_event_registration' }] : [], draftBlocks: [] } } });
type Snapshot = { messages: number; userTextPersisted: boolean; vnextCoreKeys: number; vnextUiKeys: number; previewSources: string[] };
async function read(entries: [string, string][], week?: string): Promise<Snapshot> {
  const storage = { ...Object.fromEntries(entries) };
  Object.defineProperty(storage, 'getItem', { value: (name: string) => storage[name] ?? null });
  return readVNextChatStorage({ evaluate: async (callback: (arg: unknown) => unknown, arg: unknown) =>
    runInNewContext(`(${callback.toString()})(arg)`, { localStorage: storage, document: { querySelector: () => null }, arg })
  }, text, week ?? null);
}
const index: [string, string] = [`studyplanner.aiPlanning.chats.v1.${owner}`, JSON.stringify({ activeChatId: chat, chats: [{ id: chat }] })];

describe('VNext persisted-turn oracle follows the named planning week', () => {
  it.each([false, true])('counts the target turn with two weeks regardless of key order (targetFirst=%s)', async targetFirst => {
    const before = await read([index, [key(oldWeek), ui(oldWeek, [])]], targetWeek);
    const weeks: [string, string][] = [[key(oldWeek), ui(oldWeek, [])], [key(targetWeek), ui(targetWeek, messages, true)]];
    if (targetFirst) weeks.reverse();
    const after = await read([index, ...weeks, [key(targetWeek, 'core'), '{}']], targetWeek);
    expect(before.messages).toBe(0); expect(after.messages).toBe(before.messages + 2);
    expect(after.userTextPersisted).toBe(true); expect(after.vnextCoreKeys).toBe(1);
    expect(after.vnextUiKeys).toBe(2); expect(after.previewSources).toEqual(['fixed_event_registration']);
  });
  it('keeps the ordinary unambiguous single-week reader', async () => {
    expect(await read([index, [key(oldWeek), ui(oldWeek)]])).toMatchObject({ messages: 2, userTextPersisted: true });
  });
  it('identifies a blank chat without treating its historical week as the runtime week', async () => {
    const storage: Record<string, string> = { [index[0]]: JSON.stringify({ activeChatId: chat, chats: [{ id: chat, weekStartDate: null }] }) };
    Object.defineProperty(storage, 'getItem', { value: (name: string) => storage[name] ?? null });
    const actual = await readVNextChatIndex({ evaluate: async (callback: () => unknown) =>
      runInNewContext(`(${callback.toString()})()`, { localStorage: storage })
    });
    expect(actual).toEqual({ activeChatId: chat });
  });
  it('cannot satisfy an active turn using a previous cloud chat checkpoint or preview', async () => {
    const other = (suffix: string) => key(targetWeek, suffix).replace(chat, 'ai-chat-previous');
    const observed = await read([index, [other('ui'), ui(targetWeek, messages, true)], [other('core'), '{}']], targetWeek);
    expect(observed).toMatchObject({ messages: 0, userTextPersisted: false, vnextCoreKeys: 0, previewSources: [] });
  });
  it('requires a named week when the same chat has multiple slots', async () => {
    await expect(read([index, [key(oldWeek), ui(oldWeek)], [key(targetWeek), ui(targetWeek, [])]]))
      .rejects.toThrow('planning week');
  });
  it('does not pass using another week when the target turn was never persisted', async () => {
    expect(await read([index, [key(oldWeek), ui(oldWeek)]], targetWeek))
      .toMatchObject({ messages: 0, userTextPersisted: false });
  });
});

describe('actual recovery reads the authoritative conversation', () => {
  const attempt = { attemptedAt: '2026-11-09T00:00:00Z', records: [{ id: 'actual', minutes: 45 }] };
  const scope = { ownerId: owner, chatId: chat, replica: true };
  const origin = 'http://127.0.0.1:4180';
  const storedUi = JSON.stringify({ actualSaveAttempt: attempt });
  it('uses only the active chat and named week for actual records and save attempt', async () => {
    const row = { id: 'actual', minutes: 50, status: 'pending' };
    const storage = Object.fromEntries([index, [key(targetWeek), storedUi],
      [key(targetWeek, 'core'), JSON.stringify({ vnext: { actualRecords: [row] } })],
      [key(oldWeek, 'core'), JSON.stringify({ vnext: { actualRecords: [{ id: 'other' }] } })]]);
    Object.defineProperty(storage, 'getItem', { value: (name: string) => storage[name] ?? null });
    const actual = await readVNextActualCheckpoint({ evaluate: async (callback: (arg: unknown) => unknown, arg: unknown) =>
      runInNewContext(`(${callback.toString()})(arg)`, { localStorage: storage, document: { querySelector: () => null }, arg })
    }, targetWeek);
    expect(actual).toEqual({ ...scope, replica: false, records: [row], attempt });
  });
  it('keeps the observed replica authority when the confirmation overlay hides the sync status', async () => {
    const row = { id: 'actual', minutes: 45, status: 'pending' };
    const storage = Object.fromEntries([index, [key(targetWeek), '{}']]);
    Object.defineProperty(storage, 'getItem', { value: (name: string) => storage[name] ?? null });
    const entries = [{ scope: { ownerId: owner, chatId: chat, weekStartDate: targetWeek },
      working: { ui: storedUi, core: JSON.stringify({ vnext: { actualRecords: [row] } }) } }];
    const indexedDB = { open() {
      const request: any = { result: { close() {}, transaction() {
        const tx: any = { objectStore: () => ({ index: () => ({ getAll: () => {
          const read: any = { result: entries };
          queueMicrotask(() => { read.onsuccess(); tx.oncomplete(); });
          return read;
        } }) }) };
        return tx;
      } } };
      queueMicrotask(() => request.onsuccess());
      return request;
    } };
    const page = { evaluate: async (callback: (arg: unknown) => unknown, arg: unknown) =>
      runInNewContext(`(${callback.toString()})(arg)`, { localStorage: storage, indexedDB,
        document: { querySelector: () => null }, arg })
    };
    expect(await readVNextActualCheckpoint(page, targetWeek, scope))
      .toEqual({ ...scope, records: [row], attempt });
    await expect(readVNextActualCheckpoint(page, targetWeek, { ...scope, chatId: 'ai-chat-other' }))
      .rejects.toThrow('identity changed');
  });
  it('uses the actual captured replica instead of stale localStorage', () => {
    const snapshot = { origins: [{ origin, localStorage: [{ name: key(targetWeek), value: '{}' }],
      indexedDB: [{ name: 'laplance-conversation-sync-v1', stores: [{ name: 'sessions', records: [
        { value: { scope: { ownerId: owner, chatId: 'ai-chat-other', weekStartDate: targetWeek }, working: { ui: '{}' } } },
        { value: { scope: { ownerId: owner, chatId: chat, weekStartDate: targetWeek }, working: { ui: storedUi } } },
      ] }] }] }] };
    expect(capturedActualSaveAttempt(snapshot, origin, scope, targetWeek)).toEqual(attempt);
    expect(capturedActualSaveAttempt(snapshot, origin, { ...scope, replica: false }, targetWeek)).toBeNull();
  });
});
