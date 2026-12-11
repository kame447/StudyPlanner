export interface ConversationScope {
  ownerId: string;
  chatId: string;
  weekStartDate: string;
  conversationId: string;
}

export interface ConversationPayload {
  core: string | null;
  ui: string;
  title: string;
}

export interface ConversationSnapshot {
  scope: ConversationScope;
  revision: number;
  operationId: string;
  updatedAt?: string;
  deleted: boolean;
  payload: ConversationPayload | null;
}

export interface ConversationOperation {
  scope: ConversationScope;
  operationId: string;
  baseRevision: number;
  payload: ConversationPayload | null;
}

export interface ConversationLocalRecord {
  version: 1;
  scope: ConversationScope;
  generation: number;
  editedAt?: string;
  confirmed: ConversationSnapshot | null;
  working: ConversationPayload | null;
  dirty: boolean;
  pending: ConversationOperation | null;
  blocked: 'conflict' | null;
  conflict: ConversationSnapshot | null;
}

/** update executes its synchronous callback inside one durable local transaction and returns its committed result.
 * Treat the existing record (including nested fields) as immutable: return it only for an unchanged record,
 * or return a replacement for a change. An unchanged record need not be written again. */
export interface ConversationLocalStore {
  read(scope: ConversationScope): Promise<ConversationLocalRecord | null>;
  update(scope: ConversationScope, change: (record: Readonly<ConversationLocalRecord> | null) => ConversationLocalRecord): Promise<ConversationLocalRecord>;
}

export interface ConversationRemoteStore {
  read(scope: ConversationScope): Promise<ConversationSnapshot | null>;
  commit(operation: ConversationOperation): Promise<
    | { status: 'accepted'; snapshot: ConversationSnapshot }
    | { status: 'conflict'; snapshot: ConversationSnapshot | null }
  >;
}

export type ConversationSyncResult = { status: 'synced' | 'pending' | 'conflict'; record: ConversationLocalRecord };

export function conversationScopeKey(scope: ConversationScope): string {
  return JSON.stringify([scope.ownerId, scope.chatId, scope.weekStartDate, scope.conversationId]);
}

export function sameConversationScope(left: ConversationScope, right: ConversationScope): boolean {
  return conversationScopeKey(left) === conversationScopeKey(right);
}

/** Compare only the three persisted payload fields; absent records and tombstones are distinct. */
export function sameConversationPayload(left: ConversationPayload | null | undefined, right: ConversationPayload | null | undefined): boolean {
  return left === right || (left != null && right != null && left.core === right.core && left.ui === right.ui && left.title === right.title);
}

function initial(scope: ConversationScope): ConversationLocalRecord {
  return { version: 1, scope, generation: 0, confirmed: null, working: null, dirty: false,
    pending: null, blocked: null, conflict: null };
}

/** Shared revision is independent from the UI and fact-graph revisions. No timestamp wins. */
export function createConversationSync(ports: {
  ownerId: string;
  active(): boolean;
  local: ConversationLocalStore;
  remote: ConversationRemoteStore;
  operationId(): string;
  now?: () => string;
  validatePayload(scope: ConversationScope, payload: ConversationPayload): boolean;
  validateLocalPayload?(scope: ConversationScope, payload: ConversationPayload): boolean;
}) {
  const inflight = new Map<string, Promise<ConversationSyncResult>>();
  const validateLocalPayload = ports.validateLocalPayload ?? ports.validatePayload;
  function guard(scope: ConversationScope) {
    if (scope.ownerId !== ports.ownerId || !ports.active()) throw new Error('owner-changed');
  }
  function local(record: ConversationLocalRecord | null, scope: ConversationScope): ConversationLocalRecord {
    guard(scope);
    if (record && (record.version !== 1 || !sameConversationScope(record.scope, scope)
      || !Number.isSafeInteger(record.generation) || record.generation < 0)) throw new Error('local-state-unreadable');
    if (record) {
      if (typeof record.dirty !== 'boolean' || (record.blocked !== null && record.blocked !== 'conflict')
        || (record.working !== null && !validateLocalPayload(scope, record.working))) throw new Error('local-state-unreadable');
      remote(record.confirmed, scope); remote(record.conflict, scope);
      const pending = record.pending;
      if (pending && (!sameConversationScope(pending.scope, scope) || !pending.operationId || pending.operationId.length > 128
        || !Number.isSafeInteger(pending.baseRevision) || pending.baseRevision < 0
        || (pending.payload !== null && !ports.validatePayload(scope, pending.payload)))) throw new Error('local-state-unreadable');
    }
    return record ?? initial(scope);
  }
  function remote(snapshot: ConversationSnapshot | null, scope: ConversationScope) {
    if (snapshot && (!sameConversationScope(snapshot.scope, scope)
      || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1
      || !snapshot.operationId || snapshot.deleted !== (snapshot.payload === null)
      || (snapshot.payload !== null && !ports.validatePayload(scope, snapshot.payload)))) throw new Error('remote-state-unreadable');
  }
  function accept(record: ConversationLocalRecord, snapshot: ConversationSnapshot): ConversationLocalRecord {
    const pending = record.pending;
    if (!pending || pending.operationId !== snapshot.operationId
      || snapshot.revision !== pending.baseRevision + 1 || !sameConversationPayload(pending.payload, snapshot.payload)) {
      throw new Error('commit-receipt-mismatch');
    }
    return { ...record, generation: record.generation + 1, confirmed: snapshot,
      pending: null, dirty: !sameConversationPayload(record.working, pending.payload), blocked: null, conflict: null };
  }
  const status = (record: ConversationLocalRecord): ConversationSyncResult => ({
    status: record.blocked ? 'conflict' : record.dirty || record.pending ? 'pending' : 'synced', record,
  });

  async function stage(scope: ConversationScope, payload: ConversationPayload | null, expectedGeneration: number) {
    guard(scope);
    if (payload !== null && !validateLocalPayload(scope, payload)) throw new Error('invalid-conversation-payload');
    return ports.local.update(scope, existing => {
      const record = local(existing, scope);
      if (record.generation !== expectedGeneration) throw new Error('local-revision-conflict');
      if (record.confirmed?.deleted) throw new Error('conversation-deleted');
      if (sameConversationPayload(record.working, payload) && (record.confirmed || record.dirty)) return record;
      // Pending bytes are immutable even when the user continues editing during an upload.
      return { ...record, generation: record.generation + 1, editedAt: (ports.now ?? (() => new Date().toISOString()))(), working: payload,
        dirty: record.pending !== null || !sameConversationPayload(record.confirmed?.payload ?? null, payload) || !record.confirmed };
    });
  }

  async function refresh(scope: ConversationScope) {
    guard(scope);
    const snapshot = await ports.remote.read(scope);
    return ingest(scope, snapshot);
  }

  async function ingest(scope: ConversationScope, snapshot: ConversationSnapshot | null) {
    guard(scope); remote(snapshot, scope);
    return ports.local.update(scope, existing => {
      const record = local(existing, scope);
      if (!snapshot) {
        if (record.confirmed) throw new Error('remote-state-missing');
        return record;
      }
      if (record.pending?.operationId === snapshot.operationId) return accept(record, snapshot);
      const confirmed = record.confirmed;
      if (confirmed && snapshot.revision < confirmed.revision) throw new Error('remote-revision-regressed');
      if (confirmed && snapshot.revision === confirmed.revision) {
        if (snapshot.operationId !== confirmed.operationId || !sameConversationPayload(snapshot.payload, confirmed.payload)) throw new Error('remote-revision-mismatch');
        return record;
      }
      if (record.dirty || record.pending || record.blocked) return {
        ...record, generation: record.generation + 1, blocked: 'conflict', conflict: snapshot,
      };
      return { ...record, generation: record.generation + 1, confirmed: snapshot, working: snapshot.payload,
        dirty: false, pending: null, blocked: null, conflict: null };
    });
  }

  async function commitPending(scope: ConversationScope): Promise<ConversationSyncResult> {
    let uploadAllowed = false;
    const record = await ports.local.update(scope, existing => {
      const value = local(existing, scope);
      // Keep an earlier uncertain outbox immutable, but do not send while local approval recovery owns the conversation.
      // Decide eligibility on the exact working bytes in this transaction, before creating or reusing the outbox.
      uploadAllowed = !value.blocked && (value.pending !== null || value.dirty)
        && (value.working === null || ports.validatePayload(scope, value.working));
      if (!uploadAllowed || value.pending) return value;
      const operationId = ports.operationId();
      if (!operationId || operationId.length > 128) throw new Error('invalid-operation-id');
      return { ...value, pending: { scope, operationId, baseRevision: value.confirmed?.revision ?? 0, payload: value.working } };
    });
    guard(scope);
    // The transaction returns its committed result; no second validation of the same working bytes is needed.
    if (!uploadAllowed || !record.pending) return status(record);
    // Persist the immutable outbox before sending. A rejected/lost response leaves it recoverable.
    const outcome = await ports.remote.commit(record.pending);
    guard(scope); remote(outcome.snapshot, scope);
    const reconciled = await ports.local.update(scope, existing => {
      const latest = local(existing, scope);
      if (latest.pending?.operationId !== record.pending!.operationId) return latest;
      if (outcome.status === 'conflict') return {
        ...latest, generation: latest.generation + 1, blocked: 'conflict', conflict: outcome.snapshot,
      };
      return accept(latest, outcome.snapshot);
    });
    return status(reconciled);
  }

  function flush(scope: ConversationScope): Promise<ConversationSyncResult> {
    try { guard(scope); } catch (error) { return Promise.reject(error); }
    const key = conversationScopeKey(scope);
    const existing = inflight.get(key);
    if (existing) return existing;
    const request = commitPending(scope).finally(() => { if (inflight.get(key) === request) inflight.delete(key); });
    inflight.set(key, request);
    return request;
  }

  async function resolve(scope: ConversationScope, choice: 'local' | 'remote', expectedGeneration: number) {
    return ports.local.update(scope, existing => {
      const record = local(existing, scope);
      if (record.generation !== expectedGeneration) throw new Error('local-revision-conflict');
      if (record.blocked !== 'conflict' || !record.conflict) throw new Error('conflict-not-available');
      if (choice === 'local' && record.conflict.deleted) throw new Error('conversation-deleted');
      const working = choice === 'remote' ? record.conflict.payload : record.working;
      return { ...record, generation: record.generation + 1, confirmed: record.conflict, working,
        dirty: choice === 'local' && !sameConversationPayload(working, record.conflict.payload),
        pending: null, blocked: null, conflict: null };
    });
  }

  return { stage, refresh, ingest, flush, resolve };
}
