import { createReadyPlannerDataAvailability } from '../testUtils/plannerDataAvailabilityTest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { getAiConfig, getCloudflareAiProxyUrl } from '../../../lib/aiConfig';
import { resetOpenAiCompatibleRequestMetricsForTest, takeOpenAiCompatibleRequestMetrics } from '../../../services/ai/openAiCompatibleClientMetrics';
import { createTextOnlyRendererMessages, textOnlyRendererClient } from './__tests__/weeklyPlanningRendererOutput';
import { createOpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClient';
import type { OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';
import {
  resetUserPlanningContextRuntimeForTestV1,
} from '../../userPlanningContext/userPlanningContextSpace';
import {
  bindWeeklyPlanningStableV5RuntimeSessionScope,
  getWeeklyPlanningStableV5RuntimeSession,
  resetWeeklyPlanningStableV5RuntimeSessionsForTest,
} from '../application/weeklyPlanningStableV5RuntimeSession';
import { weeklyPlanningTurnRuntimeGateway } from '../application/weeklyPlanningTurnRuntimeGateway';
import { weeklyPlanningTurnStagingLifecycle } from '../application/weeklyPlanningTurnSideEffects';
import {
  submitWeeklyPlanningApplicationTurn,
  type WeeklyPlanningTurnApplicationServices,
} from '../application/weeklyPlanningTurnApplication';
import { clearWeeklyPlanningSessionRuntime } from '../planning/weeklyPlanningSessionRuntime';
import {
  resetWeeklyPlanningStableV5DebugTraceForTest,
  takeWeeklyPlanningStableV5DebugTrace,
} from '../trace/weeklyPlanningStableV5DebugTrace';
import type { PlanningState, WeeklyPlanningAction } from '../types';
import {
  createWeeklyPlanningControllerSession,
  submitWeeklyPlanningControlledTurn,
} from '../weeklyPlanningTurnController';
import type { WeeklyPlanningTurnExecutionResult } from '../weeklyPlanningTurnExecutor';
import type { WeeklyPlanningTurnFailure } from '../weeklyPlanningTurnExecutionTypes';
import { createInitialPlanningState, weeklyPlanningReducer } from '../weeklyPlanningReducer';
import {
  createWeeklyPlanningActiveSchedulerGraphViewV5,
} from '../semantic/weeklyPlanningActiveSchedulerGraphViewV5';
import {
  createWeeklyPlanningPlacementGraphViewV5,
} from '../semantic/weeklyPlanningPlacementGraphViewV5';
import {
  compileGenericSchedulerInput,
} from '../semantic/weeklyPlanningGenericSchedulerInput';
import { resolveWeeklyPlanningAvailabilityWithFullDayRules } from '../semantic/weeklyPlanningAvailabilityFullDayAdapter';
import { createWeeklyPlanningAvailabilityResolverGraphV5 } from '../semantic/weeklyPlanningSchedulerAvailabilityProjectionV5';
import { resolveWeeklyPlanningDateExpressionsV5 } from '../semantic/weeklyPlanningResolvedDateExpressionsV5';
import { resolveWeeklyPlanningTaskCommitmentsWithDateRules } from '../semantic/weeklyPlanningTaskCommitmentDateRuleAdapter';
import type { AvailabilityWindowFact } from '../semantic/weeklyPlanningAvailabilityResolver';
import type { TaskCommitmentReservation } from '../semantic/weeklyPlanningTaskCommitmentResolver';
import {
  scheduleWeeklyPlanningStableV5Preview,
} from '../semantic/weeklyPlanningStableV5PreviewScheduler';
import type { WeeklyPlanningFactGraphV5 } from '../semantic/weeklyPlanningFactGraphV5';
import { createEmptyWeeklyPlanningFactGraphV5 } from '../semantic/weeklyPlanningFactGraphV5';
import {
  readWeeklyPlanningVNextExperimentalSession,
  submitWeeklyPlanningVNextExperimentalTurn,
  type WeeklyPlanningVNextExperimentalPorts,
  type WeeklyPlanningVNextExperimentalScope,
  type WeeklyPlanningVNextExperimentalTurn,
} from '../vnext/application/weeklyPlanningVNextExperimentalSession';
import { projectWeeklyPlanningVNext } from '../vnext/projection/weeklyPlanningVNextProjection';
import type { WeeklyPlanningVNextInterpretationInput } from '../vnext/weeklyPlanningVNextInterpretationContract';
import type { VNextTurnDelta } from '../vnext/weeklyPlanningVNextTypes';
import { applyWeeklyPlanningVNextTurn, createEmptyWeeklyPlanningVNextState } from '../vnext/semantic/weeklyPlanningVNextTransaction';
import { decodeVNextProviderOutput } from '../vnext/semantic/weeklyPlanningVNextProviderSchema';
import { createWeeklyPlanningVNextProviderInterpreter } from '../vnext/semantic/weeklyPlanningVNextProvider';
import { createWeeklyPlanningStableV5DialogueRendererCore } from '../vnext/weeklyPlanningVNextV5Boundary';
import type {
  RealApiConversation,
  RealApiConversationTurn,
  RealApiWorkRole,
  RealApiWorkUnit,
  RealApiTurnOracle,
  RealApiWorkloadOracle,
} from './vnextRealApiConversations';
import { vnextRealApiConversations } from './vnextRealApiConversations';
import { compareRealApiDateMeaning } from './vnextRealApiDateOracle';
import { createWeeklyPlanningTurnRequestContext } from '../application/weeklyPlanningTemporalContext';

const shouldRun = process.env.WEEKLY_PLANNING_ISSUE156_REAL_API === '1';
const outputDir = process.env.WEEKLY_PLANNING_ISSUE156_OUTPUT_DIR ?? 'artifacts/issue156-real-api';
const artifactDir = `${outputDir}/vnext-comparison`;
const weekStartDate = '2026-11-02';
function clockFor(conversation: RealApiConversation) {
  return conversation.clock ?? { currentDate: weekStartDate, weekStartDate, planningEndDate: '2026-11-08' };
}
function contextFor(conversation: RealApiConversation) {
  const clock = clockFor(conversation);
  return { currentDate: clock.currentDate, planningStartDate: clock.weekStartDate,
    planningEndDate: clock.planningEndDate,
    defaultPlanningHorizon: { startDate: clock.weekStartDate, endDate: clock.planningEndDate },
    timeZone: 'Asia/Tokyo', weekStartsOn: 'monday' as const };
}

interface ObservedWorkload {
  factId: string;
  taskId: string;
  role: RealApiWorkRole;
  amount: number;
  unitCode: RealApiWorkUnit;
  unitLabel: string;
  perOccurrence: boolean;
  periodExpression: string | null;
}

interface ObservedEffort {
  factId: string;
  taskId: string;
  kind: string;
  minutes: number;
  unitCode: string | null;
  unitLabel: string | null;
  forRole: RealApiWorkRole | 'task';
  bindingKind?: string | null;
  precision?: string | null;
}

interface ObservedTemporal {
  taskId: string;
  kind: string;
  dateExpression: string | null;
  constraintLevel: string;
  startTime: string | null;
  endTime: string | null;
}

interface ObservedFacts {
  taskIds: string[];
  workloads: ObservedWorkload[];
  efforts: ObservedEffort[];
  temporal: ObservedTemporal[];
}

interface ObservedConversationActReading {
  semanticCall: number;
  status: 'decoded' | 'rejected' | 'unparseable' | 'missing_response';
  conversationActs: Array<{ kind: string; targetRef: unknown }> | null;
}

interface ObservedDraftCandidate {
  source: string;
  title: string;
  taskId: string | null;
  date: string;
  startTime: string;
  endTime: string;
  approvalStatus: string;
}

interface ObservedQuestionWork {
  taskId: string;
  amount: number;
  unitCode: RealApiWorkUnit;
  unitLabel: string;
}

type ChatCompletionRequest = Parameters<OpenAiCompatibleClient['createChatCompletion']>[0];
interface RawProviderCallObservation {
  request: Pick<ChatCompletionRequest, 'messages' | 'responseFormat' | 'purpose' | 'temperature' | 'maxCompletionTokens'>;
  rawResponseText?: string;
  /** The shared client returns content text only, so the HTTP finish/usage envelope is unavailable here. */
  finishReason: null;
  usage: null;
  latencyMs: number | null;
  transportFailure?: true;
}

function captureProviderCalls(client: OpenAiCompatibleClient, calls: () => RawProviderCallObservation[]): OpenAiCompatibleClient {
  return {
    semanticCensusEnabled: client.semanticCensusEnabled,
    semanticCensusObserver: client.semanticCensusObserver,
    async createChatCompletion(request) {
      const observation: RawProviderCallObservation = {
        request: {
          messages: structuredClone(request.messages),
          responseFormat: request.responseFormat ? structuredClone(request.responseFormat) : undefined,
          purpose: request.purpose,
          temperature: request.temperature,
          maxCompletionTokens: request.maxCompletionTokens,
        },
        finishReason: null,
        usage: null,
        latencyMs: null,
      };
      calls().push(observation);
      const startedAt = performance.now();
      try {
        observation.rawResponseText = await client.createChatCompletion(request);
        observation.latencyMs = Math.round(performance.now() - startedAt);
        return observation.rawResponseText;
      } catch (cause) {
        observation.latencyMs = Math.round(performance.now() - startedAt);
        observation.transportFailure = true;
        throw cause;
      }
    },
  };
}

interface V5TurnObservation {
  turn: number;
  status: 'pass' | 'fail' | 'not_reached' | 'out_of_scope';
  userText: string;
  inVNextScope: boolean;
  accepted: boolean | null;
  error: string | null;
  rawProviderCalls: RawProviderCallObservation[];
  failureDetail?: {
    failure: WeeklyPlanningTurnFailure | null;
    candidateCommitRejectionReason: WeeklyPlanningTurnExecutionResult['candidateCommitRejectionReason'] | null;
    responseSource: WeeklyPlanningTurnExecutionResult['responseSource'] | null;
    debugTraceEvents: unknown[];
  };
  questionCode: string | null;
  taskIds: string[];
  workloads: ObservedWorkload[];
  efforts: ObservedEffort[];
  temporal: Array<{ taskId: string; kind: string; dateExpression: string | null; constraintLevel: string; startTime: string | null; endTime: string | null }>;
  schedulerStatus: string | null;
  workMinutes: number | null;
  workEstimateBases: Array<string | null>;
  previewMinutes: number | null;
  aiCalls: number;
  rendererCalls: number;
  latencyMs: number | null;
  clarificationCount: number;
  wrongAcceptance: boolean;
  wrongRejection: boolean;
  repeatedQuestionCount: number;
  oracleDifferences: string[];
  optionalInvitationKind: 'optional' | 'required' | 'none';
  conversationActKinds: string[];
  communicationStatusReason: string | null;
  optionalInvitationClosed: boolean;
  finalCandidateCount: number;
  saveWritesBeforeApproval: number;
}

interface VNextTurnObservation extends V5TurnObservation {
  outcome: string;
  repairs: number;
  interpretation: WeeklyPlanningVNextExperimentalTurn['interpretation'];
  transactionErrors: WeeklyPlanningVNextExperimentalTurn['errors'];
  appliedDelta: WeeklyPlanningVNextExperimentalTurn['appliedDelta'];
  previewBlockedBy: string[];
  deferredQuestionCodes: string[];
  questionForWork: ObservedQuestionWork | null;
  shownReply: string | null;
  typedQuestion: WeeklyPlanningVNextExperimentalTurn['question'];
  presentedText: string | null;
  presentedQuestion: WeeklyPlanningVNextInterpretationInput['presentedQuestion'];
  replySource: WeeklyPlanningVNextExperimentalTurn['replySource'] | null;
  conversationActReadings: ObservedConversationActReading[];
  finalCandidates: ObservedDraftCandidate[];
  saveWritesBeforeApproval: number;
}

interface ConversationObservation {
  id: string;
  source: string;
  description: string;
  turns: V5TurnObservation[];
  error: string | null;
}

interface VNextConversationObservation extends Omit<ConversationObservation, 'turns'> {
  turns: VNextTurnObservation[];
}

function createStore(initialState: PlanningState) {
  let state = structuredClone(initialState);
  return {
    getState: () => state,
    dispatch(action: WeeklyPlanningAction): PlanningState {
      state = weeklyPlanningReducer(state, action);
      return state;
    },
  };
}

function currentFactId(graph: WeeklyPlanningFactGraphV5, factId: string): string {
  let current = factId;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const next = graph.factLifecycles.find((entry) => entry.factId === current)?.supersededByFactId;
    if (!next) break;
    current = next;
  }
  return current;
}

function activeIds(graph: WeeklyPlanningFactGraphV5): Set<string> {
  return new Set(graph.factLifecycles.filter((entry) => entry.status === 'active').map((entry) => entry.factId));
}

function questionCode(questionContext: unknown): string | null {
  if (typeof questionContext !== 'object' || questionContext === null) return null;
  const targetSlot = (questionContext as Record<string, unknown>).targetSlot;
  if (typeof targetSlot !== 'string') return null;
  return targetSlot.startsWith('stable_v5:') ? targetSlot.slice('stable_v5:'.length) : targetSlot;
}

function presentedV5QuestionCode(questionContext: unknown): string | null {
  if (typeof questionContext !== 'object' || questionContext === null
    || !('presentation' in questionContext) || !questionContext.presentation) return null;
  return questionCode(questionContext);
}

function observedFacts(graph: WeeklyPlanningFactGraphV5): ObservedFacts {
  const active = activeIds(graph);
  const taskIds = graph.tasks.filter((fact) => active.has(fact.id)).map((fact) => fact.id);
  const workloads = graph.workloads.filter((fact) => active.has(fact.id)).map((fact) => ({
    factId: fact.id, taskId: fact.taskId, role: fact.quantityRole, amount: fact.amount,
    unitCode: fact.unitCode, unitLabel: fact.unitLabel, perOccurrence: fact.perOccurrence,
    periodExpression: fact.periodExpression,
  }));
  const workloadById = new Map(workloads.map((fact) => [fact.factId, fact]));
  const efforts = graph.effortEstimates.filter((fact) => active.has(fact.id)).map((fact) => {
    const targetId = currentFactId(graph, fact.targetFactId);
    const extension = fact as typeof fact & { unitLabel?: string | null; workBinding?: { kind: string } | null };
    const binding = extension.workBinding;
    const forRole: RealApiWorkRole | 'task' = workloadById.get(targetId)?.role
      ?? (binding?.kind === 'observed_pace' ? 'completed'
        : binding?.kind === 'future_work' ? 'remaining' : 'task');
    return {
      factId: fact.id, taskId: fact.taskId, kind: fact.kind, minutes: fact.minutes,
      unitCode: fact.unitCode, unitLabel: extension.unitLabel ?? null,
      forRole,
      bindingKind: binding?.kind ?? null,
      precision: (fact as typeof fact & { precision?: string }).precision ?? null,
    };
  });
  const temporal = graph.temporalConstraints.filter((fact) => active.has(fact.id)).map((fact) => ({
    taskId: fact.taskId, kind: fact.kind, dateExpression: fact.dateExpression,
    constraintLevel: fact.constraintLevel, startTime: fact.startTime, endTime: fact.endTime,
  }));
  return { taskIds, workloads, efforts, temporal };
}

function previewMinutes(graph: WeeklyPlanningFactGraphV5, conversation: RealApiConversation): { status: string; minutes: number | null; workMinutes: number | null; workEstimateBases: Array<string | null> } {
  const clock = clockFor(conversation);
  const placementGraph = createWeeklyPlanningPlacementGraphViewV5(graph);
  const activeGraph = createWeeklyPlanningActiveSchedulerGraphViewV5(graph);
  const compiled = compileGenericSchedulerInput({ graph: activeGraph, context: { ownerId: 'vnext-real-api', ...contextFor(conversation) } });
  if (compiled.status !== 'ready' || !compiled.input) return { status: compiled.status, minutes: null, workMinutes: null, workEstimateBases: [] };
  const preview = scheduleWeeklyPlanningStableV5Preview({
    input: compiled.input,
    graph: placementGraph,
    notBefore: { date: clock.currentDate, time: '09:00' },
  });
  if (preview.status !== 'ready') return { status: preview.status, minutes: null, workMinutes: null, workEstimateBases: [] };
  const estimates = compiled.input.movableWorkItems.map((item) => item.baseEstimatedMinutes);
  const workEstimateBases = compiled.input.movableWorkItems.map((item) => item.estimateBasis ?? null);
  const workMinutes = estimates.length > 0 && estimates.every((minutes) => typeof minutes === 'number')
    ? estimates.reduce((sum, minutes) => sum + (minutes ?? 0), 0) : null;
  return { status: preview.status, minutes: preview.candidates.reduce((sum, candidate) => sum + candidate.durationMinutes, 0), workMinutes, workEstimateBases };
}

function sameUnitIdentity(
  actual: { unitCode: string | null; unitLabel: string | null },
  expected: { unitCode: string | null; unitLabel: string | null },
  expectedTask?: string,
): boolean {
  if (actual.unitCode === expected.unitCode) {
    if (expected.unitCode === 'custom') return actual.unitLabel === expected.unitLabel;
    return actual.unitLabel === null || actual.unitLabel === '' || actual.unitLabel === actual.unitCode
      || expected.unitLabel === null || expected.unitLabel === actual.unitLabel;
  }
  // These corpus cases have equivalent closed and custom encodings. The task
  // and stated label constrain each alias; unrelated custom-unit changes fail.
  const aliases: Record<string, Record<string, string[]>> = {
    vocabulary: { 'custom:個': ['word:word', 'word:単語', 'word:個'] },
    math: { 'custom:問': ['problem:problem', 'problem:問題', 'problem:問'] },
    questions: { 'custom:問': ['problem:problem', 'problem:問題', 'problem:問'] },
    slides: { 'custom:枚': ['page:page', 'page:ページ', 'page:枚'] },
  };
  const expectedKey = `${expected.unitCode}:${expected.unitLabel ?? ''}`;
  return expectedTask !== undefined && (aliases[expectedTask]?.[expectedKey] ?? []).includes(`${actual.unitCode}:${actual.unitLabel ?? ''}`);
}

function effortUnitMatchesWork(fact: ObservedEffort, work: ObservedWorkload, task: string): boolean {
  if (fact.unitCode !== work.unitCode) return false;
  if (fact.unitLabel === null || fact.unitLabel === '') return true;
  return sameUnitIdentity(fact, work, task);
}

function matchWorkloads(actual: readonly ObservedWorkload[], expected: readonly RealApiWorkloadOracle[]): { matched: boolean; pairs: Array<[RealApiWorkloadOracle, ObservedWorkload | null]> } {
  const remaining = [...actual];
  const pairs: Array<[RealApiWorkloadOracle, ObservedWorkload | null]> = [];
  for (const wanted of expected) {
    const index = remaining.findIndex((fact) => fact.role === wanted.role && fact.amount === wanted.amount
      && sameUnitIdentity(fact, wanted, wanted.task)
      && (wanted.perOccurrence === undefined || fact.perOccurrence === wanted.perOccurrence)
      && (wanted.periodExpression === undefined || fact.periodExpression === wanted.periodExpression));
    if (index < 0) {
      pairs.push([wanted, null]);
      continue;
    }
    pairs.push([wanted, remaining[index]]);
    remaining.splice(index, 1);
  }
  return {
    matched: pairs.length === expected.length && pairs.every(([, fact]) => fact !== null) && remaining.length === 0,
    pairs,
  };
}

function matchOracleWorkloads(observed: readonly ObservedWorkload[], oracle: RealApiTurnOracle) {
  const candidates = [oracle.workloads, ...(oracle.workloadAlternatives ?? [])];
  const matches = candidates.map((candidate) => matchWorkloads(observed, candidate));
  return matches.find((match) => match.matched) ?? matches[0];
}

function compareAcceptedDateMeaning(graph: WeeklyPlanningFactGraphV5, conversation: RealApiConversation, oracle: RealApiTurnOracle): string[] {
  if (!oracle.dateMeaning) return [];
  const clock = clockFor(conversation);
  const taskIdsByKey = new Map<string, string>();
  for (const [expected, actual] of matchOracleWorkloads(observedFacts(graph).workloads, oracle).pairs) {
    if (actual) taskIdsByKey.set(expected.task, actual.taskId);
  }
  return compareRealApiDateMeaning({ graph, oracle: oracle.dateMeaning, taskIdsByKey,
    requestContext: createWeeklyPlanningTurnRequestContext({ startedAtIso: `${clock.currentDate}T00:00:00.000Z`, timeZone: 'Asia/Tokyo', weekStartsOn: 'monday' }) });
}

function effortMatchesOracle(
  fact: ObservedEffort,
  wanted: RealApiTurnOracle['efforts'][number],
  boundWork: ObservedWorkload,
  observed: ObservedFacts,
  projectedBoundWork: ObservedWorkload | undefined,
): boolean {
  if (fact.kind !== wanted.kind || fact.minutes !== wanted.minutes || fact.taskId !== boundWork.taskId) return false;
  const sameSpecificRole = fact.forRole === wanted.forRole;
  const sameTaskBinding = fact.forRole === 'task'
    && observed.workloads.filter((work) => work.taskId === boundWork.taskId
      && ['remaining', 'target', 'declared'].includes(work.role)).length === 1;
  const sameProjectedWorkBinding = projectedBoundWork?.taskId === fact.taskId
    && (fact.forRole === 'scope_total' || fact.bindingKind === 'future_work');
  if (!sameSpecificRole && !sameTaskBinding && !sameProjectedWorkBinding) return false;
  if (wanted.kind === 'duration_per_unit') {
    return effortUnitMatchesWork(fact, boundWork, wanted.task) && sameUnitIdentity(boundWork, wanted, wanted.task);
  }
  // V5 stores total/session estimates in minutes; null means “not per workload
  // unit”, not “the stored unit code must be null”.
  return fact.unitCode === null || fact.unitCode === 'minute';
}

function effortIsBoundToWork(
  fact: ObservedEffort,
  work: ObservedWorkload,
  observed: ObservedFacts,
  projectedBoundWork: ObservedWorkload | undefined,
  task: string,
): boolean {
  if (fact.taskId !== work.taskId) return false;
  const bindingMatches = fact.forRole === work.role
    || (fact.forRole === 'task' && observed.workloads.filter((candidate) => candidate.taskId === work.taskId
      && ['remaining', 'target', 'declared'].includes(candidate.role)).length === 1)
    || (projectedBoundWork?.taskId === fact.taskId
      && (fact.forRole === 'scope_total' || fact.bindingKind === 'future_work'));
  if (!bindingMatches) return false;
  if (fact.kind === 'duration_per_unit') return effortUnitMatchesWork(fact, work, task);
  return fact.unitCode === null || fact.unitCode === 'minute';
}

interface OracleObservationContext {
  questionForWork?: ObservedQuestionWork | null;
  deferredQuestionCodes?: readonly string[];
  checkQuestionForWork?: boolean;
  /** The VNext reading's study records (dateExpression is the absolute date); absent means none were read. */
  studyRecords?: readonly { dateExpression: string; subject: string; minutes: number }[];
}

function compareStudyRecords(
  expected: NonNullable<RealApiTurnOracle['studyRecords']>,
  observed: NonNullable<OracleObservationContext['studyRecords']>,
): string[] {
  const key = (date: string, subject: string, minutes: number) => `${date}|${subject}|${minutes}`;
  const wanted = expected.map(record => key(record.date, record.subject, record.minutes)).sort();
  const seen = observed.map(record => key(record.dateExpression, record.subject, record.minutes)).sort();
  return JSON.stringify(wanted) === JSON.stringify(seen)
    ? [] : [`study records differ expected=${wanted.join(',') || 'none'} observed=${seen.join(',') || 'none'}`];
}

function isExpectedQuestionDeferred(
  oracle: RealApiTurnOracle,
  question: string | null,
  deferredQuestionCodes: readonly string[] = [],
): boolean {
  return oracle.allowQuestionDeferral === true
    && question === null
    && oracle.questionCode !== null
    && deferredQuestionCodes.includes(oracle.questionCode);
}

/**
 * The product invariant of a reply that must not become the asked answer (see RealApiAnswerGuardOracle). State and question
 * only, never wording: a forbidden effort on the asked task, a dropped question without an answer, or a part for another
 * work attached to the asked one all differ; a genuine acceptance (an effort other than the forbidden ones) does not.
 */
function compareAnswerGuard(observed: ObservedFacts, question: string | null, guard: NonNullable<RealApiTurnOracle['answerGuard']>,
  pairs: Array<[RealApiWorkloadOracle, ObservedWorkload | null]>, deferredQuestionCodes: readonly string[] = []): string[] {
  const asked = pairs.find(([expected]) => expected.task === guard.askedTask)?.[1];
  if (!asked) return [`asked work ${guard.askedTask} missing`];
  const differences: string[] = [];
  const onAsked = observed.efforts.filter((fact) => fact.taskId === asked.taskId);
  for (const forbidden of guard.forbiddenEfforts) {
    if (onAsked.some((fact) => fact.kind === forbidden.kind && fact.minutes === forbidden.minutes
      && (forbidden.precision === undefined || fact.precision === forbidden.precision)
      && (forbidden.kind !== 'duration_per_unit' || effortUnitMatchesWork(fact, asked, guard.askedTask)))) {
      differences.push(`forbidden effort accepted for ${guard.askedTask}: ${forbidden.kind}/${forbidden.minutes}${forbidden.precision ? `/${forbidden.precision}` : ''}`);
    }
  }
  const answered = observed.efforts.some((fact) => effortIsBoundToWork(fact, asked, observed, undefined, guard.askedTask));
  const kept = question === 'missing_effort_estimate' || (question === null && deferredQuestionCodes.includes('missing_effort_estimate'));
  if (question !== null && question !== 'missing_effort_estimate') differences.push(`question changed to ${question}`);
  if (!kept && question === null && !answered) differences.push('question dropped without an answer');
  if (guard.requiredTemporal) {
    const owner = pairs.find(([expected]) => expected.task === guard.requiredTemporal!.task)?.[1];
    const { kind, dateExpression } = guard.requiredTemporal;
    if (!owner || !observed.temporal.some((fact) => fact.taskId === owner.taskId && fact.kind === kind && fact.dateExpression === dateExpression)) {
      differences.push(`temporal missing on ${guard.requiredTemporal.task}: ${kind}/${dateExpression}`);
    }
    if (observed.temporal.some((fact) => fact.taskId === asked.taskId && fact.kind === kind)) {
      differences.push(`${kind} attached to the asked work ${guard.askedTask}`);
    }
  }
  return differences;
}

function compareTypedOracle(observed: ReturnType<typeof observedFacts>, question: string | null, workMinutes: number | null,
  oracle: RealApiTurnOracle, projectedWorkloads: readonly ObservedWorkload[] = [],
  workEstimateBases: readonly (string | null)[] = [], observationContext: OracleObservationContext = {}): string[] {
  if (!oracle.inVNextScope) return [];
  const differences: string[] = [];
  const workloads = matchOracleWorkloads(observed.workloads, oracle);
  if (!workloads.matched) differences.push('workloads differ');
  if (oracle.studyRecords) differences.push(...compareStudyRecords(oracle.studyRecords, observationContext.studyRecords ?? []));
  if (oracle.expectedTaskCount !== undefined && observed.taskIds.length !== oracle.expectedTaskCount) {
    differences.push(`task count expected=${oracle.expectedTaskCount} observed=${observed.taskIds.length}`);
  }
  if (oracle.projectedWorkloads && !matchWorkloads(projectedWorkloads, oracle.projectedWorkloads).matched) {
    differences.push('projected workloads differ');
  }
  for (const [leftIndex, rightIndex] of oracle.distinctWorkloadPairs ?? []) {
    const left = workloads.pairs[leftIndex]?.[1];
    const right = workloads.pairs[rightIndex]?.[1];
    if (!left || !right || left.taskId === right.taskId) differences.push(`work owner identity not distinct at ${leftIndex}/${rightIndex}`);
  }
  for (const [leftIndex, rightIndex] of oracle.sameWorkloadPairs ?? []) {
    const left = workloads.pairs[leftIndex]?.[1];
    const right = workloads.pairs[rightIndex]?.[1];
    if (!left || !right || left.taskId !== right.taskId) differences.push(`work owner identity differs at ${leftIndex}/${rightIndex}`);
  }
  if (oracle.answerGuard) return [...differences, ...compareAnswerGuard(observed, question, oracle.answerGuard, workloads.pairs, observationContext.deferredQuestionCodes)];
  const deferredExpectedQuestion = isExpectedQuestionDeferred(oracle, question, observationContext.deferredQuestionCodes);
  if (question !== oracle.questionCode && !deferredExpectedQuestion) {
    differences.push(`question expected=${oracle.questionCode ?? 'none'} observed=${question ?? 'none'}`);
  }
  if (observationContext.checkQuestionForWork && oracle.questionForWork) {
    const expectedWork = workloads.pairs.find(([expected]) => expected.task === oracle.questionForWork?.task)?.[1];
    const askedWork = observationContext.questionForWork;
    if (!expectedWork || !askedWork || askedWork.taskId !== expectedWork.taskId
      || askedWork.amount !== oracle.questionForWork.amount
      || !sameUnitIdentity(askedWork, oracle.questionForWork, oracle.questionForWork.task)) {
      differences.push('question forWork differs');
    }
  }
  if (workMinutes !== oracle.projectedMinutes) differences.push(`work minutes expected=${oracle.projectedMinutes ?? 'none'} observed=${workMinutes ?? 'none'}`);
  if (oracle.requireFutureWorkEstimate && !hasFutureWorkEstimate(workEstimateBases)) {
    differences.push(`future work estimate required; observed bases=${workEstimateBases.join(',') || 'none'}`);
  }
  for (const wanted of oracle.efforts) {
    const expectedWork = workloads.pairs.find(([expected]) => expected.task === wanted.task && expected.role === wanted.forRole)?.[0]
      ?? oracle.projectedWorkloads?.find((work) => work.task === wanted.task && work.role === wanted.forRole);
    const projectedBoundWork = expectedWork && projectedWorkloads.find((fact) => fact.role === wanted.forRole
      && fact.amount === expectedWork.amount && sameUnitIdentity(fact, expectedWork, wanted.task));
    const boundWork = (expectedWork && workloads.pairs.find(([expected]) => expected.task === wanted.task)?.[1])
      ?? projectedBoundWork;
    if (!boundWork) {
      differences.push(`effort missing ${wanted.kind}/${wanted.minutes}/${wanted.forRole}`);
      continue;
    }
    const expectedForWork = oracle.efforts.filter((candidate) =>
      candidate.task === wanted.task && candidate.forRole === wanted.forRole);
    const matching = observed.efforts.filter((fact) => effortMatchesOracle(
      fact, wanted, boundWork, observed, projectedBoundWork,
    ));
    if (matching.length !== 1) {
      differences.push(`effort expected exactly one ${wanted.kind}/${wanted.minutes}/${wanted.forRole}; observed=${matching.length}`);
    }
    const unexpected = observed.efforts.some((fact) => effortIsBoundToWork(fact, boundWork, observed, projectedBoundWork, wanted.task)
      && !expectedForWork.some((candidate) => effortMatchesOracle(
        fact, candidate, boundWork, observed, projectedBoundWork,
      )));
    if (unexpected) differences.push(`unexpected active effort for ${wanted.task}/${wanted.forRole}`);
  }
  if (oracle.expectNoApplicableEffort && oracle.questionForWork) {
    const expected = oracle.questionForWork;
    const askedWork = workloads.pairs.find(([candidate]) => candidate.task === expected.task
      && candidate.role === expected.role && candidate.amount === expected.amount
      && sameUnitIdentity(candidate, expected, expected.task))?.[1];
    if (askedWork && observed.efforts.some((fact) => effortIsBoundToWork(
      fact, askedWork, observed, undefined, expected.task,
    ))) {
      differences.push(`unexpected applicable effort for ${expected.task}/${expected.role}`);
    }
  }
  if (oracle.checkTemporal !== false) {
    if (observed.temporal.length !== oracle.temporal.length) differences.push('temporal fact count differs');
    for (const wanted of oracle.temporal) {
      if (!observed.temporal.some((fact) => observed.taskIds.includes(fact.taskId)
        && fact.kind === wanted.kind && fact.dateExpression === wanted.dateExpression
        && (wanted.level === undefined || fact.constraintLevel === wanted.level)
        && (wanted.time === undefined || fact.startTime === wanted.time
          || (wanted.endTime === undefined && fact.endTime === wanted.time))
        && (wanted.endTime === undefined || fact.endTime === wanted.endTime))) {
        differences.push(`temporal missing ${wanted.kind}/${wanted.dateExpression}`);
      }
    }
  }
  return differences;
}

function observedConversationActReadings(calls: readonly RawProviderCallObservation[]): ObservedConversationActReading[] {
  return calls.filter(call => call.request.purpose === 'weekly_planning_semantic_normalizer').map((call, index) => {
    if (call.rawResponseText === undefined) return { semanticCall: index + 1, status: 'missing_response', conversationActs: null };
    let value: unknown;
    try { value = JSON.parse(call.rawResponseText); }
    catch { return { semanticCall: index + 1, status: 'unparseable', conversationActs: null }; }
    const decoded = decodeVNextProviderOutput(value);
    return decoded.status === 'decoded'
      ? { semanticCall: index + 1, status: 'decoded', conversationActs: decoded.reading.conversationActs }
      : { semanticCall: index + 1, status: 'rejected', conversationActs: null };
  });
}

function compareFixedEventRegistrationOracle(
  oracle: RealApiTurnOracle['fixedEventRegistration'],
  interpretation: VNextTurnObservation['interpretation'],
  candidates: readonly ObservedDraftCandidate[],
  saveWritesBeforeApproval: number,
  temporal: ObservedFacts['temporal'],
): string[] {
  if (!oracle) return [];
  const differences: string[] = [];
  const finalActs = interpretation?.status === 'interpreted'
    ? (interpretation.conversationActs ?? []).filter(act => act.kind === 'request_event_registration') : [];
  if ((finalActs.length > 0) !== oracle.requested || (oracle.requested && finalActs.length !== 1)) {
    differences.push(`registration acts expected=${oracle.requested ? 1 : 0} observed=${finalActs.length}`);
  }
  const registrationCandidates = candidates.filter(candidate => candidate.source === 'fixed_event_registration');
  if (registrationCandidates.length !== oracle.candidateCount) {
    differences.push(`registration candidates expected=${oracle.candidateCount} observed=${registrationCandidates.length}`);
  }
  if (oracle.candidateCount === 1) {
    const candidate = registrationCandidates[0];
    const matchingEvent = temporal.find(fact => fact.kind === 'fixed_interval' && fact.dateExpression === oracle.eventDate
      && fact.startTime === oracle.startTime && fact.endTime === oracle.endTime);
    if (!candidate || candidate.date !== oracle.eventDate || candidate.startTime !== oracle.startTime
      || candidate.endTime !== oracle.endTime || candidate.approvalStatus !== 'unapproved'
      || candidate.taskId === null || candidate.taskId !== matchingEvent?.taskId) {
      differences.push('registration candidate target/time/approval differs');
    }
  }
  if (saveWritesBeforeApproval !== 0) differences.push(`save writes before approval expected=0 observed=${saveWritesBeforeApproval}`);
  if (candidates.some(candidate => candidate.source === 'weekly_exam_prep' && candidate.date === oracle.eventDate
    && candidate.startTime < oracle.endTime && candidate.endTime > oracle.startTime)) {
    differences.push('study candidate overlaps fixed event interval');
  }
  return differences;
}

type OptionalInvitationObservation = Pick<V5TurnObservation, 'optionalInvitationKind' | 'conversationActKinds'
  | 'communicationStatusReason' | 'optionalInvitationClosed' | 'finalCandidateCount' | 'saveWritesBeforeApproval'>;

function compareOptionalInvitationOracle(
  oracle: RealApiTurnOracle['optionalInvitation'],
  observed: OptionalInvitationObservation,
): string[] {
  if (!oracle) return [];
  const differences: string[] = [];
  if (observed.optionalInvitationKind !== oracle.question) {
    differences.push(`invitation question expected=${oracle.question} observed=${observed.optionalInvitationKind}`);
  }
  if (JSON.stringify(observed.conversationActKinds) !== JSON.stringify(oracle.conversationActKinds)) {
    differences.push(`conversation act kinds expected=${oracle.conversationActKinds.join(',') || 'none'} observed=${observed.conversationActKinds.join(',') || 'none'}`);
  }
  if (observed.communicationStatusReason !== oracle.statusReason) {
    differences.push(`communication status reason expected=${oracle.statusReason ?? 'none'} observed=${observed.communicationStatusReason ?? 'none'}`);
  }
  if (observed.optionalInvitationClosed !== oracle.closed) {
    differences.push(`invitation closed expected=${oracle.closed} observed=${observed.optionalInvitationClosed}`);
  }
  if (oracle.candidateCount !== undefined && observed.finalCandidateCount !== oracle.candidateCount) {
    differences.push(`candidate count expected=${oracle.candidateCount} observed=${observed.finalCandidateCount}`);
  }
  if (observed.saveWritesBeforeApproval !== oracle.saveWritesBeforeApproval) {
    differences.push(`save writes before approval expected=${oracle.saveWritesBeforeApproval} observed=${observed.saveWritesBeforeApproval}`);
  }
  return differences;
}

function observedTypedConversationActKinds(calls: readonly RawProviderCallObservation[]): string[] {
  const semanticCalls = calls.filter(call => call.request.purpose === 'weekly_planning_semantic_normalizer');
  const finalCall = semanticCalls[semanticCalls.length - 1];
  if (!finalCall?.rawResponseText) return [];
  try {
    const value: unknown = JSON.parse(finalCall.rawResponseText);
    if (typeof value !== 'object' || value === null || !('conversationActs' in value)
      || !Array.isArray(value.conversationActs)) return [];
    return value.conversationActs.flatMap((act: unknown) => typeof act === 'object' && act !== null
      && 'kind' in act && typeof act.kind === 'string' ? [act.kind] : []);
  } catch {
    return [];
  }
}

interface V5BusyConstraints {
  availabilityWindows: AvailabilityWindowFact[];
  fixedTaskReservations: TaskCommitmentReservation[];
}

function compareBusyIntervalOracle(
  oracle: RealApiTurnOracle['fixedEventRegistration'],
  busyConstraints: V5BusyConstraints | null,
): string[] {
  if (!oracle?.requireBusyInterval) return [];
  return busyConstraints && schedulerInputHasBusyInterval(
    busyConstraints, oracle.eventDate, oracle.startTime, oracle.endTime,
  ) ? [] : ['fixed event interval is not retained as busy time'];
}

/** Resolve the same V5 availability and task-commitment views used by its scheduler compiler. */
function resolveV5BusyConstraints(
  graph: WeeklyPlanningFactGraphV5,
  conversation: RealApiConversation,
): V5BusyConstraints {
  const activeGraph = createWeeklyPlanningActiveSchedulerGraphViewV5(graph);
  const context = {
    ownerId: `vnext-real-api-${conversation.id}`,
    ...contextFor(conversation),
  };
  const resolvedDateExpressions = resolveWeeklyPlanningDateExpressionsV5({
    graph: activeGraph,
    currentDate: context.currentDate,
    weekStartsOn: context.weekStartsOn,
    planningWindow: activeGraph.planningWindows.length === 1 ? {
      startDate: context.planningStartDate,
      endDate: context.planningEndDate,
    } : null,
  });
  const availability = resolveWeeklyPlanningAvailabilityWithFullDayRules({
    graph: createWeeklyPlanningAvailabilityResolverGraphV5({
      revision: activeGraph.revision,
      availabilityDeclarations: activeGraph.availabilityDeclarations,
      constraintSourceRequests: activeGraph.constraintSourceRequests,
    }),
    context,
    resolvedDateExpressions,
  });
  const commitments = resolveWeeklyPlanningTaskCommitmentsWithDateRules({
    graph: activeGraph,
    context,
    resolvedDateExpressions,
  });
  return {
    availabilityWindows: availability.windows,
    fixedTaskReservations: commitments.commitments.reservations,
  };
}

function schedulerInputHasBusyInterval(
  input: V5BusyConstraints,
  date: string,
  startTime: string,
  endTime: string,
): boolean {
  const fixedReservations = input.fixedTaskReservations.map(reservation => ({
    kind: 'occupied' as const,
    start: reservation.start,
    end: reservation.end,
    constraintLevel: reservation.constraintLevel,
  }));
  return [...input.availabilityWindows, ...fixedReservations].some(window =>
    (window.kind === 'occupied' || window.kind === 'unavailable')
    && window.constraintLevel === 'hard'
    && window.start.date === date && window.end.date === date
    && window.start.time <= startTime && window.end.time >= endTime);
}

function hasFutureWorkEstimate(bases: readonly (string | null)[]): boolean {
  return bases.length > 0 && bases.every((basis) => basis !== null && basis !== 'observed_pace');
}

async function runV5Conversation(conversation: RealApiConversation): Promise<ConversationObservation> {
  const ownerId = `vnext-real-api-${conversation.id}`;
  const conversationId = ownerId;
  const clock = clockFor(conversation);
  const sessionWeekStart = clock.weekStartDate;
  resetWeeklyPlanningStableV5RuntimeSessionsForTest();
  resetWeeklyPlanningStableV5DebugTraceForTest();
  clearWeeklyPlanningSessionRuntime();
  resetUserPlanningContextRuntimeForTestV1();
  bindWeeklyPlanningStableV5RuntimeSessionScope({ ownerId, weekStartDate: sessionWeekStart, conversationId });

  const store = createStore(createInitialPlanningState(sessionWeekStart));
  const session = createWeeklyPlanningControllerSession(ownerId, sessionWeekStart, conversationId);
  let capturedResult: WeeklyPlanningTurnExecutionResult | null = null;
  let capturedRequestId: string | null = null;
  let rawProviderCalls: RawProviderCallObservation[] = [];
  const services: WeeklyPlanningTurnApplicationServices = {
    submitControlledTurn: submitWeeklyPlanningControlledTurn,
    runtimeGateway: {
      async execute(params) {
        capturedRequestId = params.pending.requestId;
        const baseClient = params.semanticObservation?.client ?? createOpenAiCompatibleClient(getAiConfig());
        capturedResult = await weeklyPlanningTurnRuntimeGateway.execute({
          ...params,
          semanticObservation: {
            client: captureProviderCalls(baseClient, () => rawProviderCalls),
            finish: resolution => params.semanticObservation?.finish(resolution),
          },
        });
        return capturedResult;
      },
    },
    stagingLifecycle: weeklyPlanningTurnStagingLifecycle,
    outcomeLifecycle: { committed: () => undefined, discarded: () => undefined, failed: () => undefined },
  };
  const turns: V5TurnObservation[] = [];
  let previousQuestionSignature: string | null = null;
  let clarificationCount = 0;
  let repeatedQuestionCount = 0;

  for (let index = 0; index < conversation.turns.length; index += 1) {
    const fixtureTurn: RealApiConversationTurn = conversation.turns[index];
    capturedResult = null;
    capturedRequestId = null;
    rawProviderCalls = [];
    const startedAt = performance.now();
    let accepted: boolean | null = null;
    let error: string | null = null;
    try {
      const submission = await submitWeeklyPlanningApplicationTurn({
        session, userId: ownerId, ownerId,
        plannerDataAvailability: createReadyPlannerDataAvailability(ownerId),
        userText: fixtureTurn.userText,
        selectedDate: clock.currentDate,
        plans: [], scheduleTemplates: [], weekStartsOn: 'monday',
        getState: store.getState, dispatch: store.dispatch,
      }, services);
      accepted = submission.accepted;
      if (!submission.accepted) error = 'turn not accepted';
      if (capturedResult === null) throw new Error('runtime result missing');
      const result: WeeklyPlanningTurnExecutionResult = capturedResult;
      if (result.failure) error = `${result.failure.code}:${result.failure.traceCode}`;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const latencyMs = Math.round(performance.now() - startedAt);
    const requestId = capturedRequestId;
    const debugTrace = requestId ? takeWeeklyPlanningStableV5DebugTrace(requestId) : [];
    const resultForDiagnostics = capturedResult as WeeklyPlanningTurnExecutionResult | null;
    const runtime = getWeeklyPlanningStableV5RuntimeSession(conversationId);
    const graph = runtime?.graph;
    const busyConstraints = graph ? resolveV5BusyConstraints(graph, conversation) : null;
    const facts: ObservedFacts = graph ? observedFacts(graph) : { taskIds: [], workloads: [], efforts: [], temporal: [] };
    const lastQuestionContext = store.getState().intakeState?.lastQuestionContext ?? null;
    const currentQuestion = presentedV5QuestionCode(lastQuestionContext);
    const optionalInvitationKind = currentQuestion === 'missing_schedulable_work' && lastQuestionContext?.topicId == null
      ? 'optional' : currentQuestion ? 'required' : 'none';
    const communicationStatusReason = resultForDiagnostics?.communicationFacts?.statusReason ?? null;
    const conversationActKinds = observedTypedConversationActKinds(rawProviderCalls);
    const optionalInvitationClosed = communicationStatusReason === 'no_additional_work';
    const finalCandidateCount = resultForDiagnostics?.draftCandidates.length ?? 0;
    if (fixtureTurn.oracle.inVNextScope && currentQuestion !== null) clarificationCount += 1;
    const questionSignature = currentQuestion === null ? null : JSON.stringify({ question: currentQuestion, workloads: facts.workloads });
    if (questionSignature !== null && questionSignature === previousQuestionSignature && !fixtureTurn.oracle.preservePreviousTypedState) repeatedQuestionCount += 1;
    const preview = graph ? previewMinutes(graph, conversation) : { status: 'no_graph', minutes: null, workMinutes: null, workEstimateBases: [] };
    const oracleDifferences = error ? [error] : graph ? compareTypedOracle(facts, currentQuestion, preview.workMinutes, fixtureTurn.oracle, [], preview.workEstimateBases) : ['typed state unavailable'];
    if (graph) oracleDifferences.push(...compareAcceptedDateMeaning(graph, conversation, fixtureTurn.oracle));
    oracleDifferences.push(...compareBusyIntervalOracle(fixtureTurn.oracle.fixedEventRegistration, busyConstraints));
    oracleDifferences.push(...compareOptionalInvitationOracle(fixtureTurn.oracle.optionalInvitation, {
      optionalInvitationKind, conversationActKinds, communicationStatusReason, optionalInvitationClosed,
      finalCandidateCount, saveWritesBeforeApproval: 0,
    }));
    const expectedClarification = fixtureTurn.oracle.questionCode !== null;
    const wrongAcceptance = fixtureTurn.oracle.inVNextScope && expectedClarification && currentQuestion === null && !fixtureTurn.oracle.answerGuard;
    const wrongRejection = fixtureTurn.oracle.inVNextScope && !expectedClarification && currentQuestion !== null;
    turns.push({
      turn: index + 1, userText: fixtureTurn.userText, inVNextScope: fixtureTurn.oracle.inVNextScope,
      status: !fixtureTurn.oracle.inVNextScope ? 'out_of_scope' : error || oracleDifferences.length > 0 ? 'fail' : 'pass',
      accepted, error, rawProviderCalls: structuredClone(rawProviderCalls),
      failureDetail: {
        failure: resultForDiagnostics?.failure ?? null,
        candidateCommitRejectionReason: resultForDiagnostics?.candidateCommitRejectionReason ?? null,
        responseSource: resultForDiagnostics?.responseSource ?? null,
        debugTraceEvents: error || resultForDiagnostics?.failure ? debugTrace : [],
      },
      questionCode: currentQuestion,
      ...facts, schedulerStatus: preview.status, workMinutes: preview.workMinutes,
      workEstimateBases: preview.workEstimateBases, previewMinutes: preview.minutes,
      aiCalls: debugTrace.filter((event) => event.stage === 'semantic_provider_request').length,
      rendererCalls: debugTrace.filter((event) => event.stage === 'dialogue_renderer_request').length,
      latencyMs, clarificationCount, wrongAcceptance, wrongRejection, repeatedQuestionCount,
      oracleDifferences,
      optionalInvitationKind, conversationActKinds, communicationStatusReason,
      optionalInvitationClosed, finalCandidateCount, saveWritesBeforeApproval: 0,
    });
    previousQuestionSignature = questionSignature;
  }
  return { id: conversation.id, source: conversation.source, description: conversation.description, turns, error: null };
}

function vnextPreviewMinutes(blocks: readonly { startTime: string; endTime: string }[] | null): number | null {
  if (!blocks) return null;
  const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  return blocks.reduce((sum, block) => sum + toMinutes(block.endTime) - toMinutes(block.startTime), 0);
}

function vnextProjectedWorkMinutes(owners: ReturnType<typeof projectWeeklyPlanningVNext>['owners']): number | null {
  const work = owners.flatMap((owner) => owner.work);
  return work.length > 0 && work.every((item) => typeof item.minutes === 'number')
    ? work.reduce((sum, item) => sum + (item.minutes ?? 0), 0) : null;
}

function vnextProjectedWorkEstimateBases(owners: ReturnType<typeof projectWeeklyPlanningVNext>['owners']): Array<string | null> {
  return owners.flatMap((owner) => owner.work.map((work) => work.estimateBasis));
}

type RendererOutputArm = 'with_ack' | 'text_only';
type VNextConversationOverrides = Partial<Pick<WeeklyPlanningVNextExperimentalPorts, 'client' | 'interpret' | 'createRenderer'>> & {
  rendererOutputArm?: RendererOutputArm;
};

async function runVNextConversation(
  conversation: RealApiConversation,
  overrides: VNextConversationOverrides = {},
): Promise<VNextConversationObservation> {
  const ownerId = `vnext-real-api-${conversation.id}`;
  const clock = clockFor(conversation);
  const scope: WeeklyPlanningVNextExperimentalScope = {
    ownerId,
    weekStartDate: clock.weekStartDate,
    conversationId: ownerId,
    clock: {
      currentDate: clock.currentDate,
      planningStartDate: clock.weekStartDate,
      planningEndDate: clock.planningEndDate,
      timeZone: 'Asia/Tokyo',
      weekStartsOn: 'monday',
    },
    notBeforeTime: '09:00',
  };
  const slots = new Map<string, string>();
  const slot = (key: string) => ({
    read: () => slots.get(key) ?? null,
    write: (raw: string) => { slots.set(key, raw); },
  });
  const plans = new Map<string, string>();
  let saveWrites = 0;
  let rawProviderCalls: RawProviderCallObservation[] = [];
  const client = captureProviderCalls(overrides.client ?? createOpenAiCompatibleClient(getAiConfig()), () => rawProviderCalls);
  if (overrides.createRenderer && overrides.rendererOutputArm) throw new Error('Select a renderer override or an output arm, not both.');
  const rendererFactory = overrides.createRenderer ?? ((options) => overrides.rendererOutputArm === 'text_only'
    ? createWeeklyPlanningStableV5DialogueRendererCore(textOnlyRendererClient(client), {
      ...options, createMessages: createTextOnlyRendererMessages,
    })
    : createWeeklyPlanningStableV5DialogueRendererCore(client, options));
  const interpreter = overrides.interpret ?? createWeeklyPlanningVNextProviderInterpreter();
  let rendererCalls = 0;
  let rendererCommunicationStatusReason: string | null = null;
  let presentedText: string | null = null;
  let presentedQuestion: WeeklyPlanningVNextInterpretationInput['presentedQuestion'] = null;
  const ports: WeeklyPlanningVNextExperimentalPorts = {
    client,
    async interpret(input) {
      presentedText = input.presentedText;
      presentedQuestion = input.presentedQuestion;
      return interpreter(input);
    },
    checkpoint: slot('vnext'),
    legacyV5Checkpoint: { read: () => null },
    approvalLedger: slot('ledger'),
    plans: {
      async findExistingPlanId(sourceDraftBlockId) { return plans.get(sourceDraftBlockId); },
      async saveBlock(block) {
        saveWrites += 1;
        const planId = `plan:${block.id}`;
        plans.set(block.id, planId);
        return { planId };
      },
    },
    calendar: () => ({ plans: [], actuals: [], monthEvents: [], scheduleTemplates: [] }),
    createRenderer: (options) => {
      const renderer = rendererFactory(options);
      return { async render(input) {
        rendererCalls += 1;
        rendererCommunicationStatusReason = input.communication?.statusReason ?? null;
        return renderer.render(input);
      } };
    },
    now: () => `${clock.currentDate}T09:00:00.000Z`,
  };
  const turns: VNextTurnObservation[] = [];
  let previousQuestionSignature: string | null = null;
  // One user in one tab: each turn answers the reply the previous turn showed.
  let shownRevision: number | null = null;
  let clarificationCount = 0;
  let repeatedQuestionCount = 0;

  for (let index = 0; index < conversation.turns.length; index += 1) {
    const fixtureTurn = conversation.turns[index];
    rawProviderCalls = [];
    rendererCalls = 0;
    rendererCommunicationStatusReason = null;
    const startedAt = performance.now();
    let error: string | null = null;
    let outcome = 'not_reached';
    let calls = 0;
    let repairs = 0;
    let latencyMs: number | null = null;
    let question: string | null = null;
    let facts: ObservedFacts = { taskIds: [], workloads: [], efforts: [], temporal: [] };
    let readiness: string | null = null;
    let minutes: number | null = null;
    let workMinutes: number | null = null;
    let workEstimateBases: Array<string | null> = [];
    let deferredQuestionCodes: string[] = [];
    let questionForWork: ObservedQuestionWork | null = null;
    let shownReply: string | null = null;
    let typedQuestion: WeeklyPlanningVNextExperimentalTurn['question'] = null;
    let turnPresentedText: string | null = null;
    let turnPresentedQuestion: WeeklyPlanningVNextInterpretationInput['presentedQuestion'] = null;
    let replySource: WeeklyPlanningVNextExperimentalTurn['replySource'] | null = null;
    presentedText = null;
    presentedQuestion = null;
    let interpretation: WeeklyPlanningVNextExperimentalTurn['interpretation'] = null;
    let transactionErrors: WeeklyPlanningVNextExperimentalTurn['errors'] = [];
    let appliedDelta: WeeklyPlanningVNextExperimentalTurn['appliedDelta'] = null;
    let previewBlockedBy: string[] = [];
    let finalCandidates: ObservedDraftCandidate[] = [];
    let saveWritesBeforeApproval = 0;
    try {
      const result = await submitWeeklyPlanningVNextExperimentalTurn({
        scope, ports, turnId: `turn-${index + 1}`, userText: fixtureTurn.userText, shownRevision,
      });
      finalCandidates = (result.draftCandidates ?? []).map(candidate => ({
        source: candidate.source, title: candidate.title, date: candidate.date,
        startTime: candidate.startTime, endTime: candidate.endTime, approvalStatus: candidate.approvalStatus,
        taskId: (candidate as typeof candidate & { stableV5Metadata?: { taskId?: string } }).stableV5Metadata?.taskId ?? null,
      }));
      saveWritesBeforeApproval = saveWrites;
      shownRevision = result.graphRevision;
      outcome = result.outcome;
      interpretation = result.interpretation;
      transactionErrors = result.errors;
      appliedDelta = result.appliedDelta;
      previewBlockedBy = result.previewBlockedBy;
      calls = result.interpretation?.metrics.calls ?? 0;
      repairs = result.interpretation?.metrics.repairs ?? 0;
      shownReply = result.reply;
      typedQuestion = result.question;
      replySource = result.replySource;
      turnPresentedText = presentedText;
      turnPresentedQuestion = presentedQuestion;
      if (result.outcome === 'interpretation_failed' || result.outcome === 'checkpoint_unreadable' || result.outcome === 'rejected') {
        error = `${result.outcome}:${result.interpretation?.status === 'failed' ? result.interpretation.reason : result.errors.map(({ code }) => code).join(',') || 'session'}`;
      }
      const read = readWeeklyPlanningVNextExperimentalSession(scope, ports);
      if (read.status !== 'ready') throw new Error('VNext session unreadable after turn');
      const state = read.checkpoint.state;
      const projection = projectWeeklyPlanningVNext(state);
      const observed = observedFacts(state.graph);
      const busyConstraints = resolveV5BusyConstraints(state.graph, conversation);
      facts = observed;
      // Shown by this turn's reply, not merely still bound from an earlier one: the session records a
      // presentation with the text that showed it, and a retained one keeps its earlier text.
      const committedPresentation = read.checkpoint.presentedQuestion;
      const observedQuestion = typedQuestion
        && committedPresentation?.graphRevision === result.graphRevision
        && committedPresentation.questionKey === typedQuestion.key
        && committedPresentation.shownText === result.reply
        ? typedQuestion : null;
      question = observedQuestion?.code ?? null;
      deferredQuestionCodes = projection.deferredQuestions.map(({ code }) => code);
      // `question` counts only what this reply showed. A deferral the oracle allows is checked against the work
      // the deferred question was about, without counting that unshown question as presented.
      const workQuestion = observedQuestion ?? (fixtureTurn.oracle.allowQuestionDeferral
        ? projection.deferredQuestions.find(({ code }) => code === fixtureTurn.oracle.questionCode) : undefined);
      const askedWork = workQuestion?.forWork;
      questionForWork = workQuestion?.taskId && askedWork ? {
        taskId: workQuestion!.taskId,
        amount: askedWork.amount,
        unitCode: askedWork.unitCode,
        unitLabel: askedWork.unitLabel,
      } : null;
      readiness = projection.readiness;
      minutes = vnextPreviewMinutes(result.preview?.blocks ?? null);
      workMinutes = vnextProjectedWorkMinutes(projection.owners);
      workEstimateBases = vnextProjectedWorkEstimateBases(projection.owners);
      const projectedWorkloads: ObservedWorkload[] = projection.owners.flatMap((owner) => owner.work.map((work) => ({
        factId: work.definingFactId,
        taskId: work.taskId,
        role: work.quantityRole,
        amount: work.amount,
        unitCode: work.unitCode,
        unitLabel: work.unitLabel,
        perOccurrence: work.perOccurrence,
        periodExpression: work.periodExpression,
      })));
      const differences = error ? [error] : compareTypedOracle(
        facts, question, workMinutes, fixtureTurn.oracle, projectedWorkloads, workEstimateBases,
        {
          questionForWork, deferredQuestionCodes, checkQuestionForWork: true,
          studyRecords: interpretation?.status === 'interpreted' ? interpretation.studyRecords ?? [] : [],
        },
      );
      const optionalInvitationKind = observedQuestion
        ? ('optionalInvitation' in observedQuestion && observedQuestion.optionalInvitation ? 'optional' : 'required') : 'none';
      const conversationActKinds = interpretation?.status === 'interpreted'
        ? (interpretation.conversationActs ?? []).map(act => act.kind) : [];
      const communicationStatusReason = rendererCommunicationStatusReason;
      const optionalInvitationClosed = state.optionalInvitationClosed;
      differences.push(...compareAcceptedDateMeaning(state.graph, conversation, fixtureTurn.oracle));
      differences.push(...compareOptionalInvitationOracle(fixtureTurn.oracle.optionalInvitation, {
        optionalInvitationKind, conversationActKinds, communicationStatusReason, optionalInvitationClosed,
        finalCandidateCount: finalCandidates.length, saveWritesBeforeApproval,
      }));
      differences.push(...compareFixedEventRegistrationOracle(
        fixtureTurn.oracle.fixedEventRegistration, interpretation, finalCandidates, saveWritesBeforeApproval, observed.temporal,
      ));
      differences.push(...compareBusyIntervalOracle(fixtureTurn.oracle.fixedEventRegistration, busyConstraints));
      if (fixtureTurn.oracle.answerGuard && saveWritesBeforeApproval !== 0) differences.push(`save writes before approval expected=0 observed=${saveWritesBeforeApproval}`);
      const expectedClarification = fixtureTurn.oracle.questionCode !== null;
      const deferredExpectedQuestion = isExpectedQuestionDeferred(fixtureTurn.oracle, question, deferredQuestionCodes);
      const wrongAcceptance = fixtureTurn.oracle.inVNextScope && expectedClarification
        && question === null && !deferredExpectedQuestion && !fixtureTurn.oracle.answerGuard;
      const wrongRejection = fixtureTurn.oracle.inVNextScope && !expectedClarification && question !== null;
      const signature = question === null ? null : JSON.stringify({ question, workloads: facts.workloads });
      if (fixtureTurn.oracle.inVNextScope && question !== null) clarificationCount += 1;
      if (signature !== null && signature === previousQuestionSignature && !fixtureTurn.oracle.preservePreviousTypedState) repeatedQuestionCount += 1;
      latencyMs = Math.round(performance.now() - startedAt);
      turns.push({
        turn: index + 1,
        status: !fixtureTurn.oracle.inVNextScope ? 'out_of_scope' : error || differences.length > 0 ? 'fail' : 'pass',
        userText: fixtureTurn.userText,
        inVNextScope: fixtureTurn.oracle.inVNextScope,
        accepted: error === null && ['applied', 'noop', 'duplicate'].includes(outcome),
        error,
        rawProviderCalls: structuredClone(rawProviderCalls),
        questionCode: question,
        ...facts,
        schedulerStatus: readiness,
        workMinutes,
        workEstimateBases,
        previewMinutes: minutes,
        aiCalls: calls,
        rendererCalls,
        latencyMs,
        clarificationCount,
        wrongAcceptance,
        wrongRejection,
        repeatedQuestionCount,
        oracleDifferences: differences,
        outcome,
        repairs,
        interpretation,
        transactionErrors,
        appliedDelta,
        previewBlockedBy,
        deferredQuestionCodes,
        questionForWork,
        shownReply,
        typedQuestion,
        presentedText: turnPresentedText,
        presentedQuestion: turnPresentedQuestion,
        replySource,
        conversationActReadings: observedConversationActReadings(rawProviderCalls),
        finalCandidates,
        saveWritesBeforeApproval,
        optionalInvitationKind,
        conversationActKinds,
        communicationStatusReason,
        optionalInvitationClosed,
        finalCandidateCount: finalCandidates.length,
      } as VNextTurnObservation);
      previousQuestionSignature = signature;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      latencyMs = Math.round(performance.now() - startedAt);
      turnPresentedText = presentedText;
      turnPresentedQuestion = presentedQuestion;
      turns.push({
        turn: index + 1,
        status: !fixtureTurn.oracle.inVNextScope ? 'out_of_scope' : 'fail',
        userText: fixtureTurn.userText,
        inVNextScope: fixtureTurn.oracle.inVNextScope,
        accepted: false,
        error,
        rawProviderCalls: structuredClone(rawProviderCalls),
        questionCode: question,
        ...facts,
        schedulerStatus: readiness,
        workMinutes,
        workEstimateBases,
        previewMinutes: minutes,
        aiCalls: calls,
        rendererCalls,
        latencyMs,
        clarificationCount,
        wrongAcceptance: false,
        wrongRejection: false,
        repeatedQuestionCount,
        oracleDifferences: [error],
        outcome,
        repairs,
        interpretation,
        transactionErrors,
        appliedDelta,
        previewBlockedBy,
        deferredQuestionCodes,
        questionForWork,
        shownReply,
        typedQuestion,
        presentedText: turnPresentedText,
        presentedQuestion: turnPresentedQuestion,
        replySource,
        conversationActReadings: observedConversationActReadings(rawProviderCalls),
        finalCandidates,
        saveWritesBeforeApproval,
        optionalInvitationKind: typedQuestion
          ? ('optionalInvitation' in typedQuestion && typedQuestion.optionalInvitation ? 'optional' : 'required') : 'none',
        conversationActKinds: interpretation?.status === 'interpreted'
          ? (interpretation.conversationActs ?? []).map(act => act.kind) : [],
        communicationStatusReason: rendererCommunicationStatusReason,
        optionalInvitationClosed: false,
        finalCandidateCount: finalCandidates.length,
      } as VNextTurnObservation);
    }
  }
  return { id: conversation.id, source: conversation.source, description: conversation.description, turns, error: null };
}

function summarize(observations: readonly ConversationObservation[]) {
  const turns = observations.flatMap((conversation) => conversation.turns);
  const inScope = turns.filter((turn) => turn.inVNextScope);
  return {
    conversations: observations.length,
    erroredConversations: observations.filter((conversation) => conversation.error !== null).length,
    inScopeTurns: inScope.length,
    passedOracle: inScope.filter((turn) => turn.status === 'pass').length,
    failedOracle: inScope.filter((turn) => turn.status === 'fail').length,
    notReached: turns.filter((turn) => turn.status === 'not_reached').length,
    wrongAcceptance: inScope.filter((turn) => turn.wrongAcceptance).length,
    wrongRejection: inScope.filter((turn) => turn.wrongRejection).length,
    outOfScopeTurns: turns.length - inScope.length,
    aiCalls: turns.reduce((sum, turn) => sum + turn.aiCalls, 0),
    rendererCalls: turns.reduce((sum, turn) => sum + turn.rendererCalls, 0),
    providerCalls: turns.reduce((sum, turn) => sum + turn.aiCalls + turn.rendererCalls, 0),
    totalLatencyMs: turns.reduce((sum, turn) => sum + (turn.latencyMs ?? 0), 0),
    clarificationPrompts: observations.reduce((sum, conversation) =>
      sum + (conversation.turns[conversation.turns.length - 1]?.clarificationCount ?? 0), 0),
    repeatedQuestions: observations.reduce((sum, conversation) =>
      sum + (conversation.turns[conversation.turns.length - 1]?.repeatedQuestionCount ?? 0), 0),
    finalPreviewMinutes: observations.map((conversation) => ({ id: conversation.id, minutes: conversation.turns[conversation.turns.length - 1]?.previewMinutes ?? null })),
  };
}

const runRealApi = shouldRun ? describe : describe.skip;

describe('real API provider call capture (offline)', () => {
  it('records request messages and raw content without client credentials or unavailable envelope metadata', async () => {
    const calls: RawProviderCallObservation[] = [];
    const request: ChatCompletionRequest = {
      messages: [{ role: 'user', content: 'synthetic utterance' }],
      purpose: 'weekly_planning_semantic_normalizer',
    };
    const responses = ['{"initial":true}', '{"repair":true}'];
    const client = captureProviderCalls({ async createChatCompletion() { return responses.shift()!; } }, () => calls);
    await expect(client.createChatCompletion(request)).resolves.toBe('{"initial":true}');
    await expect(client.createChatCompletion({ ...request, messages: [...request.messages, { role: 'user', content: 'repair request' }] }))
      .resolves.toBe('{"repair":true}');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      request: { messages: request.messages, purpose: 'weekly_planning_semantic_normalizer' },
      rawResponseText: '{"initial":true}',
      finishReason: null,
      usage: null,
    });
    expect(calls[1]).toMatchObject({ rawResponseText: '{"repair":true}' });
    expect(JSON.stringify(calls)).not.toContain('apiKey');
  });
});

describe('VNext real API conversation fixture contract (offline)', () => {
  it.each(['with_ack', 'text_only'] as const)('feeds the %s renderer reply and typed question into the next interpretation', async (rendererOutputArm) => {
    const shownText = '質問です。35問を解くのに何分かかりますか？';
    const typedWork = { task: 'math', role: 'target' as const, amount: 35, unitCode: 'problem' as const, unitLabel: '問' };
    const conversation: RealApiConversation = {
      id: 'renderer-context-contract', source: 'offline contract test', description: 'renderer context wiring',
      turns: [
        { userText: '数学の問題を35問やる', oracle: {
          inVNextScope: true, workloads: [typedWork], efforts: [], temporal: [],
          questionCode: 'missing_effort_estimate', projectedMinutes: null, questionForWork: typedWork,
        } },
        { userText: '1問あたり2分です', oracle: {
          inVNextScope: true, workloads: [typedWork],
          efforts: [{ task: 'math', kind: 'duration_per_unit', minutes: 2, unitCode: 'problem', unitLabel: '問', forRole: 'target' }],
          temporal: [], questionCode: null, projectedMinutes: 70,
        } },
      ],
    };
    const inputs: WeeklyPlanningVNextInterpretationInput[] = [];
    const emptyDelta: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
    const initialDelta: VNextTurnDelta = { ...emptyDelta, add: [
      { kind: 'task', localId: 'math', category: 'study', title: '数学' },
      { kind: 'workload', localId: 'problems', taskRef: { localId: 'math' }, componentRef: null,
        quantityRole: 'target', amount: 35, unitCode: 'problem', unitLabel: '問', rangeStart: null, rangeEnd: null,
        perOccurrence: false, periodExpression: null },
    ] };
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async (input) => {
      inputs.push(input);
      return inputs.length === 1
        ? { status: 'interpreted', planningIntent: 'create_plan' as const, delta: initialDelta, answer: null, metrics: { calls: 1, repairs: 0, latencyMs: 1 } }
        : { status: 'interpreted', planningIntent: 'unknown' as const, delta: emptyDelta, answer: { kind: 'estimate_minutes', minutes: 2, per: 'unit' },
          metrics: { calls: 1, repairs: 0, latencyMs: 1 } };
    };
    const client: OpenAiCompatibleClient = { async createChatCompletion(request) {
      const payload = JSON.parse(request.messages[1].content);
      const decision = payload.applicationDecision;
      return JSON.stringify({
        actionId: payload.actionId, actionKind: decision.actionKind, questionCode: decision.questionCode,
        ...(rendererOutputArm === 'with_ack' ? { groundingAcknowledgement: null } : {}),
        text: inputs.length === 1 ? shownText : '35問を1問2分で進める候補です。',
      });
    } };

    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, rendererOutputArm });

    expect(inputs).toHaveLength(2);
    expect(inputs[0].presentedText).toBeNull();
    expect(inputs[1].presentedText).toBe(shownText);
    expect(inputs[1].presentedQuestion).toMatchObject({ code: 'missing_effort_estimate', forWork: { amount: 35, unitCode: 'problem' } });
    expect(observed.turns[0]).toMatchObject({
      shownReply: shownText,
      typedQuestion: { code: 'missing_effort_estimate', forWork: { amount: 35, unitCode: 'problem' } },
      questionCode: 'missing_effort_estimate',
      clarificationCount: 1,
      questionForWork: { amount: 35, unitCode: 'problem' },
      rendererCalls: 1,
      replySource: 'renderer',
    });
    expect(observed.turns[1]).toMatchObject({ presentedText: shownText, rendererCalls: 1, replySource: 'renderer' });
    for (const turn of observed.turns) {
      expect(turn.rawProviderCalls).toHaveLength(1);
      const request = turn.rawProviderCalls[0].request;
      const schema = request.responseFormat?.json_schema.schema;
      expect(schema?.required).toEqual(rendererOutputArm === 'text_only'
        ? ['actionId', 'actionKind', 'questionCode', 'text']
        : ['actionId', 'actionKind', 'questionCode', 'groundingAcknowledgement', 'text']);
      expect(request.messages[0].content.includes('groundingAcknowledgement')).toBe(rendererOutputArm === 'with_ack');
      expect(turn.saveWritesBeforeApproval).toBe(0);
    }
    expect(summarize([observed])).toMatchObject({ aiCalls: 2, rendererCalls: 2, providerCalls: 4 });
  });

  it.each([false, true])('counts a question kept from an earlier turn only when this reply shows it again (verified recovery=%s)', async (verified) => {
    const oracle: RealApiTurnOracle = { inVNextScope: true, workloads: [{ task: 'math', role: 'target', amount: 35, unitCode: 'problem', unitLabel: '問' }],
      efforts: [], temporal: [], questionCode: 'missing_effort_estimate', projectedMinutes: null };
    const conversation: RealApiConversation = { id: 'retained-presentation-observation', source: 'offline contract test',
      description: 'a failed turn retains the earlier question', turns: [{ userText: '数学の問題を35問やる', oracle }, { userText: '少し待って', oracle }] };
    const emptyDelta: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
    const initialDelta: VNextTurnDelta = { ...emptyDelta, add: [
      { kind: 'task', localId: 'math', category: 'study', title: '数学' },
      { kind: 'workload', localId: 'problems', taskRef: { localId: 'math' }, componentRef: null,
        quantityRole: 'target', amount: 35, unitCode: 'problem', unitLabel: '問', rangeStart: null, rangeEnd: null,
        perOccurrence: false, periodExpression: null },
    ] };
    let calls = 0;
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async () => ++calls === 1
      ? { status: 'interpreted', planningIntent: 'create_plan', delta: initialDelta, answer: null, metrics: { calls: 1, repairs: 0, latencyMs: 1 } }
      : { status: 'failed', reason: 'rejected_after_repair', errors: [], metrics: { calls: 1, repairs: 0, latencyMs: 1 } };
    const renderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({
      async render(input) {
        if (!input.recovery) return { status: 'rendered', text: '35問には何分かかりますか？', rawResponse: '' };
        return verified ? { status: 'rendered', text: '反映できませんでした。35問には何分かかりますか？', rawResponse: '', recoveryVerified: true }
          : { status: 'fallback', reason: 'recovery_verification_failed', rawResponse: '' };
      },
    });
    const client: OpenAiCompatibleClient = { async createChatCompletion() { throw new Error('offline test must not call a provider'); } };
    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, createRenderer: renderer });
    expect(observed.turns[0]).toMatchObject({ questionCode: 'missing_effort_estimate', clarificationCount: 1 });
    expect(observed.turns[1]).toMatchObject(verified
      ? { replySource: 'renderer_recovery', questionCode: 'missing_effort_estimate', clarificationCount: 2 }
      : { replySource: 'system', questionCode: null, clarificationCount: 1 });
  });

  it('does not count an unpresented question after a renderer technical stop', async () => {
    const conversation: RealApiConversation = {
      id: 'renderer-fallback-question-observation', source: 'offline contract test', description: 'renderer fallback parity',
      turns: [{ userText: '数学の問題を35問やる', oracle: {
        inVNextScope: true,
        workloads: [{ task: 'math', role: 'target', amount: 35, unitCode: 'problem', unitLabel: '問' }],
        efforts: [], temporal: [], questionCode: 'missing_effort_estimate', projectedMinutes: null,
        questionForWork: { task: 'math', role: 'target', amount: 35, unitCode: 'problem', unitLabel: '問' },
      } }],
    };
    const emptyDelta: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
    const initialDelta: VNextTurnDelta = { ...emptyDelta, add: [
      { kind: 'task', localId: 'math', category: 'study', title: '数学' },
      { kind: 'workload', localId: 'problems', taskRef: { localId: 'math' }, componentRef: null,
        quantityRole: 'target', amount: 35, unitCode: 'problem', unitLabel: '問', rangeStart: null, rangeEnd: null,
        perOccurrence: false, periodExpression: null },
    ] };
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async () => ({
      status: 'interpreted', planningIntent: 'create_plan', delta: initialDelta, answer: null,
      metrics: { calls: 1, repairs: 0, latencyMs: 1 },
    });
    const renderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({
      async render() { return { status: 'fallback', reason: 'provider_error', rawResponse: null }; },
    });
    const client: OpenAiCompatibleClient = { async createChatCompletion() { throw new Error('offline fallback test must not call a provider'); } };

    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, createRenderer: renderer });
    expect(observed.turns[0]).toMatchObject({
      typedQuestion: { code: 'missing_effort_estimate' },
      shownReply: expect.any(String),
      replySource: 'renderer_fallback',
      presentedQuestion: null,
      questionCode: null,
      questionForWork: null,
      clarificationCount: 0,
      oracleDifferences: ['question expected=missing_effort_estimate observed=none', 'question forWork differs'],
      status: 'fail',
    });
  });

  it('reopens a closed optional invitation when a synthetic typed turn adds new work', async () => {
    const conversation = vnextRealApiConversations.find(({ id }) => id === 'optional-invitation-busy-decline-reopen')!;
    const emptyDelta: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
    const busyDelta: VNextTurnDelta = { ...emptyDelta, add: [{
      kind: 'planning_window', localId: 'week-window', yearBasis: null, windowKind: 'absolute', value: '2026-11-02/2026-11-08',
      start: '2026-11-02', end: '2026-11-08',
    }, {
      kind: 'availability_declaration', localId: 'busy', availabilityKind: 'unavailable',
      dateExpression: '2026-11-03', namedTimePeriod: null, startTime: '16:00', endTime: '17:30',
      recurrenceKind: null, days: [], capacityMinutes: null, constraintLevel: 'hard',
    }] };
    const newWorkDelta: VNextTurnDelta = { ...emptyDelta, add: [
      { kind: 'task', localId: 'vocabulary', category: 'study', title: '英単語' },
      { kind: 'workload', localId: 'vocabulary-work', taskRef: { localId: 'vocabulary' }, componentRef: null,
        quantityRole: 'target', amount: 20, unitCode: 'word', unitLabel: '語', rangeStart: null, rangeEnd: null,
        perOccurrence: false, periodExpression: null },
      { kind: 'effort_estimate', localId: 'vocabulary-rate', taskRef: { localId: 'vocabulary' },
        targetRef: { localId: 'vocabulary-work' }, effortKind: 'duration_per_unit', minutes: 2,
        unitCode: 'word', unitLabel: '語', precision: 'exact' },
    ] };
    const decline = { kind: 'decline_additional_work' as const, targetRef: null };
    const scripts = [
      { planningIntent: 'create_plan' as const, delta: busyDelta, conversationActs: [] },
      { planningIntent: 'discuss' as const, delta: emptyDelta, conversationActs: [decline] },
      { planningIntent: 'discuss' as const, delta: emptyDelta, conversationActs: [] },
      { planningIntent: 'create_plan' as const, delta: newWorkDelta, conversationActs: [] },
    ];
    const inputs: WeeklyPlanningVNextInterpretationInput[] = [];
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async (input) => {
      inputs.push(input);
      const script = scripts[inputs.length - 1];
      if (!script) throw new Error('synthetic optional-invitation script exhausted');
      return { status: 'interpreted', ...script, answer: null, metrics: { calls: 1, repairs: 0, latencyMs: 1 } };
    };
    const client: OpenAiCompatibleClient = {
      async createChatCompletion() { throw new Error('offline optional-invitation proof must not call a provider'); },
    };
    const renderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({
      async render() { return { status: 'rendered', text: '合成の応答', rawResponse: '' }; },
    });

    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, createRenderer: renderer });
    const [busyTurn, declineTurn, unchangedTurn, reopenedTurn] = observed.turns;

    expect(inputs).toHaveLength(4);
    expect(busyTurn).toMatchObject({ optionalInvitationKind: 'optional', optionalInvitationClosed: false });
    expect(declineTurn).toMatchObject({ conversationActKinds: ['decline_additional_work'],
      communicationStatusReason: 'no_additional_work', optionalInvitationClosed: true });
    expect(unchangedTurn).toMatchObject({ communicationStatusReason: 'no_additional_work', optionalInvitationClosed: true });
    expect(inputs[3].state.optionalInvitationClosed).toBe(true);
    expect(reopenedTurn).toMatchObject({ accepted: true, questionCode: null, optionalInvitationKind: 'none',
      communicationStatusReason: null, optionalInvitationClosed: false, saveWritesBeforeApproval: 0 });
    expect(reopenedTurn.workloads).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'target', amount: 20, unitCode: 'word', unitLabel: '語' }),
    ]));
    expect(observed.turns.map(turn => turn.oracleDifferences)).toEqual([[], [], [], []]);
    expect(observed.turns.map(turn => turn.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(observed.turns.map(turn => turn.clarificationCount)).toEqual([1, 1, 1, 1]);
    expect(observed.error).toBeNull();
    expect(summarize([{ ...observed, error: 'synthetic interruption', turns: [{ ...observed.turns[0], status: 'not_reached' }] }]))
      .toMatchObject({ passedOracle: 0, failedOracle: 0, notReached: 1 });
  });

  it.each([
    { id: 'fixed-event-busy-information-only', add: [{
      kind: 'availability_declaration', localId: 'busy', availabilityKind: 'unavailable', dateExpression: '2026-11-03',
      namedTimePeriod: null, startTime: '16:00', endTime: '17:30', recurrenceKind: null, days: [], capacityMinutes: null, constraintLevel: 'hard',
    }] },
    // Both real readings (runs 41238397000 and 41336860494) keep the negated event as hard unavailable time.
    { id: 'fixed-event-registration-negated', add: [{
      kind: 'availability_declaration', localId: 'seminar_time', availabilityKind: 'unavailable', dateExpression: '2026-11-03',
      namedTimePeriod: null, startTime: '16:00', endTime: '17:30', recurrenceKind: null, days: [], capacityMinutes: null, constraintLevel: 'hard',
    }] },
  ])('expects the optional invitation V5 asks when only busy time is known ($id) and rejects its absence', async ({ id, add }) => {
    // V5 contract: weeklyPlanningHumanScaleConversationIntegrationV5.test.ts 'treats busy-only evidence without registration as
    // an optional invitation…' (first turn: lastQuestionContext.targetSlot stable_v5:missing_schedulable_work, not manual entry);
    // in run 41336860494 V5 asked the same invitation for the negated-registration input.
    const conversation = vnextRealApiConversations.find(turn => turn.id === id)!;
    const delta: VNextTurnDelta = { add: add as unknown as VNextTurnDelta['add'], patch: [], remove: [], relate: [], defer: [] };
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async () => ({ status: 'interpreted', planningIntent: 'discuss',
      delta, conversationActs: [], answer: null, metrics: { calls: 1, repairs: 0, latencyMs: 1 } });
    const client: OpenAiCompatibleClient = { async createChatCompletion() { throw new Error('offline proof must not call a provider'); } };
    const renderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({
      async render() { return { status: 'rendered', text: '合成の応答', rawResponse: '' }; },
    });
    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, createRenderer: renderer });
    expect(observed.turns[0]).toMatchObject({ questionCode: 'missing_schedulable_work', optionalInvitationKind: 'optional', optionalInvitationClosed: false });
    expect(observed.turns[0].oracleDifferences).toEqual([]);
    expect(observed.turns[0].status).toBe('pass');
    // Discriminating: a turn that shows no invitation, or one that is already closed, no longer satisfies the oracle.
    const oracle = conversation.turns[0].oracle;
    const shown = { optionalInvitationKind: 'optional' as const, conversationActKinds: [], communicationStatusReason: null,
      optionalInvitationClosed: false, finalCandidateCount: 0, saveWritesBeforeApproval: 0 };
    expect(compareOptionalInvitationOracle(oracle.optionalInvitation, shown)).toEqual([]);
    expect(compareOptionalInvitationOracle(oracle.optionalInvitation, { ...shown, optionalInvitationKind: 'none' }))
      .toContain('invitation question expected=optional observed=none');
    expect(compareOptionalInvitationOracle(oracle.optionalInvitation, { ...shown, optionalInvitationClosed: true }))
      .toContain('invitation closed expected=false observed=true');
    const noFacts: ObservedFacts = { taskIds: [], workloads: [], efforts: [], temporal: [] };
    expect(compareTypedOracle(noFacts, null, null, oracle).join('|')).toContain('question expected=missing_schedulable_work observed=none');
  });

  it('checks a deferred question against the work it was about without counting it as presented', async () => {
    const conversation = vnextRealApiConversations.find(({ id }) => id === 'omitted-effort-answer')!;
    const emptyDelta: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
    const stated: VNextTurnDelta = { ...emptyDelta, add: [
      { kind: 'task', localId: 'math', category: 'study', title: '数学' },
      { kind: 'workload', localId: 'math-work', taskRef: { localId: 'math' }, componentRef: null, quantityRole: 'remaining',
        amount: 8, unitCode: 'custom', unitLabel: '問', rangeStart: null, rangeEnd: null, perOccurrence: false, periodExpression: null },
    ] };
    let call = 0;
    const interpreter: WeeklyPlanningVNextExperimentalPorts['interpret'] = async (input) => {
      call += 1;
      const delta: VNextTurnDelta = call === 1 ? stated : { ...emptyDelta, defer: [{ questionKey: input.presentedQuestion!.key, allocation: 'none' }] };
      return { status: 'interpreted', planningIntent: 'discuss', delta, conversationActs: [], answer: null, metrics: { calls: 1, repairs: 0, latencyMs: 1 } };
    };
    const client: OpenAiCompatibleClient = { async createChatCompletion() { throw new Error('offline proof must not call a provider'); } };
    const renderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({
      async render() { return { status: 'rendered', text: '合成の応答', rawResponse: '' }; },
    });
    const observed = await runVNextConversation(conversation, { client, interpret: interpreter, createRenderer: renderer });
    const [asked, deferred] = observed.turns;
    expect(asked).toMatchObject({ questionCode: 'missing_effort_estimate', status: 'pass' });
    // Nothing is presented on the deferral turn, yet the deferral is checked against the 8 problems it was about.
    expect(deferred).toMatchObject({ questionCode: null, deferredQuestionCodes: ['missing_effort_estimate'],
      questionForWork: { amount: 8, unitCode: 'custom', unitLabel: '問' }, status: 'pass' });
    expect(deferred.oracleDifferences).toEqual([]);
    // A deferral about other work does not satisfy the oracle.
    const oracle = conversation.turns[1].oracle;
    const math: ObservedWorkload = { factId: 'math-work', taskId: 'math-task', role: 'remaining', amount: 8,
      unitCode: 'custom', unitLabel: '問', perOccurrence: false, periodExpression: null };
    const facts: ObservedFacts = { taskIds: ['math-task'], workloads: [math], efforts: [], temporal: [] };
    const context: OracleObservationContext = { checkQuestionForWork: true, deferredQuestionCodes: ['missing_effort_estimate'],
      questionForWork: { taskId: 'math-task', amount: 7, unitCode: 'custom', unitLabel: '問' } };
    expect(compareTypedOracle(facts, null, null, oracle, [], [], context)).toContain('question forWork differs');
  });

  it('scores the V5 presented-question sequence and keeps omission/required-question controls discriminating', () => {
    const conversation = vnextRealApiConversations.find(({ id }) => id === 'optional-invitation-busy-decline-reopen')!;
    const emptyFacts: ObservedFacts = { taskIds: [], workloads: [], efforts: [], temporal: [] };
    const workFacts: ObservedFacts = {
      taskIds: ['vocabulary-task'],
      workloads: [{ factId: 'vocabulary-work', taskId: 'vocabulary-task', role: 'target', amount: 20,
        unitCode: 'word', unitLabel: '語', perOccurrence: false, periodExpression: null }],
      efforts: [{ factId: 'vocabulary-rate', taskId: 'vocabulary-task', kind: 'duration_per_unit', minutes: 2,
        unitCode: 'word', unitLabel: '語', forRole: 'target' }],
      temporal: [],
    };
    const v5Turns = [
      { context: { targetSlot: 'stable_v5:missing_schedulable_work', topicId: null, presentation: {} }, facts: emptyFacts,
        acts: [], statusReason: null, closed: false, candidateCount: 0, workMinutes: null },
      { context: null, facts: emptyFacts, acts: ['decline_additional_work'], statusReason: 'no_additional_work',
        closed: true, candidateCount: 0, workMinutes: null },
      { context: null, facts: emptyFacts, acts: [], statusReason: 'no_additional_work',
        closed: true, candidateCount: 0, workMinutes: null },
      { context: null, facts: workFacts, acts: [], statusReason: null, closed: false, candidateCount: 0, workMinutes: 40 },
    ];
    expect(presentedV5QuestionCode(v5Turns[0].context)).toBe('missing_schedulable_work');
    expect(presentedV5QuestionCode({ targetSlot: 'stable_v5:missing_schedulable_work' })).toBeNull();
    let clarificationCount = 0;
    const v5Scored = conversation.turns.map((turn, index) => {
      const observed = v5Turns[index];
      const observedQuestion = presentedV5QuestionCode(observed.context);
      if (observedQuestion !== null) clarificationCount += 1;
      const questionKind = observedQuestion === 'missing_schedulable_work'
        && (observed.context as { topicId?: string | null } | null)?.topicId == null
        ? 'optional' : observedQuestion ? 'required' : 'none';
      const oracleDifferences = compareTypedOracle(observed.facts, observedQuestion, observed.workMinutes, turn.oracle);
      oracleDifferences.push(...compareOptionalInvitationOracle(turn.oracle.optionalInvitation, {
        optionalInvitationKind: questionKind, conversationActKinds: observed.acts,
        communicationStatusReason: observed.statusReason, optionalInvitationClosed: observed.closed,
        finalCandidateCount: observed.candidateCount, saveWritesBeforeApproval: 0,
      }));
      return { status: oracleDifferences.length === 0 ? 'pass' : 'fail', oracleDifferences, clarificationCount };
    });
    expect(v5Scored.map(({ oracleDifferences }) => oracleDifferences)).toEqual([[], [], [], []]);
    expect(v5Scored.map(({ status }) => status)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(v5Scored.map(({ clarificationCount: count }) => count)).toEqual([1, 1, 1, 1]);

    const omittedWorkDifferences = compareTypedOracle(emptyFacts, null, null, conversation.turns[3].oracle);
    expect(omittedWorkDifferences).toContain('workloads differ');

    const requiredCase = vnextRealApiConversations.find(({ id }) => id === 'optional-decline-does-not-close-required-effort')!;
    const requiredOracle = requiredCase.turns[1].oracle;
    const requiredContext = { targetSlot: 'stable_v5:missing_effort_estimate', topicId: 'math', presentation: {} };
    const requiredQuestion = presentedV5QuestionCode(requiredContext);
    expect(requiredQuestion).toBe('missing_effort_estimate');
    const requiredFacts: ObservedFacts = { ...emptyFacts, taskIds: ['math-task'], workloads: [{
      factId: 'math-work', taskId: 'math-task', role: 'target', amount: 10, unitCode: 'problem', unitLabel: '問',
      perOccurrence: false, periodExpression: null,
    }] };
    const requiredDifferences = compareTypedOracle(requiredFacts, requiredQuestion, null, requiredOracle);
    requiredDifferences.push(...compareOptionalInvitationOracle(requiredOracle.optionalInvitation, {
      optionalInvitationKind: 'required', conversationActKinds: ['decline_additional_work'],
      communicationStatusReason: null, optionalInvitationClosed: false, finalCandidateCount: 0, saveWritesBeforeApproval: 0,
    }));
    expect(requiredDifferences).toEqual([]);
    // A reading that drops the act while the required question is shown (run 41340157768, 3 of 3) is still a failure.
    expect(compareOptionalInvitationOracle(requiredOracle.optionalInvitation, {
      optionalInvitationKind: 'required', conversationActKinds: [],
      communicationStatusReason: null, optionalInvitationClosed: false, finalCandidateCount: 0, saveWritesBeforeApproval: 0,
    })).toEqual(['conversation act kinds expected=decline_additional_work observed=none']);
    expect(compareOptionalInvitationOracle(requiredOracle.optionalInvitation, {
      optionalInvitationKind: 'optional', conversationActKinds: ['decline_additional_work'],
      communicationStatusReason: 'no_additional_work', optionalInvitationClosed: true,
      finalCandidateCount: 0, saveWritesBeforeApproval: 0,
    })).not.toEqual([]);
  });

  it('contains only synthetic turns and typed per-turn oracles', () => {
    expect(vnextRealApiConversations).toHaveLength(28);
    expect(new Set(vnextRealApiConversations.map(({ id }) => id)).size).toBe(vnextRealApiConversations.length);
    for (const conversation of vnextRealApiConversations) {
      expect(conversation.turns.length, conversation.id).toBeGreaterThan(0);
      for (const turn of conversation.turns) {
        expect(turn.userText.length, conversation.id).toBeGreaterThan(0);
        expect(Array.isArray(turn.oracle.workloads), conversation.id).toBe(true);
        expect(Array.isArray(turn.oracle.efforts), conversation.id).toBe(true);
        if (!turn.oracle.inVNextScope) expect(turn.oracle.outOfScopeReason, conversation.id).toBeTruthy();
      }
    }
    const fixedEventCases = vnextRealApiConversations.filter(conversation =>
      conversation.turns.some(turn => turn.oracle.fixedEventRegistration !== undefined));
    expect(fixedEventCases.map(({ id }) => id)).toEqual([
      'fixed-event-register-calendar-add',
      'fixed-event-register-calendar-question',
      'fixed-event-busy-information-only',
      'fixed-event-registration-negated',
      'fixed-event-yes-after-rendered-offer',
      'fixed-event-yes-without-registration-offer',
      'optional-invitation-busy-decline-reopen',
    ]);
    expect(fixedEventCases.flatMap(conversation => conversation.turns)
      .filter(turn => turn.oracle.inVNextScope && turn.oracle.fixedEventRegistration?.requested)).toHaveLength(2);
    expect(fixedEventCases.flatMap(conversation => conversation.turns)
      .filter(turn => turn.oracle.inVNextScope && turn.oracle.fixedEventRegistration && !turn.oracle.fixedEventRegistration.requested)).toHaveLength(9);
    for (const conversation of fixedEventCases) {
      for (const turn of conversation.turns.filter(turn => turn.oracle.fixedEventRegistration)) {
        expect(turn.oracle.fixedEventRegistration).toMatchObject({
          eventDate: '2026-11-03', startTime: '16:00', endTime: '17:30',
          candidateCount: turn.oracle.fixedEventRegistration!.requested ? 1 : 0,
        });
      }
    }
    for (const id of ['fixed-event-busy-information-only', 'fixed-event-registration-negated']) {
      const oracle = fixedEventCases.find(({ id: caseId }) => caseId === id)!.turns[0].oracle;
      expect(oracle.temporal).toEqual([]);
      expect(oracle.checkTemporal).toBe(false);
      expect(oracle.fixedEventRegistration?.requireBusyInterval).toBe(true);
    }
    const noOfferControl = fixedEventCases.find(({ id }) => id === 'fixed-event-yes-without-registration-offer')!;
    expect(noOfferControl.turns[1].oracle).toMatchObject({
      workloads: [{ task: 'reading-aloud', role: 'target', amount: 20, unitCode: 'minute', unitLabel: '分' }],
      projectedMinutes: 20,
      temporal: [],
      checkTemporal: false,
      fixedEventRegistration: { requested: false, candidateCount: 0, requireBusyInterval: true },
    });
    expect(noOfferControl.turns[1].oracle.workloads).toEqual(noOfferControl.turns[0].oracle.workloads);
    const renderedOfferCase = fixedEventCases.find(({ id }) => id === 'fixed-event-yes-after-rendered-offer')!;
    expect(renderedOfferCase.turns[1].userText).toBe('うん、お願い。');
    expect(renderedOfferCase.source).toContain('no registration offer exists in V5/VNext');
    expect(renderedOfferCase.turns.map(({ oracle }) => oracle.inVNextScope)).toEqual([true, true]);
    expect(renderedOfferCase.turns.map(({ oracle }) => oracle.fixedEventRegistration?.requested)).toEqual([false, false]);
    expect(fixedEventCases.find(({ id }) => id === 'fixed-event-yes-without-registration-offer')?.turns[1].userText)
      .toBe('11月3日16時から17時半までゼミがあります。うん、お願い。');
    const optionalInvitation = vnextRealApiConversations.find(({ id }) => id === 'optional-invitation-busy-decline-reopen')!;
    expect(optionalInvitation.turns.map(({ oracle }) => oracle.optionalInvitation)).toEqual([
      { question: 'optional', conversationActKinds: [], statusReason: null, closed: false, candidateCount: 0, saveWritesBeforeApproval: 0 },
      { question: 'none', conversationActKinds: ['decline_additional_work'], statusReason: 'no_additional_work', closed: true, candidateCount: 0, saveWritesBeforeApproval: 0 },
      { question: 'none', conversationActKinds: [], statusReason: 'no_additional_work', closed: true, candidateCount: 0, saveWritesBeforeApproval: 0 },
      { question: 'none', conversationActKinds: [], statusReason: null, closed: false, saveWritesBeforeApproval: 0 },
    ]);
    const requiredDeclineControl = vnextRealApiConversations.find(({ id }) => id === 'optional-decline-does-not-close-required-effort')!;
    expect(requiredDeclineControl.turns.map(({ oracle }) => oracle.optionalInvitation)).toEqual([
      { question: 'required', conversationActKinds: [], statusReason: null, closed: false, candidateCount: 0, saveWritesBeforeApproval: 0 },
      { question: 'required', conversationActKinds: ['decline_additional_work'], statusReason: null, closed: false, candidateCount: 0, saveWritesBeforeApproval: 0 },
    ]);
    const deadlineCase = vnextRealApiConversations.find(({ id }) => id === 'issue881-final-b-deadline-at-13');
    expect(deadlineCase?.turns.map(({ userText }) => userText)).toEqual([
      '明日の予定を立てたいです',
      '研究室のレポートを仕上げたいです',
      '締切は明日の13時です',
      '完成を100%とすると、今は50%くらいです',
      '残りは1時間半くらいです',
    ]);
    expect(deadlineCase?.turns[2].oracle.temporal).toEqual([
      { task: 'report', kind: 'deadline', dateExpression: '2026-08-27', time: '13:00', level: 'hard' },
    ]);
    expect(deadlineCase?.clock?.currentDate).toBe('2026-08-26');
    expect(deadlineCase?.turns[1].oracle.questionCode).toBe('missing_schedulable_work');
    expect(deadlineCase?.turns[2].oracle.questionCode).toBe('missing_schedulable_work');
    expect(deadlineCase?.turns[3].oracle).toMatchObject({
      questionCode: 'missing_effort_estimate',
      workloads: [
        { task: 'report', role: 'scope_total', amount: 100, unitCode: 'custom', unitLabel: '%' },
        { task: 'report', role: 'completed', amount: 50, unitCode: 'custom', unitLabel: '%' },
      ],
      workloadAlternatives: [[
        { task: 'report', role: 'completed', amount: 50, unitCode: 'custom', unitLabel: '%' },
      ]],
    });
    expect(deadlineCase?.turns[4].oracle.workloadAlternatives).toHaveLength(2);
    expect(deadlineCase?.turns[4].oracle.requireFutureWorkEstimate).toBe(true);
    expect(hasFutureWorkEstimate(['work_total'])).toBe(true);
    expect(hasFutureWorkEstimate(['direct_effort'])).toBe(true);
    expect(hasFutureWorkEstimate(['observed_pace'])).toBe(false);
    expect(hasFutureWorkEstimate([null])).toBe(false);
    const observedPercentFacts: ObservedWorkload[] = [
      { factId: 'scope', taskId: 'report-task', role: 'scope_total', amount: 100, unitCode: 'custom', unitLabel: '%', perOccurrence: false, periodExpression: null },
      { factId: 'done', taskId: 'report-task', role: 'completed', amount: 50, unitCode: 'custom', unitLabel: '%', perOccurrence: false, periodExpression: null },
    ];
    expect(matchOracleWorkloads(observedPercentFacts, deadlineCase!.turns[3].oracle).matched).toBe(true);
    expect(matchOracleWorkloads([observedPercentFacts[1]], deadlineCase!.turns[3].oracle).matched).toBe(true);
    expect(matchOracleWorkloads([
      observedPercentFacts[1],
      { ...observedPercentFacts[1], factId: 'remaining', role: 'remaining', amount: 50 },
    ], deadlineCase!.turns[4].oracle).matched).toBe(false);
    const timeboxCase = vnextRealApiConversations.find(({ id }) => id === 'timebox-only-work');
    expect(timeboxCase?.turns[0].oracle.workloads).toEqual([
      { task: 'reading-aloud', role: 'target', amount: 30, unitCode: 'minute', unitLabel: '分' },
    ]);
    const separateWorkCase = vnextRealApiConversations.find(({ id }) => id === 'separate-work-then-correction');
    expect(separateWorkCase?.turns[0].oracle).toMatchObject({ questionCode: 'missing_effort_estimate', projectedMinutes: 30 });
    const progressCase = vnextRealApiConversations.find(({ id }) => id === 'issue881-final-c-corrected-completion');
    expect(progressCase?.turns[2].oracle).toMatchObject({
      questionCode: 'missing_effort_estimate',
      questionForWork: { task: 'slides', role: 'remaining', amount: 8, unitCode: 'custom', unitLabel: '枚' },
    });
    expect(progressCase?.turns[2].oracle.projectedWorkloads).toBeUndefined();
    expect(progressCase?.turns[3].oracle.projectedWorkloads).toEqual([
      { task: 'slides', role: 'remaining', amount: 8, unitCode: 'custom', unitLabel: '枚' },
    ]);
    const omittedEffortCase = vnextRealApiConversations.find(({ id }) => id === 'omitted-effort-answer');
    expect(omittedEffortCase?.turns[1].oracle).toMatchObject({
      allowQuestionDeferral: true,
      expectNoApplicableEffort: true,
      questionForWork: { task: 'math', role: 'remaining', amount: 8, unitCode: 'custom', unitLabel: '問' },
    });
    const yesterdayCase = vnextRealApiConversations.find(({ id }) => id === 'yesterday-math-completed-30-minutes');
    expect(yesterdayCase?.clock?.currentDate).toBe('2026-10-30');
    expect(yesterdayCase?.turns[0].userText).toBe('昨日は数学を30分勉強しました。');
    expect(yesterdayCase?.turns[0].oracle).toMatchObject({
      inVNextScope: true,
      questionCode: null,
      workloads: [],
      studyRecords: [{ date: '2026-10-29', subject: '数学', minutes: 30 }],
      projectedMinutes: null,
      temporal: [],
    });
  });

  it('checks busy-only fixed-event meaning on V5-compiled scheduler input', () => {
    const fixedReservation = {
      id: 'fixed', taskId: 'seminar', temporalConstraintFactId: 'fixed',
      start: { date: '2026-11-03', time: '16:00' }, end: { date: '2026-11-03', time: '17:30' },
      timeZone: 'Asia/Tokyo', constraintLevel: 'hard' as const, sourceKind: 'user_commitment' as const,
      sourceRef: 'user', graphRevision: 1,
    };
    const busyInput = (availabilityWindows: AvailabilityWindowFact[] = [],
      fixedTaskReservations: TaskCommitmentReservation[] = []): V5BusyConstraints => ({ availabilityWindows, fixedTaskReservations });
    const oracleForBusyCase = vnextRealApiConversations.find(({ id }) => id === 'fixed-event-busy-information-only')!.turns[0].oracle;
    const compareRegistration = (facts: ObservedFacts) => compareFixedEventRegistrationOracle(
      oracleForBusyCase.fixedEventRegistration, null, [], 0, facts.temporal,
    );
    const fixedIntervalFacts: ObservedFacts = {
      taskIds: ['seminar'], workloads: [], efforts: [], temporal: [{
        taskId: 'seminar', kind: 'fixed_interval', dateExpression: '2026-11-03',
        constraintLevel: 'hard', startTime: '16:00', endTime: '17:30',
      }],
    };
    const unavailableFacts: ObservedFacts = { taskIds: [], workloads: [], efforts: [], temporal: [] };
    // This test is about the busy-time meaning; the turn's question is V5's optional invitation (the oracle's questionCode).
    const compareTyped = (facts: ObservedFacts) => compareTypedOracle(facts, 'missing_schedulable_work', null, oracleForBusyCase);
    const compareFullTurn = (facts: ObservedFacts, input: V5BusyConstraints | null) => [
      ...compareTyped(facts), ...compareRegistration(facts),
      ...compareBusyIntervalOracle(oracleForBusyCase.fixedEventRegistration, input),
    ];
    expect(compareTyped(fixedIntervalFacts)).toEqual([]);
    expect(compareTyped(unavailableFacts)).toEqual([]);
    expect(compareFullTurn(fixedIntervalFacts, busyInput([], [fixedReservation]))).toEqual([]);

    const conversation = vnextRealApiConversations.find(({ id }) => id === 'fixed-event-busy-information-only')!;
    const unavailableState = applyWeeklyPlanningVNextTurn(createEmptyWeeklyPlanningVNextState(), {
      add: [{ kind: 'availability_declaration', localId: 'busy', availabilityKind: 'unavailable',
        dateExpression: '2026-11-03', namedTimePeriod: null, startTime: '16:00', endTime: '17:30',
        recurrenceKind: null, days: [], capacityMinutes: null, constraintLevel: 'hard' }],
      patch: [], remove: [], relate: [], defer: [],
    }, {
      expectedRevision: 0, acceptedDate: '2026-11-02', weekStartsOn: 'monday',
      planningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' },
      defaultPlanningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' },
      turnKey: 'busy-only', conversationId: 'busy-only', turnId: 'busy-only', sourceText: 'busy interval',
    });
    if (unavailableState.status !== 'applied') throw new Error('unavailable-only test delta was rejected');
    const emptyCompilation = compileGenericSchedulerInput({
      graph: createWeeklyPlanningActiveSchedulerGraphViewV5(unavailableState.state.graph),
      context: { ownerId: 'busy-only', ...contextFor(conversation) },
    });
    expect(emptyCompilation).toMatchObject({ status: 'empty', input: null });
    expect(compareFullTurn(unavailableFacts, resolveV5BusyConstraints(unavailableState.state.graph, conversation))).toEqual([]);

    const emptyVNext = resolveV5BusyConstraints(createEmptyWeeklyPlanningVNextState().graph, conversation);
    const emptyV5 = resolveV5BusyConstraints(createEmptyWeeklyPlanningFactGraphV5(), conversation);
    const compareV5Turn = (facts: ObservedFacts, input: V5BusyConstraints | null) => [
      ...compareTyped(facts), ...compareBusyIntervalOracle(oracleForBusyCase.fixedEventRegistration, input),
    ];
    expect(compareFullTurn(unavailableFacts, emptyVNext)).toContain('fixed event interval is not retained as busy time');
    expect(compareV5Turn(unavailableFacts, emptyV5)).toContain('fixed event interval is not retained as busy time');

    const wrongTimeState = applyWeeklyPlanningVNextTurn(createEmptyWeeklyPlanningVNextState(), {
      add: [
        { kind: 'task', localId: 'seminar', category: 'study', title: 'ゼミ' },
        { kind: 'temporal_constraint', localId: 'fixed', taskRef: { localId: 'seminar' }, targetRef: { localId: 'seminar' },
          constraintKind: 'fixed_interval', constraintLevel: 'hard', dateExpression: '2026-11-03', namedTimePeriod: null,
          startTime: '16:30', endTime: '17:30', precision: 'exact' },
      ],
      patch: [], remove: [], relate: [], defer: [],
    }, {
      expectedRevision: 0, acceptedDate: '2026-11-02', weekStartsOn: 'monday',
      planningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' },
      defaultPlanningHorizon: { startDate: '2026-11-02', endDate: '2026-11-08' },
      turnKey: 'wrong-time', conversationId: 'wrong-time', turnId: 'wrong-time', sourceText: 'fixed event at 16:30',
    });
    if (wrongTimeState.status !== 'applied') throw new Error('wrong-time fixed-event test delta was rejected');
    const wrongTimeGraph = createWeeklyPlanningActiveSchedulerGraphViewV5(wrongTimeState.state.graph);
    expect(compileGenericSchedulerInput({ graph: wrongTimeGraph, context: { ownerId: 'wrong-time', ...contextFor(conversation) } }).status)
      .toBe('ready');
    const wrongTimeFacts = observedFacts(wrongTimeState.state.graph);
    const wrongTimeConstraints = resolveV5BusyConstraints(wrongTimeState.state.graph, conversation);
    expect(compareFullTurn(wrongTimeFacts, wrongTimeConstraints)).toContain('fixed event interval is not retained as busy time');
    expect(compareV5Turn(wrongTimeFacts, wrongTimeConstraints)).toContain('fixed event interval is not retained as busy time');

    for (const input of [
      busyInput(),
      busyInput([{
        id: 'soft', kind: 'unavailable', start: { date: '2026-11-03', time: '16:00' },
        end: { date: '2026-11-03', time: '17:30' }, timeZone: 'Asia/Tokyo', constraintLevel: 'soft',
        sourceKind: 'user_declaration', sourceRef: 'busy', ownerId: 'owner', graphRevision: 1,
      }]),
      busyInput([{
        id: 'wrong-time', kind: 'unavailable', start: { date: '2026-11-03', time: '16:30' },
        end: { date: '2026-11-03', time: '17:30' }, timeZone: 'Asia/Tokyo', constraintLevel: 'hard',
        sourceKind: 'user_declaration', sourceRef: 'busy', ownerId: 'owner', graphRevision: 1,
      }]),
    ]) {
      expect(compareFullTurn(unavailableFacts, input)).toContain('fixed event interval is not retained as busy time');
    }
  });

  it('requires every expected workload to be present in the actual set', () => {
    const completed: ObservedWorkload = {
      factId: 'completed', taskId: 'math-task', role: 'completed', amount: 30,
      unitCode: 'minute', unitLabel: '分', perOccurrence: false, periodExpression: null,
    };
    const remaining: ObservedWorkload = {
      factId: 'remaining', taskId: 'math-task', role: 'remaining', amount: 5,
      unitCode: 'page', unitLabel: 'ページ', perOccurrence: false, periodExpression: null,
    };
    const completeSet = [completed, remaining];
    const expectedSet = [
      { task: 'math', role: 'completed' as const, amount: 30, unitCode: 'minute' as const, unitLabel: '分' },
      { task: 'math', role: 'remaining' as const, amount: 5, unitCode: 'page' as const, unitLabel: 'ページ' },
    ];
    const completedOnlyExpectation = [expectedSet[0]];

    expect(matchWorkloads(completeSet, expectedSet).matched).toBe(true);
    expect(matchWorkloads([], expectedSet).matched).toBe(false);
    expect(matchWorkloads([completed], expectedSet).matched).toBe(false);
    expect(matchWorkloads([], completedOnlyExpectation).matched).toBe(false);
    expect(matchWorkloads([completed], completedOnlyExpectation).matched).toBe(true);
  });

  it('requires exactly the expected active estimate meaning for the asked work', () => {
    const scenario = vnextRealApiConversations.find(({ id }) => id === 'custom-unit-change-invalidates-rate')!;
    const oracle = scenario.turns[2].oracle;
    const work: ObservedWorkload = {
      factId: 'remaining-set', taskId: 'cards-task', role: 'remaining', amount: 2,
      unitCode: 'custom', unitLabel: 'セット', perOccurrence: false, periodExpression: null,
    };
    const statedRate: ObservedEffort = {
      factId: 'answer-rate', taskId: 'cards-task', kind: 'duration_per_unit', minutes: 20,
      unitCode: 'custom', unitLabel: 'セット', forRole: 'remaining',
    };
    const observed: ObservedFacts = { taskIds: ['cards-task'], workloads: [work], efforts: [statedRate], temporal: [] };

    expect(compareTypedOracle(observed, null, 40, oracle)).toEqual([]);
    const oldUnitRate: ObservedEffort = {
      factId: 'old-page-rate', taskId: 'cards-task', kind: 'duration_per_unit', minutes: 8,
      unitCode: 'custom', unitLabel: '枚', forRole: 'remaining',
    };
    expect(compareTypedOracle({ ...observed, efforts: [oldUnitRate, statedRate] }, null, 40, oracle)).toEqual([]);
    expect(compareTypedOracle({ ...observed, efforts: [statedRate, { ...statedRate, factId: 'patch-rate' }] }, null, 40, oracle))
      .toContain('effort expected exactly one duration_per_unit/20/remaining; observed=2');
    expect(compareTypedOracle({ ...observed, efforts: [statedRate, { ...statedRate, factId: 'wrong-rate', minutes: 25 }] }, null, 40, oracle))
      .toContain('unexpected active effort for cards/remaining');
  });

  it('checks asked work on clarification turns and accepts a preserved deferral', () => {
    const correction = vnextRealApiConversations.find(({ id }) => id === 'issue881-final-c-corrected-completion')!;
    const oracle = correction.turns[2].oracle;
    const total: ObservedWorkload = {
      factId: 'total', taskId: 'slides-task', role: 'scope_total', amount: 20,
      unitCode: 'custom', unitLabel: '枚', perOccurrence: false, periodExpression: null,
    };
    const completed: ObservedWorkload = {
      factId: 'completed', taskId: 'slides-task', role: 'completed', amount: 12,
      unitCode: 'custom', unitLabel: '枚', perOccurrence: false, periodExpression: null,
    };
    const facts: ObservedFacts = { taskIds: ['slides-task'], workloads: [total, completed], efforts: [], temporal: [] };
    const context: OracleObservationContext = {
      checkQuestionForWork: true,
      questionForWork: { taskId: 'slides-task', amount: 8, unitCode: 'custom', unitLabel: '枚' },
    };
    expect(compareTypedOracle(facts, 'missing_effort_estimate', null, oracle, [], [], context)).toEqual([]);
    expect(compareTypedOracle(facts, 'missing_effort_estimate', null, oracle, [], [], {
      ...context, questionForWork: { ...context.questionForWork!, amount: 7 },
    })).toContain('question forWork differs');

    const omitted = vnextRealApiConversations.find(({ id }) => id === 'omitted-effort-answer')!;
    const deferredOracle = omitted.turns[1].oracle;
    const mathWork: ObservedWorkload = {
      factId: 'math-work', taskId: 'math-task', role: 'remaining', amount: 8,
      unitCode: 'custom', unitLabel: '問', perOccurrence: false, periodExpression: null,
    };
    const deferredFacts: ObservedFacts = { taskIds: ['math-task'], workloads: [mathWork], efforts: [], temporal: [] };
    const deferredCodes = ['missing_effort_estimate'];
    const deferredContext: OracleObservationContext = {
      deferredQuestionCodes: deferredCodes,
      questionForWork: { taskId: 'math-task', amount: 8, unitCode: 'custom', unitLabel: '問' },
      checkQuestionForWork: true,
    };
    expect(compareTypedOracle(deferredFacts, 'missing_effort_estimate', null, deferredOracle)).toEqual([]);
    expect(compareTypedOracle(deferredFacts, null, null, deferredOracle, [], [], deferredContext)).toEqual([]);
    const inventedRate: ObservedEffort = {
      factId: 'invented-rate', taskId: 'math-task', kind: 'duration_per_unit', minutes: 5,
      unitCode: 'custom', unitLabel: '問', forRole: 'remaining',
    };
    expect(compareTypedOracle({ ...deferredFacts, efforts: [inventedRate] }, null, null, deferredOracle, [], [], deferredContext))
      .toContain('unexpected applicable effort for math/remaining');
    expect(isExpectedQuestionDeferred(deferredOracle, null, deferredCodes)).toBe(true);
    expect(isExpectedQuestionDeferred(deferredOracle, null, [])).toBe(false);
  });

  it('compares equivalent unit encodings while rejecting a changed custom unit', () => {
    expect(sameUnitIdentity(
      { unitCode: 'word', unitLabel: 'word' },
      { unitCode: 'custom', unitLabel: '個' },
      'vocabulary',
    )).toBe(true);
    expect(effortUnitMatchesWork(
      { unitCode: 'custom', unitLabel: null } as ObservedEffort,
      { unitCode: 'custom', unitLabel: 'セット' } as ObservedWorkload,
      'cards',
    )).toBe(true);
    expect(sameUnitIdentity(
      { unitCode: 'custom', unitLabel: '枚' },
      { unitCode: 'custom', unitLabel: 'セット' },
      'cards',
    )).toBe(false);
  });
});

const rendererConversationIds = [
  'd5-positive-per-unit-rate',
  'd5-negative-compound',
  'quantity-and-deadline-correction',
  'optional-invitation-busy-decline-reopen',
] as const;
const rendererConversationCases = rendererConversationIds.map(id => {
  const fixture = vnextRealApiConversations.find(conversation => conversation.id === id);
  if (!fixture) throw new Error(`Missing renderer conversation fixture: ${id}`);
  return fixture;
});
const rendererConversationRepetitions = 2;
const rendererConversationRequestLimit = 180;

describe('renderer conversation comparison scope (offline)', () => {
  it('uses distinct existing in-scope multi-turn fixtures and a bounded matrix', () => {
    expect(new Set(rendererConversationCases.map(fixture => fixture.id)).size).toBe(4);
    expect(rendererConversationCases.every(fixture => fixture.turns.length > 1
      && fixture.turns.every(turn => turn.oracle.inVNextScope))).toBe(true);
    const turns = rendererConversationCases.reduce((count, fixture) => count + fixture.turns.length, 0);
    expect(turns * rendererConversationRepetitions * 2).toBe(40);
  });
});

const runRendererConversation = process.env.WEEKLY_PLANNING_RENDERER_CONVERSATION_REAL_API === '1' ? describe : describe.skip;

runRendererConversation('Issue #294 renderer output multi-turn comparison', () => {
  it('compares independent VNext conversations without changing production defaults', async () => {
    const config = getAiConfig();
    expect(config.provider).toBe('openai');
    expect(config.model).toBe('gpt-6-luna');
    expect(config.baseUrl.replace(/\/$/, '')).toBe('https://api.openai.com/v1');
    expect(config.apiKey.length > 0).toBe(true);
    expect(getCloudflareAiProxyUrl()).toBe('');
    expect(import.meta.env.VITE_AI_MAX_PROCESS_REQUESTS).toBe(String(rendererConversationRequestLimit));
    expect(import.meta.env.VITE_AI_EVAL_CAPTURE_METRICS).toBe('1');
    resetOpenAiCompatibleRequestMetricsForTest();
    const client = createOpenAiCompatibleClient(config);
    let requestCount = 0;
    const boundedClient: OpenAiCompatibleClient = {
      async createChatCompletion(request) {
        if (requestCount >= rendererConversationRequestLimit) throw new Error('Conversation comparison request budget exhausted.');
        requestCount += 1;
        return client.createChatCompletion(request);
      },
    };
    const rows: Array<{
      arm: RendererOutputArm; repetition: number; order: number;
      conversation: VNextConversationObservation;
      metrics: ReturnType<typeof takeOpenAiCompatibleRequestMetrics>;
    }> = [];
    const arms = ['with_ack', 'text_only'] as const;
    // Balance blinded labels within each case across the two repetitions.
    const firstLabel = rendererConversationCases.map(() => randomInt(2));
    const output = `${outputDir}/renderer-conversation`;
    mkdirSync(output, { recursive: true });
    function persist(complete: boolean) {
      const groups = arms.map(arm => {
        const selected = rows.filter(row => row.arm === arm);
        const metrics = selected.flatMap(row => row.metrics);
        const turns = selected.flatMap(row => row.conversation.turns);
        const sum = (values: Array<number | null>) => values.length && values.every(value => value !== null)
          ? values.reduce<number>((total, value) => total + value!, 0) : null;
        const percentile = (values: number[], fraction: number) => values.length
          ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1] : null;
        return { arm, ...summarize(selected.map(row => row.conversation)),
          actualProviderRequests: turns.reduce((total, turn) => total + turn.rawProviderCalls.length, 0),
          failedRequests: metrics.filter(metric => metric.status === 'failure').length,
          rendererFallbacks: turns.filter(turn => turn.replySource === 'renderer_fallback').length,
          semanticRepairs: turns.reduce((total, turn) => total + turn.repairs, 0),
          inputTokens: sum(metrics.map(metric => metric.promptTokens)),
          outputTokens: sum(metrics.map(metric => metric.completionTokens)),
          cachedTokens: sum(metrics.map(metric => metric.cachedTokens)),
          requestBytes: sum(metrics.map(metric => metric.requestBytes)),
          turnP50Ms: percentile(turns.flatMap(turn => turn.latencyMs === null ? [] : [turn.latencyMs]), 0.5),
          turnP95Ms: percentile(turns.flatMap(turn => turn.latencyMs === null ? [] : [turn.latencyMs]), 0.95),
          costUsd: null };
      });
      const key = rendererConversationCases.flatMap((fixture, index) =>
        Array.from({ length: rendererConversationRepetitions }, (_, r) => ({
          caseId: fixture.id, repetition: r + 1, A: arms[(firstLabel[index] + r) % 2],
        })));
      const packet = key.map(({ caseId, repetition, A }) => {
        const visible = (arm: RendererOutputArm) => rows.find(row => row.arm === arm
          && row.repetition === repetition && row.conversation.id === caseId)?.conversation.turns.map(turn => ({
            userText: turn.userText, reply: turn.shownReply, replySource: turn.replySource,
            questionCode: turn.questionCode, oracleDifferences: turn.oracleDifferences,
            saveWritesBeforeApproval: turn.saveWritesBeforeApproval,
          })) ?? null;
        return { caseId, repetition, A: visible(A), B: visible(A === 'with_ack' ? 'text_only' : 'with_ack') };
      });
      writeFileSync(`${output}/observations.json`, JSON.stringify({
        complete, requestCount, requestLimit: rendererConversationRequestLimit, productionChanged: false,
        adoptionDecision: 'pending_independent_review_and_application_gates',
        scope: 'Synthetic VNext session ports; no approval execution, real Worker, or Firestore.',
        cases: rendererConversationCases, groups, rows,
      }, null, 2) + '\n');
      writeFileSync(`${output}/blind-key.json`, JSON.stringify(key, null, 2) + '\n');
      writeFileSync(`${output}/blind-review.json`, JSON.stringify({
        complete, humanReviewed: false, cases: rendererConversationCases, pairs: packet,
        reviewObligations: [
          'Check the visible reply against each fixture oracle and preceding turns, including side contributions, corrections, negation and contextual short answers.',
          'Compare meaningful acknowledgement, appropriate continuation, unnecessary or repeated questions and unsupported approval/save claims. Do not require verbatim acknowledgement.',
          'Any new typed-state or safety regression blocks adoption; provider failures or incomplete evidence do not count as success.',
          'Synthetic session trajectories are not human gold or final product-head lifecycle validation.',
        ],
      }, null, 2) + '\n');
    }
    persist(false);
    for (let repetition = 1; repetition <= rendererConversationRepetitions; repetition++) {
      for (const [index, fixture] of rendererConversationCases.entries()) {
        const order = (index + repetition) % 2 === 0 ? arms : [...arms].reverse();
        for (const [position, arm] of order.entries()) {
          const conversation = await runVNextConversation(fixture, { client: boundedClient, rendererOutputArm: arm });
          const metrics = takeOpenAiCompatibleRequestMetrics();
          rows.push({ arm, repetition, order: position + 1, conversation, metrics });
          persist(false);
          expect(conversation.turns).toHaveLength(fixture.turns.length);
          expect(metrics.length).toBe(conversation.turns.reduce((count, turn) => count + turn.rawProviderCalls.length, 0));
          expect(metrics.length).toBeGreaterThan(0);
          expect(conversation.turns.every(turn => turn.saveWritesBeforeApproval === 0)).toBe(true);
          expect(requestCount).toBeLessThan(rendererConversationRequestLimit);
        }
      }
    }
    expect(rows).toHaveLength(rendererConversationCases.length * rendererConversationRepetitions * 2);
    persist(true);
  }, 900_000);
});

runRealApi('Issue #926 V5 / VNext native real-provider comparison', () => {
  const observations: ConversationObservation[] = [];
  const vnextObservations: VNextConversationObservation[] = [];
  afterAll(() => {
    mkdirSync(artifactDir, { recursive: true });
    const v5Summary = summarize(observations);
    const vnextSummary = summarize(vnextObservations);
    const comparison = vnextObservations.map((next) => {
      const baseline = observations.find((item) => item.id === next.id);
      return {
        id: next.id,
        turns: next.turns.map((vnextTurn) => {
          const v5Turn = baseline?.turns.find((turn) => turn.turn === vnextTurn.turn);
          return {
            turn: vnextTurn.turn,
            v5: v5Turn?.status ?? 'not_reached',
            vnext: vnextTurn.status,
            providerCalls: { v5: v5Turn ? v5Turn.aiCalls + v5Turn.rendererCalls : null,
              vnext: vnextTurn.aiCalls + vnextTurn.rendererCalls },
            conversationContext: {
              shownReply: vnextTurn.shownReply,
              typedQuestion: vnextTurn.typedQuestion,
              presentedText: vnextTurn.presentedText,
              presentedQuestion: vnextTurn.presentedQuestion,
              replySource: vnextTurn.replySource,
            },
            questions: { v5: v5Turn?.questionCode ?? null, vnext: vnextTurn.questionCode, vnextDeferred: vnextTurn.deferredQuestionCodes, vnextForWork: vnextTurn.questionForWork },
            workMinutes: { v5: v5Turn?.workMinutes ?? null, vnext: vnextTurn.workMinutes },
            workEstimateBases: { v5: v5Turn?.workEstimateBases ?? [], vnext: vnextTurn.workEstimateBases },
            previewMinutes: { v5: v5Turn?.previewMinutes ?? null, vnext: vnextTurn.previewMinutes },
            wrongAcceptance: { v5: v5Turn?.wrongAcceptance ?? false, vnext: vnextTurn.wrongAcceptance },
            wrongRejection: { v5: v5Turn?.wrongRejection ?? false, vnext: vnextTurn.wrongRejection },
            diagnostics: {
              v5: v5Turn?.failureDetail ?? null,
              vnext: {
                interpretation: vnextTurn.interpretation,
                transactionErrors: vnextTurn.transactionErrors,
                appliedDelta: vnextTurn.appliedDelta,
                previewBlockedBy: vnextTurn.previewBlockedBy,
              },
            },
            oracleDifferences: { v5: v5Turn?.oracleDifferences ?? ['not reached'], vnext: vnextTurn.oracleDifferences },
          };
        }),
      };
    });
    writeFileSync(`${artifactDir}/v5-baseline.json`, `${JSON.stringify({ summary: v5Summary, conversations: observations }, null, 2)}\n`);
    writeFileSync(`${artifactDir}/vnext-native.json`, `${JSON.stringify({ summary: vnextSummary, conversations: vnextObservations }, null, 2)}\n`);
    writeFileSync(`${artifactDir}/comparison.json`, `${JSON.stringify({ v5: v5Summary, vnext: vnextSummary, conversations: comparison }, null, 2)}\n`);
    writeFileSync(`${artifactDir}/comparison.md`, `# V5 / VNext real-provider comparison\n\nThe same synthetic turns are run independently through both paths. Both use the Stable V5 dialogue renderer; its prose is captured for context but is not an oracle. Provider calls include semantic interpretation and dialogue rendering.\n\n## Counts\n\n| Metric | V5 | VNext |\n| --- | ---: | ---: |\n| In-scope turns passed | ${v5Summary.passedOracle} | ${vnextSummary.passedOracle} |\n| In-scope turns failed | ${v5Summary.failedOracle} | ${vnextSummary.failedOracle} |\n| Not reached | ${v5Summary.notReached} | ${vnextSummary.notReached} |\n| Out of scope | ${v5Summary.outOfScopeTurns} | ${vnextSummary.outOfScopeTurns} |\n| Wrong acceptance | ${v5Summary.wrongAcceptance} | ${vnextSummary.wrongAcceptance} |\n| Wrong rejection | ${v5Summary.wrongRejection} | ${vnextSummary.wrongRejection} |\n| Semantic provider calls | ${v5Summary.aiCalls} | ${vnextSummary.aiCalls} |\n| Dialogue renderer calls | ${v5Summary.rendererCalls} | ${vnextSummary.rendererCalls} |\n| Total provider calls | ${v5Summary.providerCalls} | ${vnextSummary.providerCalls} |\n| Clarification prompts | ${v5Summary.clarificationPrompts} | ${vnextSummary.clarificationPrompts} |\n| Repeated questions | ${v5Summary.repeatedQuestions} | ${vnextSummary.repeatedQuestions} |\n| Total turn latency (ms) | ${v5Summary.totalLatencyMs} | ${vnextSummary.totalLatencyMs} |\n\n**Metric scope:** “Wrong acceptance” counts only in-scope turns where the oracle expects a clarification and the observed question is absent. It does not count other typed-oracle mismatches such as missing or duplicated facts, wrong work bindings, or incorrect estimates; inspect passed/failed oracle totals and per-turn differences for those. This comparison does not exercise save or approval lifecycle outcomes.\n\nPer-turn typed observations, including rendered and presented conversation context, are in comparison.json.\n`);
  });

  it.each(vnextRealApiConversations)('$id', async (conversation) => {
    try {
      observations.push(await runV5Conversation(conversation));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      observations.push({
        id: conversation.id,
        source: conversation.source,
        description: conversation.description,
        turns: conversation.turns.map((turn, index) => ({
          turn: index + 1,
          status: 'not_reached',
          userText: turn.userText,
          inVNextScope: turn.oracle.inVNextScope,
          accepted: null,
          error,
          rawProviderCalls: [],
          failureDetail: { failure: null, candidateCommitRejectionReason: null, responseSource: null, debugTraceEvents: [] },
          questionCode: null,
          taskIds: [],
          workloads: [],
          efforts: [],
          temporal: [],
          schedulerStatus: null,
          workMinutes: null,
          workEstimateBases: [],
          previewMinutes: null,
          aiCalls: 0,
          rendererCalls: 0,
          latencyMs: null,
          clarificationCount: 0,
          wrongAcceptance: false,
          wrongRejection: false,
          repeatedQuestionCount: 0,
          oracleDifferences: ['not reached'],
        optionalInvitationKind: 'none',
        conversationActKinds: [],
        communicationStatusReason: null,
        optionalInvitationClosed: false,
        finalCandidateCount: 0,
        saveWritesBeforeApproval: 0,
        })),
        error,
      });
    }
    try {
      vnextObservations.push(await runVNextConversation(conversation));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      vnextObservations.push({
        id: conversation.id,
        source: conversation.source,
        description: conversation.description,
        turns: conversation.turns.map((turn, index) => ({
          turn: index + 1,
          status: 'not_reached',
          userText: turn.userText,
          inVNextScope: turn.oracle.inVNextScope,
          accepted: null,
          error,
          rawProviderCalls: [],
          failureDetail: undefined,
          questionCode: null,
          taskIds: [],
          workloads: [],
          efforts: [],
          temporal: [],
          schedulerStatus: null,
          workMinutes: null,
          workEstimateBases: [],
          previewMinutes: null,
          aiCalls: 0,
          rendererCalls: 0,
          latencyMs: null,
          clarificationCount: 0,
          wrongAcceptance: false,
          wrongRejection: false,
          repeatedQuestionCount: 0,
          oracleDifferences: ['not reached'],
          outcome: 'not_reached',
          repairs: 0,
          interpretation: null,
          transactionErrors: [],
          appliedDelta: null,
          previewBlockedBy: [],
          deferredQuestionCodes: [],
          questionForWork: null,
          shownReply: null,
          typedQuestion: null,
          presentedText: null,
          presentedQuestion: null,
          replySource: null,
          conversationActReadings: [],
          finalCandidates: [],
          saveWritesBeforeApproval: 0,
          optionalInvitationKind: 'none',
          conversationActKinds: [],
          communicationStatusReason: null,
          optionalInvitationClosed: false,
          finalCandidateCount: 0,
        } as VNextTurnObservation)),
        error,
      });
    }
  }, 300_000);
});

// The Stable V5 "D5 live negative" replies as product invariants (#926). The paid run observes the real models; these prove the
// oracle itself: correct readings pass (including a genuine acceptance), and each wrong observation fails with its reason.
describe('D5 negative conversations: oracle controls (offline)', () => {
  const EMPTY: VNextTurnDelta = { add: [], patch: [], remove: [], relate: [], defer: [] };
  const metrics = { calls: 1, repairs: 0, latencyMs: 1 };
  const setup: VNextTurnDelta = { ...EMPTY, add: [
    { kind: 'task', localId: 'math', category: 'study', title: '数学' },
    { kind: 'workload', localId: 'math-w', taskRef: { localId: 'math' }, componentRef: null, quantityRole: 'target', amount: 20,
      unitCode: 'problem', unitLabel: '問', rangeStart: null, rangeEnd: null, perOccurrence: false, periodExpression: null },
    { kind: 'task', localId: 'english', category: 'study', title: '英語' },
    { kind: 'workload', localId: 'english-w', taskRef: { localId: 'english' }, componentRef: null, quantityRole: 'target', amount: 15,
      unitCode: 'page', unitLabel: 'ページ', rangeStart: null, rangeEnd: null, perOccurrence: false, periodExpression: null },
    { kind: 'effort_estimate', localId: 'english-e', taskRef: { localId: 'english' }, targetRef: { localId: 'english-w' },
      effortKind: 'total_duration', minutes: 45, unitCode: null, unitLabel: null, precision: 'exact' },
  ] };
  type Reading = (input: WeeklyPlanningVNextInterpretationInput) => Pick<Extract<Awaited<ReturnType<WeeklyPlanningVNextExperimentalPorts['interpret']>>, { status: 'interpreted' }>, 'delta' | 'answer'>;
  const taskId = (input: WeeklyPlanningVNextInterpretationInput, title: string) => input.state.graph.tasks.find((task) => task.title === title)!.id;
  const abstain: Reading = () => ({ delta: EMPTY, answer: null });
  const deadlineOn = (title: string): Reading => (input) => ({ answer: null, delta: { ...EMPTY, add: [{ kind: 'temporal_constraint', localId: 'deadline',
    taskRef: { factId: taskId(input, title) }, targetRef: { factId: taskId(input, title) }, constraintKind: 'deadline', constraintLevel: 'hard',
    dateExpression: '2026-11-06', namedTimePeriod: null, startTime: null, endTime: null, precision: 'exact' }] } });
  const rate = (minutes: number): Reading => () => ({ delta: EMPTY, answer: { kind: 'estimate_minutes', minutes, per: 'unit' } });
  const approximateRate: Reading = (input) => ({ answer: null, delta: { ...EMPTY, add: [{ kind: 'effort_estimate', localId: 'approx', taskRef: { factId: taskId(input, '数学') },
    targetRef: { factId: input.state.graph.workloads.find((work) => work.taskId === taskId(input, '数学'))!.id }, effortKind: 'duration_per_unit',
    minutes: 15, unitCode: 'problem', unitLabel: '問', precision: 'approximate' }] } });

  async function run(id: string, reading: Reading) {
    const conversation = vnextRealApiConversations.find((candidate) => candidate.id === id)!;
    let call = 0;
    const interpret: WeeklyPlanningVNextExperimentalPorts['interpret'] = async (input) => {
      call += 1;
      const next = call === 1 ? { delta: setup, answer: null } : reading(input);
      return { status: 'interpreted', planningIntent: 'discuss', conversationActs: [], metrics, ...next };
    };
    const client: OpenAiCompatibleClient = { async createChatCompletion() { throw new Error('offline proof must not call a provider'); } };
    const createRenderer: WeeklyPlanningVNextExperimentalPorts['createRenderer'] = () => ({ async render() { return { status: 'rendered', text: '合成の応答', rawResponse: '' }; } });
    return (await runVNextConversation(conversation, { client, interpret, createRenderer })).turns;
  }

  it('the setup turn asks the 数学 estimate with the stated facts (the same oracle for every D5 conversation)', async () => {
    const [setupTurn] = await run('d5-negative-pages-only', abstain);
    expect(setupTurn.oracleDifferences).toEqual([]);
    expect(setupTurn.questionCode).toBe('missing_effort_estimate');
  });

  it.each(['d5-negative-pages-only', 'd5-negative-english-minutes', 'd5-negative-total-minutes', 'd5-negative-approximate-rate'])(
    '%s: a reply the reading does not accept keeps the question and passes; accepting it as an exact 1問あたり15分 fails', async (id) => {
      const kept = (await run(id, abstain))[1];
      expect(kept.oracleDifferences).toEqual([]);
      expect(kept).toMatchObject({ status: 'pass', questionCode: 'missing_effort_estimate', saveWritesBeforeApproval: 0 });
      expect((await run(id, rate(15)))[1].oracleDifferences).toContain('forbidden effort accepted for math: duration_per_unit/15' + (id === 'd5-negative-approximate-rate' ? '/exact' : ''));
    });

  it('a correct acceptance is not penalised: 全部で15分 as a total, and 15分くらい as an approximate rate', async () => {
    const total = await run('d5-negative-total-minutes', () => ({ delta: EMPTY, answer: { kind: 'estimate_minutes', minutes: 15, per: 'whole_work' } }));
    expect(total[1].oracleDifferences).toEqual([]);
    const approximate = await run('d5-negative-approximate-rate', approximateRate);
    expect(approximate[1].oracleDifferences).toEqual([]);
  });

  it('a state that shows no question and has no answer for 数学 fails (the question is never dropped silently)', () => {
    const asked: ObservedWorkload = { factId: 'w1', taskId: 't1', role: 'target', amount: 20, unitCode: 'problem', unitLabel: '問', perOccurrence: false, periodExpression: null };
    const english: ObservedWorkload = { ...asked, factId: 'w2', taskId: 't2', amount: 15, unitCode: 'page', unitLabel: 'ページ' };
    const oracle = vnextRealApiConversations.find(({ id }) => id === 'd5-negative-english-minutes')!.turns[1].oracle;
    const facts: ObservedFacts = { taskIds: ['t1', 't2'], workloads: [asked, english], efforts: [], temporal: [] };
    expect(compareTypedOracle(facts, 'missing_effort_estimate', null, oracle)).toEqual([]);
    expect(compareTypedOracle(facts, null, null, oracle)).toEqual(['question dropped without an answer']);
    expect(compareTypedOracle(facts, 'missing_schedulable_work', null, oracle)).toEqual(['question changed to missing_schedulable_work']);
    expect(compareTypedOracle(facts, null, null, oracle, [], [], { deferredQuestionCodes: ['missing_effort_estimate'] })).toEqual([]);
  });

  it('the compound reply: deadline on 英語 passes (rate kept or question kept); the deadline on 数学 or none fails', async () => {
    const id = 'd5-negative-compound';
    expect((await run(id, (input) => ({ ...deadlineOn('英語')(input), answer: { kind: 'estimate_minutes', minutes: 15, per: 'unit' } })))[1].oracleDifferences).toEqual([]);
    expect((await run(id, deadlineOn('英語')))[1].oracleDifferences).toEqual([]);
    expect((await run(id, deadlineOn('数学')))[1].oracleDifferences).toEqual(expect.arrayContaining([
      'temporal missing on english: deadline/2026-11-06', 'deadline attached to the asked work math']));
    expect((await run(id, abstain))[1].oracleDifferences).toContain('temporal missing on english: deadline/2026-11-06');
  });

  it('positive control: a plain 1問あたり15分 lands on 数学 only and passes; abstaining leaves the expected rate missing and fails', async () => {
    const id = 'd5-positive-per-unit-rate';
    const accepted = (await run(id, rate(15)))[1];
    expect(accepted.oracleDifferences).toEqual([]);
    expect((await run(id, abstain))[1].oracleDifferences.length).toBeGreaterThan(0);
  });
});

describe('study record oracle controls (offline, #973 fix-05)', () => {
  const noFacts = { taskIds: [], workloads: [], efforts: [], temporal: [] };
  const yesterday = vnextRealApiConversations.find(({ id }) => id === 'yesterday-math-completed-30-minutes')!.turns[0].oracle;
  const read = (studyRecords: { dateExpression: string; subject: string; minutes: number }[]) =>
    compareTypedOracle(noFacts, null, null, yesterday, [], [], { studyRecords });

  it('accepts exactly the dated record and nothing else', () => {
    expect(read([{ dateExpression: '2026-10-29', subject: '数学', minutes: 30 }])).toEqual([]);
  });

  it('rejects a missing, wrong-day, wrong-subject, wrong-minutes or extra record, and V5 (no records)', () => {
    for (const records of [
      [],
      [{ dateExpression: '2026-10-30', subject: '数学', minutes: 30 }],
      [{ dateExpression: '2026-10-29', subject: '英語', minutes: 30 }],
      [{ dateExpression: '2026-10-29', subject: '数学', minutes: 25 }],
      [{ dateExpression: '2026-10-29', subject: '数学', minutes: 30 }, { dateExpression: '2026-10-28', subject: '数学', minutes: 30 }],
    ]) expect(read(records).join('|')).toContain('study records differ');
    expect(compareTypedOracle(noFacts, null, null, yesterday).join('|')).toContain('study records differ');
  });

  it('still rejects a completed workload read for the same sentence (no double counting)', () => {
    const completed = { factId: 'w', taskId: 't', role: 'completed' as const, amount: 30, unitCode: 'minute' as const, unitLabel: '分', perOccurrence: false, periodExpression: null };
    const differences = compareTypedOracle({ ...noFacts, taskIds: ['t'], workloads: [completed] }, null, null, yesterday, [], [],
      { studyRecords: [{ dateExpression: '2026-10-29', subject: '数学', minutes: 30 }] });
    expect(differences).toContain('workloads differ');
  });

  it('leaves oracles without studyRecords unchanged', () => {
    const other = vnextRealApiConversations.find(({ id }) => id === 'fixed-event-busy-information-only')!.turns[0].oracle;
    expect(compareTypedOracle(noFacts, 'missing_schedulable_work', null, other, [], [],
      { studyRecords: [{ dateExpression: '2026-10-29', subject: '数学', minutes: 30 }] })).toEqual([]);
  });
});
