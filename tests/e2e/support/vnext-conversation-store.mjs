// Inspect the actual durable conversation store without leaking message bodies to test logs.
// Default-on sync uses IndexedDB; local-only sessions still use localStorage.
export const inspectVNextConversationStore = (page, { userText = null, includeCore = false } = {}) =>
  page.evaluate(async ({ text, includeCore }) => {
    const keys = Object.keys(localStorage).filter(name => !name.includes('.anonymous'));
    const indexKey = keys.find(name => name.startsWith('studyplanner.aiPlanning.chats.v1.'));
    const ownerId = indexKey?.slice('studyplanner.aiPlanning.chats.v1.'.length) ?? null;
    const index = indexKey ? JSON.parse(localStorage.getItem(indexKey)) : null;
    const status = document.querySelector('.ai-planning-sync')?.getAttribute('data-sync-state');
    const replica = ['loading', 'synced', 'pending', 'offline', 'conflict', 'paused', 'error'].includes(status);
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
    const summaries = entries.map(entry => {
      const state = entry.ui ? JSON.parse(entry.ui)?.payload?.state : null;
      return { chatId: entry.chatId, weekStartDate: entry.weekStartDate,
        hasUi: typeof entry.ui === 'string', hasCore: typeof entry.core === 'string',
        messages: state?.messages?.length ?? 0,
        userTextPersisted: text === null ? null : Boolean(state?.messages?.some(message =>
          message.role === 'user' && typeof message.content === 'string' && message.content.includes(text))),
        previewSources: state?.previewCandidates?.map(candidate => candidate.source) ?? [],
        previewDates: state?.previewCandidates?.map(candidate => candidate.date) ?? [],
        draftBlocks: state?.draftBlocks?.length ?? 0,
        ...(includeCore ? { rawCore: entry.core } : {}) };
    });
    const names = replica ? [
      ...keys.filter(key => !key.startsWith(prefix)),
      ...summaries.flatMap(entry => {
        const base = prefix + entry.weekStartDate + '.' + entry.chatId + '.';
        return [...(entry.hasUi ? [base + 'ui'] : []), ...(entry.hasCore ? [base + 'core'] : [])];
      }),
    ] : keys;
    return { names, activeChatId: index?.activeChatId ?? null,
      chats: Array.isArray(index?.chats) ? index.chats.length : null,
      stableV5Keys: keys.filter(key => key.includes('.weeklyPlanning.stableV5.')).length,
      entries: summaries };
  }, { text: userText, includeCore });
