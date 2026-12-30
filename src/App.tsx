import { isFirebaseEnabled } from './lib/firebaseConfig';
import { hasPendingAccountDeletion } from './services/accountDeletionService';
import { useStudyProgressPreference } from './hooks/useStudyProgressPreference';
import { StudyStreakProvider } from './components/StudyStreakContext';
import type { HomeAddEntry } from './components/home/TodayScheduleAddMenu';
import { HomeDisplayClockProvider } from './components/home/HomeDisplayClockContext';
import { useStudyStreakNavigation } from './hooks/useStudyStreakNavigation';
import { useSettingsNavigation } from './hooks/useSettingsNavigation';
import { usePrimaryPageSlide } from './hooks/usePrimaryPageSlide';
import { HomeSceneAtmosphereProvider } from './components/home/HomeSceneAtmosphereContext';
import { useHomeScenePreference } from './hooks/useHomeScenePreference';
import { RootStartupReadyProvider, useRootStartupReady } from './components/RootStartupReadyContext';
import { StartupSurface, useStartupContentVisible } from './components/StartupSurface';
import type { StartupSessionCapability } from './lib/startupSessionScope';
import type { PlannerAppSnapshot } from './components/PlannerAppBootstrap';
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { HomeScheduleView } from './components/HomeScheduleView';
import { SplashScreen } from './components/SplashScreen';
import { RouteSkeleton } from './components/RouteSkeleton';
import { StudySessionProvider } from './components/StudySessionView';
import { PublicPageBoundary } from './components/PublicPageBoundary';
import { usePublicPageNavigation } from './components/PublicPageLink';
import { AppViewSwitcher } from './components/AppViewSwitcher';
import type { BookshelfInitialAction } from './components/BookshelfView';
import { DeferredBookshelfView as BookshelfView } from './components/DeferredBookshelfView';
import { DeferredDayView as DayView } from './components/DeferredDayView';
import { DeferredTimetableView as TimetableView } from './components/DeferredTimetableView';
import { DeferredReportView as ReportView } from './components/DeferredReportView';
import { DeferredMonthView as MonthView } from './components/DeferredMonthView';
import { LazyLoadBoundary } from './components/LazyLoadBoundary';
import { MyPageDialog } from './components/MyPageDialog';
import { PlannerDataRecoveryNotice } from './components/PlannerDataRecoveryNotice';
import { PrimaryAppHeader } from './components/PrimaryAppHeader';
import {
  PrimaryBottomNav,
  type PrimaryNavItem,
} from './components/PrimaryBottomNav';
import { QuickAddMenu } from './components/QuickAddMenu';
import { RecurringPlanScopeDialog } from './components/RecurringPlanScopeDialog';
import { ScheduleToolbar } from './components/ScheduleToolbar';
import { useWeeklyPlanningConversationApplication as useWeeklyPlanningApplication } from './features/weeklyPlanning/application/useWeeklyPlanningConversationApplication';
import { usePlannerAppState } from './hooks/usePlannerAppState';
import { useMonthTimetablePreference } from './hooks/useMonthTimetablePreference';
import { useTimetableDisplayPreference } from './hooks/useTimetableDisplayPreference';
import { useThemePreference } from './hooks/useThemePreference';
import { AppearanceProvider, useAppAppearance } from './components/AppearanceProvider';
import { scheduleAppViewPreload } from './lib/preloadAppViews';
import { hasCompletedFirstRunTour, markFirstRunTourComplete } from './lib/firstRunTour';
import { isPlannerDataReadyForOwner } from './domain/plannerDataReadAuthority';
import { resolveActiveTimetableTerm } from './domain/timetableTerm';
import type { ViewMode } from './types/domain';

// Shown once, on a user's first run, so its code loads then: the entry chunk is at its size budget. Its stylesheet stays in the
// entry stylesheet, because a separate lazy stylesheet gzips worse in total and would break the CSS budget.
import './styles/first-run-tutorial.css';
import './styles/primary-page-slide.css';
// Settings and account deletion open on demand, so their code loads then (the entry chunk is at its size budget). The settings stylesheet
// stays in the entry stylesheet for the same reason as the tutorial's.
import './styles/app-settings-page.css';
const AppSettingsDialog = lazy(() => import('./components/AppSettingsDialog').then(module => ({ default: module.AppSettingsDialog })));
// The plan editor opens on demand, so it is mounted only while a draft exists (it renders nothing without one).
const PlanEditorPanel = lazy(() => import('./components/PlanEditorPanel').then(module => ({ default: module.PlanEditorPanel })));
const AccountDeletionDialog = lazy(() => import('./components/AccountDeletionDialog').then(module => ({ default: module.AccountDeletionDialog })));
const FirstRunTutorial = lazy(() => import('./components/FirstRunTutorial').then(module => ({ default: module.FirstRunTutorial })));
const StudyStreakPage = lazy(() => import('./components/StudyStreakPage').then(module => ({ default: module.StudyStreakPage })));

const HomeAddFlow = lazy(() => import('./components/HomeAddFlow').then((module) => ({ default: module.HomeAddFlow })));

const AiPlanningView = lazy(() =>
  import('./components/AiPlanningView').then((module) => ({
    default: module.AiPlanningView,
  })),
);
const QuickEntryModal = lazy(() =>
  import('./components/QuickEntryModal').then((module) => ({
    default: module.QuickEntryModal,
  })),
);
const TodoView = lazy(() =>
  import('./components/TodoView').then((module) => ({
    default: module.TodoView,
  })),
);
const WeekView = lazy(() =>
  import('./components/WeekView').then((module) => ({
    default: module.WeekView,
  })),
);

type PrimarySurface = 'home' | 'ai-planning' | 'workspace';

const SCHEDULE_VIEW_MODES = new Set<ViewMode>(['month', 'week', 'day', 'todo']);

type StandaloneProps = { startupScope?: Pick<StartupSessionCapability, 'isCurrent'> };
export default function App({ state, onReady, startupScope }: StandaloneProps & { state?: PlannerAppSnapshot; onReady?: () => void } = {}) {
  return <AppearanceProvider><PublicPageBoundary>{state ? <AppContent state={state} onReady={onReady} /> : <StandaloneApp startupScope={startupScope} />}</PublicPageBoundary></AppearanceProvider>;
}

const ignoreStandaloneReady = () => {};
function StandaloneApp({ startupScope }: StandaloneProps) {
  const rootOwned = useRootStartupReady() !== null;
  const parentVisible = useStartupContentVisible();
  const [standaloneVisible, setStandaloneVisible] = useState(false);
  const state = usePlannerAppState({ noticeAutoDismiss: rootOwned ? parentVisible : standaloneVisible, startupScope });
  if (rootOwned) return <AppContent state={state} />;
  return <StartupSurface loading={state.booting} onVisibilityChange={setStandaloneVisible}>
    <RootStartupReadyProvider onReady={ignoreStandaloneReady}><AppContent state={state} /></RootStartupReadyProvider>
  </StartupSurface>;
}

function AppContent({ state, onReady }: { state: PlannerAppSnapshot; onReady?: () => void }) {
  const markRootStartupReady = useRootStartupReady();
  const startupVisible = useStartupContentVisible();
  useEffect(() => { if (!state.booting) markRootStartupReady?.(); }, [state.booting, markRootStartupReady]);
  useEffect(() => { if (!state.booting && startupVisible) onReady?.(); }, [state.booting, startupVisible, onReady]);
  const [isMyPageOpen, setIsMyPageOpen] = useState(false);
  const [tutorialCompletedOwner, setTutorialCompletedOwner] = useState<string | null>(null);
  const [tutorialReplayOwner, setTutorialReplayOwner] = useState<string | null>(null);
  const settingsNavigation = useSettingsNavigation();
  const [focusConversationSync, setFocusConversationSync] = useState(false);
  function openConversationSyncSettings(opener: HTMLButtonElement) {
    setFocusConversationSync(true);
    settingsNavigation.open(opener);
  }
  const slidePrimaryPage = usePrimaryPageSlide();
  const streakNavigation = useStudyStreakNavigation(state.user?.id, !state.booting);
  const [quickEntry, setQuickEntry] = useState<{ ownerId: string; id: number; materialId?: string } | null>(null);
  const quickEntrySequence = useRef(0);
  const [homeEntry, setHomeEntry] = useState<{ ownerId: string; id: number; entry: HomeAddEntry } | null>(null);
  const homeEntrySequence = useRef(0);
  const [monthCreateRequestId, setMonthCreateRequestId] = useState(0);
  const [pendingMonthCreate, setPendingMonthCreate] = useState(false);
  const [primarySurface, setPrimarySurface] = useState<PrimarySurface>('home');
  const [visitedAiOwner, setVisitedAiOwner] = useState<string | null>(null);
  const [bookshelfInitialAction, setBookshelfInitialAction] =
    useState<BookshelfInitialAction>(null);
  const primaryHeaderRef = useRef<HTMLDivElement | null>(null);
  const primaryBottomNavRef = useRef<HTMLElement | null>(null);
  const { themeMode, setThemeMode, themePalette, setThemePalette, error: themeError,
    fontPreset, setFontPreset, fontError } = useThemePreference();
  const appearancePreference = useAppAppearance();
  const {
    booting,
    user,
    plans,
    actuals,
    monthEvents,
    todos,
    studySubjects,
    studyMaterials,
    scheduleTemplates,
    timetableTerms,
    timetablePeriods,
    plannerDataAvailability,
    isPlannerDataSnapshotCurrent,
    plannerDataRecovery,
    retryPlannerData,
    viewMode,
    selectedDate,
    monthDate,
    notice,
    dismissNotice,
    editorDraft,
    editingPlanId,
    editingPlan,
    isRecurringPlanEdit,
    pendingRecurringPlanAction,
    setViewMode,
    signUpWithPassword,
    signInWithPassword,
    signInWithGoogle,
    sendPasswordReset,
    saveUserProfile,
    signOut,
    openEditPlan,
    openDuplicatePlan,
    closePlanEditor,
    savePlanDraft,
    createPlanDraft,
    movePlanOccurrence,
    saveWeeklyApprovedPlan,
    saveWeeklyActualRecords,
    completeWeeklyApprovalOperation,
    deleteDayOccurrence,
    changeDayTimetableTime,
    prepareDayTimetableRecord,
    deletePlan,
    confirmRecurringPlanScope,
    cancelRecurringPlanScope,
    getActualActionBlockReason,
    saveActual,
    saveStandaloneActual,
    linkStandaloneActualToPlan,
    deleteActual,
    saveMonthEvent,
    deleteMonthEvent,
    saveTodo,
    scheduleTodoAsPlan,
    deleteTodo,
    saveStudySubject,
    deleteStudySubject,
    captureStudyMaterialBaseline,
    saveStudyMaterial,
    deleteStudyMaterial,
    saveScheduleTemplate,
    deleteScheduleTemplate,
    activateTimetableTerm,
    deleteTimetableTerm,
    clearTimetableTermData,
    saveTimetablePeriod,
    deleteTimetablePeriod,
    selectDate,
    changeMonth,
    openWeek,
    openDay,
    setEditorDraft,
  } = state;
  const [pendingDeletionUid, setPendingDeletionUid] = useState<string | null>(null);
  const [deletionOpen, setDeletionOpen] = useState(false);
  useEffect(() => {
    let current = true;
    setDeletionOpen(false);
    // Non-blocking: the app keeps its offline start. Rules reject writes while
    // a deletion is unfinished, so an unanswered check only delays the dialog.
    if (user && isFirebaseEnabled()) void hasPendingAccountDeletion(user.id).then(pending => {
      if (current && pending) setPendingDeletionUid(user.id);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [user?.id]);

  const studyProgressPreference = useStudyProgressPreference(user?.id);
  const monthTimetablePreference = useMonthTimetablePreference(user?.id);
  const dayTimetablePreference = useTimetableDisplayPreference('day', user?.id);
  const homeScenePreference = useHomeScenePreference();
  const {
    term: activeTimetableTerm,
    termId: activeTimetableTermId,
  } = resolveActiveTimetableTerm(timetableTerms);
  const weeklyPlanning = useWeeklyPlanningApplication({
    userId: user?.id,
    selectedDate,
    plans,
    monthEvents,
    actuals,
    studyMaterials,
    scheduleTemplates,
    timetableTermId: activeTimetableTermId,
    timetableTerm: activeTimetableTerm,
    timetableTerms,
    plannerDataAvailability,
    isPlannerDataSnapshotCurrent,
    saveWeeklyApprovedPlan,
    saveWeeklyActualRecords,
    completeWeeklyApprovalOperation,
  });
  const publicPageOpen = usePublicPageNavigation()?.isPublicPage ?? false;
  const [presentedOwner, setPresentedOwner] = useState<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    const owner = user?.id ?? null;
    setPresentedOwner(previous => {
      if (startupVisible && !booting && !publicPageOpen) return owner;
      return previous === owner ? previous : undefined;
    });
  }, [startupVisible, booting, publicPageOpen, user?.id]);
  const hasPlannerDataRecovery = Boolean(user && plannerDataRecovery?.ownerId === user.id);
  const isHomeSurface = primarySurface === 'home';
  const isAiPlanningSurface = primarySurface === 'ai-planning';
  const isActiveAiPlanningSurface = isAiPlanningSurface && visitedAiOwner === user?.id && !settingsNavigation.isOpen && !publicPageOpen;
  const isWorkspaceSurface = primarySurface === 'workspace';
  const isScheduleSurface = isWorkspaceSurface && SCHEDULE_VIEW_MODES.has(viewMode);
  const activePrimaryNav: PrimaryNavItem = isHomeSurface
    ? 'home'
    : isAiPlanningSurface
      ? 'ai-planning'
      : viewMode === 'bookshelf'
        ? 'bookshelf'
        : viewMode === 'timetable'
          ? 'timetable'
          : viewMode === 'report'
            ? 'home'
            : 'schedule';
  const primaryNavClassName = isScheduleSurface
    ? 'schedule-bottom-nav'
    : isAiPlanningSurface
      ? 'ai-planning-home-nav'
      : viewMode === 'bookshelf'
        ? 'bookshelf-bottom-nav'
        : viewMode === 'timetable'
          ? 'timetable-bottom-nav'
          : undefined;
  const primaryHeaderClassName = isScheduleSurface
    ? 'schedule-primary-header'
    : isAiPlanningSurface
      ? 'ai-planning-primary-header'
      : isWorkspaceSurface && viewMode === 'timetable'
        ? 'timetable-primary-header'
        : isWorkspaceSurface
          ? 'workspace-primary-header'
          : 'home-primary-header';

  const canPreloadViews = startupVisible && !booting && Boolean(user)
    && !publicPageOpen
    && isPlannerDataReadyForOwner(plannerDataAvailability, user?.id ?? '');

  useEffect(() => {
    // Optional screens must not compete with authentication or the initial data load.
    // Cancelling on sign-out/reload also cancels an idle callback that has not run yet.
    if (canPreloadViews) return scheduleAppViewPreload();
  }, [canPreloadViews, user?.id]);

  useEffect(() => {
    if (user?.id) {
      setPrimarySurface('home');
    }
  }, [user?.id]);

  useEffect(() => { setHomeEntry(null); }, [user?.id, primarySurface]);
  useEffect(() => { setQuickEntry(null); setVisitedAiOwner(null); }, [user?.id]);

  useEffect(() => {
    if (!pendingMonthCreate || !isScheduleSurface || viewMode !== 'month') {
      return;
    }

    setMonthCreateRequestId((current) => current + 1);
    setPendingMonthCreate(false);
  }, [isScheduleSurface, pendingMonthCreate, viewMode]);

  const plannerReady = Boolean(user && isPlannerDataReadyForOwner(plannerDataAvailability, user.id));
  // The timetable loader generates a single full-year term for every new account.
  // That empty scaffold is not user-entered content and must not suppress the tour.
  const hasConfiguredTimetable = scheduleTemplates.length > 0 || timetablePeriods.length > 0
    || timetableTerms.length > 1 || timetableTerms.some(term => term.kind !== 'fullYear');
  const hasSavedContent = plans.length > 0 || actuals.length > 0 || monthEvents.length > 0
    || todos.length > 0 || studyMaterials.length > 0 || studySubjects.length > 0
    || hasConfiguredTimetable;
  const tutorialCompleted = Boolean(user && (tutorialCompletedOwner === user.id || hasCompletedFirstRunTour(user.id)));
  useEffect(() => {
    if (!user || !plannerReady || !hasSavedContent || tutorialCompleted) return;
    // Existing users with saved content must never be treated as new users after they clear their data.
    markFirstRunTourComplete(user.id);
    setTutorialCompletedOwner(user.id);
  }, [user?.id, plannerReady, hasSavedContent, tutorialCompleted]);
  const showTutorial = Boolean(user && plannerReady && !publicPageOpen && !hasPlannerDataRecovery
    && (tutorialReplayOwner === user.id || (!hasSavedContent && !tutorialCompleted)));

  // Readiness hooks above keep running behind the intro, but layout/scene
  // descendants must first mount with visible geometry and a fresh lifetime.
  if (!startupVisible || (publicPageOpen && presentedOwner !== (user?.id ?? null))) return null;

  if (booting) {
    return <SplashScreen fixedLight />;
  }

  if (!user) {
    return (
      <AuthScreen
        notice={notice}
        onDismissNotice={dismissNotice}
        onSignUpWithPassword={signUpWithPassword}
        onSignInWithPassword={signInWithPassword}
        onSignInWithGoogle={signInWithGoogle}
        onSendPasswordReset={sendPasswordReset}
      />
    );
  }

  const deletionPending = pendingDeletionUid === user.id;
  const deletionDialog = <LazyLoadBoundary message="アカウント削除の画面を読み込めませんでした。ページを再読み込みしてください。" onClose={() => setDeletionOpen(false)}><Suspense fallback={null}><AccountDeletionDialog key={user.id} uid={user.id}
    retry={deletionPending} onClose={() => setDeletionOpen(false)}
    onSignOut={signOut}
    onCompleted={async () => { await signOut(); window.location.reload(); }} /></Suspense></LazyLoadBoundary>;
  if (deletionPending) return deletionDialog;

  function openQuickEntry(materialId?: string) {
    if (!user) return;
    setQuickEntry({ ownerId: user.id, id: ++quickEntrySequence.current, materialId });
  }

  function openAiPlanningSurface() {
    if (!user) return;
    setVisitedAiOwner(user.id);
    setPrimarySurface('ai-planning');
  }

  function openScheduleSurface() {
    setPrimarySurface('workspace');
    setViewMode('month');
  }

  function openMonthEventCreate() {
    setPrimarySurface('workspace');

    if (isScheduleSurface && viewMode === 'month') {
      setMonthCreateRequestId((current) => current + 1);
      return;
    }

    setPendingMonthCreate(true);
    setViewMode('month');
  }

  function openHomeSurface() {
    setPrimarySurface('home');
  }

  function openBookshelfSurface() {
    setPrimarySurface('workspace');
    setViewMode('bookshelf');
  }

  function openTimetableSurface() {
    setPrimarySurface('workspace');
    setViewMode('timetable');
  }

  function completeTutorial() {
    if (!user) return;
    markFirstRunTourComplete(user.id);
    setTutorialCompletedOwner(user.id);
    setTutorialReplayOwner(null);
  }

  function navigatePrimaryTab(target: PrimaryNavItem, navigate: () => void) {
    slidePrimaryPage(activePrimaryNav, target, navigate);
  }

  const primaryNavigation = {
    onOpenAiPlanning: () => navigatePrimaryTab('ai-planning', openAiPlanningSurface),
    onOpenSchedule: () => navigatePrimaryTab('schedule', openScheduleSurface),
    onOpenHome: () => navigatePrimaryTab('home', openHomeSurface),
    onOpenBookshelf: () => navigatePrimaryTab('bookshelf', openBookshelfSurface),
    onOpenTimetable: () => navigatePrimaryTab('timetable', openTimetableSurface),
  };

  if (showTutorial) return <LazyLoadBoundary message="使い方の案内を読み込めませんでした。ページを再読み込みしてください。"><Suspense fallback={null}><FirstRunTutorial
    onFinish={completeTutorial}
    onOpenAiPlanning={() => { completeTutorial(); openAiPlanningSurface(); }}
  /></Suspense></LazyLoadBoundary>;

  return (
    <HomeDisplayClockProvider>
    <StudyStreakProvider key={user.id} userId={user.id} plans={plans} actuals={actuals} monthEvents={monthEvents}
      active={isPlannerDataReadyForOwner(plannerDataAvailability, user.id)}
      blockedError={plannerDataAvailability.ownerId === user.id && ['unavailable', 'stale'].includes(plannerDataAvailability.status)
        ? '学習履歴を読み込めませんでした。' : null}
      onRetryBlocked={() => { void retryPlannerData(); }}>
    <HomeSceneAtmosphereProvider>
    <div
      hidden={settingsNavigation.isOpen || streakNavigation.isOpen}
      className={
        isWorkspaceSurface
          ? isScheduleSurface
            ? 'app-shell schedule-workspace-shell'
            : `app-shell${viewMode === 'bookshelf' ? ' bookshelf-workspace-shell' : viewMode === 'report' ? ' report-workspace-shell' : viewMode === 'timetable' ? ' timetable-workspace-shell' : ''}`
          : `app-shell home-app-shell${isActiveAiPlanningSurface ? ' ai-planning-active' : ''}`
      }
    >
      <PrimaryAppHeader
        ref={primaryHeaderRef}
        user={user}
        plans={plans}
        actuals={actuals}
        monthEvents={monthEvents}
        todos={todos}
        onOpenProfile={() => setIsMyPageOpen(true)}
        onOpenSettings={() => { setFocusConversationSync(false); settingsNavigation.open(); }}
        onOpenStudyStreak={streakNavigation.open}
        className={primaryHeaderClassName}
      />

      {isWorkspaceSurface ? (
        isScheduleSurface ? (
          <ScheduleToolbar
            viewMode={viewMode}
            selectedDate={selectedDate}
            monthDate={monthDate}
            onChangeView={(nextViewMode) => setViewMode(nextViewMode)}
            onChangeMonth={changeMonth}
            onChangeWeek={openWeek}
            onChangeDay={openDay}
          />
        ) : viewMode === 'timetable' || viewMode === 'report' ? null : (
          <AppViewSwitcher
            viewMode={viewMode}
            onChange={(nextViewMode) => {
              setPrimarySurface('workspace');
              setViewMode(nextViewMode);
            }}
          />
        )
      ) : null}

      {notice ? (
        <div
          className={`app-toast-layer print-hide ${notice.placement ?? 'top'}`}
          aria-live="polite"
        >
          <div className={`app-notice app-toast ${notice.tone}`}>
            <span>{notice.text}</span>
            {notice.actionLabel && notice.onAction ? (
              <button
                className="app-toast-action"
                onClick={() => {
                  void notice.onAction?.();
                }}
                type="button"
              >
                {notice.actionLabel}
              </button>
            ) : null}
            <button
              className="app-toast-close"
              onClick={dismissNotice}
              type="button"
              aria-label="通知を閉じる"
            >
              ×
            </button>
          </div>
        </div>
      ) : null}

      <main
        data-primary-page={activePrimaryNav}
        className={`${isWorkspaceSurface
          ? isScheduleSurface ? 'section-stack schedule-main' : 'section-stack'
          : 'home-main'}${hasPlannerDataRecovery ? ' planner-data-recovery-main' : ''}`}
      >
        <PlannerDataRecoveryNotice
          ownerId={user.id}
          recovery={plannerDataRecovery}
          onRetry={retryPlannerData}
        />
        {isHomeSurface ? (
          <StudySessionProvider userId={user.id} subjects={studySubjects} materials={studyMaterials} onSaveActual={saveActual} onSaveStandaloneActual={saveStandaloneActual}>
            <HomeScheduleView
              progressPreferences={studyProgressPreference.preferences}
              homeScenePreferences={homeScenePreference.preferences}
              userId={user.id}
              plans={plans}
              actuals={actuals}
              monthEvents={monthEvents}
              todos={todos}
              studyMaterials={studyMaterials}
              scheduleTemplates={scheduleTemplates}
              timetableTermId={activeTimetableTermId}
              timetableTerm={activeTimetableTerm}
              timetableTerms={timetableTerms}
              primaryHeaderRef={primaryHeaderRef}
              primaryBottomNavRef={primaryBottomNavRef}
              onOpenAiPlanning={openAiPlanningSurface}
              onOpenSchedule={openScheduleSurface}
              onAddEntry={(entry) => {
                closePlanEditor();
                setHomeEntry({ ownerId: user.id, id: ++homeEntrySequence.current, entry });
              }}
              onOpenDay={(date) => {
                setPrimarySurface('workspace');
                openDay(date);
              }}
              onOpenTodo={() => {
                setPrimarySurface('workspace');
                setViewMode('todo');
              }}
              onOpenBookshelf={openBookshelfSurface}
              onOpenReport={() => {
                setPrimarySurface('workspace');
                setViewMode('report');
              }}
            />
          </StudySessionProvider>
        ) : null}

        {visitedAiOwner === user.id ? (
          <LazyLoadBoundary key={user.id} message="AI 計画の画面を読み込めませんでした。ページを再読み込みしてください。"><Suspense fallback={isAiPlanningSurface ? <RouteSkeleton view="ai-planning" /> : null}>
            <AiPlanningView
              key={user.id}
              active={isActiveAiPlanningSurface}
              starterCatalog={{ todos, materials: studyMaterials, ready: isPlannerDataReadyForOwner(plannerDataAvailability, user.id) }}
              application={weeklyPlanning}
              onOpenConversationSyncSettings={openConversationSyncSettings}
              userId={user.id}
              selectedDate={selectedDate}
              plans={plans}
            />
          </Suspense></LazyLoadBoundary>
        ) : null}

        {isWorkspaceSurface && viewMode === 'month' ? (
          <MonthView
            showTimetable={monthTimetablePreference.showTimetable}
            monthDate={monthDate}
            selectedDate={selectedDate}
            userId={user.id}
            plans={plans}
            actuals={actuals}
            monthEvents={monthEvents}
            scheduleTemplates={scheduleTemplates}
            timetableTermId={activeTimetableTermId}
            timetableTerm={activeTimetableTerm}
            timetableTerms={timetableTerms}
            createRequestId={monthCreateRequestId}
            onSelectDate={selectDate}
            onChangeMonth={changeMonth}
            onOpenWeek={openWeek}
            onSaveMonthEvent={saveMonthEvent}
            onDeleteMonthEvent={deleteMonthEvent}
          />
        ) : null}

        {isWorkspaceSurface ? (
          <LazyLoadBoundary key={viewMode} message="この画面を読み込めませんでした。ページを再読み込みしてください。"><Suspense fallback={<RouteSkeleton view={viewMode} />}>
            {viewMode === 'week' ? (
              <WeekView
                selectedDate={selectedDate}
                userId={user.id}
                plans={plans}
                actuals={actuals}
                monthEvents={monthEvents}
                scheduleTemplates={scheduleTemplates}
                timetableTermId={activeTimetableTermId}
                timetableTerm={activeTimetableTerm}
                timetableTerms={timetableTerms}
                weeklyDraftBlocks={weeklyPlanning.pendingDraftBlocks}
                onRemoveWeeklyDraftBlock={
                  weeklyPlanning.canEditDraftBlocks
                    ? weeklyPlanning.removeDraftBlock
                    : undefined
                }
                onOpenPlan={openEditPlan}
                onDuplicatePlan={openDuplicatePlan}
                onPrepareTimetableRecord={prepareDayTimetableRecord}
                getActualActionBlockReason={getActualActionBlockReason}
                onSaveActual={saveActual}
                onSaveStandaloneActual={saveStandaloneActual}
                onLinkStandaloneActualToPlan={linkStandaloneActualToPlan}
                onDeleteActual={deleteActual}
                onMovePlan={movePlanOccurrence}
                onDeletePlan={deletePlan}
                onDeleteMonthEvent={deleteMonthEvent}
                onOpenDay={openDay}
                onChangeWeek={openWeek}
              />
            ) : null}

            {viewMode === 'day' ? (
              <DayView
                onDeleteOccurrence={deleteDayOccurrence}
                onChangeTimetableTime={changeDayTimetableTime}
                onPrepareTimetableRecord={prepareDayTimetableRecord}
                showTimetable={dayTimetablePreference.showTimetable}
                selectedDate={selectedDate}
                userId={user.id}
                plans={plans}
                actuals={actuals}
                monthEvents={monthEvents}
                studySubjects={studySubjects}
                studyMaterials={studyMaterials}
                scheduleTemplates={scheduleTemplates}
                timetableTermId={activeTimetableTermId}
                timetableTerm={activeTimetableTerm}
                timetableTerms={timetableTerms}
                weeklyDraftBlocks={weeklyPlanning.pendingDraftBlocks}
                onRemoveWeeklyDraftBlock={
                  weeklyPlanning.canEditDraftBlocks
                    ? weeklyPlanning.removeDraftBlock
                    : undefined
                }
                onChangeDay={openDay}
                onEditPlan={openEditPlan}
                onDuplicatePlan={openDuplicatePlan}
                onMovePlan={movePlanOccurrence}
                onDeletePlan={deletePlan}
                onDeleteMonthEvent={deleteMonthEvent}
                onSavePlan={savePlanDraft}
                getActualActionBlockReason={getActualActionBlockReason}
                onSaveActual={saveActual}
                onSaveStandaloneActual={saveStandaloneActual}
                onLinkStandaloneActualToPlan={linkStandaloneActualToPlan}
                onDeleteActual={deleteActual}
                onOpenTimetable={openTimetableSurface}
                onOpenBookshelf={() => setViewMode('bookshelf')}
                onOpenAddMaterial={() => {
                  setBookshelfInitialAction('add-material');
                  setViewMode('bookshelf');
                }}
              />
            ) : null}

            {viewMode === 'todo' ? (
              <TodoView
                userId={user.id}
                selectedDate={selectedDate}
                todos={todos}
                onSaveTodo={saveTodo}
                onScheduleTodo={scheduleTodoAsPlan}
                onDeleteTodo={deleteTodo}
              />
            ) : null}

            {viewMode === 'report' ? (
              <ReportView
                key={user.id}
                selectedDate={selectedDate}
                plans={plans}
                actuals={actuals}
                monthEvents={monthEvents}
                studySubjects={studySubjects}
                studyMaterials={studyMaterials}
                onBack={openHomeSurface}
              />
            ) : null}

            {viewMode === 'timetable' ? (
              <TimetableView
                plans={plans}
                onSavePlan={createPlanDraft}
                userId={user.id}
                activeTerm={activeTimetableTerm}
                timetableTerms={timetableTerms}
                timetablePeriods={timetablePeriods}
                scheduleTemplates={scheduleTemplates}
                onActivateTerm={activateTimetableTerm}
                onDeleteTerm={deleteTimetableTerm}
                onClearTermData={clearTimetableTermData}
                onSaveTimetablePeriod={saveTimetablePeriod}
                onDeleteTimetablePeriod={deleteTimetablePeriod}
                onSaveScheduleTemplate={saveScheduleTemplate}
                onDeleteScheduleTemplate={deleteScheduleTemplate}
              />
            ) : null}

            {viewMode === 'bookshelf' ? (
              <BookshelfView
                userId={user.id}
                subjects={studySubjects}
                materials={studyMaterials}
                plans={plans}
                actuals={actuals}
                initialAction={bookshelfInitialAction}
                onInitialActionHandled={() => setBookshelfInitialAction(null)}
                onSaveSubject={saveStudySubject}
                onDeleteSubject={deleteStudySubject}
                onCaptureMaterialBaseline={captureStudyMaterialBaseline}
                onSaveMaterial={saveStudyMaterial}
                onDeleteMaterial={deleteStudyMaterial}
                onAddMaterialToPlan={(material) => openQuickEntry(material.id)}
              />
            ) : null}
          </Suspense></LazyLoadBoundary>
        ) : null}
      </main>

      {isScheduleSurface ? (
        <QuickAddMenu
          onAddSchedule={openMonthEventCreate}
          onAddStudy={() => openQuickEntry()}
          onOpenAiPlanning={openAiPlanningSurface}
        />
      ) : null}

      <PrimaryBottomNav
        ref={primaryBottomNavRef}
        active={activePrimaryNav}
        className={primaryNavClassName}
        {...primaryNavigation}
      />

      {editorDraft ? <LazyLoadBoundary message="予定の編集を読み込めませんでした。ページを再読み込みしてください。" onClose={closePlanEditor}><Suspense fallback={null}>
        <PlanEditorPanel
          draft={editorDraft}
          submitLabel={editingPlanId ? '学習予定を更新' : '学習予定を追加'}
          heading={editingPlanId ? '学習予定を編集' : '学習予定を追加'}
          recurringEditMode={Boolean(editingPlan && isRecurringPlanEdit)}
          onChange={setEditorDraft}
          onSubmit={() => {
            if (editorDraft) return savePlanDraft(editorDraft);
            return Promise.resolve();
          }}
          onCancel={closePlanEditor}
        />
      </Suspense></LazyLoadBoundary> : null}

      {pendingRecurringPlanAction ? (
        <RecurringPlanScopeDialog
          action={pendingRecurringPlanAction.kind}
          plan={pendingRecurringPlanAction.plan}
          onSelect={(scope) => {
            void confirmRecurringPlanScope(scope).catch(() => undefined);
          }}
          onClose={cancelRecurringPlanScope}
        />
      ) : null}

      {isHomeSurface && homeEntry?.ownerId === user.id ? (
        <LazyLoadBoundary message="予定の追加画面を読み込めませんでした。ページを再読み込みしてください。" onClose={() => setHomeEntry((current) => current === homeEntry ? null : current)}><Suspense fallback={null}>
          <HomeAddFlow key={homeEntry.id} entry={homeEntry.entry} userId={user.id} plans={plans} actuals={actuals} materials={studyMaterials}
            subjects={studySubjects} monthEvents={monthEvents}
            onClose={() => setHomeEntry((current) => current === homeEntry ? null : current)}
            onSaveTodo={saveTodo} onSavePlan={savePlanDraft} onSaveStandaloneActual={saveStandaloneActual}
            onSaveLinkedActual={saveActual} onSaveMonthEvent={saveMonthEvent} onDeleteMonthEvent={deleteMonthEvent} />
        </Suspense></LazyLoadBoundary>
      ) : null}

      {quickEntry?.ownerId === user.id ? (
        <LazyLoadBoundary message="入力画面を読み込めませんでした。ページを再読み込みしてください。" onClose={() => setQuickEntry((current) => current === quickEntry ? null : current)}><Suspense fallback={null}>
          <QuickEntryModal
            key={quickEntry.id}
            initialMaterialId={quickEntry.materialId}
            initialMode={quickEntry.materialId ? 'scheduled' : 'later'}
            userId={user.id}
            selectedDate={selectedDate}
            plans={plans}
            actuals={actuals}
            materials={studyMaterials}
            subjects={studySubjects}
            onClose={() => setQuickEntry((current) => current === quickEntry ? null : current)}
            onSaveTodo={saveTodo}
            onSavePlan={savePlanDraft}
            onSaveStandaloneActual={saveStandaloneActual}
            onSaveLinkedActual={saveActual}
          />
        </Suspense></LazyLoadBoundary>
      ) : null}

      <MyPageDialog
        open={isMyPageOpen}
        user={user}
        onSaveProfile={saveUserProfile}
        onSignOut={signOut}
        onClose={() => setIsMyPageOpen(false)}
        onBeforeOpenAdmin={() => !weeklyPlanning.chat.dirty || window.confirm(
          'AIチャットの保存できていない内容が失われる可能性があります。管理者画面へ移動しますか？',
        )}
      />

    </div>
      {deletionOpen ? deletionDialog : null}
      {settingsNavigation.isOpen ? <LazyLoadBoundary message="設定を読み込めませんでした。ページを再読み込みしてください。" onClose={settingsNavigation.close}><Suspense fallback={<main className="app-settings-loading" aria-label="設定"><button type="button" onClick={settingsNavigation.close}>戻る</button><p role="status">読み込み中…</p></main>}>
      <AppSettingsDialog
        conversationSync={weeklyPlanning.conversationSync}
        focusConversationSync={focusConversationSync}
        onShowTutorial={() => { settingsNavigation.close(); setTutorialReplayOwner(user.id); }}
        onDeleteAccount={isFirebaseEnabled() ? () => setDeletionOpen(true) : undefined}
        homeScenePreferences={homeScenePreference.preferences}
        onChangeHomeSceneStyle={homeScenePreference.setStyle}
        onChangeHomeSceneMotion={homeScenePreference.setAnimated}
        homeSceneError={homeScenePreference.error}
        open={settingsNavigation.isOpen}
        showDayTimetable={dayTimetablePreference.showTimetable}
        onChangeDayTimetable={dayTimetablePreference.setShowTimetable}
        dayTimetableError={dayTimetablePreference.error}
        progressPreferences={studyProgressPreference.preferences}
        onChangeProgressPreferences={studyProgressPreference.setPreferences}
        progressPreferencesError={studyProgressPreference.error}
        showMonthTimetable={monthTimetablePreference.showTimetable}
        onChangeMonthTimetable={monthTimetablePreference.setShowTimetable}
        monthTimetableError={monthTimetablePreference.error}
        appearance={appearancePreference.appearance}
        onChangeAppearance={appearancePreference.setAppearance}
        appearanceError={appearancePreference.error}
        themeMode={themeMode}
        themePalette={themePalette}
        themeError={themeError}
        onChangeTheme={setThemeMode}
        onChangeThemePalette={setThemePalette}
        fontPreset={fontPreset}
        onChangeFontPreset={setFontPreset}
        fontError={fontError}
        onClose={settingsNavigation.close}
      />
      </Suspense></LazyLoadBoundary> : null}
      {streakNavigation.isOpen ? <LazyLoadBoundary message="学習記録を読み込めませんでした。ページを再読み込みしてください。" onClose={streakNavigation.close}><Suspense fallback={<main className="app-settings-page" aria-label="学習記録"><button type="button" onClick={streakNavigation.close}>戻る</button><p role="status">読み込み中…</p></main>}>
        <StudyStreakPage onClose={streakNavigation.close} />
      </Suspense></LazyLoadBoundary> : null}
    </HomeSceneAtmosphereProvider>
    </StudyStreakProvider>
    </HomeDisplayClockProvider>
  );
}
