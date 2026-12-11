import { conversationScopeKey, sameConversationScope, type ConversationLocalRecord, type ConversationLocalStore,
  type ConversationScope } from './weeklyPlanningConversationSync';

const STORE = 'sessions';
function decode(raw: unknown, scope: ConversationScope): ConversationLocalRecord | null {
  if (raw === undefined || raw === null) return null;
  const row = raw as ConversationLocalRecord;
  if (row.version !== 1 || !row.scope || !sameConversationScope(row.scope, scope)
    || !Number.isSafeInteger(row.generation) || row.generation < 0 || typeof row.dirty !== 'boolean'
    || !['conflict', null].includes(row.blocked)
    || !Object.prototype.hasOwnProperty.call(row, 'working') || !Object.prototype.hasOwnProperty.call(row, 'confirmed')
    || !Object.prototype.hasOwnProperty.call(row, 'pending') || !Object.prototype.hasOwnProperty.call(row, 'conflict')) throw new Error('local-state-unreadable');
  return row;
}

/** Durable replica and outbox share one IndexedDB record/transaction, not separate localStorage keys. */
export function createIndexedDbConversationStore(options: { factory?: IDBFactory; databaseName?: string } = {}) {
  let opened: Promise<IDBDatabase> | null = null;
  function database() {
    if (opened) return opened;
    opened = new Promise<IDBDatabase>((resolve, reject) => {
      const factory = options.factory ?? globalThis.indexedDB;
      if (!factory) { reject(new Error('indexeddb-unavailable')); return; }
      const request = factory.open(options.databaseName ?? 'laplance-conversation-sync-v1', 1);
      let failed = false;
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE);
        store.createIndex('owner', 'scope.ownerId');
      };
      request.onerror = () => reject(request.error ?? new Error('indexeddb-open-failed'));
      request.onblocked = () => { failed = true; reject(new Error('indexeddb-upgrade-blocked')); };
      request.onsuccess = () => {
        if (failed) { request.result.close(); return; }
        request.result.onversionchange = () => { request.result.close(); opened = null; };
        resolve(request.result);
      };
    }).catch(error => { opened = null; throw error; });
    return opened;
  }
  // A request's success is not durability. Both reads and writes return only
  // after the transaction completes, preserving the original callback failure.
  async function transact<T>(mode: 'readonly' | 'readwrite',
    requestFor: (collection: IDBObjectStore) => IDBRequest,
    project: (raw: unknown, collection: IDBObjectStore) => T): Promise<T> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const collection = transaction.objectStore(STORE);
      const request = requestFor(collection);
      let result: T;
      let failure: unknown;
      request.onsuccess = () => {
        try { result = project(request.result, collection); }
        catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = transaction.onerror = () => reject(failure ?? transaction.error
        ?? new Error(mode === 'readonly' ? 'indexeddb-read-failed' : 'indexeddb-write-failed'));
    });
  }
  const store: ConversationLocalStore = {
    read: scope => transact('readonly', collection => collection.get(conversationScopeKey(scope)),
      raw => decode(raw, scope)),
    update: (scope, change) => {
      let key: string;
      return transact('readwrite', collection => {
        key = conversationScopeKey(scope);
        return collection.get(key);
      }, (raw, collection) => {
        const existing = decode(raw, scope);
        const result = change(existing);
        decode(result, scope);
        if (result !== existing) collection.put(result, key);
        return result;
      });
    },
  };
  return { ...store,
    listOwner: (ownerId: string) => transact('readonly',
      collection => collection.index('owner').getAll(IDBKeyRange.only(ownerId)),
      raw => (raw as ConversationLocalRecord[]).map(row => {
        if (row?.scope?.ownerId !== ownerId) throw new Error('local-owner-mismatch');
        return decode(row, row.scope)!;
      })),
    async removeOwner(ownerId: string) {
      const db = await database();
      return new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite');
        const cursor = transaction.objectStore(STORE).index('owner').openCursor(IDBKeyRange.only(ownerId));
        cursor.onsuccess = () => { if (cursor.result) { cursor.result.delete(); cursor.result.continue(); } };
        transaction.oncomplete = () => resolve();
        transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('indexeddb-delete-failed'));
      });
    },
    async close() { if (opened) { (await opened).close(); opened = null; } },
  };
}
