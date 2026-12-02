import {
  selectUserPlanningContextCandidatesV2,
  USER_PLANNING_CONTEXT_SCOPE_TYPES_V2,
  type UserPlanningContextScopeV2,
} from '../../userPlanningContext/userPlanningContextPromptSelectionV2Core';
import {
  USER_PLANNING_CONTEXT_SEMANTIC_KINDS_V1,
  type UserPlanningContextRecordV1,
} from '../../userPlanningContext/userPlanningContextTypes';

/**
 * Stored memory the user confirmed, offered to the generic VNext interpreter as read-only background (#294).
 * It is an independent channel: never a Fact Graph source, never evidence for the current utterance's facts, never
 * an approval or save authority, and never copied into a checkpoint or a long-term trace. Pure and shared with the
 * Worker, which validates the same shape before running a durable turn.
 */
export const VNEXT_CONFIRMED_USER_CONTEXT_MAX_BYTES = 4096;
export const VNEXT_CONFIRMED_USER_CONTEXT_MAX_RECORDS = 20;

export interface VNextConfirmedUserContextRecord {
  id: string;
  ownerId: string;
  kind: UserPlanningContextRecordV1['kind'];
  label: string;
  value: string | null;
  dateExpression: string | null;
  scope: UserPlanningContextScopeV2;
  origin: 'user_confirmed';
  observedDate: string;
  recordedAt: string;
  sourceConversationId: string;
  sourceTurnId: string;
}

export interface VNextConfirmedUserContext { records: VNextConfirmedUserContextRecord[] }

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const EMPTY_CONTEXT_BYTES = bytes({ records: [] });

/**
 * Shares the bounded candidate selector (global at most 10, scoped at most 10).
 * VNext uses only confirmed, owned, active records and exact typed scope matches, without V5's recent fallback.
 * A record that does not fit the existing wire field or byte/count bounds is left out whole.
 */
export function selectVNextConfirmedUserContext(params: {
  ownerId: string;
  records: readonly UserPlanningContextRecordV1[];
  relevantScopeKeys: readonly string[];
}): VNextConfirmedUserContext | null {
  const ownedConfirmed = params.records.filter(record =>
    record.ownerId === params.ownerId && record.origin === 'user_confirmed');
  const candidates = selectUserPlanningContextCandidatesV2({
    records: ownedConfirmed, relevantScopeKeys: params.relevantScopeKeys, scopePolicy: 'exact_only',
  });
  const selected: VNextConfirmedUserContextRecord[] = [];
  let selectedBytes = EMPTY_CONTEXT_BYTES;
  for (const { record, scope } of candidates) {
    if (selected.length >= VNEXT_CONFIRMED_USER_CONTEXT_MAX_RECORDS) break;
    const projected: VNextConfirmedUserContextRecord = { id: record.id, ownerId: record.ownerId, kind: record.kind,
      label: record.label, value: record.value, dateExpression: record.dateExpression, scope,
      origin: 'user_confirmed', observedDate: record.observedDate, recordedAt: record.recordedAt,
      sourceConversationId: record.sourceConversationId, sourceTurnId: record.sourceTurnId };
    // Storage accepts longer text than the durable wire. Omit only unrepresentable memory, not the turn.
    if (!isVNextConfirmedUserContextRecord(projected, params.ownerId)) continue;
    // The JSON envelope is fixed; every additional record contributes its own UTF-8 bytes and, after the first, a comma.
    // Do not reserialize the previously accepted records or charge a comma for a rejected candidate.
    const nextBytes = selectedBytes + bytes(projected) + (selected.length === 0 ? 0 : 1);
    if (nextBytes <= VNEXT_CONFIRMED_USER_CONTEXT_MAX_BYTES) {
      selected.push(projected);
      selectedBytes = nextBytes;
    }
  }
  return selected.length ? { records: selected } : null;
}

const RECORD_KEYS = ['id', 'ownerId', 'kind', 'label', 'value', 'dateExpression', 'scope', 'origin', 'observedDate',
  'recordedAt', 'sourceConversationId', 'sourceTurnId'];
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length <= 600;
const nullableText = (value: unknown) => value === null || text(value);

function isVNextConfirmedUserContextRecord(entry: unknown, ownerId: string): entry is VNextConfirmedUserContextRecord {
  if (!isRecord(entry) || Object.keys(entry).length !== RECORD_KEYS.length || RECORD_KEYS.some(key => !(key in entry))) return false;
  return text(entry.id) && !!entry.id && entry.ownerId === ownerId && entry.origin === 'user_confirmed'
    && USER_PLANNING_CONTEXT_SEMANTIC_KINDS_V1.some(kind => kind === entry.kind) && text(entry.label) && !!entry.label && nullableText(entry.value)
    && nullableText(entry.dateExpression) && text(entry.observedDate) && text(entry.recordedAt)
    && text(entry.sourceConversationId) && text(entry.sourceTurnId)
    && isRecord(entry.scope) && Object.keys(entry.scope).length === 2
    && USER_PLANNING_CONTEXT_SCOPE_TYPES_V2.includes(entry.scope.type as never) && nullableText(entry.scope.key);
}

/** Structural and owner validation of the wire shape; it never interprets the stored words. */
export function parseVNextConfirmedUserContext(value: unknown, ownerId: string): VNextConfirmedUserContext | null {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.records)
    || value.records.length === 0 || value.records.length > VNEXT_CONFIRMED_USER_CONTEXT_MAX_RECORDS
    || bytes(value) > VNEXT_CONFIRMED_USER_CONTEXT_MAX_BYTES) return null;
  const ids = new Set<string>();
  for (const entry of value.records) {
    if (!isVNextConfirmedUserContextRecord(entry, ownerId) || ids.has(entry.id)) return null;
    ids.add(entry.id);
  }
  return value as unknown as VNextConfirmedUserContext;
}

/** What the model reads: no owner ID, and never the original utterance the memory was made from. */
export function projectVNextConfirmedUserContextForPrompt(context: VNextConfirmedUserContext | undefined) {
  if (!context?.records.length) return null;
  return context.records.map(({ ownerId: _ownerId, ...record }) => record);
}

/** Scope keys come from typed state: active task titles and the UI-selected starter target, never parsed from text. */
export function vnextRelevantScopeKeys(titles: readonly (string | null | undefined)[]): string[] {
  return titles.filter((title): title is string => typeof title === 'string' && title.trim().length > 0);
}
