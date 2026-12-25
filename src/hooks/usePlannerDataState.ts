import { UserFacingError } from '../lib/userFacingError';
import { prepareStudyMaterialRecord } from '../domain/studyMaterialRecord';
import { createDuplicatePlanDraft } from '../lib/scheduleItemActions';
import { getEntryDurationMinutes, isValidPlanEntryTimeRange } from '../lib/entryTimeRange';
import { prepareActualProgressSource, preserveMonthEventActualSources, type PlanActualDetachment } from '../domain/actualProgressSource';
import { buildRecurringMonthEventEdit, type MonthEventEditRequest } from '../domain/recurringMonthEvent';
import { buildDayTimetableTimeEdit, type DayTimetableTimeChange } from '../domain/dayTimetableTimeEdit';
import { buildDayOccurrenceCancellation } from '../domain/dayOccurrenceCancellation';
import { requireCurrentTimetableImportTemplates } from '../domain/timetableImportAdmission';
import type { ScheduleOccurrence } from '../domain/scheduleOccurrence';
import type { StartupSessionCapability } from '../lib/startupSessionScope';
import { startupTiming } from '../lib/startupTiming';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PlannerMutationReconciliation } from '../domain/plannerMutationReconciliation';
import { PlannerMutationScopeExpiredError, usePlannerMutationScope, useScopedPlannerState } from './usePlannerMutationScope';
import { useOptimisticPlannerState } from './useOptimisticPlannerState';
import { useTodoMutationAdmission } from './useTodoMutationAdmission';
import { ActualMutationAdmissionError, actualUnavailableMessage, useActualMutationAdmission, MaterialMutationAdmissionError, materialStaleMessage, materialRefreshMessage, type MaterialEditBaseline, type ActualActionTarget } from './useActualMutationAdmission';
import { removeByKey, upsertByKey } from '../lib/collections';
import {
  isSameMonth,
  minutesBetween,
  sortByDateTime,
  startOfMonth,
  todayIsoDate,
} from '../lib/date';
import {
  createTimetableTermId,
  createTimetableTermLabel,
  normalizeTimetableDate,
  sortTimetableTerms,
} from '../domain/timetableDataNormalization';
import {
  PlannerDataReadAuthority,
  type PlannerDataAvailability,
  type PlannerDataRecovery,
  type PlannerRepairTarget,
  type PlannerDataOwnerScope,
} from '../domain/plannerDataReadAuthority';
import {
  normalizePlannerTimetableData,
  sortAndUpsertPlans,
  upsertActualsById,
  upsertActualByOccurrenceKey,
  applyRecurringPlanProjection,
  applyRecurringActualProjection,
  resolveActualMaterialProgress,
} from '../domain/plannerDataTransforms';
import { createId } from '../lib/id';
import { buildPlanOccurrenceKey, getActualOccurrenceKey } from '../lib/planRecurrence';
import { sortMonthEvents } from '../lib/monthEvents';
import { validateMonthEventDraft } from '../lib/monthEventEditor';
import { plannerRepository } from '../repositories';
import { supportsScopedRecurringPlanEdits } from '../domain/recurringPlan';
import {
  buildRecurringPlanDeleteMutation,
  buildRecurringPlanEditMutation,
} from '../domain/recurringPlanMutation';
import {
  createActualFromDraft,
  createDayNoteFromDraft,
  createEmptyPlanDraft,
  createMonthEventFromDraft,
  createPlanDraftFromPlan,
  createPlanFromDraft,
  resolveDayNoteDraft,
} from '../domain/planner';
import type {
  Actual,
  ActualDraft,
  DayNote,
  DayNoteDraft,
  MonthEvent,
  MonthEventDraft,
  Plan,
  PlanDraft,
  RecurringPlanScope,
  ScheduleTemplate,
  ScheduleTemplateDraft,
  StudyMaterial,
  StudyMaterialDraft,
  StudySubject,
  StudySubjectDraft,
  TimetablePeriod,
  TimetablePeriodDraft,
  TimetableTerm,
  TimetableTermDraft,
  TodoTask,
  TodoTaskDraft,
  ViewMode,
} from '../types/domain';
import type { WeekPlanMoveTarget } from '../lib/weekPlanDrag';
import type { ShowNotice } from './useNoticeState';
import { isDurationActual } from '../lib/actualDuration';
import { buildDurationActuals, type DurationActualInput } from '../domain/durationActuals';
import type { DurationActual } from '../types/domain';

interface UsePlannerDataStateOptions {
  userId: string | null;
  showNotice: ShowNotice;
  startupScope?: Pick<StartupSessionCapability, 'isCurrent'>;
  deferDayNotes?: boolean;
}

interface PendingRecurringPlanActionState {
  kind: 'edit' | 'delete';
  plan: Plan;
  draft?: PlanDraft;
}

function getErrorDiagnostics(error: unknown): {
  code: string | null;
  message: string | null;
  customData?: unknown;
} {
  if (!error || typeof error !== 'object') {
    return {
      code: null,
      message: null,
    };
  }

  const firebaseError = error as {
    code?: unknown;
    message?: unknown;
    customData?: unknown;
  };

  return {
    code: typeof firebaseError.code === 'string' ? firebaseError.code.trim() || null : null,
    message: typeof firebaseError.message === 'string' ? firebaseError.message.trim() || null : null,
    customData: firebaseError.customData,
  };
}

function resolveUserFacingError(error: unknown, fallback: string): UserFacingError {
  return error instanceof UserFacingError ? error : new UserFacingError(fallback);
}

function summarizePlanForLog(plan: Plan) {
  return {
    id: plan.id,
    seriesId: plan.seriesId,
    userId: plan.userId,
    date: plan.date,
    occurrenceDate: plan.occurrenceDate ?? null,
    title: plan.title,
    repeat: plan.repeat,
    repeatUntil: plan.repeatUntil,
    excludedDates: plan.excludedDates,
    recurrenceRuleKinds: plan.recurrenceRules.map((rule) => rule.kind),
    hasOverrides: plan.recurrenceRules.some(
      (rule) => rule.isOverride || rule.kind === 'date',
    ),
  };
}

function sortStudySubjects(subjects: StudySubject[]): StudySubject[] {
  return subjects
    .slice()
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, 'ja') ||
        left.createdAt.localeCompare(right.createdAt),
    );
}

function sortStudyMaterials(materials: StudyMaterial[]): StudyMaterial[] {
  return materials
    .slice()
    .sort(
      (left, right) =>
        left.subjectName.localeCompare(right.subjectName, 'ja') ||
        left.name.localeCompare(right.name, 'ja') ||
        left.createdAt.localeCompare(right.createdAt),
    );
}

export interface UsePlannerDataStateResult {
  plans: Plan[];
  actuals: Actual[];
  dayNotes: DayNote[];
  monthEvents: MonthEvent[];
  todos: TodoTask[];
  studySubjects: StudySubject[];
  studyMaterials: StudyMaterial[];
  scheduleTemplates: ScheduleTemplate[];
  timetableTerms: TimetableTerm[];
  timetablePeriods: TimetablePeriod[];
  plannerDataAvailability: PlannerDataAvailability;
  plannerDataRecovery: PlannerDataRecovery | null;
  retryPlannerData: () => Promise<void>;
  isPlannerDataSnapshotCurrent: () => boolean;
  viewMode: ViewMode;
  selectedDate: string;
  monthDate: string;
  editorDraft: PlanDraft | null;
  editingPlanId: string | null;
  editingPlan: Plan | null;
  isRecurringPlanEdit: boolean;
  pendingRecurringPlanAction: { kind: 'edit' | 'delete'; plan: Plan } | null;
  loadPlannerData: (userId: string) => Promise<void>;
  bootstrapPlannerData: (userId: string) => Promise<void>;
  loadDayNotes: () => Promise<void>;
  resetPlannerData: () => void;
  setViewMode: (viewMode: ViewMode) => void;
  openCreatePlan: () => void;
  openEditPlan: (plan: Plan) => void;
  openDuplicatePlan: (plan: Plan) => void;
  closePlanEditor: () => void;
  savePlanDraft: (draft: PlanDraft, targetPlanId?: string) => Promise<void>;
  createPlanDraft: (draft: PlanDraft) => Promise<void>;
  projectPlanSave: (savePlan: () => Promise<Plan>) => Promise<Plan>;
  movePlanOccurrence: (plan: Plan, target: WeekPlanMoveTarget) => Promise<void>;
  deleteDayOccurrence: (occurrence: ScheduleOccurrence) => Promise<void>;
  prepareDayTimetableRecord: (occurrence: ScheduleOccurrence) => Promise<Plan>;
  changeDayTimetableTime: (occurrence: ScheduleOccurrence, time: DayTimetableTimeChange) => Promise<void>;
  deletePlan: (plan: Plan) => Promise<void>;
  confirmRecurringPlanScope: (scope: RecurringPlanScope) => Promise<void>;
  cancelRecurringPlanScope: () => void;
  getActualActionBlockReason: (target: ActualActionTarget) => string | null;
  saveActual: (plan: Plan, draft: ActualDraft, targetActualId?: string) => Promise<void>;
  saveStandaloneActual: (draft: ActualDraft, targetActualId?: string) => Promise<void>;
  saveDurationActualsBatch: (records: readonly DurationActualInput[]) => Promise<void>;
  linkStandaloneActualToPlan: (actual: Actual, plan: Plan) => Promise<void>;
  deleteActual: (actual: Actual) => Promise<void>;
  saveDayNote: (draft: DayNoteDraft) => Promise<void>;
  saveMonthEvent: (draft: MonthEventDraft, targetMonthEventId?: string, edit?: MonthEventEditRequest) => Promise<void>;
  deleteMonthEvent: (monthEvent: MonthEvent) => Promise<void>;
  saveTodo: (draft: TodoTaskDraft, targetTodoId?: string) => Promise<void>;
  scheduleTodoAsPlan: (todo: TodoTask, draft: PlanDraft) => Promise<Plan>;
  deleteTodo: (todo: TodoTask) => Promise<void>;
  saveStudySubject: (
    draft: StudySubjectDraft,
    targetSubjectId?: string,
  ) => Promise<StudySubject>;
  deleteStudySubject: (subject: StudySubject) => Promise<void>;
  captureStudyMaterialBaseline: (material: StudyMaterial) => MaterialEditBaseline;
  saveStudyMaterial: (
    draft: StudyMaterialDraft,
    targetMaterialId?: string,
    baseline?: MaterialEditBaseline,
  ) => Promise<StudyMaterial>;
  deleteStudyMaterial: (material: StudyMaterial, baseline?: MaterialEditBaseline) => Promise<void>;
  saveScheduleTemplate: (
    draft: ScheduleTemplateDraft,
    targetTemplateId?: string,
  ) => Promise<void>;
  deleteScheduleTemplate: (template: ScheduleTemplate) => Promise<void>;
  activateTimetableTerm: (draft: TimetableTermDraft) => Promise<TimetableTerm>;
  deleteTimetableTerm: (term: TimetableTerm) => Promise<void>;
  clearTimetableTermData: (term: TimetableTerm) => Promise<void>;
  saveTimetablePeriod: (
    draft: TimetablePeriodDraft,
    targetPeriodId?: string,
  ) => Promise<TimetablePeriod>;
  deleteTimetablePeriod: (period: TimetablePeriod) => Promise<void>;
  selectDate: (date: string) => void;
  changeMonth: (date: string) => void;
  openWeek: (date: string) => void;
  openDay: (date: string) => void;
  setEditorDraft: (draft: PlanDraft | null) => void;
  currentDayNote: DayNote | DayNoteDraft | null;
}

export type DeferredDayNotesPlannerDataStateResult = Omit<UsePlannerDataStateResult, 'dayNotes'> & {
  // null means not requested/read, never an authoritative empty collection.
  dayNotes: DayNote[] | null;
};

export function usePlannerDataState(options: UsePlannerDataStateOptions & { deferDayNotes: true }): DeferredDayNotesPlannerDataStateResult;
export function usePlannerDataState(options: UsePlannerDataStateOptions & { deferDayNotes?: false }): UsePlannerDataStateResult;
export function usePlannerDataState({
  userId,
  showNotice: showOwnerNotice,
  startupScope,
  deferDayNotes = false,
}: UsePlannerDataStateOptions): DeferredDayNotesPlannerDataStateResult {
  const { scope: mutationScope, invalidate: invalidateMutationScope } = usePlannerMutationScope(userId);
  const showNotice = useMemo(() => mutationScope.bindNotice(showOwnerNotice), [mutationScope, showOwnerNotice]);
  const planState = useOptimisticPlannerState<Plan[]>([], mutationScope);
  const { value: plans, set: setPlans, replace: rawSetPlans } = planState;
  const actualState = useOptimisticPlannerState<Actual[]>([], mutationScope);
  const { value: actuals, set: setActuals, replace: rawSetActuals } = actualState;
  const [dayNotes, setDayNotes, rawSetDayNotes] = useScopedPlannerState<DayNote[] | null>(deferDayNotes ? null : [], mutationScope);
  const monthEventState = useOptimisticPlannerState<MonthEvent[]>([], mutationScope);
  const { value: monthEvents, set: setMonthEvents, replace: rawSetMonthEvents } = monthEventState;
  const [studySubjects, setStudySubjects, rawSetStudySubjects] = useScopedPlannerState<StudySubject[]>([], mutationScope);
  const [studyMaterials, setStudyMaterials, rawSetStudyMaterials] = useScopedPlannerState<StudyMaterial[]>([], mutationScope);
  const actualAdmission = useActualMutationAdmission(mutationScope, userId, actuals, plans, monthEvents, studyMaterials, studySubjects);
  const committedActualAdmission = useRef<{
    ownerId: string | null;
    scope: typeof mutationScope;
    admission: typeof actualAdmission;
  } | null>(null);
  useLayoutEffect(() => {
    const committed = { ownerId: userId, scope: mutationScope, admission: actualAdmission };
    committedActualAdmission.current = committed;
    return () => { if (committedActualAdmission.current === committed) committedActualAdmission.current = null; };
  }, [actualAdmission, mutationScope, userId]);
  const todoState = useOptimisticPlannerState<TodoTask[]>([], mutationScope);
  const { value: todos, set: setTodos, replace: rawSetTodos } = todoState;
  const [scheduleTemplates, setScheduleTemplates, rawSetScheduleTemplates] = useScopedPlannerState<ScheduleTemplate[]>([], mutationScope);
  const [timetableTerms, setTimetableTerms, rawSetTimetableTerms] = useScopedPlannerState<TimetableTerm[]>([], mutationScope);
  const [timetablePeriods, setTimetablePeriods, rawSetTimetablePeriods] = useScopedPlannerState<TimetablePeriod[]>([], mutationScope);
  const dayMutationData = useRef({ plans, monthEvents, scheduleTemplates, timetableTerms, todos });
  useLayoutEffect(() => { dayMutationData.current = { plans, monthEvents, scheduleTemplates, timetableTerms, todos }; },
    [plans, monthEvents, scheduleTemplates, timetableTerms, todos]);
  const pendingDayOccurrenceChanges = useMemo(() => new Set<string>(), [mutationScope]);
  const pendingDaySourceWrites = useMemo(() => new Map<string, number>(), [mutationScope]);
  const uncertainDaySources = useMemo(() => new Map<string, NonNullable<ReturnType<PlannerDataReadAuthority['captureProjectionLease']>>>(), [mutationScope]);
  const plannerDataReadAuthorityRef = useRef<PlannerDataReadAuthority | null>(null);
  if (!plannerDataReadAuthorityRef.current) {
    plannerDataReadAuthorityRef.current = new PlannerDataReadAuthority();
  }
  const plannerDataReadAuthority = plannerDataReadAuthorityRef.current;
  type NoteLoad = { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void; isCurrent: () => boolean };
  const dayNoteDemand = useRef<{
    scope: PlannerDataOwnerScope;
    notes: DayNote[] | null;
    readyOnce: boolean;
    waiting?: NoteLoad;
  } | null>(null);
  const readDayNotes = useCallback((ownerId: string) => {
    const demand = dayNoteDemand.current;
    const requiresServer = deferDayNotes && (!demand
      || !plannerDataReadAuthority.isOwnerCurrent(demand.scope) || !demand.readyOnce);
    return requiresServer ? plannerRepository.getDayNotes(ownerId, { requireServer: true })
      : plannerRepository.getDayNotes(ownerId);
  }, [deferDayNotes, plannerDataReadAuthority]);
  const settleDayNoteLoad = useCallback(() => {
    const demand = dayNoteDemand.current;
    if (!demand) return;
    const snapshot = plannerDataReadAuthority.readSnapshot();
    if (plannerDataReadAuthority.isOwnerCurrent(demand.scope)
      && snapshot.availability.status === 'ready' && demand.notes !== null) demand.readyOnce = true;
    const waiting = demand.waiting;
    if (!waiting) return;
    if (!plannerDataReadAuthority.isOwnerCurrent(demand.scope) || !waiting.isCurrent()) {
      demand.waiting = undefined;
      waiting.reject(new PlannerMutationScopeExpiredError());
    } else if (snapshot.recovery?.phase === 'failed') {
      demand.waiting = undefined;
      waiting.reject(new UserFacingError('日次メモを読み込めませんでした。再読み込みしてから保存してください。'));
    } else if (snapshot.availability.status === 'ready' && demand.notes !== null) {
      demand.waiting = undefined;
      waiting.resolve();
    }
  }, [plannerDataReadAuthority]);
  const replaceDayNotes = useCallback((notes: DayNote[]) => {
    const scope = plannerDataReadAuthority.captureOwnerScope();
    if (!scope) return;
    const demand = dayNoteDemand.current;
    dayNoteDemand.current = demand && plannerDataReadAuthority.isOwnerCurrent(demand.scope)
      ? { ...demand, notes } : { scope, notes, readyOnce: false };
    rawSetDayNotes(notes);
  }, [plannerDataReadAuthority, rawSetDayNotes]);
  const resetDayNoteDemand = useCallback(() => {
    dayNoteDemand.current?.waiting?.reject(new PlannerMutationScopeExpiredError());
    dayNoteDemand.current = null;
  }, []);
  const [plannerDataReadSnapshot, setPlannerDataReadSnapshot] = useState(() => plannerDataReadAuthority.readSnapshot());
  const { availability: plannerDataAvailability, recovery: plannerDataRecovery } = plannerDataReadSnapshot;
  const publishReadSnapshot = useCallback(() => {
    setPlannerDataReadSnapshot(plannerDataReadAuthority.readSnapshot());
    settleDayNoteLoad();
  }, [plannerDataReadAuthority, settleDayNoteLoad]);
  type RepairSnapshot = {
    actualMaterial?: { actuals: Actual[]; materials: StudyMaterial[]; subjects?: StudySubject[] };
    monthEvents?: MonthEvent[];
    dayNotes?: DayNote[];
    timetable?: { templates: ScheduleTemplate[]; terms: TimetableTerm[]; periods: TimetablePeriod[] };
    plansTodos?: { plans: Plan[]; todos: TodoTask[] };
  };
  const reconciliationRef = useRef<PlannerMutationReconciliation<RepairSnapshot> | null>(null);
  if (!reconciliationRef.current) reconciliationRef.current = new PlannerMutationReconciliation(plannerDataReadAuthority);
  const reconciliation = reconciliationRef.current;
  const mounted = useRef(false);
  // Only a committed owner/scope may change the coordinator's callbacks. A
  // suspended render for another owner must not revoke the visible owner's read.
  useLayoutEffect(() => {
    reconciliation.configure({
      isCurrent: ownerId => mounted.current && userId === ownerId && mutationScope.isCurrent(),
      read: async (ownerId, targets) => {
        // Capture the optional subject dependency once for this attempt. A
        // later fanout changes reconciliation activity and invalidates the
        // whole snapshot before publication; it cannot borrow this receipt.
        const repairSubjects = actualAdmission.requiresSubjectRepair();
        // A union repair shares only this attempt's schedule read. Individual
        // groups keep their narrow getters and never certify the other slice.
        const scheduleSnapshot = targets.includes('month-events') && targets.includes('plans-todos')
          ? plannerRepository.getScheduleSnapshot(ownerId) : null;
        const [actualMaterial, nextMonthEvents, plansTodos, nextDayNotes, timetable] = await Promise.all([
          targets.includes('actual-material') ? Promise.all([
            plannerRepository.getActuals(ownerId),
            plannerRepository.getStudyMaterials(ownerId),
            repairSubjects ? plannerRepository.getStudySubjects(ownerId) : undefined,
          ]) : undefined,
          targets.includes('month-events') ? scheduleSnapshot?.then(snapshot => snapshot.monthEvents) ?? plannerRepository.getMonthEvents(ownerId) : undefined,
          targets.includes('plans-todos') ? Promise.all([
            scheduleSnapshot?.then(snapshot => snapshot.plans) ?? plannerRepository.getPlans(ownerId),
            plannerRepository.getTodos(ownerId),
          ]) : undefined,
          targets.includes('day-notes') ? readDayNotes(ownerId) : undefined,
          targets.includes('timetable') ? Promise.all([
            plannerRepository.getScheduleTemplates(ownerId),
            plannerRepository.getTimetableTerms(ownerId),
            plannerRepository.getTimetablePeriods(ownerId),
          ]) : undefined,
        ]);
        // Prepare every requested group before publishing any. A failure keeps
        // the whole batch retryable, without certifying or replacing one slice.
        return {
          actualMaterial: actualMaterial ? {
            actuals: actualMaterial[0], materials: sortStudyMaterials(actualMaterial[1]), subjects: actualMaterial[2] ? sortStudySubjects(actualMaterial[2]) : undefined,
          } : undefined,
          monthEvents: nextMonthEvents ? sortMonthEvents(nextMonthEvents) : undefined,
          dayNotes: nextDayNotes,
          timetable: timetable ? { templates: timetable[0], terms: sortTimetableTerms(timetable[1]), periods: [...timetable[2]].sort((a, b) => a.termId.localeCompare(b.termId) || a.periodNumber - b.periodNumber) } : undefined,
          plansTodos: plansTodos ? { plans: sortByDateTime(plansTodos[0]), todos: plansTodos[1] } : undefined,
        };
      },
      publish: snapshot => {
        if (snapshot.actualMaterial) {
          rawSetActuals(snapshot.actualMaterial.actuals);
          actualAdmission.refreshed(['actual-material']);
          rawSetStudyMaterials(snapshot.actualMaterial.materials);
          if (snapshot.actualMaterial.subjects) rawSetStudySubjects(snapshot.actualMaterial.subjects);
        }
        if (snapshot.monthEvents) rawSetMonthEvents(snapshot.monthEvents);
        if (snapshot.dayNotes) replaceDayNotes(snapshot.dayNotes);
        if (snapshot.timetable) {
          rawSetScheduleTemplates(snapshot.timetable.templates);
          rawSetTimetableTerms(snapshot.timetable.terms);
          rawSetTimetablePeriods(snapshot.timetable.periods);
        }
        if (snapshot.plansTodos) {
          rawSetPlans(snapshot.plansTodos.plans);
          rawSetTodos(snapshot.plansTodos.todos);
          actualAdmission.refreshed(['plans-todos']);
        }
      },
      changed: publishReadSnapshot,
    });
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      plannerDataReadAuthority.reset();
      resetDayNoteDemand();
      reconciliation.reset(null);
    };
  }, [plannerDataReadAuthority, reconciliation, resetDayNoteDemand]);
  useLayoutEffect(() => {
    const scope = plannerDataReadAuthority.captureOwnerScope();
    if (scope && scope.ownerId !== userId) {
      plannerDataReadAuthority.reset();
      resetDayNoteDemand();
      publishReadSnapshot();
    }
    // The initial load can begin before the auth-state render. Adopt that same
    // owner without resetting activity again when its render catches up.
    reconciliation.activateOwner(userId);
    reconciliation.pump();
  }, [userId, mutationScope, plannerDataReadAuthority, publishReadSnapshot, reconciliation]);
  function trackMutation<Args extends unknown[], Result>(
    operation: (...args: Args) => Promise<Result>,
    targets: readonly PlannerRepairTarget[] = [],
  ) {
    return mutationScope.bindMutation(async (...args: Args) => {
      const ticket = reconciliation.beginMutation(targets);
      let outcome: 'success' | 'failure' = 'failure';
      try {
        const result = await operation(...args);
        outcome = 'success';
        return result;
      } finally { reconciliation.settleMutation(ticket, outcome); }
    });
  }
  const projectionLease = plannerDataReadSnapshot.projectionLease;
  const todoAdmission = useTodoMutationAdmission(mutationScope, userId, todos, plannerDataReadAuthority, projectionLease);
  const isPlannerDataSnapshotCurrent = useCallback(() => mutationScope.isCurrent() && projectionLease !== null
    && projectionLease.ownerId === userId && plannerDataReadAuthority.isProjectionUsable(projectionLease),
  [mutationScope, projectionLease, userId, plannerDataReadAuthority]);
  const clearPlannerDataCollections = useCallback(() => {
    rawSetPlans([]);
    rawSetActuals([]);
    resetDayNoteDemand();
    rawSetDayNotes(deferDayNotes ? null : []);
    rawSetMonthEvents([]);
    rawSetTodos([]);
    rawSetStudySubjects([]);
    rawSetStudyMaterials([]);
    rawSetScheduleTemplates([]);
    rawSetTimetableTerms([]);
    rawSetTimetablePeriods([]);
  }, [deferDayNotes, resetDayNoteDemand]);
  const [viewMode, setViewMode] = useScopedPlannerState<ViewMode>('month', mutationScope);
  const selectionState = useOptimisticPlannerState(selectionAt(todayIsoDate()), mutationScope);
  const { selectedDate, monthDate } = selectionState.value;
  // Preserve current calendar position while discarding old scope's pending intents.
  useLayoutEffect(() => { selectionState.replace(current => current); }, [mutationScope, selectionState.replace]);
  function selectionAt(date: string) { return { selectedDate: date, monthDate: startOfMonth(date) }; }
  const [editorDraft, setEditorDraft, rawSetEditorDraft] = useScopedPlannerState<PlanDraft | null>(null, mutationScope);
  const [editingPlanId, setEditingPlanId, rawSetEditingPlanId] = useScopedPlannerState<string | null>(null, mutationScope);
  const [editingPlan, setEditingPlan, rawSetEditingPlan] = useScopedPlannerState<Plan | null>(null, mutationScope);
  const [pendingRecurringPlanAction, setPendingRecurringPlanAction, rawSetPendingRecurringPlanAction] = useScopedPlannerState<PendingRecurringPlanActionState | null>(null, mutationScope);

  function resolveStoredPlan(plan: Plan): Plan {
    return plans.find((item) => item.id === plan.id) ?? plan;
  }

  function isScopedRecurringEditCandidate(plan: Plan | null): boolean {
    if (!plan) {
      return false;
    }

    return supportsScopedRecurringPlanEdits(resolveStoredPlan(plan));
  }

  const isRecurringPlanEdit = isScopedRecurringEditCandidate(editingPlan);

  const readPlannerData = useCallback(async (nextUserId: string, bootstrap = false) => {
    if (!mounted.current || startupScope?.isCurrent() === false) return;
    reconciliation.activateOwner(nextUserId);
    const fullReadActivity = reconciliation.captureActivity();
    const loadStart = plannerDataReadAuthority.begin(nextUserId, new Date().toISOString());
    // A UI session can be revoked before React cleans up the old tree.
    const isCurrentRead = () => plannerDataReadAuthority.isCurrent(loadStart.token)
      && startupScope?.isCurrent() !== false;
    publishReadSnapshot();
    if (loadStart.ownerChanged) {
      invalidateMutationScope();
      clearPlannerDataCollections();
      rawSetEditorDraft(null);
      rawSetEditingPlanId(null);
      rawSetEditingPlan(null);
      rawSetPendingRecurringPlanAction(null);
    }

    // A previously requested (including failed) note read remains required for
    // this owner epoch. A later bootstrap cannot silently discharge its concern.
    const includeDayNotes = !bootstrap || !deferDayNotes || dayNoteDemand.current !== null;
    if (includeDayNotes && !dayNoteDemand.current) {
      dayNoteDemand.current = { scope: loadStart.token, notes: null, readyOnce: false };
    }

    try {
      const [
      nextSchedule,
      nextActuals,
      nextDayNotes,
      nextTodos,
      nextStudySubjects,
      nextStudyMaterials,
      nextScheduleTemplates,
      nextTimetableTerms,
      nextTimetablePeriods,
    ] = await Promise.all([
      startupTiming.measure('schedule-snapshot', () => plannerRepository.getScheduleSnapshot(nextUserId)),
      startupTiming.measure('actuals', () => plannerRepository.getActuals(nextUserId)),
      includeDayNotes ? startupTiming.measure('day-notes', () => readDayNotes(nextUserId)) : null,
      startupTiming.measure('todos', () => plannerRepository.getTodos(nextUserId)),
      startupTiming.measure('subjects', () => plannerRepository.getStudySubjects(nextUserId)),
      startupTiming.measure('materials', () => plannerRepository.getStudyMaterials(nextUserId)),
      startupTiming.measure('templates', () => plannerRepository.getScheduleTemplates(nextUserId)),
      startupTiming.measure('terms', () => plannerRepository.getTimetableTerms(nextUserId)),
      startupTiming.measure('periods', () => plannerRepository.getTimetablePeriods(nextUserId)),
    ]);

    if (!isCurrentRead()) {
      return;
    }

    const capturedTimetable = {
      scheduleTemplates: nextScheduleTemplates,
      timetableTerms: nextTimetableTerms,
      timetablePeriods: nextTimetablePeriods,
    };
    const normalizedTimetable = normalizePlannerTimetableData(
      nextUserId,
      capturedTimetable,
      new Date().toISOString(),
    );
    let committedScheduleTemplates = normalizedTimetable.scheduleTemplates;
    let committedTimetableTerms = normalizedTimetable.timetableTerms;
    let committedTimetablePeriods = normalizedTimetable.timetablePeriods;

    try {
      const mutation = normalizedTimetable.mutation;
      const hasChanges = mutation.termUpserts.length || mutation.termDeletes.length
        || mutation.templateUpserts.length || mutation.templateDeletes.length
        || mutation.periodUpserts.length || mutation.periodDeletes.length;
      await startupTiming.measure('timetable-write', async () => {
        if (hasChanges && plannerRepository.applyTimetableNormalizationIfCurrent) {
          const fresh = await plannerRepository.applyTimetableNormalizationIfCurrent(mutation, capturedTimetable);
          if (fresh) {
            committedScheduleTemplates = fresh.scheduleTemplates;
            committedTimetableTerms = fresh.timetableTerms;
            committedTimetablePeriods = fresh.timetablePeriods;
          }
        } else {
          await plannerRepository.applyTimetableMutation(mutation);
        }
      });
    } catch (error) {
      if (!isCurrentRead()) {
        return;
      }
      console.warn('[Timetable] term canonicalization failed', error);
      committedScheduleTemplates = nextScheduleTemplates;
      committedTimetableTerms = nextTimetableTerms;
      committedTimetablePeriods = nextTimetablePeriods;
      showOwnerNotice('時間割データを整合化できませんでした。再読み込みしてください。', 'error');
    }

      if (!isCurrentRead()) {
        return;
      }

      rawSetPlans(sortByDateTime(nextSchedule.plans));
      rawSetActuals(nextActuals);
      if (nextDayNotes !== null) replaceDayNotes(nextDayNotes);
      rawSetMonthEvents(sortMonthEvents(nextSchedule.monthEvents));
      rawSetTodos(nextTodos);
      rawSetStudySubjects(sortStudySubjects(nextStudySubjects));
      rawSetStudyMaterials(sortStudyMaterials(nextStudyMaterials));
      rawSetScheduleTemplates(committedScheduleTemplates);
      rawSetTimetableTerms(committedTimetableTerms);
      rawSetTimetablePeriods(committedTimetablePeriods);
      // Auth retains this loader across owner/scope recreation. Resolve only
      // the committed current owner here; an abandoned render cannot redirect
      // read publication or make a retained loader use a revoked admission map.
      const committed = committedActualAdmission.current;
      const readAdmission = committed?.ownerId === nextUserId && committed.scope.isCurrent()
        ? committed.admission : null;
      const fullReadIsQuiescent = reconciliation.isQuiescentSince(fullReadActivity);
      const readyAvailability = plannerDataReadAuthority.succeed(
        loadStart.token,
        new Date().toISOString(),
        fullReadIsQuiescent,
        [
          ...reconciliation.successfulTargetsSince(fullReadActivity),
          ...reconciliation.planRestoreTargetsSince(fullReadActivity),
          // A nonquiescent full read cannot certify an outstanding claim. Keep
          // its required groups in the canonical concern, even if this newer
          // full read would otherwise retire the older repair request.
          ...(!fullReadIsQuiescent ? readAdmission?.requiredProjections() ?? [] : []),
        ],
      );
      if (readyAvailability) {
        if (fullReadIsQuiescent) readAdmission?.refreshed(['actual-material', 'plans-todos']);
        publishReadSnapshot();
      }
    } catch (error) {
      if (!isCurrentRead()) return;
      const failedAvailability = plannerDataReadAuthority.fail(
        loadStart.token,
        new Date().toISOString(),
      );
      if (!failedAvailability) {
        return;
      }
      publishReadSnapshot();
      throw resolveUserFacingError(error, '学習データを読み込めませんでした。接続を確認して再読み込みしてください。');
    } finally {
      reconciliation.pump();
    }
  }, [clearPlannerDataCollections, deferDayNotes, invalidateMutationScope, plannerDataReadAuthority, publishReadSnapshot, readDayNotes, reconciliation, replaceDayNotes, showOwnerNotice, startupScope]);

  // Explicit full refresh remains fresh and covers every repository collection.
  const loadPlannerData = useCallback((ownerId: string) => readPlannerData(ownerId), [readPlannerData]);
  const bootstrapPlannerData = useCallback((ownerId: string) => readPlannerData(ownerId, true), [readPlannerData]);
  const loadDayNotes = mutationScope.bindMutation(async () => {
    const scope = plannerDataReadAuthority.captureOwnerScope();
    if (!userId || !scope || scope.ownerId !== userId) throw new PlannerMutationScopeExpiredError();
    const previous = dayNoteDemand.current;
    const demand = previous && plannerDataReadAuthority.isOwnerCurrent(previous.scope)
      ? previous : { scope, notes: null, readyOnce: false, waiting: undefined as NoteLoad | undefined };
    dayNoteDemand.current = demand;
    if (demand.waiting) return demand.waiting.promise;
    if (demand.notes !== null && plannerDataReadAuthority.read().status === 'ready') return;
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    demand.waiting = { promise, resolve, reject, isCurrent: mutationScope.isCurrent };
    // Reuse the existing read-only DayNotes repair, its writer barrier and union
    // publication. Never start this request from inside a mutation ticket.
    reconciliation.request(scope, ['day-notes']);
    settleDayNoteLoad();
    return promise;
  });

  const resetPlannerData = useCallback(() => {
    invalidateMutationScope();
    plannerDataReadAuthority.reset();
    reconciliation.reset();
    publishReadSnapshot();
    clearPlannerDataCollections();
    rawSetEditorDraft(null);
    rawSetEditingPlanId(null);
    rawSetEditingPlan(null);
    rawSetPendingRecurringPlanAction(null);
  }, [clearPlannerDataCollections, invalidateMutationScope, plannerDataReadAuthority, publishReadSnapshot, reconciliation]);

  const retryPlannerData = async () => {
    if (!mutationScope.isCurrent() || !projectionLease || projectionLease.ownerId !== userId) return;
    const action = plannerDataReadAuthority.retryAction(projectionLease);
    if (action === 'full') {
      // Full load classifies its own failure; a click must not reject unhandled.
      try { await loadPlannerData(projectionLease.ownerId); } catch { /* Persistent recovery owns the error. */ }
    } else if (action === 'projection' && plannerDataReadAuthority.retryReconciliation(projectionLease, new Date().toISOString())) {
      publishReadSnapshot();
      reconciliation.pump();
    }
  };

  // Approval persistence owns idempotency and authorization. This boundary owns
  // the writer lifetime and whether its returned row can still enter the UI.
  async function projectPlanSave(savePlan: () => Promise<Plan>): Promise<Plan> {
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    if (!userId || !acknowledgedProjection || acknowledgedProjection.ownerId !== userId) {
      throw new PlannerMutationScopeExpiredError();
    }
    // trackMutation has already registered this write. Any additional writer
    // makes a late idempotent response potentially older than the visible row.
    const activity = reconciliation.captureActivity();
    const savedPlan = await savePlan();
    if (!mutationScope.isCurrent() || !plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)) {
      throw new PlannerMutationScopeExpiredError();
    }
    if (savedPlan.userId !== userId) throw new UserFacingError('予定の所有者が一致しません。');
    const settledActivity = reconciliation.captureActivity();
    const otherMutationObserved = activity.pending !== 1
      || activity.epoch !== settledActivity.epoch
      || activity.started !== settledActivity.started
      || activity.settled !== settledActivity.settled;
    if (otherMutationObserved || plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
      reconciliation.request(acknowledgedProjection, ['plans-todos']);
    } else {
      setPlans(current => sortAndUpsertPlans(current, [savedPlan]));
    }
    return savedPlan;
  }

  function openCreatePlan() {
    if (!userId) {
      return;
    }

    setEditingPlanId(null);
    setEditingPlan(null);
    setPendingRecurringPlanAction(null);
    setEditorDraft(createEmptyPlanDraft(userId, selectedDate));
  }

  function openEditPlan(plan: Plan) {
    setEditingPlanId(plan.id);
    setEditingPlan(plan);
    setEditorDraft(createPlanDraftFromPlan(plan));
  }

  function openDuplicatePlan(plan: Plan) {
    if (!userId || plan.userId !== userId) return;
    setEditingPlanId(null);
    setEditingPlan(null);
    setPendingRecurringPlanAction(null);
    setEditorDraft(createDuplicatePlanDraft(plan));
  }

  function closePlanEditor() {
    setEditingPlanId(null);
    setEditingPlan(null);
    setEditorDraft(null);
  }

  function cancelRecurringPlanScope() {
    setPendingRecurringPlanAction(null);
  }

  async function confirmRecurringPlanScope(scope: RecurringPlanScope) {
    if (!userId || !pendingRecurringPlanAction) {
      return;
    }

    const occurrencePlan = pendingRecurringPlanAction.plan;
    const sourcePlan = requireCurrentPlan(occurrencePlan);
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    let releaseAdmission: ReturnType<typeof admitActualMutation> | undefined;
    let needsRefresh = false;
    let selectionOperation: ReturnType<typeof selectionState.begin> | undefined;
    const occurrenceDate = occurrencePlan.occurrenceDate ?? occurrencePlan.date;

    try {
      const mutation =
        pendingRecurringPlanAction.kind === 'edit'
          ? pendingRecurringPlanAction.draft
            ? buildRecurringPlanEditMutation(
                actualAdmission.plans(),
                actualAdmission.current(),
                sourcePlan,
                occurrenceDate,
                pendingRecurringPlanAction.draft,
                scope,
              )
            : null
          : buildRecurringPlanDeleteMutation(
              actualAdmission.plans(),
              actualAdmission.current(),
              sourcePlan,
              occurrenceDate,
              scope,
            );

      if (!mutation) {
        return;
      }

      const affectedPlanIds = [...new Set([
        sourcePlan.id,
        ...mutation.planUpserts.map(plan => plan.id),
        ...mutation.planDeletes.map(plan => plan.id),
        ...[...mutation.actualUpserts, ...mutation.actualDeletes].flatMap(actual => actual.planId ? [actual.planId] : []),
      ])];
      releaseAdmission = admitActualMutation([...mutation.actualUpserts, ...mutation.actualDeletes], affectedPlanIds);
      if (pendingRecurringPlanAction.kind === 'edit') {
        selectionOperation = selectionState.begin(() => selectionAt(occurrenceDate));
      }
      await plannerRepository.applyRecurringPlanMutation(userId, mutation);
      needsRefresh = Boolean(acknowledgedProjection && plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection));
      if (!needsRefresh) {
        setPlans(current => applyRecurringPlanProjection(current, mutation));
        setActuals(current => applyRecurringActualProjection(current, mutation));
      }

      if (selectionOperation) selectionState.commit(selectionOperation);
      // A dismissed/replaced scope no longer owns the visible editor or dialog.
      setPendingRecurringPlanAction(current => current === pendingRecurringPlanAction ? null : current);
      if (pendingRecurringPlanAction.kind === 'edit') {
        showNotice('繰り返し予定を更新しました。', 'success');
      } else {
        showNotice('繰り返し予定を削除しました。');
      }
    } catch (error) {
      if (selectionOperation) selectionState.reject(selectionOperation);
      if (!mutationScope.isCurrent() || error instanceof ActualMutationAdmissionError) throw resolveUserFacingError(error, '予定の変更結果を確認できませんでした。現在の画面を確認してください。');
      console.error('[RecurringPlanScope] failed', {
        action: pendingRecurringPlanAction.kind,
        scope,
        source:
          editingPlanId && editingPlanId === sourcePlan.id
            ? 'plan-editor'
            : 'plan-card',
        userId,
        sourcePlan: summarizePlanForLog(sourcePlan),
        error: getErrorDiagnostics(error),
      });
      try { await loadPlannerData(userId); }
      catch { needsRefresh = true; }
      const userFacingError = resolveUserFacingError(error, pendingRecurringPlanAction.kind === 'edit'
            ? '繰り返し予定の更新に失敗しました。'
            : '繰り返し予定の削除に失敗しました。');
      showNotice(
        userFacingError.message,
        'error',
      );
    } finally {
      if (releaseAdmission) settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material', 'plans-todos'], needsRefresh);
    }
  }

  async function movePlanOccurrence(plan: Plan, target: WeekPlanMoveTarget) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (!isValidPlanEntryTimeRange({ ...plan, ...target })) {
      showNotice('有効な開始時刻と終了時刻を入力してください。', 'error');
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }

    const sourcePlan = resolveStoredPlan(plan);
    const occurrenceDate = plan.occurrenceDate ?? plan.date;
    const draft: PlanDraft = {
      ...createPlanDraftFromPlan(plan),
      date: target.date,
      startTime: target.startTime,
      endTime: target.endTime,
    };

    if (isScopedRecurringEditCandidate(sourcePlan)) {
      if (target.date !== occurrenceDate) {
        showNotice(
          '繰り返し予定は週表示のドラッグでは曜日を変更できません。時刻は変更できます。',
          'info',
        );
        return;
      }

      setPendingRecurringPlanAction({
        kind: 'edit',
        plan,
        draft,
      });
      return;
    }

    const nextPlan = createPlanFromDraft(draft, sourcePlan);
    const planOperation = planState.begin(current => sortAndUpsertPlans(current, [nextPlan]));

    try {
      await plannerRepository.upsertPlan(nextPlan);
      planState.commit(planOperation);
      showNotice('予定を移動しました。', 'success');
    } catch (error) {
      planState.reject(planOperation);
      const userFacingError = resolveUserFacingError(error, '予定を移動できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    }
  }

  async function createPlanDraft(draft: PlanDraft): Promise<void> {
    if (!userId || draft.userId !== userId) {
      throw new UserFacingError('ログイン状態と予定の所有者を確認してください。');
    }
    if (!isValidPlanEntryTimeRange(draft)) {
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }
    // Independent create surfaces must not inherit the global editor's target
    // or resolve before a recurring-edit confirmation has actually persisted.
    await projectPlanSave(() => plannerRepository.upsertPlan(createPlanFromDraft(draft)));
  }

  async function savePlanDraft(draft: PlanDraft, targetPlanId?: string) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (!isValidPlanEntryTimeRange(draft)) {
      showNotice('有効な開始時刻と終了時刻を入力してください。', 'error');
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }

    if (editingPlan && isScopedRecurringEditCandidate(editingPlan)) {
      setPendingRecurringPlanAction({
        kind: 'edit',
        plan: editingPlan,
        draft,
      });
      closePlanEditor();
      return;
    }

    const currentPlan = plans.find((plan) => plan.id === (targetPlanId ?? editingPlanId));
    const nextPlan = createPlanFromDraft(draft, currentPlan);
    // Include the generated ID before publishing its optimistic occurrence.
    // Day cancellation must not race the initial upsert of a newly imported Plan.
    return withDayOccurrenceSourceWrite(`plan:${nextPlan.id}`, async () => {
      const planOperation = planState.begin(current => sortAndUpsertPlans(current, [nextPlan]));
      const selectionOperation = selectionState.begin(() => selectionAt(nextPlan.date));

      try {
        closePlanEditor();
        await plannerRepository.upsertPlan(nextPlan);
        selectionState.commit(selectionOperation);
        planState.commit(planOperation);
        showNotice(
          currentPlan ? '学習予定を更新しました。' : '学習予定を追加しました。',
          'success',
        );
      } catch (error) {
        planState.reject(planOperation);
        selectionState.reject(selectionOperation);
        const userFacingError = resolveUserFacingError(error, '学習予定を保存できませんでした。');
        showNotice(
          userFacingError.message,
          'error',
        );
        throw userFacingError;
      }
    });
  }

  function showDeleteUndoNotice(onUndo: () => Promise<void>, targets: readonly PlannerRepairTarget[] = []) {
    showNotice('削除しました', 'info', {
      actionLabel: '元に戻す',
      durationMs: 8000,
      placement: 'bottom',
      onAction: async () => {
        try {
          await trackMutation(onUndo, targets)();
          showNotice('元に戻しました。', 'success');
        } catch (error) {
          const userFacingError = resolveUserFacingError(error, '復元できませんでした。');
          showNotice(userFacingError.message, 'error');
        }
      },
    });
  }

  function requireKnownDaySources(keys: string[]) {
    const current = plannerDataReadAuthority.captureProjectionLease();
    for (const key of keys) {
      const uncertain = uncertainDaySources.get(key);
      if (!uncertain) continue;
      if (current && plannerDataReadAuthority.isProjectionUsable(current) && plannerDataReadAuthority.hasAcceptedProjectionChanged(uncertain)) {
        uncertainDaySources.delete(key);
      } else {
        throw new UserFacingError('予定の保存状態を確認できません。再読み込み後にもう一度お試しください。');
      }
    }
  }

  async function withDayOccurrenceSourceWrite<T>(target: string | string[] | undefined, write: () => Promise<T>): Promise<T> {
    const keys = target ? typeof target === 'string' ? [target] : target : [];
    requireKnownDaySources(keys);
    if (keys.some(key => pendingDayOccurrenceChanges.has(key))) throw new UserFacingError('この予定は保存中です。');
    keys.forEach(key => pendingDaySourceWrites.set(key, (pendingDaySourceWrites.get(key) ?? 0) + 1));
    try { return await write(); } finally {
      keys.forEach(key => {
        const remaining = (pendingDaySourceWrites.get(key) ?? 1) - 1;
        if (remaining) pendingDaySourceWrites.set(key, remaining); else pendingDaySourceWrites.delete(key);
      });
    }
  }

  function timetableTermSourceKeys(term: TimetableTerm) {
    return dayMutationData.current.scheduleTemplates.filter(row => (row.termId || 'default') === term.id)
      .map(row => `timetable-template:${row.id}`);
  }

  function requireDayOccurrenceProjection() {
    const lease = plannerDataReadAuthority.captureProjectionLease();
    if (!lease || !plannerDataReadAuthority.isProjectionUsable(lease)) {
      throw new UserFacingError('予定の保存状態を確認できません。再読み込み後にもう一度お試しください。');
    }
  }

  async function materializeDayTimetable(occurrence: ScheduleOccurrence, time: DayTimetableTimeChange): Promise<Plan> {
    requireDayOccurrenceProjection();
    if (!userId || occurrence.ownerId !== userId) throw new PlannerMutationScopeExpiredError();
    const edit = buildDayTimetableTimeEdit({ ownerId: userId, occurrence, ...dayMutationData.current }, time);
    const plan = createPlanFromDraft(edit.draft);
    const keys = [...edit.templates.map(row => `timetable-template:${row.id}`), `plan:${plan.id}`];
    requireKnownDaySources(keys);
    if (keys.some(key => pendingDayOccurrenceChanges.has(key) || pendingDaySourceWrites.has(key))) {
      throw new UserFacingError('この予定は保存中です。');
    }
    // Reserve every grouped template before saving, symmetrically with import,
    // cancellation and master edits. No optimistic template is converted to a Plan.
    keys.forEach(key => pendingDayOccurrenceChanges.add(key));
    const lease = plannerDataReadAuthority.captureProjectionLease();
    try {
      const savedPlan = await plannerRepository.upsertPlan(plan);
      if (lease && plannerDataReadAuthority.isOwnerCurrent(lease)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(lease)) {
        setPlans(current => sortAndUpsertPlans(current, [savedPlan]));
      }
      return savedPlan;
    } catch (error) {
      if (lease) {
        keys.forEach(key => uncertainDaySources.set(key, lease));
        reconciliation.request(lease, ['plans-todos']);
      }
      throw resolveUserFacingError(error, 'この日の予定を変更できませんでした。再読み込みして保存結果を確認してください。');
    } finally { keys.forEach(key => pendingDayOccurrenceChanges.delete(key)); }
  }

  async function changeDayTimetableTime(occurrence: ScheduleOccurrence, time: DayTimetableTimeChange) {
    await materializeDayTimetable(occurrence, time);
    showNotice('この日の時間を変更しました。', 'success');
  }

  async function prepareDayTimetableRecord(occurrence: ScheduleOccurrence) {
    return materializeDayTimetable(occurrence, { startTime: occurrence.start.time, endTime: occurrence.end.time });
  }

  async function deleteDayOccurrence(occurrence: ScheduleOccurrence) {
    requireDayOccurrenceProjection();
    if (!userId || occurrence.ownerId !== userId) throw new PlannerMutationScopeExpiredError();
    const cancellation = buildDayOccurrenceCancellation({ ownerId: userId, occurrence, ...dayMutationData.current });
    // Imported classes remain exceptions to their live timetable, not independent one-off sources.
    if (cancellation.kind === 'plan' && cancellation.before.repeat === 'none'
      && cancellation.before.recurrenceRules.length === 0 && cancellation.before.sourceType !== 'timetable') {
      return withDayOccurrenceSourceWrite(`plan:${cancellation.before.id}`, () => deletePlan(cancellation.before, 'retain'));
    }
    const keys = cancellation.kind === 'timetable'
      ? cancellation.before.map(row => `timetable-template:${row.id}`)
      : [`${occurrence.source.backingKind}:${occurrence.source.backingId}`];
    requireKnownDaySources(keys);
    const isPending = () => keys.some(key => pendingDayOccurrenceChanges.has(key) || pendingDaySourceWrites.has(key));
    const markPending = () => keys.forEach(key => pendingDayOccurrenceChanges.add(key));
    const clearPending = () => keys.forEach(key => pendingDayOccurrenceChanges.delete(key));
    if (isPending()) throw new UserFacingError('この予定は保存中です。');
    const targets: PlannerRepairTarget[] = cancellation.kind === 'timetable' ? ['timetable']
      : cancellation.kind === 'plan' ? ['plans-todos'] : ['month-events'];
    const write = async (restore: boolean) => {
      requireDayOccurrenceProjection();
      const lease = plannerDataReadAuthority.captureProjectionLease();
      const release = cancellation.kind === 'timetable' ? undefined
        : admitActualMutation([], [cancellation.before.id]);
      let failed = false;
      try {
        if (cancellation.kind === 'timetable') {
          const templates = restore
            ? cancellation.before.map(row => ({ ...row, excludedDates: row.excludedDates ?? [] }))
            : cancellation.after;
          await plannerRepository.applyTimetableMutation({ userId, templateUpserts: templates, templateDeletes: [],
            termUpserts: [], termDeletes: [], periodUpserts: [], periodDeletes: [] });
          if (lease && plannerDataReadAuthority.isOwnerCurrent(lease) && !plannerDataReadAuthority.hasAcceptedProjectionChanged(lease)) {
            setScheduleTemplates(current => templates.reduce((rows, item) => upsertByKey(rows, item, row => row.id), current));
          }
        } else if (cancellation.kind === 'plan') {
          const plan = restore ? cancellation.before : cancellation.after;
          await plannerRepository.applyRecurringPlanMutation(userId, { planUpserts: [plan], planDeletes: [], actualUpserts: [], actualDeletes: [] });
          if (lease && plannerDataReadAuthority.isOwnerCurrent(lease) && !plannerDataReadAuthority.hasAcceptedProjectionChanged(lease)) {
            setPlans(current => sortAndUpsertPlans(current, [plan]));
          }
        } else {
          const event = restore ? cancellation.before : cancellation.after;
          await plannerRepository.upsertMonthEvent(event);
          if (lease && plannerDataReadAuthority.isOwnerCurrent(lease) && !plannerDataReadAuthority.hasAcceptedProjectionChanged(lease)) {
            setMonthEvents(current => sortMonthEvents(upsertByKey(current, event, row => row.id)));
          }
        }
      } catch (error) {
        failed = true;
        if (lease) {
          keys.forEach(key => uncertainDaySources.set(key, lease));
          reconciliation.request(lease, targets);
        }
        throw error;
      }
      finally { if (release) settleActualAdmission(release, lease, cancellation.kind === 'plan' ? ['plans-todos'] : ['actual-material'], failed); }
    };
    markPending();
    try {
      await write(false);
      showDeleteUndoNotice(async () => {
        if (isPending()) throw new UserFacingError('この予定は保存中です。');
        const data = dayMutationData.current;
        const rows = cancellation.kind === 'timetable' ? data.scheduleTemplates
          : cancellation.kind === 'plan' ? data.plans : data.monthEvents;
        const expected = cancellation.kind === 'timetable' ? cancellation.after : [cancellation.after];
        if (!expected.every(row => JSON.stringify(rows.find(current => current.id === row.id && current.userId === userId)) === JSON.stringify(row))) {
          throw new UserFacingError('予定が更新されたため復元できません。現在の予定を確認してください。');
        }
        markPending();
        try { await write(true); } finally { clearPending(); }
      }, targets);
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, 'この日の予定を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { clearPending(); }
  }

  async function deletePlan(plan: Plan, actualPolicy: 'delete' | 'retain' = 'delete') {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (isScopedRecurringEditCandidate(plan)) {
      setPendingRecurringPlanAction({ kind: 'delete', plan });
      return;
    }

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    const releaseAdmission = admitActualMutation([], [plan.id]);
    let todoReservation: ReturnType<typeof todoAdmission.beginLinkedPlanDelete> = null;
    try {
      plan = requireCurrentPlan(plan);
      if (plan.sourceType === 'todo' && plan.sourceId) {
        try { todoReservation = todoAdmission.beginLinkedPlanDelete(plan.sourceId, plan.userId, plan.id); }
        catch (error) {
          const userFacingError = resolveUserFacingError(error, 'Todoを更新できませんでした。');
          showNotice(userFacingError.message, 'error');
          throw userFacingError;
        }
      }
      const linkedTodo = todoReservation?.todo ?? null;
      let linkedActuals = actualAdmission.current().filter((actual) => actual.planId === plan.id);
      let detachment: PlanActualDetachment | null = null;
      const nextLinkedTodo = linkedTodo
        ? {
            ...linkedTodo,
            status: 'open' as const,
            scheduledPlanId: null,
            updatedAt: new Date().toISOString(),
          }
        : null;

      // The day-occurrence menu owns no retained optimistic target. Keep it alive until acknowledgement.
      const planOperation = actualPolicy === 'retain' ? null
        : planState.begin(current => removeByKey(current, plan.id, item => item.id));
      const actualOperation = actualPolicy === 'retain' ? null
        : actualState.begin(current => current.filter(actual => actual.planId !== plan.id));
      const todoOperation = todoState.begin(current => nextLinkedTodo
        ? upsertByKey(current, nextLinkedTodo, todo => todo.id) : current);
      try {
        closePlanEditor();
        if (actualPolicy === 'retain') {
          detachment = await plannerRepository.deletePlanRetainingActuals({ userId, plan, todo: nextLinkedTodo });
          linkedActuals = detachment.beforeActuals;
          if (acknowledgedProjection && plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)) {
            if (!plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
              setPlans(current => removeByKey(current, plan.id, item => item.id));
              setActuals(current => upsertActualsById(current, detachment!.afterActuals));
            } else reconciliation.request(acknowledgedProjection, ['actual-material', 'plans-todos']);
          }
        } else {
          await plannerRepository.deletePlanWithDependents({ userId, plan, todo: nextLinkedTodo });
        }
        if (planOperation) planState.commit(planOperation);
        if (actualOperation) actualState.commit(actualOperation);
        todoState.commit(todoOperation);
        showDeleteUndoNotice(async () => {
          const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
          // Only local owner admission is known to reject safely before dispatch.
          // Repository validation/outcome policy remains behind its own boundary.
          if (!mutationScope.isCurrent() || !acknowledgedProjection
            || acknowledgedProjection.ownerId !== userId || plan.userId !== userId) {
            throw new PlannerMutationScopeExpiredError();
          }
          if (detachment) {
            const expectedActuals = detachment.afterActuals;
            const currentActuals = actualAdmission.current();
            if (actualAdmission.plans().some(row => row.id === plan.id && row.userId === userId)
              || expectedActuals.some(row => JSON.stringify(currentActuals.find(current => current.id === row.id && current.userId === userId)) !== JSON.stringify(row))
              || (nextLinkedTodo && JSON.stringify(dayMutationData.current.todos.find(row => row.id === nextLinkedTodo.id && row.userId === userId)) !== JSON.stringify(nextLinkedTodo))) {
              throw new UserFacingError('予定または記録が更新されたため復元できません。現在の内容を確認してください。');
            }
          }
          const releaseRestoreAdmission = admitActualMutation(linkedActuals, [plan.id]);
          const restore = reconciliation.beginPlanRestore();
          let restoreNeedsRefresh = false;
          let outcome: 'success' | 'failure' = 'failure';
          try {
            await plannerRepository.restorePlanWithDependents({
              plan,
              actuals: linkedActuals,
              todo: linkedTodo,
            });
            outcome = 'success';
            // Publish all captured dependents under one accepted-projection lease.
            // A failed/superseded read alone does not revoke this acknowledgement.
            if (!mutationScope.isCurrent() || !plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)) return;
            if (plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
              restoreNeedsRefresh = true;
              return;
            }
            setPlans((current) => sortAndUpsertPlans(current, [plan]));
            if (linkedActuals.length > 0) {
              setActuals((current) => upsertActualsById(current, linkedActuals));
            }
            if (linkedTodo) {
              setTodos((current) => upsertByKey(current, linkedTodo, (item) => item.id));
            }
          } finally {
            settleActualAdmission(releaseRestoreAdmission, acknowledgedProjection, ['actual-material', 'plans-todos'], restoreNeedsRefresh || outcome === 'failure');
            reconciliation.settleMutation(restore, outcome);
          }
        });
      } catch (error) {
        if (planOperation) planState.reject(planOperation);
        if (actualOperation) actualState.reject(actualOperation);
        todoState.reject(todoOperation);
        const userFacingError = resolveUserFacingError(error, '予定を削除できませんでした。');
        showNotice(userFacingError.message, 'error');
        throw userFacingError;
      }
    } finally {
      todoReservation?.settle();
      settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material', 'plans-todos']);
    }
  }

  function requireCurrentActual(id: string): Actual {
    const current = actualAdmission.current().find(actual => actual.id === id && actual.userId === userId);
    const reason = actualAdmission.reason(current ?? { id, userId: userId ?? '', planId: null, occurrenceDate: '' });
    if (reason || !current) {
      const error = new ActualMutationAdmissionError(reason ?? actualUnavailableMessage);
      showNotice(error.message, 'error');
      throw error;
    }
    return current;
  }

  function admitActualMutation(targets: ActualActionTarget[], planIds: string[] = [], materialIds: string[] = [], subjectIds: string[] = []) {
    try {
      if (materialIds.length || subjectIds.length) {
        const lease = plannerDataReadAuthority.captureProjectionLease();
        // Use the canonical owner/read lifetime, not a second readiness flag.
        // A first-load/old-owner callback cannot dispatch a write for which
        // unknown-outcome repair has no current owner projection to certify.
        if (!lease || lease.ownerId !== userId || !plannerDataReadAuthority.isOwnerCurrent(lease)
          || plannerDataReadAuthority.read().lastSuccessfulAt === null) {
          throw new MaterialMutationAdmissionError(materialRefreshMessage);
        }
      }
      return actualAdmission.acquire(targets, planIds, materialIds, subjectIds);
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '記録を更新できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  function settleActualAdmission(
    release: ReturnType<typeof actualAdmission.acquire>,
    lease: ReturnType<typeof plannerDataReadAuthority.captureProjectionLease>,
    targets: readonly ('actual-material' | 'plans-todos')[] = ['actual-material'],
    forceRepair = false,
  ) {
    const needsRefresh = Boolean(lease && mutationScope.isCurrent()
      && plannerDataReadAuthority.isOwnerCurrent(lease)
      && (forceRepair || plannerDataReadAuthority.hasAcceptedProjectionChanged(lease)
        // An in-flight full read can still install its pre-mutation snapshot
        // after this promise settles. Retain the claim through its repair too.
        || plannerDataReadAuthority.read().status === 'loading'));
    if (needsRefresh && lease) reconciliation.request(lease, targets);
    release(needsRefresh ? targets : false);
  }

  function requireLinkedTarget(planId: string, occurrenceDate: string) {
    const reason = actualAdmission.reason({ userId: userId ?? '', planId, occurrenceDate });
    if (reason || !actualAdmission.hasLinkedTarget(planId)) {
      const error = new ActualMutationAdmissionError(reason ?? actualUnavailableMessage);
      showNotice(error.message, 'error');
      throw error;
    }
  }

  function requireCurrentPlan(plan: Plan): Plan {
    const current = actualAdmission.plans().find(item => item.id === plan.id && item.userId === userId);
    if (!current || plan.userId !== userId) {
      const error = new ActualMutationAdmissionError(actualUnavailableMessage);
      showNotice(error.message, 'error');
      throw error;
    }
    return current;
  }

  async function saveActual(_plan: Plan, draft: ActualDraft, targetActualId?: string) {
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    if (getEntryDurationMinutes(draft.actualStartTime, draft.actualEndTime) <= 0) {
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }
    if (draft.planId) requireLinkedTarget(draft.planId, draft.occurrenceDate);
    const occurrenceKey = draft.planId ? buildPlanOccurrenceKey(draft.planId, draft.occurrenceDate) : null;
    const existingActual = targetActualId
      ? requireCurrentActual(targetActualId)
      : actualAdmission.current().find((actual) => getActualOccurrenceKey(actual) === occurrenceKey);
    const nextActual = prepareActualProgressSource(createActualFromDraft(userId, draft, existingActual),
      { plans: actualAdmission.plans(), monthEvents: actualAdmission.monthEvents() }, existingActual);
    // Dependencies include missing, disabled and clamped rows. Admission must
    // precede resolving the absolute payload, including for retained callbacks.
    const materialIds = existingActual ? [] : nextActual.materialProgressUpdates?.map(update => update.materialId) ?? [];
    const releaseAdmission = admitActualMutation([...(existingActual ? [existingActual] : []), nextActual], [], materialIds);
    const progress = existingActual
      ? { changedMaterials: [] as StudyMaterial[] }
      : resolveActualMaterialProgress(actualAdmission.materials(), nextActual, new Date().toISOString());
    let dispatchedFailure = false;
    const actualOperation = actualState.begin((current) =>
      upsertActualByOccurrenceKey(
        targetActualId ? current.filter((actual) => actual.id !== targetActualId) : current,
        nextActual,
      ),
    );

    try {
      const savedActual = await plannerRepository.upsertActualWithMaterialProgress({
        actual: nextActual,
        materials: progress.changedMaterials,
      });
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setActuals((current) =>
          upsertActualByOccurrenceKey(
            current,
            savedActual,
            targetActualId ? [targetActualId, nextActual.id] : [nextActual.id],
          ),
        );
        if (progress.changedMaterials.length > 0) {
          setStudyMaterials((current) =>
            sortStudyMaterials(
              progress.changedMaterials.reduce(
                (records, nextMaterial) =>
                  upsertByKey(records, nextMaterial, (material) => material.id),
                current,
              ),
            ),
          );
        }
      }
      actualState.commit(actualOperation);
      showNotice('記録を保存しました。', 'success');
    } catch (error) {
      dispatchedFailure = materialIds.length > 0;
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '記録を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  async function saveStandaloneActual(draft: ActualDraft, targetActualId?: string) {
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    if (!draft.title.trim()) {
      showNotice('記録のタイトルを入力してください。', 'error');
      throw new UserFacingError('記録のタイトルを入力してください。');
    }
    if (getEntryDurationMinutes(draft.actualStartTime, draft.actualEndTime) <= 0) {
      showNotice('有効な開始時刻と終了時刻を入力してください。', 'error');
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }
    const existingActual = targetActualId
      ? requireCurrentActual(targetActualId)
      : undefined;
    if (existingActual?.planId) {
      const message = actualUnavailableMessage;
      showNotice(message, 'error');
      throw new ActualMutationAdmissionError(message);
    }
    const nextActual = createActualFromDraft(
      userId,
      {
        ...draft,
        planId: null,
        title: draft.title.trim(),
        subject: draft.subject.trim(),
        isAlignedToPlan: false,
        note: draft.note.trim(),
      },
      existingActual,
    );
    // Dependencies include missing, disabled and clamped rows. Admission must
    // precede resolving the absolute payload, including for retained callbacks.
    const materialIds = existingActual ? [] : nextActual.materialProgressUpdates?.map(update => update.materialId) ?? [];
    const releaseAdmission = admitActualMutation([...(existingActual ? [existingActual] : []), nextActual], [], materialIds);
    const progress = existingActual
      ? { changedMaterials: [] as StudyMaterial[] }
      : resolveActualMaterialProgress(actualAdmission.materials(), nextActual, new Date().toISOString());
    let dispatchedFailure = false;
    const actualOperation = actualState.begin((current) =>
      upsertByKey(
        targetActualId ? current.filter((actual) => actual.id !== targetActualId) : current,
        nextActual,
        (item) => getActualOccurrenceKey(item),
      ),
    );

    try {
      const savedActual = await plannerRepository.upsertActualWithMaterialProgress({
        actual: nextActual,
        materials: progress.changedMaterials,
      });
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setActuals((current) =>
          upsertByKey(
            current.filter((actual) => actual.id !== nextActual.id),
            savedActual,
            (item) => getActualOccurrenceKey(item),
          ),
        );
        if (progress.changedMaterials.length > 0) {
          setStudyMaterials((current) =>
            sortStudyMaterials(
              progress.changedMaterials.reduce(
                (records, nextMaterial) =>
                  upsertByKey(records, nextMaterial, (material) => material.id),
                current,
              ),
            ),
          );
        }
      }
      actualState.commit(actualOperation);
      showNotice('記録を保存しました。', 'success');
    } catch (error) {
      dispatchedFailure = materialIds.length > 0;
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '記録を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  /** Saves time-only actuals (one batch, all or none, deterministic ids so a repeat rewrites the same rows). */
  async function saveDurationActualsBatch(records: readonly DurationActualInput[]) {
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    let nextActuals: DurationActual[];
    try {
      nextActuals = buildDurationActuals(userId, records, new Date().toISOString());
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '記録を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
    const releaseAdmission = admitActualMutation(nextActuals, [], []);
    const nextIds = new Set(nextActuals.map((actual) => actual.id));
    const merge = (current: Actual[], saved: readonly Actual[]) => [...current.filter((actual) => !nextIds.has(actual.id)), ...saved];
    const actualOperation = actualState.begin((current) => merge(current, nextActuals));
    try {
      const saved = await plannerRepository.saveDurationActualsBatch(userId, records);
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setActuals((current) => merge(current, saved));
      }
      actualState.commit(actualOperation);
      showNotice('記録を保存しました。', 'success');
    } catch (error) {
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '記録を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], false); }
  }

  async function linkStandaloneActualToPlan(actual: Actual, plan: Plan) {
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const sourceActual = requireCurrentActual(actual.id);
    if (sourceActual.planId) {
      showNotice('この記録はすでに予定に紐づいています。', 'error');
      throw new UserFacingError('この記録はすでに予定に紐づいています。');
    }
    if (isDurationActual(sourceActual) || isDurationActual(actual)) {
      showNotice('時刻のない記録は予定に紐づけられません。', 'error');
      throw new UserFacingError('時刻のない記録は予定に紐づけられません。');
    }

    const occurrenceDate = actual.occurrenceDate;
    requireLinkedTarget(plan.id, occurrenceDate);
    const existingLinkedActual = actualAdmission.current().find(
      (item) =>
        item.id !== actual.id &&
        item.planId === plan.id &&
        item.occurrenceDate === occurrenceDate,
    );

    if (existingLinkedActual) {
      showNotice('この予定にはすでに記録があります。', 'error');
      throw new UserFacingError('この予定にはすでに記録があります。');
    }

    const nextActual = prepareActualProgressSource({
      ...actual,
      planId: plan.id,
      title: actual.title?.trim() || plan.title,
      subject: actual.subject.trim() || plan.subject,
      isAlignedToPlan: false,
      note: actual.note.trim(),
      updatedAt: new Date().toISOString(),
    }, { plans: actualAdmission.plans(), monthEvents: actualAdmission.monthEvents() }, sourceActual);

    const releaseAdmission = admitActualMutation([sourceActual, nextActual]);
    const actualOperation = actualState.begin((current) =>
      upsertByKey(
        current.filter((item) => item.id !== actual.id),
        nextActual,
        (item) => getActualOccurrenceKey(item),
      ),
    );

    try {
      const savedActual = await plannerRepository.upsertActual(nextActual);
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setActuals((current) =>
          upsertByKey(
            current.filter((item) => item.id !== actual.id),
            savedActual,
            (item) => getActualOccurrenceKey(item),
          ),
        );
      }
      actualState.commit(actualOperation);
      showNotice('予定に紐づけました。', 'success');
    } catch (error) {
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '予定に紐づけできませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection); }
  }

  async function deleteActual(actual: Actual) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    actual = requireCurrentActual(actual.id);
    const releaseAdmission = admitActualMutation([actual]);
    const actualOperation = actualState.begin((current) => removeByKey(current, actual.id, (item) => item.id));

    try {
      await plannerRepository.deleteActual(userId, actual.id);
      actualState.commit(actualOperation);
      showNotice('記録を削除しました。');
    } catch (error) {
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '記録を削除できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection); }
  }

  async function saveDayNote(draft: DayNoteDraft) {
    if (!userId) {
      return;
    }

    const demand = dayNoteDemand.current;
    const currentNotes = demand && plannerDataReadAuthority.isOwnerCurrent(demand.scope) ? demand.notes : dayNotes;
    if (currentNotes === null) throw new UserFacingError('日次メモを読み込んでから保存してください。');
    const currentDayNote = currentNotes.find((dayNote) => dayNote.date === draft.date);
    const nextDayNote = createDayNoteFromDraft(draft, currentDayNote);

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    await plannerRepository.upsertDayNote(nextDayNote);
    if (mutationScope.isCurrent() && (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
      && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)))) {
      const currentDemand = dayNoteDemand.current;
      if (currentDemand && currentDemand.scope.ownerId === userId
        && plannerDataReadAuthority.isOwnerCurrent(currentDemand.scope) && currentDemand.notes !== null) {
        currentDemand.notes = upsertByKey(currentDemand.notes, nextDayNote, (item) => item.id);
        setDayNotes(currentDemand.notes);
      } else {
        setDayNotes((current) => current === null ? null : upsertByKey(current, nextDayNote, (item) => item.id));
      }
    }
    showNotice('日次メモを保存しました。', 'success');
  }

  const saveDayNoteAfterLoad = mutationScope.bindMutation(async (draft: DayNoteDraft) => {
    if (draft.userId !== userId) throw new PlannerMutationScopeExpiredError();
    const scope = plannerDataReadAuthority.captureOwnerScope();
    const demand = dayNoteDemand.current;
    const hasNotes = demand && plannerDataReadAuthority.isOwnerCurrent(demand.scope) && demand.notes !== null && demand.readyOnce;
    if (deferDayNotes && !hasNotes) {
      await loadDayNotes();
      // A response can be superseded before this continuation. Never choose an
      // ID from an unread/retired snapshot or dispatch before accepted recovery.
      if (!scope || !mutationScope.isCurrent() || !plannerDataReadAuthority.isOwnerCurrent(scope)) {
        throw new PlannerMutationScopeExpiredError();
      }
      if (plannerDataReadAuthority.read().status !== 'ready' || dayNoteDemand.current?.notes == null) {
        throw new UserFacingError('日次メモの読み込みが更新されました。もう一度保存してください。');
      }
    }
    await trackMutation(saveDayNote, ['day-notes'])(draft);
  });

  async function saveRecurringMonthEvent(draft: MonthEventDraft, id: string | undefined, edit: MonthEventEditRequest) {
    requireDayOccurrenceProjection();
    const source = dayMutationData.current.monthEvents.find(event => event.id === id);
    if (!userId || draft.userId !== userId || edit.source.userId !== userId || !source
      || source.userId !== userId || JSON.stringify(source) !== JSON.stringify(edit.source)) {
      throw new UserFacingError('予定が更新されました。現在の予定を開き直してください。');
    }
    if ((pendingDaySourceWrites.get(`month-event:${id}`) ?? 0) > 1) throw new UserFacingError('この予定は保存中です。');
    const change = buildRecurringMonthEventEdit(source, draft, edit.occurrenceDate, edit.scope);
    const lease = plannerDataReadAuthority.captureProjectionLease();
    const keys = change.monthEvents.map(event => `month-event:${event.id}`);
    keys.forEach(key => pendingDayOccurrenceChanges.add(key));
    const operation = monthEventState.begin(current => sortMonthEvents(change.monthEvents.reduce(
      (rows, event) => upsertByKey(rows, event, row => row.id), current,
    )));
    const selection = selectionState.begin(() => selectionAt(
      isSameMonth(selectedDate, change.editedEvent.date) ? selectedDate : change.editedEvent.date,
    ));
    try {
      await plannerRepository.applyRecurringMonthEventMutation(userId, change.monthEvents);
      monthEventState.commit(operation);
      selectionState.commit(selection);
      showNotice('予定を更新しました。', 'success');
    } catch (error) {
      monthEventState.reject(operation);
      selectionState.reject(selection);
      // A failed acknowledgement does not prove that the atomic write failed.
      // Reconcile before allowing a retry to create another replacement.
      if (lease) {
        keys.forEach(key => uncertainDaySources.set(key, lease));
        reconciliation.request(lease, ['month-events']);
      }
      const userFacingError = resolveUserFacingError(error, '予定を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { keys.forEach(key => pendingDayOccurrenceChanges.delete(key)); }
  }

  async function saveMonthEvent(
    draft: MonthEventDraft,
    targetMonthEventId?: string,
    edit?: MonthEventEditRequest,
  ) {
    if (edit) return saveRecurringMonthEvent(draft, targetMonthEventId, edit);
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const validationError = validateMonthEventDraft({ ...draft, title: draft.title.trim() });
    if (validationError) {
      showNotice(validationError, 'error');
      throw new UserFacingError(validationError);
    }

    const currentMonthEvent = monthEvents.find(
      (monthEvent) => monthEvent.id === targetMonthEventId,
    );
    const nextMonthEvent = createMonthEventFromDraft(draft, currentMonthEvent);
    const selectionOperation = selectionState.begin(() => selectionAt(
      currentMonthEvent && (
        currentMonthEvent.date === nextMonthEvent.date
        || isSameMonth(selectedDate, nextMonthEvent.date)
      )
        ? selectedDate : nextMonthEvent.date,
    ));

    const monthEventOperation = monthEventState.begin((current) =>
      sortMonthEvents(upsertByKey(current, nextMonthEvent, (item) => item.id)),
    );
    try {
      await plannerRepository.upsertMonthEvent(nextMonthEvent);
      monthEventState.commit(monthEventOperation);
      selectionState.commit(selectionOperation);
      showNotice(
        currentMonthEvent ? '月の主要予定を更新しました。' : '月の主要予定を追加しました。',
        'success',
      );
    } catch (error) {
      monthEventState.reject(monthEventOperation);
      selectionState.reject(selectionOperation);
      const userFacingError = resolveUserFacingError(error, '月の主要予定を保存できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    }
  }

  async function deleteMonthEvent(monthEvent: MonthEvent) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const currentEvent = actualAdmission.monthEvents().find(event => event.userId === userId && event.id === monthEvent.id);
    if (!currentEvent) throw new UserFacingError('主要予定を再読み込みしてから、もう一度削除してください。');
    const actualOperation = actualState.begin(current => preserveMonthEventActualSources(current, currentEvent));
    const monthEventOperation = monthEventState.begin((current) =>
      sortMonthEvents(removeByKey(current, monthEvent.id, (item) => item.id)),
    );
    try {
      await plannerRepository.deleteMonthEvent(userId, monthEvent.id);
      monthEventState.commit(monthEventOperation);
      actualState.commit(actualOperation);
      showDeleteUndoNotice(async () => {
        const undoProjection = plannerDataReadAuthority.captureProjectionLease();
        await plannerRepository.upsertMonthEvent(currentEvent);
        // A newer accepted read may contain a newer stored version. The tracked
        // successful settlement repairs that projection without replaying this row.
        if (undoProjection && plannerDataReadAuthority.isOwnerCurrent(undoProjection)
          && !plannerDataReadAuthority.hasAcceptedProjectionChanged(undoProjection)) {
          setMonthEvents((current) =>
            sortMonthEvents(upsertByKey(current, currentEvent, (item) => item.id)),
          );
        }
      }, ['month-events']);
    } catch (error) {
      monthEventState.reject(monthEventOperation);
      actualState.reject(actualOperation);
      const userFacingError = resolveUserFacingError(error, '月の主要予定を削除できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    }
  }

  function admitTodoMutation(id: string, owner: string) {
    try { return todoAdmission.begin(id, owner); } catch (error) {
      const userFacingError = resolveUserFacingError(error, 'Todoを更新できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function saveTodo(draft: TodoTaskDraft, targetTodoId?: string) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (!draft.title.trim()) {
      showNotice('Todoのタイトルを入れてください。', 'error');
      throw new UserFacingError('Todoのタイトルを入れてください。');
    }

    if (draft.userId !== userId) throw new PlannerMutationScopeExpiredError();
    const admission = targetTodoId !== undefined ? admitTodoMutation(targetTodoId, draft.userId) : null;
    try {
      const currentTodo = admission?.todo;
      const now = new Date().toISOString();
      const dueDate = draft.dueDate || null;
      const status = draft.status ?? currentTodo?.status ?? 'open';
      const pinned =
        status === 'done' ? false : draft.pinned ?? currentTodo?.pinned ?? false;
      const nextTodo: TodoTask = {
        id: currentTodo?.id ?? createId('todo'),
        ...draft,
        title: draft.title.trim(),
        subject: draft.subject.trim(),
        estimatedMinutes:
          typeof draft.estimatedMinutes === 'number'
            ? Math.max(0, Math.round(draft.estimatedMinutes))
            : null,
        dueDate,
        dueTime: dueDate ? draft.dueTime || null : null,
        memo: draft.memo.trim(),
        status,
        scheduledPlanId:
          draft.scheduledPlanId !== undefined
            ? draft.scheduledPlanId
            : currentTodo?.scheduledPlanId ?? null,
        pinned,
        createdAt: currentTodo?.createdAt ?? now,
        updatedAt: now,
      };

      const todoOperation = todoState.begin(current => upsertByKey(current, nextTodo, todo => todo.id));
      try {
        await plannerRepository.upsertTodo(nextTodo);
        todoState.commit(todoOperation);
        showNotice(currentTodo ? 'Todoを更新しました。' : 'Todoを追加しました。', 'success');
      } catch (error) {
        todoState.reject(todoOperation);
        const userFacingError = resolveUserFacingError(error, 'Todoを保存できませんでした。');
        showNotice(userFacingError.message, 'error');
        throw userFacingError;
      }
    } finally { admission?.settle(); }
  }

  async function scheduleTodoAsPlan(todo: TodoTask, draft: PlanDraft): Promise<Plan> {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    if (!isValidPlanEntryTimeRange(draft)) {
      showNotice('有効な開始時刻と終了時刻を入力してください。', 'error');
      throw new UserFacingError('有効な開始時刻と終了時刻を入力してください。');
    }
    if (draft.userId !== userId) throw new PlannerMutationScopeExpiredError();
    const admission = admitTodoMutation(todo.id, todo.userId);
    try {
      todo = admission.todo;
      const nextPlan = createPlanFromDraft({ ...draft, sourceType: 'todo', sourceId: todo.id });
      const dueDate = todo.dueDate || null;
      const nextTodo: TodoTask = {
        ...todo,
        status: 'scheduled',
        scheduledPlanId: nextPlan.id,
        dueDate,
        dueTime: dueDate ? todo.dueTime ?? null : null,
        updatedAt: new Date().toISOString(),
      };
      const planOperation = planState.begin(current => sortAndUpsertPlans(current, [nextPlan]));
      const selectionOperation = selectionState.begin(() => selectionAt(nextPlan.date));

      const todoOperation = todoState.begin(current => upsertByKey(current, nextTodo, item => item.id));
      try {
        await plannerRepository.scheduleTodoPlan({ plan: nextPlan, todo: nextTodo });
        selectionState.commit(selectionOperation);
        planState.commit(planOperation);
        todoState.commit(todoOperation);
        showNotice('Todoを予定化しました。', 'success');
        return nextPlan;
      } catch (error) {
        planState.reject(planOperation);
        todoState.reject(todoOperation);
        selectionState.reject(selectionOperation);
        const userFacingError = resolveUserFacingError(error, 'Todoを予定化できませんでした。');
        showNotice(userFacingError.message, 'error');
        throw userFacingError;
      }
    } finally { admission.settle(); }
  }

  async function deleteTodo(todo: TodoTask) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const admission = admitTodoMutation(todo.id, todo.userId);
    try {
      todo = admission.todo;
      const todoOperation = todoState.begin(current => removeByKey(current, todo.id, item => item.id));
      try {
        await plannerRepository.deleteTodo(userId, todo.id);
        todoState.commit(todoOperation);
        showDeleteUndoNotice(async () => {
          const undoProjection = plannerDataReadAuthority.captureProjectionLease();
          await plannerRepository.upsertTodo(todo);
          // A crossing read owns the newer projection. Repair from persistence
          // instead of replaying the captured deleted row over that snapshot.
          if (undoProjection && plannerDataReadAuthority.isOwnerCurrent(undoProjection)
            && !plannerDataReadAuthority.hasAcceptedProjectionChanged(undoProjection)) {
            setTodos((current) => upsertByKey(current, todo, (item) => item.id));
          }
        }, ['plans-todos']);
      } catch (error) {
        todoState.reject(todoOperation);
        const userFacingError = resolveUserFacingError(error, 'Todoを削除できませんでした。');
        showNotice(userFacingError.message, 'error');
        throw userFacingError;
      }
    } finally { admission.settle(); }
  }

  async function saveStudySubject(
    draft: StudySubjectDraft,
    targetSubjectId?: string,
  ): Promise<StudySubject> {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    const name = draft.name.trim();
    if (!name) {
      showNotice('教科名を入れてください。', 'error');
      throw new UserFacingError('教科名を入れてください。');
    }
    const currentSubject = actualAdmission.subjects().find((subject) => subject.id === targetSubjectId);
    if (targetSubjectId && !currentSubject) throw new MaterialMutationAdmissionError(materialStaleMessage);
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    const subjectId = currentSubject?.id ?? createId('study-subject');
    const members = currentSubject ? actualAdmission.materials().filter(material => material.subjectId === currentSubject.id) : [];
    const releaseAdmission = admitActualMutation([], [], members.map(material => material.id), [subjectId]);
    let dispatchedFailure = false;
    const now = new Date().toISOString();
    const nextSubject: StudySubject = {
      id: subjectId,
      userId,
      name,
      color: draft.color.trim() || currentSubject?.color || '#2f6fc2',
      createdAt: currentSubject?.createdAt ?? now,
      updatedAt: now,
    };
    const updatedMaterials = members.map(material => ({
      ...material, subjectName: nextSubject.name, color: nextSubject.color, updatedAt: now,
    }));

    try {
      await plannerRepository.upsertStudySubjectWithMaterials({
        subject: nextSubject,
        materials: updatedMaterials,
      });
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setStudySubjects(current => sortStudySubjects(upsertByKey(current, nextSubject, subject => subject.id)));
        if (updatedMaterials.length > 0) {
          setStudyMaterials(current => sortStudyMaterials(updatedMaterials.reduce(
            (records, material) => upsertByKey(records, material, item => item.id), current,
          )));
        }
      }
      showNotice(currentSubject ? '教科を更新しました。' : '教科を追加しました。', 'success');
      return nextSubject;
    } catch (error) {
      dispatchedFailure = true;
      const userFacingError = resolveUserFacingError(error, '教科を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  async function deleteStudySubject(subject: StudySubject) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }
    const currentSubject = actualAdmission.subjects().find(item => item.id === subject.id);
    if (subject.userId !== userId || !currentSubject) {
      throw new MaterialMutationAdmissionError(materialStaleMessage);
    }
    subject = currentSubject;
    const hasMaterials = actualAdmission.materials().some(
      (material) =>
        material.userId === userId &&
        material.subjectId === subject.id,
    );

    if (hasMaterials) {
      showNotice('教材がある教科は削除できません。先に教材を削除してください。', 'error');
      throw new UserFacingError('教材がある教科は削除できません。');
    }

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    const releaseAdmission = admitActualMutation([], [], [], [subject.id]);
    let dispatchedFailure = false;
    try {
      await plannerRepository.deleteStudySubject(userId, subject.id);
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setStudySubjects(current => current.filter(item => item.id !== subject.id));
      }
      showDeleteUndoNotice(async () => {
        // A retained Undo cannot replace an already observed newer subject.
        if (actualAdmission.subjects().some(item => item.id === subject.id)) {
          throw new MaterialMutationAdmissionError(materialStaleMessage);
        }
        const restoreProjection = plannerDataReadAuthority.captureProjectionLease();
        const releaseRestore = admitActualMutation([], [], [], [subject.id]);
        let restoreFailure = false;
        try {
          await plannerRepository.upsertStudySubject(subject);
          if (!restoreProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(restoreProjection)) {
            setStudySubjects(current => sortStudySubjects(upsertByKey(current, subject, item => item.id)));
          }
        } catch (error) { restoreFailure = true; throw error; }
        finally { settleActualAdmission(releaseRestore, restoreProjection, ['actual-material'], restoreFailure); }
      });
    } catch (error) {
      dispatchedFailure = true;
      const userFacingError = resolveUserFacingError(error, '教科を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  async function saveStudyMaterial(
    draft: StudyMaterialDraft,
    targetMaterialId?: string,
    baseline?: MaterialEditBaseline,
  ): Promise<StudyMaterial> {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const name = draft.name.trim();
    const subject = actualAdmission.subjects().find((item) => item.id === draft.subjectId);

    if (!name) {
      showNotice('教材名を入れてください。', 'error');
      throw new UserFacingError('教材名を入れてください。');
    }

    if (!subject) {
      showNotice('教科を選択してください。', 'error');
      throw new UserFacingError('教科を選択してください。');
    }

    let currentMaterial: StudyMaterial | undefined;
    try {
      currentMaterial = targetMaterialId ? actualAdmission.requireMaterialBaseline(targetMaterialId, baseline) : undefined;
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, materialStaleMessage);
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    const materialId = currentMaterial?.id ?? createId('study-material');
    const releaseAdmission = admitActualMutation([], [], [materialId]);
    let dispatchedFailure = false;
    const now = new Date().toISOString();
    const nextMaterial = prepareStudyMaterialRecord({
      draft, subject, currentMaterial, userId, materialId, name, now,
    });

    try {
      await plannerRepository.upsertStudyMaterial(nextMaterial);
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setStudyMaterials((current) => sortStudyMaterials(upsertByKey(current, nextMaterial, (item) => item.id)));
      }
      showNotice(
        currentMaterial ? '教材を更新しました。' : '教材を追加しました。',
        'success',
      );
      return nextMaterial;
    } catch (error) {
      dispatchedFailure = true;
      const userFacingError = resolveUserFacingError(error, '教材を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  async function deleteStudyMaterial(material: StudyMaterial, baseline?: MaterialEditBaseline) {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    // The editor's token carries its original scope/generation. Content equality
    // alone must not silently re-baseline an old dialog after reset or ABA.
    actualAdmission.captureMaterial(material);
    material = actualAdmission.requireMaterialBaseline(material.id, baseline)!;
    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    const releaseAdmission = admitActualMutation([], [], [material.id]);
    const undoBaseline = actualAdmission.expectMaterialRemoval(material);
    let dispatchedFailure = false;
    try {
      await plannerRepository.deleteStudyMaterial(userId, material.id);
      if (!acknowledgedProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection)) {
        setStudyMaterials(current => current.filter(item => item.id !== material.id));
      }
      showDeleteUndoNotice(async () => {
        actualAdmission.requireMaterialBaseline(material.id, undoBaseline, true);
        const restoreProjection = plannerDataReadAuthority.captureProjectionLease();
        const releaseRestore = admitActualMutation([], [], [material.id]);
        let restoreFailure = false;
        try {
          await plannerRepository.upsertStudyMaterial(material);
          if (!restoreProjection || !plannerDataReadAuthority.hasAcceptedProjectionChanged(restoreProjection)) {
            setStudyMaterials(current => sortStudyMaterials(upsertByKey(current, material, item => item.id)));
          }
        } catch (error) { restoreFailure = true; throw error; }
        finally { settleActualAdmission(releaseRestore, restoreProjection, ['actual-material'], restoreFailure); }
      });
    } catch (error) {
      dispatchedFailure = true;
      const userFacingError = resolveUserFacingError(error, '教材を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    } finally { settleActualAdmission(releaseAdmission, acknowledgedProjection, ['actual-material'], dispatchedFailure); }
  }

  async function saveScheduleTemplate(
    draft: ScheduleTemplateDraft,
    targetTemplateId?: string,
  ) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (minutesBetween(draft.startTime, draft.endTime) <= 0) {
      showNotice('時間割の終了時刻は開始時刻より後にしてください。', 'error');
      throw new UserFacingError('時間割の終了時刻は開始時刻より後にしてください。');
    }

    if (!draft.title.trim()) {
      showNotice('時間割のタイトルを入れてください。', 'error');
      throw new UserFacingError('時間割のタイトルを入れてください。');
    }

    const weekIntervalAnchorDate = draft.weekInterval === 2
      ? normalizeTimetableDate(draft.weekIntervalAnchorDate)
      : null;
    if (draft.weekInterval === 2 && !weekIntervalAnchorDate) {
      showNotice('隔週の授業は基準日を設定してください。', 'error');
      throw new UserFacingError('隔週の授業は基準日を設定してください。');
    }

    const currentTemplate = dayMutationData.current.scheduleTemplates.find(
      (template) => template.id === targetTemplateId,
    );
    const now = new Date().toISOString();
    const nextTemplate: ScheduleTemplate = {
      id: currentTemplate?.id ?? createId('schedule-template'),
      ...draft,
      title: draft.title.trim(),
      subject: draft.subject.trim(),
      termId: draft.termId?.trim() || 'default',
      periodNumber:
        typeof draft.periodNumber === 'number' && Number.isFinite(draft.periodNumber)
          ? Math.max(1, Math.round(draft.periodNumber))
          : undefined,
      classroom: draft.classroom?.trim() ?? '',
      alternatingWeek:
        draft.alternatingWeek === 'a' || draft.alternatingWeek === 'b'
          ? draft.alternatingWeek
          : 'both',
      weekInterval: draft.weekInterval === 2 ? 2 : 1,
      weekIntervalAnchorDate,
      memo: draft.memo.trim(),
      ...(currentTemplate?.excludedDates ? { excludedDates: currentTemplate.excludedDates } : {}),
      createdAt: currentTemplate?.createdAt ?? now,
      updatedAt: now,
    };

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.upsertScheduleTemplate(nextTemplate);
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setScheduleTemplates((current) =>
          upsertByKey(current, nextTemplate, (template) => template.id),
        );
      }
      showNotice(
        currentTemplate ? '時間割を更新しました。' : '時間割を追加しました。',
        'success',
      );
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '時間割を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function deleteScheduleTemplate(template: ScheduleTemplate) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.deleteScheduleTemplate(userId, template.id);
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setScheduleTemplates((current) =>
          removeByKey(current, template.id, (item) => item.id),
        );
      }
      showNotice('時間割を削除しました。');
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '時間割を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function activateTimetableTerm(draft: TimetableTermDraft): Promise<TimetableTerm> {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    const startDate = normalizeTimetableDate(draft.startDate);
    const endDate = normalizeTimetableDate(draft.endDate);
    if (startDate && endDate && endDate < startDate) {
      showNotice('時間割の終了日は開始日以降にしてください。', 'error');
      throw new UserFacingError('時間割の終了日は開始日以降にしてください。');
    }
    const usesAlternatingWeeks = draft.usesAlternatingWeeks === true;
    const alternatingWeekAnchorDate = usesAlternatingWeeks
      ? normalizeTimetableDate(draft.alternatingWeekAnchorDate) ?? startDate
      : null;
    if (usesAlternatingWeeks && !alternatingWeekAnchorDate) {
      showNotice('交互週を使う場合はA週の基準日を設定してください。', 'error');
      throw new UserFacingError('交互週を使う場合はA週の基準日を設定してください。');
    }
    const yearFromStartDate = startDate ? Number(startDate.slice(0, 4)) : null;
    const year = Number.isFinite(yearFromStartDate)
      ? Number(yearFromStartDate)
      : Number.isFinite(draft.year)
        ? Math.round(draft.year)
        : new Date().getFullYear();
    const isCustomPeriod = draft.kind === 'custom';
    const stableTermId = isCustomPeriod
      ? draft.id?.trim() || createId('timetable-term')
      : createTimetableTermId(userId, year, draft.kind);
    const label = createTimetableTermLabel(year, draft.kind, draft.label);
    const existingTerm = timetableTerms.find((term) => term.id === stableTermId) ??
      (!isCustomPeriod
        ? timetableTerms.find((term) => term.year === year && term.kind === draft.kind)
        : undefined);
    const now = new Date().toISOString();
    const nextActiveTerm: TimetableTerm = {
      id: stableTermId,
      userId,
      year,
      kind: draft.kind,
      label,
      startDate,
      endDate,
      usesAlternatingWeeks,
      alternatingWeekAnchorDate,
      isActive: true,
      createdAt: existingTerm?.createdAt ?? now,
      updatedAt: now,
    };
    const inactiveTerms = timetableTerms
      .filter((term) => term.id !== nextActiveTerm.id)
      .map((term) => ({ ...term, isActive: false, updatedAt: now }));

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.applyTimetableMutation({
        userId,
        termUpserts: [...inactiveTerms, nextActiveTerm],
        termDeletes: [],
        templateUpserts: [],
        templateDeletes: [],
        periodUpserts: [],
        periodDeletes: [],
      });
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setTimetableTerms(sortTimetableTerms([...inactiveTerms, nextActiveTerm]));
      }
      showNotice('時間割の期間を保存しました。', 'success');
      return nextActiveTerm;
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '時間割の期間を保存できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function deleteTimetableTerm(term: TimetableTerm) {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    const targetTerm = timetableTerms.find((item) => item.id === term.id) ?? term;
    if (timetableTerms.length <= 1) {
      showNotice('最後の期間は削除できません。新しい期間を追加してから削除してください。', 'error');
      throw new UserFacingError('最後の期間は削除できません。');
    }
    const targetTermId = targetTerm.id;
    const targetTemplates = scheduleTemplates.filter(
      (template) => (template.termId || 'default') === targetTermId,
    );
    const targetPeriods = timetablePeriods.filter((period) => period.termId === targetTermId);
    const remainingTerms = timetableTerms.filter((item) => item.id !== targetTermId);
    const fallbackTerm = targetTerm.isActive ? sortTimetableTerms(remainingTerms)[0] ?? null : null;
    const nextFallbackTerm = fallbackTerm
      ? { ...fallbackTerm, isActive: true, updatedAt: new Date().toISOString() }
      : null;

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.applyTimetableMutation({
        userId,
        termUpserts: nextFallbackTerm ? [nextFallbackTerm] : [],
        termDeletes: [targetTerm],
        templateUpserts: [],
        templateDeletes: targetTemplates,
        periodUpserts: [],
        periodDeletes: targetPeriods,
      });
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setScheduleTemplates((current) =>
          current.filter((template) => (template.termId || 'default') !== targetTermId),
        );
        setTimetablePeriods((current) => current.filter((period) => period.termId !== targetTermId));
        setTimetableTerms((current) =>
          sortTimetableTerms(
            current
              .filter((item) => item.id !== targetTermId)
              .map((item) =>
                nextFallbackTerm && item.id === nextFallbackTerm.id ? nextFallbackTerm : item,
              ),
          ),
        );
      }
      showNotice('期間を削除しました。', 'success');
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '期間を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function clearTimetableTermData(term: TimetableTerm) {
    if (!userId) throw new UserFacingError('ログイン状態を確認できませんでした。');
    const targetTermId = term.id;
    const targetTemplates = scheduleTemplates.filter(
      (template) => (template.termId || 'default') === targetTermId,
    );
    const targetPeriods = timetablePeriods.filter((period) => period.termId === targetTermId);
    const nextTerm: TimetableTerm = { ...term, updatedAt: new Date().toISOString() };

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.applyTimetableMutation({
        userId,
        termUpserts: [nextTerm],
        termDeletes: [],
        templateUpserts: [],
        templateDeletes: targetTemplates,
        periodUpserts: [],
        periodDeletes: targetPeriods,
      });
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setScheduleTemplates((current) =>
          current.filter((template) => (template.termId || 'default') !== targetTermId),
        );
        setTimetablePeriods((current) => current.filter((period) => period.termId !== targetTermId));
        setTimetableTerms((current) =>
          sortTimetableTerms(current.map((item) => (item.id === targetTermId ? nextTerm : item))),
        );
      }
      showNotice('この期間の授業をすべて削除しました。', 'success');
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, 'この期間の授業を削除できませんでした。');
      showNotice(userFacingError.message, 'error');
      throw userFacingError;
    }
  }

  async function saveTimetablePeriod(
    draft: TimetablePeriodDraft,
    targetPeriodId?: string,
  ): Promise<TimetablePeriod> {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    if (
      draft.startTime &&
      draft.endTime &&
      minutesBetween(draft.startTime, draft.endTime) <= 0
    ) {
      showNotice('時限の終了時刻は開始時刻より後にしてください。', 'error');
      throw new UserFacingError('時限の終了時刻は開始時刻より後にしてください。');
    }

    const currentPeriod = timetablePeriods.find((period) => period.id === targetPeriodId);
    const periodNumber = Math.max(1, Math.round(draft.periodNumber));
    const now = new Date().toISOString();
    const nextPeriod: TimetablePeriod = {
      id: currentPeriod?.id ?? createId('timetable-period'),
      userId,
      termId: draft.termId.trim() || 'default',
      periodNumber,
      label: draft.label.trim() || String(periodNumber),
      startTime: draft.startTime || null,
      endTime: draft.endTime || null,
      createdAt: currentPeriod?.createdAt ?? now,
      updatedAt: now,
    };

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.upsertTimetablePeriod(nextPeriod);
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setTimetablePeriods((current) =>
          upsertByKey(current, nextPeriod, (period) => period.id).sort(
            (left, right) =>
              left.termId.localeCompare(right.termId) ||
              left.periodNumber - right.periodNumber,
          ),
        );
      }
      return nextPeriod;
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '時限設定を保存できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    }
  }

  async function deleteTimetablePeriod(period: TimetablePeriod) {
    if (!userId) {
      throw new UserFacingError('ログイン状態を確認できませんでした。');
    }

    const periodTemplates = scheduleTemplates.filter(
      (template) =>
        (template.termId || 'default') === period.termId &&
        template.periodNumber === period.periodNumber,
    );

    if (periodTemplates.length > 0) {
      showNotice('授業が入っている時限は削除できません。', 'error');
      throw new UserFacingError('授業が入っている時限は削除できません。');
    }

    const acknowledgedProjection = plannerDataReadAuthority.captureProjectionLease();
    try {
      await plannerRepository.deleteTimetablePeriod(userId, period.id);
      if (!acknowledgedProjection || (plannerDataReadAuthority.isOwnerCurrent(acknowledgedProjection)
        && !plannerDataReadAuthority.hasAcceptedProjectionChanged(acknowledgedProjection))) {
        setTimetablePeriods((current) =>
          current.filter((item) => item.id !== period.id),
        );
      }
      showNotice('時限を削除しました。');
    } catch (error) {
      const userFacingError = resolveUserFacingError(error, '時限を削除できませんでした。');
      showNotice(
        userFacingError.message,
        'error',
      );
      throw userFacingError;
    }
  }

  function selectDate(date: string) {
    selectionState.set(selectionAt(date));
  }

  function changeMonth(date: string) {
    const nextMonthDate = startOfMonth(date);
    selectionState.set({ selectedDate: isSameMonth(selectedDate, date) ? selectedDate : nextMonthDate, monthDate: nextMonthDate });
  }

  function openWeek(date: string) {
    selectDate(date);
    setViewMode('week');
  }

  function openDay(date: string) {
    selectDate(date);
    setViewMode('day');
  }

  const visibleDayNotes = deferDayNotes && (!dayNoteDemand.current
    || dayNoteDemand.current.scope.ownerId !== userId
    || !plannerDataReadAuthority.isOwnerCurrent(dayNoteDemand.current.scope)) ? null : dayNotes;
  return {
    plans,
    actuals,
    dayNotes: visibleDayNotes,
    monthEvents,
    todos,
    studySubjects,
    studyMaterials,
    scheduleTemplates,
    timetableTerms,
    timetablePeriods,
    plannerDataAvailability,
    plannerDataRecovery,
    retryPlannerData,
    isPlannerDataSnapshotCurrent,
    viewMode,
    selectedDate,
    monthDate,
    editorDraft,
    editingPlanId,
    editingPlan,
    isRecurringPlanEdit,
    pendingRecurringPlanAction:
      pendingRecurringPlanAction
        ? {
            kind: pendingRecurringPlanAction.kind,
            plan: pendingRecurringPlanAction.plan,
          }
        : null,
    loadPlannerData,
    bootstrapPlannerData,
    loadDayNotes,
    resetPlannerData,
    setViewMode,
    openCreatePlan,
    openEditPlan,
    openDuplicatePlan,
    closePlanEditor,
    savePlanDraft: trackMutation((draft: PlanDraft, id?: string) => {
      const target = id ?? editingPlanId;
      let keys = target ? [`plan:${target}`] : [];
      if (!target && draft.sourceType === 'timetable') {
        requireDayOccurrenceProjection();
        requireKnownDaySources([...uncertainDaySources.keys()]);
        const current = dayMutationData.current;
        keys = requireCurrentTimetableImportTemplates(userId!, draft, current.scheduleTemplates, current.timetableTerms)
          .map(row => `timetable-template:${row.id}`);
      }
      return withDayOccurrenceSourceWrite(keys, () => savePlanDraft(draft, id));
    }, ['plans-todos']),
    createPlanDraft: trackMutation(createPlanDraft, ['plans-todos']),
    projectPlanSave: trackMutation(projectPlanSave, ['plans-todos']),
    movePlanOccurrence: trackMutation((plan: Plan, target: WeekPlanMoveTarget) =>
      withDayOccurrenceSourceWrite(`plan:${plan.id}`, () => movePlanOccurrence(plan, target)), ['plans-todos']),
    deleteDayOccurrence: trackMutation(deleteDayOccurrence, ['timetable', 'plans-todos', 'month-events', 'actual-material']),
    changeDayTimetableTime: trackMutation(changeDayTimetableTime, ['plans-todos']),
    prepareDayTimetableRecord: trackMutation(prepareDayTimetableRecord, ['plans-todos']),
    deletePlan: trackMutation(deletePlan, ['actual-material', 'plans-todos']),
    confirmRecurringPlanScope: trackMutation(confirmRecurringPlanScope),
    cancelRecurringPlanScope,
    getActualActionBlockReason: actualAdmission.reason,
    saveActual: trackMutation(saveActual),
    saveStandaloneActual: trackMutation(saveStandaloneActual),
    saveDurationActualsBatch: trackMutation(saveDurationActualsBatch),
    linkStandaloneActualToPlan: trackMutation(linkStandaloneActualToPlan),
    deleteActual: trackMutation(deleteActual),
    saveDayNote: saveDayNoteAfterLoad,
    saveMonthEvent: trackMutation((draft: MonthEventDraft, id?: string, edit?: MonthEventEditRequest) =>
      withDayOccurrenceSourceWrite(id ? `month-event:${id}` : undefined, () => saveMonthEvent(draft, id, edit)), ['month-events']),
    deleteMonthEvent: trackMutation((event: MonthEvent) =>
      withDayOccurrenceSourceWrite(`month-event:${event.id}`, () => deleteMonthEvent(event)), ['month-events', 'actual-material']),
    saveTodo: trackMutation(saveTodo, ['plans-todos']),
    scheduleTodoAsPlan: trackMutation(scheduleTodoAsPlan, ['plans-todos']),
    deleteTodo: trackMutation(deleteTodo, ['plans-todos']),
    saveStudySubject: trackMutation(saveStudySubject),
    deleteStudySubject: trackMutation(deleteStudySubject),
    captureStudyMaterialBaseline: actualAdmission.captureMaterial,
    saveStudyMaterial: trackMutation(saveStudyMaterial),
    deleteStudyMaterial: trackMutation(deleteStudyMaterial),
    saveScheduleTemplate: trackMutation((draft: ScheduleTemplateDraft, id?: string) =>
      withDayOccurrenceSourceWrite(id ? `timetable-template:${id}` : undefined, () => saveScheduleTemplate(draft, id)), ['timetable']),
    deleteScheduleTemplate: trackMutation((template: ScheduleTemplate) =>
      withDayOccurrenceSourceWrite(`timetable-template:${template.id}`, () => deleteScheduleTemplate(template)), ['timetable']),
    activateTimetableTerm: trackMutation(activateTimetableTerm, ['timetable']),
    deleteTimetableTerm: trackMutation((term: TimetableTerm) =>
      withDayOccurrenceSourceWrite(timetableTermSourceKeys(term), () => deleteTimetableTerm(term)), ['timetable']),
    clearTimetableTermData: trackMutation((term: TimetableTerm) =>
      withDayOccurrenceSourceWrite(timetableTermSourceKeys(term), () => clearTimetableTermData(term)), ['timetable']),
    saveTimetablePeriod: trackMutation(saveTimetablePeriod, ['timetable']),
    deleteTimetablePeriod: trackMutation(deleteTimetablePeriod, ['timetable']),
    selectDate,
    changeMonth,
    openWeek,
    openDay,
    setEditorDraft,
    currentDayNote: userId && visibleDayNotes !== null ? resolveDayNoteDraft(visibleDayNotes, userId, selectedDate) : null,
  };
}
