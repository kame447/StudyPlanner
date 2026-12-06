// VNext session checkpoint: the Stable V5 storage envelope with a required
// capability and a `vnext` body. The current V5 reader rejects both the unknown
// capability and the unknown key, so it can never misread a VNext checkpoint;
// it routes it to unreadable-storage retention instead. Reading a V5 checkpoint
// with VNext is an explicit, non-destructive migration that bumps the revision.
import { WEEKLY_PLANNING_STABLE_V5_SESSION_STORAGE_VERSION } from '../weeklyPlanningVNextV5Boundary';
import type { PlanningDraftGenerationIntent, WeeklyPlanningFactGraphV5 } from '../weeklyPlanningVNextV5Boundary';
import { validateWeeklyPlanningFactGraphValueV5 } from '../../semantic/weeklyPlanningFactGraphValidatorV5';
import { isVNextPlanningWindowYearBasis } from '../weeklyPlanningVNextPlanningWindowYear';
import { SEMANTIC_STUDY_ACTIVITY_KINDS_V5 } from '../../semantic/weeklyPlanningSemanticTypesV5';
import { frozenGroundingRange } from '../../application/weeklyPlanningTemporalContext';
import type { WeeklyPlanningGroundingRecord } from '../../intake/weeklyPlanningIntakeTypes';
import { adaptWeeklyPlanningV5GraphToVNext, type WeeklyPlanningVNextAdapterNote } from '../projection/weeklyPlanningVNextV5Adapter';
import {
  WEEKLY_PLANNING_VNEXT_STATE_VERSION,
  isVNextAmountBasis,
  type VNextEffortEstimateFact,
  type WeeklyPlanningVNextState,
} from '../weeklyPlanningVNextTypes';
import type { WeeklyPlanDraftBlock } from '../../types';
import type { ConsultationSessionState } from '../../consultation/contracts';
import { validateConsultationSessionState } from '../../consultation/persistence';
import { VNEXT_STUDY_RECORD_QUESTION_REASONS, type VNextActualRecord, type VNextStudyRecordQuestion } from '../weeklyPlanningVNextStudyRecords';
import type { WeeklyPlanningVNextPresentedQuestion } from './weeklyPlanningVNextAnswerBinding';
import { VNEXT_RECENT_MESSAGE_LIMIT, type WeeklyPlanningVNextMessage } from './weeklyPlanningVNextDialogue';
import type { WeeklyPlanningVNextInterpretation } from '../weeklyPlanningVNextInterpretationContract';

export const WEEKLY_PLANNING_VNEXT_SESSION_CAPABILITY = 'vnext-conversation-core-v1' as const;
const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024;

/** The preview shown with the latest reply; approval saves exactly these blocks. */
export interface WeeklyPlanningVNextShownPreview {
  previewId: string;
  graphRevision: number;
  blocks: WeeklyPlanDraftBlock[];
}

/** Machine state for choosing a bounded, state-aware notice after interpretation failures. */
export interface WeeklyPlanningVNextFailureRecovery {
  reason: Extract<WeeklyPlanningVNextInterpretation, { status: 'failed' }>['reason'];
  consecutiveCount: number;
}

export interface WeeklyPlanningVNextUnansweredQuestionStreak {
  questionKey: string;
  graphRevision: number;
  count: number;
}

export interface WeeklyPlanningVNextSessionCheckpoint {
  version: typeof WEEKLY_PLANNING_STABLE_V5_SESSION_STORAGE_VERSION;
  requiredCapabilities: readonly [typeof WEEKLY_PLANNING_VNEXT_SESSION_CAPABILITY];
  ownerId: string;
  weekStartDate: string;
  conversationId: string;
  vnext: {
    state: WeeklyPlanningVNextState;
    /** The question shown with the latest reply, and that reply's exact text (what the user saw). */
    presentedQuestion: (WeeklyPlanningVNextPresentedQuestion & { shownText: string }) | null;
    preview: WeeklyPlanningVNextShownPreview | null;
    /** The latest messages, for the renderer's conversational context only; never read as facts. */
    messages: WeeklyPlanningVNextMessage[];
    /** Absent after an accepted interpretation; old checkpoints have no failure history. */
    failureRecovery?: WeeklyPlanningVNextFailureRecovery;
    /** Absent in older checkpoints; only accepted empty readings advance this count. */
    unansweredQuestionStreak?: WeeklyPlanningVNextUnansweredQuestionStreak;
    /** Study records the user stated (#973), independent of plan facts and previews; absent means none. */
    actualRecords?: VNextActualRecord[];
    /** The one record question still open, so the next answer is read against it; absent means none. */
    pendingStudyRecordQuestion?: VNextStudyRecordQuestion;
    /** The learning-consultation advice and its reviews (#246). Absent means none; never a fact, a preview or a plan. */
    consultation?: ConsultationSessionState;
  };
  savedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function validEffortExtension(effort: VNextEffortEstimateFact): boolean {
  const labelOk = effort.unitLabel === null || typeof effort.unitLabel === 'string';
  const binding = effort.workBinding;
  const bindingOk = binding === null || (isRecord(binding)
    && hasExactKeys(binding, ['kind', 'workLineageId', 'boundAmount', 'boundBasisKey'])
    && (binding.kind === 'future_work' || binding.kind === 'observed_pace')
    && typeof binding.workLineageId === 'string'
    && typeof binding.boundAmount === 'number' && Number.isFinite(binding.boundAmount)
    && typeof binding.boundBasisKey === 'string');
  return labelOk && bindingOk && (binding === null || effort.kind === 'total_duration');
}

/**
 * A v1 checkpoint saved before study contexts carried an activity (#926, before 038d95d8) has none on
 * its contexts; that is the same meaning as a migrated V5 context — not stated — so it reads as 'unknown'.
 * Only an absent field is read this way; an invalid value still makes the checkpoint unreadable.
 */
function withStatedActivity(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.graph) || !Array.isArray(value.graph.studyContexts)) return value;
  return { ...value, graph: { ...value.graph, studyContexts: value.graph.studyContexts.map((context) =>
    (isRecord(context) && !('activityKind' in context) ? { ...context, activityKind: 'unknown' } : context)) } };
}

/** A deferral saved before deferrals carried an allocation (#926) let nothing be placed: 'none'. */
function withDeferralAllocation(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.deferrals)) return value;
  return { ...value, deferrals: value.deferrals.map((deferral) =>
    (isRecord(deferral) && !('allocation' in deferral) ? { ...deferral, allocation: 'none' } : deferral)) };
}

/** Older experimental checkpoints had no proposal flow; they contain no proposal decisions. */
function withLearningStrategyRecords(value: unknown): unknown {
  return isRecord(value) && !('learningStrategyProposalRecords' in value)
    ? { ...value, learningStrategyProposalRecords: [] } : value;
}

function validState(value: unknown, conversationId: string): value is WeeklyPlanningVNextState {
  if (!isRecord(value) || !hasExactKeys(value, ['version', 'graph', 'workRelations', 'deferrals', 'learningStrategyProposalRecords', 'draftGenerationIntent', 'optionalInvitationClosed',
    ...('pendingEventRegistrationTargetIds' in value ? ['pendingEventRegistrationTargetIds'] : [])])
    || typeof value.optionalInvitationClosed !== 'boolean'
    || typeof value.draftGenerationIntent !== 'string'
    || !['not_requested', 'assistant_suggested', 'user_authorized'].includes(value.draftGenerationIntent)
    || value.version !== WEEKLY_PLANNING_VNEXT_STATE_VERSION || !isRecord(value.graph)
    || !Array.isArray(value.workRelations) || !Array.isArray(value.deferrals)) return false;
  const graph = value.graph as unknown as WeeklyPlanningVNextState['graph'];
  if (!validateWeeklyPlanningFactGraphValueV5(graph).graph) return false;
  if (graph.workloads.some(workload => workload.amountBasis !== undefined && !isVNextAmountBasis(workload.amountBasis))) return false;
  if (graph.planningWindows.some(window => window.yearBasis !== undefined && !isVNextPlanningWindowYearBasis(window.yearBasis, true))) return false;
  // Expand the reader before any producer emits this state (#868). Local/unknown/wrong-kind
  // references cannot become registration authority; the graph retains superseded fact identity.
  const pendingTargets = value.pendingEventRegistrationTargetIds;
  if (pendingTargets !== undefined) {
    const knownTargets = new Set([...graph.tasks, ...graph.components].map(fact => fact.id));
    if (!Array.isArray(pendingTargets) || new Set(pendingTargets).size !== pendingTargets.length
      || !pendingTargets.every(id => typeof id === 'string' && knownTargets.has(id))) return false;
  }
  if (!Array.isArray(graph.effortEstimates) || !graph.effortEstimates.every(validEffortExtension)) return false;
  if (!graph.studyContexts.every((context) => (SEMANTIC_STUDY_ACTIVITY_KINDS_V5 as readonly unknown[]).includes(context.activityKind))) return false;
  const sources = [graph.tasks, graph.components, graph.workloads, graph.effortEstimates, graph.temporalConstraints,
    graph.planningWindows, graph.recurrences, graph.taskDateRules, graph.availabilityDeclarations, graph.relations, graph.constraintSourceRequests]
    .flat().map((fact) => fact.source.conversationId);
  if (sources.some((id) => id !== conversationId)) return false;
  const relationsOk = value.workRelations.every((relation) => isRecord(relation)
    && (relation.kind === 'same' || relation.kind === 'distinct')
    && Array.isArray(relation.lineageIds) && relation.lineageIds.length === 2
    && relation.lineageIds.every((id) => typeof id === 'string')
    && Number.isInteger(relation.createdRevision));
  const deferralsOk = value.deferrals.every((deferral) => isRecord(deferral)
    && typeof deferral.questionKey === 'string' && Number.isInteger(deferral.createdRevision)
    && (deferral.allocation === 'none' || deferral.allocation === 'provisional_timebox'));
  const recordsOk = Array.isArray(value.learningStrategyProposalRecords) && value.learningStrategyProposalRecords.every(record =>
    isRecord(record) && typeof record.id === 'string' && record.id.length > 0
    && ['spaced_memory_practice', 'calibrate_memory_pace'].includes(record.kind as string)
    && ['pending', 'accepted', 'rejected'].includes(record.status as string) && record.scope === 'week'
    && graph.tasks.some(task => task.id === record.taskId) && graph.workloads.some(workload => workload.id === record.workloadFactId)
    && isRecord(record.suggestedSessionMinutes) && typeof record.suggestedSessionMinutes.min === 'number'
    && Number.isFinite(record.suggestedSessionMinutes.min) && record.suggestedSessionMinutes.min > 0
    && typeof record.suggestedSessionMinutes.max === 'number' && Number.isFinite(record.suggestedSessionMinutes.max)
    && record.suggestedSessionMinutes.max >= record.suggestedSessionMinutes.min
    && (record.selectedSessionMinutes === null || record.selectedSessionMinutes === undefined
      || (typeof record.selectedSessionMinutes === 'number' && Number.isFinite(record.selectedSessionMinutes) && record.selectedSessionMinutes > 0))
    && Number.isInteger(record.createdRevision) && typeof record.proposedAtTurnId === 'string'
    && (record.decidedAtTurnId === null || typeof record.decidedAtTurnId === 'string'));
  return relationsOk && deferralsOk && recordsOk;
}

function validPreview(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !hasExactKeys(value, ['previewId', 'graphRevision', 'blocks'])
    || typeof value.previewId !== 'string' || !Number.isInteger(value.graphRevision)
    || !Array.isArray(value.blocks) || value.blocks.length === 0) return false;
  return value.blocks.every((block) => {
    if (!isRecord(block) || typeof block.id !== 'string' || !isRecord(block.behaviorMetadata)) return false;
    const metadata = block.behaviorMetadata.previewMetadata;
    return isRecord(metadata) && metadata.previewId === value.previewId && metadata.stateRevision === value.graphRevision;
  });
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function validActualRecords(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every((record) => {
    const ok = isRecord(record) && hasExactKeys(record, ['id', 'occurrenceDate', 'subject', 'minutes', 'status'])
      && typeof record.id === 'string' && record.id.length > 0 && !ids.has(record.id)
      && typeof record.occurrenceDate === 'string' && ISO_DAY.test(record.occurrenceDate)
      && typeof record.subject === 'string' && record.subject.trim().length > 0
      && Number.isInteger(record.minutes) && (record.minutes as number) >= 1 && (record.minutes as number) <= 1439
      && (record.status === 'pending' || record.status === 'saved');
    if (ok) ids.add((record as { id: string }).id);
    return ok;
  });
}
function validStudyRecordQuestion(value: unknown): boolean {
  return value === undefined || (isRecord(value) && hasExactKeys(value, ['reason', 'label'])
    && (VNEXT_STUDY_RECORD_QUESTION_REASONS as readonly unknown[]).includes(value.reason)
    && (value.label === null || typeof value.label === 'string'));
}

function validMessages(value: unknown): boolean {
  return Array.isArray(value) && value.length <= VNEXT_RECENT_MESSAGE_LIMIT && value.every((message) => isRecord(message)
    && hasExactKeys(message, ['role', 'content']) && (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string');
}

function validFailureRecovery(value: unknown): boolean {
  return value === undefined || (isRecord(value) && hasExactKeys(value, ['reason', 'consecutiveCount'])
    && ['provider_error', 'unparseable', 'rejected_after_repair'].includes(value.reason as string)
    && Number.isSafeInteger(value.consecutiveCount) && (value.consecutiveCount as number) >= 1);
}

function validUnansweredQuestionStreak(value: unknown): boolean {
  return value === undefined || (isRecord(value)
    && hasExactKeys(value, ['questionKey', 'graphRevision', 'count'])
    && typeof value.questionKey === 'string' && value.questionKey.length > 0
    && Number.isSafeInteger(value.graphRevision) && (value.graphRevision as number) >= 0
    && Number.isSafeInteger(value.count) && (value.count as number) >= 1);
}

export type WeeklyPlanningVNextCheckpointSerialization =
  | { status: 'serialized'; raw: string }
  | { status: 'invalid_consultation' }
  | { status: 'too_large' };

export function trySerializeWeeklyPlanningVNextSessionCheckpoint(
  checkpoint: Omit<WeeklyPlanningVNextSessionCheckpoint, 'version' | 'requiredCapabilities'>,
): WeeklyPlanningVNextCheckpointSerialization {
  const envelope: WeeklyPlanningVNextSessionCheckpoint = {
    version: WEEKLY_PLANNING_STABLE_V5_SESSION_STORAGE_VERSION,
    requiredCapabilities: [WEEKLY_PLANNING_VNEXT_SESSION_CAPABILITY],
    ...checkpoint,
  };
  // A writer never produces bytes its own reader refuses: an invalid consultation (e.g. a proposal over the size bound)
  // is not written. Advice callers distinguish this from a checkpoint over the total size limit.
  if (envelope.vnext.consultation !== undefined && !validateConsultationSessionState(envelope.vnext.consultation,
    { ownerId: envelope.ownerId, conversationId: envelope.conversationId }).ok) return { status: 'invalid_consultation' };
  const raw = JSON.stringify(envelope);
  return new TextEncoder().encode(raw).byteLength <= MAX_CHECKPOINT_BYTES
    ? { status: 'serialized', raw } : { status: 'too_large' };
}

export function serializeWeeklyPlanningVNextSessionCheckpoint(
  checkpoint: Omit<WeeklyPlanningVNextSessionCheckpoint, 'version' | 'requiredCapabilities'>,
): string | null {
  const result = trySerializeWeeklyPlanningVNextSessionCheckpoint(checkpoint);
  return result.status === 'serialized' ? result.raw : null;
}

export function parseWeeklyPlanningVNextSessionCheckpoint(params: {
  raw: string;
  ownerId: string;
  weekStartDate: string;
}): WeeklyPlanningVNextSessionCheckpoint | null {
  if (new TextEncoder().encode(params.raw).byteLength > MAX_CHECKPOINT_BYTES) return null;
  try {
    const value: unknown = JSON.parse(params.raw);
    if (!isRecord(value)
      || !hasExactKeys(value, ['version', 'requiredCapabilities', 'ownerId', 'weekStartDate', 'conversationId', 'vnext', 'savedAt'])
      || value.version !== WEEKLY_PLANNING_STABLE_V5_SESSION_STORAGE_VERSION
      || !Array.isArray(value.requiredCapabilities) || value.requiredCapabilities.length !== 1
      || value.requiredCapabilities[0] !== WEEKLY_PLANNING_VNEXT_SESSION_CAPABILITY
      || value.ownerId !== params.ownerId || value.weekStartDate !== params.weekStartDate
      || typeof value.conversationId !== 'string' || !value.conversationId.trim()
      || typeof value.savedAt !== 'string' || !Number.isFinite(Date.parse(value.savedAt))
      || !isRecord(value.vnext) || !hasExactKeys(value.vnext, [
        'state', 'presentedQuestion', 'preview', 'messages',
        ...('failureRecovery' in value.vnext ? ['failureRecovery'] : []),
        ...('unansweredQuestionStreak' in value.vnext ? ['unansweredQuestionStreak'] : []),
        ...('actualRecords' in value.vnext ? ['actualRecords'] : []),
        ...('pendingStudyRecordQuestion' in value.vnext ? ['pendingStudyRecordQuestion'] : []),
        ...('consultation' in value.vnext ? ['consultation'] : []),
      ]) || !validFailureRecovery(value.vnext.failureRecovery)
      || !validUnansweredQuestionStreak(value.vnext.unansweredQuestionStreak)
      || !validActualRecords(value.vnext.actualRecords)
      || !validStudyRecordQuestion(value.vnext.pendingStudyRecordQuestion)
      || (value.vnext.consultation !== undefined && !validateConsultationSessionState(value.vnext.consultation,
        { ownerId: params.ownerId, conversationId: value.conversationId }).ok)) return null;
    // Earlier experimental previews were automatic and carry no evidence of permission. Keep
    // facts and raw storage, but invalidate that derived preview; only a new request can replace it.
    const missingAuthorization = isRecord(value.vnext.state) && !('draftGenerationIntent' in value.vnext.state);
    const upgraded = missingAuthorization ? { ...value.vnext.state as Record<string, unknown>, draftGenerationIntent: 'not_requested' } : value.vnext.state;
    const withInvitation = isRecord(upgraded) && !('optionalInvitationClosed' in upgraded)
      ? { ...upgraded, optionalInvitationClosed: false } : upgraded;
    const state = withLearningStrategyRecords(withDeferralAllocation(withStatedActivity(withInvitation)));
    if (!validState(state, value.conversationId) || !validPreview(value.vnext.preview)
      || !validMessages(value.vnext.messages)) return null;
    const presented = value.vnext.presentedQuestion;
    if (presented !== null && !(isRecord(presented) && hasExactKeys(presented, ['questionKey', 'graphRevision', 'shownText'])
      && typeof presented.questionKey === 'string' && Number.isInteger(presented.graphRevision)
      && typeof presented.shownText === 'string')) return null;
    return { ...value, vnext: { ...value.vnext, state, preview: missingAuthorization ? null : value.vnext.preview } } as unknown as WeeklyPlanningVNextSessionCheckpoint;
  } catch {
    return null;
  }
}

/**
 * Converts a saved Stable V5 graph to VNext state without touching the input.
 * The revision moves forward by one, so previews and presented questions made
 * against the V5 graph fail the existing revision checks and are made again.
 * A relative planning window whose range V5 accepted (its grounding record) is
 * stored with that range, as VNext stores a window when it is stated, so it does
 * not move on a later day; without a record it stays as V5 would read it.
 */
export function migrateWeeklyPlanningV5GraphToVNextSession(
  v5Graph: WeeklyPlanningFactGraphV5,
  groundingRecords: readonly WeeklyPlanningGroundingRecord[] = [],
  draftGenerationIntent: PlanningDraftGenerationIntent = 'not_requested',
): {
  state: WeeklyPlanningVNextState;
  notes: WeeklyPlanningVNextAdapterNote[];
} {
  const { state, notes } = adaptWeeklyPlanningV5GraphToVNext(v5Graph);
  const planningWindows = state.graph.planningWindows.map((window) => {
    const frozen = window.start === null && window.end === null
      ? frozenGroundingRange({ windowId: window.id, groundingRecords }) : null;
    return frozen ? { ...window, kind: 'absolute' as const, value: `${frozen.startDate}/${frozen.endDate}`,
      start: frozen.startDate, end: frozen.endDate } : window;
  });
  return {
    state: { ...state, draftGenerationIntent, graph: { ...state.graph, planningWindows, revision: v5Graph.revision + 1 } },
    notes,
  };
}
