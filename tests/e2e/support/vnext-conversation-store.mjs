// The index identifies the selected chat, not the current planner week.
export const readVNextChatIndex = page => page.evaluate(() => {
  const key = Object.keys(localStorage).find(name => name.startsWith('studyplanner.aiPlanning.chats.v1.')
    && !name.includes('.anonymous'));
  const index = key ? JSON.parse(localStorage.getItem(key)) : null;
  return { activeChatId: index?.activeChatId ?? null };
});

// Inspect the actual durable conversation store without leaking message bodies to test logs.
// Default-on sync uses IndexedDB; local-only sessions still use localStorage.
export const inspectVNextConversationStore = (page, { userText = null, includeCore = false, includeDraftBlocks = false, actualWeek = null, replicaMode = null } = {}) =>
  page.evaluate(async ({ text, includeCore, includeDraftBlocks, actualWeek, replicaMode }) => {
    const keys = Object.keys(localStorage).filter(name => !name.includes('.anonymous'));
    const indexKey = keys.find(name => name.startsWith('studyplanner.aiPlanning.chats.v1.'));
    const ownerId = indexKey?.slice('studyplanner.aiPlanning.chats.v1.'.length) ?? null;
    const index = indexKey ? JSON.parse(localStorage.getItem(indexKey)) : null;
    const status = document.querySelector('.ai-planning-view-shell-v2')?.getAttribute('data-conversation-sync-state');
    const replica = replicaMode ?? ['loading', 'synced', 'pending', 'offline', 'conflict', 'paused', 'error'].includes(status);
    const prefix = 'studyplanner.weeklyPlanning.vnext.' + ownerId + '.';
    let entries;
    if (replica) {
      if (!ownerId) throw new Error('Missing owner index for IndexedDB conversations');
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('laplance-conversation-sync-v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('conversation-indexeddb-open-failed'));
      });
      try {
        entries = await new Promise((resolve, reject) => {
          const tx = db.transaction('sessions', 'readonly');
          const request = tx.objectStore('sessions').index('owner').getAll(ownerId);
          let rows;
          request.onsuccess = () => { rows = request.result; };
          tx.oncomplete = () => resolve(rows);
          tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('conversation-indexeddb-read-failed'));
        });
      } finally { db.close(); }
      entries = entries.filter(row => row.scope?.ownerId === ownerId && row.working !== null)
        .map(row => ({ chatId: row.scope.chatId, weekStartDate: row.scope.weekStartDate,
          ui: row.working.ui, core: row.working.core }));
    } else {
      const names = keys.filter(name => name.startsWith(prefix));
      const byIdentity = new Map();
      for (const name of names) {
        const suffix = name.slice(prefix.length);
        const match = /^(\d{4}-\d{2}-\d{2})\.(ai-chat-[A-Za-z0-9_-]+)\.(ui|core)$/.exec(suffix);
        if (!match) continue;
        const weekStartDate = match[1], chatId = match[2], kind = match[3];
        const id = chatId + '.' + weekStartDate;
        if (!byIdentity.has(id)) byIdentity.set(id, { chatId, weekStartDate, ui: null, core: null });
        byIdentity.get(id)[kind] = localStorage.getItem(name);
      }
      entries = [...byIdentity.values()];
    }
    const summaries = entries.filter(entry => actualWeek === null || (entry.chatId === index?.activeChatId
      && entry.weekStartDate === actualWeek)).map(entry => {
      const ui = entry.ui ? JSON.parse(entry.ui) : null;
      const state = ui?.payload?.state;
      return { chatId: entry.chatId, weekStartDate: entry.weekStartDate,
        hasUi: typeof entry.ui === 'string', hasCore: typeof entry.core === 'string',
        messages: state?.messages?.length ?? 0,
        userTextPersisted: text === null ? null : Boolean(state?.messages?.some(message =>
          message.role === 'user' && typeof message.content === 'string' && message.content.includes(text))),
        previewSources: state?.previewCandidates?.map(candidate => candidate.source) ?? [],
        previewDates: state?.previewCandidates?.map(candidate => candidate.date) ?? [],
        draftBlocks: state?.draftBlocks?.length ?? 0,
        ...(includeCore ? { rawCore: entry.core } : {}),
        ...(includeDraftBlocks ? { draftBlockDetails: state?.draftBlocks ?? [] } : {}),
        ...(actualWeek !== null ? { actualRecords: entry.core ? JSON.parse(entry.core).vnext.actualRecords ?? [] : [],
          actualSaveAttempt: ui?.actualSaveAttempt ?? null } : {}) };
    });
    const names = replica ? [
      ...keys.filter(key => !key.startsWith(prefix)),
      ...summaries.flatMap(entry => {
        const base = prefix + entry.weekStartDate + '.' + entry.chatId + '.';
        return [...(entry.hasUi ? [base + 'ui'] : []), ...(entry.hasCore ? [base + 'core'] : [])];
      }),
    ] : keys;
    return { names, ownerId, replica, activeChatId: index?.activeChatId ?? null,
      chats: Array.isArray(index?.chats) ? index.chats.length : null,
      stableV5Keys: keys.filter(key => key.includes('.weeklyPlanning.stableV5.')).length,
      entries: summaries };
  }, { text: userText, includeCore, includeDraftBlocks, actualWeek, replicaMode });

// Shared by the production smoke (weekly-planning-vnext-production.live.mjs) and the CI emulator spec
// (emulator/vnext-conversation.emulator.mjs) so one contract runs before and after every deploy.
//
// What a VNext turn persists, per chat (weeklyPlanningVNextLocalSession.ts):
//   <prefix>.ui   the chat's UI snapshot. It is written when the chat opens and rewritten by every turn,
//                 so its key COUNT never grows on a first turn; the contract is its message count.
//   <prefix>.core the accepted-fact checkpoint, written by every accepted turn, consultation included.
// Only counts and booleans leave the page: never message bodies, ids or tokens.
export const readVNextChatStorage = async (page, userText = null, weekStartDate = null) => {
  const data = await inspectVNextConversationStore(page, { userText });
  const active = data.entries.filter(row => row.hasUi && row.chatId === data.activeChatId
    && (weekStartDate === null || row.weekStartDate === weekStartDate));
  if (active.length > 1) throw new Error('Ambiguous active-chat storage: name the planning week.');
  const states = data.entries.filter(row => row.hasUi);
  return {
    vnextUiKeys: states.length,
    vnextCoreKeys: data.entries.filter(row => row.hasCore && row.chatId === data.activeChatId
      && (weekStartDate === null || row.weekStartDate === weekStartDate)).length,
    stableV5Keys: data.stableV5Keys,
    chats: data.chats,
    messages: active[0]?.messages ?? 0,
    userTextPersisted: userText === null ? null : active[0]?.userTextPersisted ?? false,
    previewSources: active.flatMap(row => row.previewSources),
    draftBlocks: active.reduce((sum, row) => sum + row.draftBlocks, 0),
  };
};

// Read only the current conversation/week, never records from earlier synced chats.
// The confirmation overlay removes the sync-status element; keep the storage
// authority observed before opening it. Never silently read a legacy replica.
export async function readVNextActualCheckpoint(page, weekStartDate, expectedScope = null) {
  const data = await inspectVNextConversationStore(page, { actualWeek: weekStartDate,
    replicaMode: expectedScope?.replica ?? null });
  if (!data.activeChatId || !data.ownerId) throw new Error('Missing active conversation identity');
  if (expectedScope && (data.ownerId !== expectedScope.ownerId || data.activeChatId !== expectedScope.chatId))
    throw new Error('Actual recovery conversation identity changed');
  const rows = data.entries.filter(row => row.chatId === data.activeChatId && row.weekStartDate === weekStartDate);
  if (rows.length > 1) throw new Error('Ambiguous actual record checkpoint');
  return { ownerId: data.ownerId, chatId: data.activeChatId, replica: data.replica,
    records: rows[0]?.actualRecords ?? [], attempt: rows[0]?.actualSaveAttempt ?? null };
}

// The late-ack test must restore the actual captured in-flight checkpoint, not
// construct one or accept a stale localStorage copy of an IndexedDB session.
export function capturedActualSaveAttempt(snapshot, originUrl, scope, weekStartDate) {
  const origin = snapshot.origins.find(row => row.origin === originUrl);
  if (!origin) throw new Error('Missing captured application origin');
  if (!scope.replica) {
    const key = `studyplanner.weeklyPlanning.vnext.${scope.ownerId}.${weekStartDate}.${scope.chatId}.ui`;
    const raw = origin.localStorage.find(row => row.name === key)?.value;
    return raw ? JSON.parse(raw).actualSaveAttempt ?? null : null;
  }
  const store = origin.indexedDB?.find(db => db.name === 'laplance-conversation-sync-v1')
    ?.stores.find(store => store.name === 'sessions');
  if (!store) throw new Error('Missing captured conversation replica');
  const rows = store.records.map(record => {
    if (record.value === undefined) throw new Error('Unsupported encoded conversation snapshot');
    return record.value;
  }).filter(row => row.scope?.ownerId === scope.ownerId && row.scope.chatId === scope.chatId
    && row.scope.weekStartDate === weekStartDate);
  if (rows.length !== 1) throw new Error('Expected exactly one captured conversation replica');
  return rows[0].working?.ui ? JSON.parse(rows[0].working.ui).actualSaveAttempt ?? null : null;
}
