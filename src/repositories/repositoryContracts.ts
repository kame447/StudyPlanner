import type { StartupSessionCapability } from '../lib/startupSessionScope';
import type {
  Actual,
  DayNote,
  DurationActual,
  MonthEvent,
  Plan,
  ScheduleTemplate,
  StudyMaterial,
  StudySubject,
  TimetablePeriod,
  TimetableTerm,
  TodoTask,
  User,
  UserProfileDraft,
} from '../types/domain';
import type { RecurringPlanMutation } from '../domain/recurringPlanMutation';
import type { DurationActualInput } from '../domain/durationActuals';

export interface AuthStorageGateway {
  // Serializes a complete user-collection mutation; callbacks must not reenter.
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
  registerUserWithPassword(user: User, password: string): Promise<void>;
  findPasswordUserId(email: string, password: string): Promise<string | null>;
  readUsers(): Promise<User[]>;
  writeUsers(users: User[]): Promise<void>;
  readSessionUserId(): Promise<string | null>;
  writeSessionUserId(userId: string): Promise<void>;
  clearSessionUserId(): Promise<void>;
}

export interface PlannerStorageGateway {
  readPlans(): Promise<Plan[]>;
  writePlans(plans: Plan[]): Promise<void>;
  readActuals(): Promise<Actual[]>;
  writeActuals(actuals: Actual[]): Promise<void>;
  readDayNotes(): Promise<DayNote[]>;
  writeDayNotes(dayNotes: DayNote[]): Promise<void>;
  readMonthEvents(): Promise<MonthEvent[]>;
  writeMonthEvents(monthEvents: MonthEvent[]): Promise<void>;
  readTodos(): Promise<TodoTask[]>;
  writeTodos(todos: PromiseLike<TodoTask[]> | TodoTask[]): Promise<void>;
  readStudySubjects(): Promise<StudySubject[]>;
  writeStudySubjects(
    items: PromiseLike<StudySubject[]> | StudySubject[],
  ): Promise<void>;
  readStudyMaterials(): Promise<StudyMaterial[]>;
  writeStudyMaterials(
    items: PromiseLike<StudyMaterial[]> | StudyMaterial[],
  ): Promise<void>;
  readScheduleTemplates(): Promise<ScheduleTemplate[]>;
  writeScheduleTemplates(
    items: PromiseLike<ScheduleTemplate[]> | ScheduleTemplate[],
  ): Promise<void>;
  readTimetableTerms(): Promise<TimetableTerm[]>;
  writeTimetableTerms(
    items: PromiseLike<TimetableTerm[]> | TimetableTerm[],
  ): Promise<void>;
  readTimetablePeriods(): Promise<TimetablePeriod[]>;
  writeTimetablePeriods(
    items: PromiseLike<TimetablePeriod[]> | TimetablePeriod[],
  ): Promise<void>;
}

export interface AuthRepository {
  reauthenticate?(password?: string): Promise<void>;
  // Optional read-only optimization. It must not restore, normalize or write a user.
  observeStartupProfile?(expectedOwner: string, scope: StartupSessionCapability): () => void;
  signUpWithPassword(email: string, password: string, username: string): Promise<void>;
  signInWithPassword(email: string, password: string): Promise<User>;
  signInWithGoogle(): Promise<User>;
  sendPasswordReset(email: string): Promise<void>;
  getCurrentUser(): Promise<User | null>;
  updateUserProfile(userId: string, draft: UserProfileDraft): Promise<User>;
  signOut(): Promise<void>;
}

export interface PlanDeleteWithDependentsMutation {
  userId: string;
  plan: Plan;
  todo: TodoTask | null;
}

export interface PlanRestoreWithDependentsMutation {
  plan: Plan;
  actuals: readonly Actual[];
  todo: TodoTask | null;
}

export interface TodoPlanScheduleMutation {
  plan: Plan;
  todo: TodoTask;
}

export interface ActualMaterialProgressMutation {
  actual: Actual;
  materials: readonly StudyMaterial[];
}

export interface StudySubjectMaterialMutation {
  subject: StudySubject;
  materials: readonly StudyMaterial[];
}

export interface TimetableMutation {
  userId: string;
  termUpserts: readonly TimetableTerm[];
  termDeletes: readonly TimetableTerm[];
  templateUpserts: readonly ScheduleTemplate[];
  templateDeletes: readonly ScheduleTemplate[];
  periodUpserts: readonly TimetablePeriod[];
  periodDeletes: readonly TimetablePeriod[];
}

export interface TimetableNormalizationSnapshot {
  scheduleTemplates: ScheduleTemplate[];
  timetableTerms: TimetableTerm[];
  timetablePeriods: TimetablePeriod[];
}

export interface PlannerScheduleSnapshot {
  plans: Plan[];
  monthEvents: MonthEvent[];
}

export interface PlannerRepository {
  // Optional read-only startup observation; never initiates schedule migration.
  observeStartupScheduleMarker?(expectedOwner: string, scope: StartupSessionCapability): () => void;
  // One logical schedule read; canonical adapters project both slices from one query.
  // Every call is fresh. The result is never retained across loads or writes.
  getScheduleSnapshot(userId: string): Promise<PlannerScheduleSnapshot>;
  getPlans(userId: string): Promise<Plan[]>;
  getActuals(userId: string): Promise<Actual[]>;
  // Optional targeted equivalent of getActuals(...).find(id), including its
  // normalized duplicate winner. Partial reads never certify complete history.
  getActualForWritePreparation?(userId: string, actualId: string): Promise<Actual | undefined>;
  // Deferred first hydration can require confirmed server absence/history.
  // Local adapters read their canonical local storage; default behavior is unchanged.
  getDayNotes(userId: string, options?: { requireServer: true }): Promise<DayNote[]>;
  getMonthEvents(userId: string): Promise<MonthEvent[]>;
  getTodos(userId: string): Promise<TodoTask[]>;
  getStudySubjects(userId: string): Promise<StudySubject[]>;
  getStudyMaterials(userId: string): Promise<StudyMaterial[]>;
  getScheduleTemplates(userId: string): Promise<ScheduleTemplate[]>;
  getTimetableTerms(userId: string): Promise<TimetableTerm[]>;
  getTimetablePeriods(userId: string): Promise<TimetablePeriod[]>;
  applyRecurringPlanMutation(
    userId: string,
    mutation: RecurringPlanMutation,
  ): Promise<void>;
  deletePlanWithDependents(mutation: PlanDeleteWithDependentsMutation): Promise<void>;
  deletePlanRetainingActuals(mutation: PlanDeleteWithDependentsMutation): Promise<import('../domain/actualProgressSource').PlanActualDetachment>;
  restorePlanWithDependents(mutation: PlanRestoreWithDependentsMutation): Promise<void>;
  scheduleTodoPlan(mutation: TodoPlanScheduleMutation): Promise<void>;
  upsertActualWithMaterialProgress(
    mutation: ActualMaterialProgressMutation,
  ): Promise<Actual>;
  upsertStudySubjectWithMaterials(
    mutation: StudySubjectMaterialMutation,
  ): Promise<void>;
  applyTimetableMutation(mutation: TimetableMutation): Promise<void>;
  // Local-only capability: compare and apply under the same storage queue.
  // A fresh snapshot means the stale normalization was deferred without writes.
  applyTimetableNormalizationIfCurrent?(
    mutation: TimetableMutation,
    expected: TimetableNormalizationSnapshot,
  ): Promise<TimetableNormalizationSnapshot | null>;
  upsertPlan(plan: Plan): Promise<Plan>;
  deletePlan(userId: string, planId: string): Promise<void>;
  upsertActual(actual: Actual): Promise<Actual>;
  /** All-or-nothing: one batch of time-only actuals with caller-supplied deterministic ids (a repeat rewrites, never duplicates). */
  saveDurationActualsBatch(userId: string, records: readonly DurationActualInput[]): Promise<DurationActual[]>;
  deleteActual(userId: string, actualId: string): Promise<void>;
  upsertDayNote(dayNote: DayNote): Promise<DayNote>;
  applyRecurringMonthEventMutation(userId: string, monthEvents: MonthEvent[]): Promise<void>;
  upsertMonthEvent(monthEvent: MonthEvent): Promise<MonthEvent>;
  deleteMonthEvent(userId: string, monthEventId: string): Promise<void>;
  upsertTodo(todo: TodoTask): Promise<TodoTask>;
  deleteTodo(userId: string, todoId: string): Promise<void>;
  upsertStudySubject(item: StudySubject): Promise<StudySubject>;
  deleteStudySubject(userId: string, subjectId: string): Promise<void>;
  upsertStudyMaterial(item: StudyMaterial): Promise<StudyMaterial>;
  updateStudyMaterialProgress(
    userId: string,
    materialId: string,
    nextCurrentUnit: number,
  ): Promise<void>;
  deleteStudyMaterial(userId: string, materialId: string): Promise<void>;
  upsertScheduleTemplate(item: ScheduleTemplate): Promise<ScheduleTemplate>;
  deleteScheduleTemplate(userId: string, templateId: string): Promise<void>;
  upsertTimetableTerm(item: TimetableTerm): Promise<TimetableTerm>;
  deleteTimetableTerm(userId: string, termId: string): Promise<void>;
  upsertTimetablePeriod(item: TimetablePeriod): Promise<TimetablePeriod>;
  deleteTimetablePeriod(userId: string, periodId: string): Promise<void>;
}
