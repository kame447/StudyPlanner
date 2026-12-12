import type { UserPlanningContextRecordV1 } from './userPlanningContextTypes';

export const USER_PLANNING_CONTEXT_SCOPE_TYPES_V2 = [
  'global',
  'subject',
  'activity_kind',
  'goal',
  'material',
] as const;

export type UserPlanningContextScopeTypeV2 =
  (typeof USER_PLANNING_CONTEXT_SCOPE_TYPES_V2)[number];

export interface UserPlanningContextScopeV2 {
  type: UserPlanningContextScopeTypeV2;
  key: string | null;
}

export interface UserPlanningContextPromptRecordV2 {
  id: string;
  kind: UserPlanningContextRecordV1['kind'];
  label: string;
  value: string | null;
  dateExpression: string | null;
  status: UserPlanningContextRecordV1['status'];
  origin: UserPlanningContextRecordV1['origin'];
  scope: UserPlanningContextScopeV2;
  relevanceTier: 'core' | 'relevant';
}

const MAX_CORE_CONTEXT_RECORDS = 10;
const MAX_RELEVANT_CONTEXT_RECORDS = 10;
const MAX_RECENT_FALLBACK_RECORDS = 4;

export function normalizeUserPlanningContextScopeKeyV2(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ja-JP');
}

export function projectUserPlanningContextScopeV2(
  record: Pick<UserPlanningContextRecordV1, 'kind' | 'label'>,
): UserPlanningContextScopeV2 {
  switch (record.kind) {
    case 'study_goal':
    case 'goal_event':
      return { type: 'global', key: null };
    case 'concern':
      return { type: 'subject', key: record.label };
    case 'learning_preference':
      return { type: 'activity_kind', key: record.label };
  }
}

type ContextCandidateV2 = {
  record: UserPlanningContextRecordV1;
  scope: UserPlanningContextScopeV2;
  relevanceTier: UserPlanningContextPromptRecordV2['relevanceTier'];
};

function toPromptRecord({ record, scope, relevanceTier }: ContextCandidateV2): UserPlanningContextPromptRecordV2 {
  return {
    id: record.id,
    kind: record.kind,
    label: record.label,
    value: record.value,
    dateExpression: record.dateExpression,
    status: record.status,
    origin: record.origin,
    scope,
    relevanceTier,
  };
}

/** Select bounded source records without conflating candidate discovery and prompt projection. */
export function selectUserPlanningContextCandidatesV2(params: {
  records: readonly UserPlanningContextRecordV1[];
  relevantScopeKeys?: readonly string[];
  scopePolicy: 'exact_only' | 'allow_recent';
  /** When set, admit only this owner's explicitly confirmed memory. */
  confirmedOwnerId?: string;
}): ContextCandidateV2[] {
  const relevantKeys = new Set(
    (params.relevantScopeKeys ?? [])
      .map(normalizeUserPlanningContextScopeKeyV2)
      .filter(Boolean),
  );

  // Without a typed scope, exact-only callers need only the first ten active global records.
  const includeScoped = relevantKeys.size > 0 || params.scopePolicy === 'allow_recent';
  const active: Pick<ContextCandidateV2, 'record' | 'scope'>[] = [];
  const core: typeof active = [];
  const requireConfirmedOwner = 'confirmedOwnerId' in params;
  for (const record of params.records) {
    if (requireConfirmedOwner
      && (record.ownerId !== params.confirmedOwnerId || record.origin !== 'user_confirmed')) continue;
    if (record.status !== 'active') continue;
    const scope = projectUserPlanningContextScopeV2(record);
    const candidate = { record, scope };
    if (scope.type === 'global' && core.length < MAX_CORE_CONTEXT_RECORDS) core.push(candidate);
    if (includeScoped) active.push(candidate);
    else if (core.length === MAX_CORE_CONTEXT_RECORDS) break;
  }
  const coreIds = new Set(core.map(candidate => candidate.record.id));
  const exact: typeof active = [];
  if (relevantKeys.size > 0) {
    for (const candidate of active) {
      const { scope } = candidate;
      if (scope.key !== null && !coreIds.has(candidate.record.id)
        && relevantKeys.has(normalizeUserPlanningContextScopeKeyV2(scope.key))) {
        exact.push(candidate);
        if (exact.length === MAX_RELEVANT_CONTEXT_RECORDS) break;
      }
    }
  }
  // Only an underfilled result can use recent records. In that case exact still
  // contains every match, so the existing exclusion by ID remains unchanged.
  const recent: typeof active = [];
  if (params.scopePolicy === 'allow_recent' && exact.length < MAX_RELEVANT_CONTEXT_RECORDS) {
    const exactIds = new Set(exact.map(candidate => candidate.record.id));
    const remaining = Math.min(MAX_RECENT_FALLBACK_RECORDS, MAX_RELEVANT_CONTEXT_RECORDS - exact.length);
    for (const candidate of active) {
      if (coreIds.has(candidate.record.id) || exactIds.has(candidate.record.id)) continue;
      recent.push(candidate);
      if (recent.length === remaining) break;
    }
  }

  return [
    ...core.map(candidate => ({ ...candidate, relevanceTier: 'core' as const })),
    ...[...exact, ...recent]
      .map(candidate => ({ ...candidate, relevanceTier: 'relevant' as const })),
  ];
}

export function selectUserPlanningContextPromptRecordsV2(params: {
  records: readonly UserPlanningContextRecordV1[];
  relevantScopeKeys?: readonly string[];
}): UserPlanningContextPromptRecordV2[] {
  return selectUserPlanningContextCandidatesV2({ ...params, scopePolicy: 'allow_recent' }).map(toPromptRecord);
}
