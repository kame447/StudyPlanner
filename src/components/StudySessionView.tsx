import { createStudySessionIdentity, supportsStudySessionRecovery, saveStudySessionOnce, clearStudySession, readStudySession, writeStudySession, type StudySessionSnapshot } from '../lib/studySessionStorage';
import './StudySessionResume.css';
import { playSettle, playStepChange } from '../lib/motionEffects';
import { ActualMutationAdmissionError, materialUncertainMessage } from '../hooks/useActualMutationAdmission';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock3,
  NotebookPen,
  Pause,
  Play,
  Square,
  Settings2,
  TimerReset,
} from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PropsWithChildren } from 'react';
import { createStudySessionDraft, type StudySessionRequest, type StudySessionTarget } from '../lib/studySessionTarget';
import {
  formatDurationDisplay,
  getElapsedMs,
  createInitialTracker,
  startTracker,
  pauseTracker,
  resumeTracker,
  type TrackerState,
} from '../lib/actualTracking';
import { getStudySessionFinishMeasurement } from '../lib/studySessionFinish';
import { getEntryDurationMinutes } from '../lib/entryTimeRange';
import { minutesBetween } from '../lib/date';
import {
  buildActualMaterialProgressUpdatesFromInput,
  getMaterialUnitLabel,
} from '../lib/materialPace';
import type { ActualDraft, Plan, StudyMaterial, StudySubject } from '../types/domain';
import { getPomodoroCompletedAt, getPomodoroProgress, resolvePomodoroSettings, type PomodoroSettings, type ResolvedPomodoroSettings } from '../lib/pomodoroSession';
import { useWeeklyPlanningPersonalization } from '../features/weeklyPlanning/personalization/WeeklyPlanningPersonalizationContext';
import { StudySessionModePicker, type StudyMode } from './StudySessionModePicker';
import { PomodoroSettingsView } from './PomodoroSettingsView';
import { visiblePlanMemo } from '../lib/planInternalMemo';

interface StudySessionProviderProps {
  userId: string;
  subjects?: StudySubject[];
  materials: StudyMaterial[];
  onSaveActual: (plan: Plan, draft: ActualDraft) => Promise<void>;
  onSaveStandaloneActual: (draft: ActualDraft) => Promise<void>;
}

type StudySessionLauncher = (request: StudySessionRequest) => void;
type SessionPhase = 'timer' | 'record' | 'settings';

const StudySessionLaunchContext = createContext<StudySessionLauncher | null>(null);

function sessionPart(page: HTMLElement | null, selector: string): Element | null {
  return page && typeof page.querySelector === 'function' ? page.querySelector(selector) : null;
}

export function useStudySessionLauncher(): StudySessionLauncher | null {
  return useContext(StudySessionLaunchContext);
}

export function StudySessionProvider(props: PropsWithChildren<StudySessionProviderProps>) {
  return <OwnedStudySessionProvider key={props.userId} {...props} />;
}

function OwnedStudySessionProvider({
  children,
  userId,
  subjects = [],
  materials,
  onSaveActual,
  onSaveStandaloneActual,
}: PropsWithChildren<StudySessionProviderProps>) {
  const nextSessionId = useRef(0);
  const mounted = useRef(true);
  type ActiveSession = { id: number; target: StudySessionTarget; restored?: StudySessionSnapshot };
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(() => {
    const restored = readStudySession(userId);
    return restored ? { id: 0, target: restored.initialTarget, restored } : null;
  });
  const currentSession = useRef(activeSession);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function closeSession(session: ActiveSession, sessionId: string) {
    if (!mounted.current || currentSession.current !== session) return;
    currentSession.current = null;
    clearStudySession(userId, sessionId);
    setActiveSession(null);
  }

  function launch(request: StudySessionRequest) {
    if (!mounted.current || !userId) return;
    if (currentSession.current) { setVisible(true); return; }
    if (request.kind === 'planned' && request.plan.userId !== userId) return;
    const target: StudySessionTarget = request.kind === 'planned'
      ? request : { kind: 'unplanned', userId };
    const session = { id: ++nextSessionId.current, target };
    currentSession.current = session;
    setActiveSession(session);
    setVisible(true);
  }

  return (
    <StudySessionLaunchContext.Provider value={launch}>
      {children}
      {activeSession && !visible ? <button type="button" className="study-session-resume" onClick={() => setVisible(true)}><TimerReset size={18} aria-hidden="true" />計測中へ戻る</button> : null}
      {activeSession ? (
        <StudySessionView
          key={activeSession.id}
          initialTarget={activeSession.target}
          restored={activeSession.restored}
          visible={visible}
          onMinimize={() => setVisible(false)}
          userId={userId}
          materials={materials.filter(material => material.userId === userId)}
          subjects={subjects.filter(subject => subject.userId === userId)}
          onClose={sessionId => closeSession(activeSession, sessionId)}
          onSaveActual={async (target, draft, sessionId) => {
            if (!mounted.current || currentSession.current !== activeSession || draft.userId !== userId) {
              throw new ActualMutationAdmissionError('学習画面を開き直してください。');
            }
            if (target.kind === 'planned') await onSaveActual(target.plan, draft);
            else await onSaveStandaloneActual(draft);
            closeSession(activeSession, sessionId);
          }}
        />
      ) : null}
    </StudySessionLaunchContext.Provider>
  );
}

function formatMinutesLabel(totalMinutes: number): string {
  const normalized = Math.max(0, Math.round(totalMinutes));
  if (normalized < 60) return `${normalized}分`;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return minutes > 0 ? `${hours}時間${minutes}分` : `${hours}時間`;
}

function formatPomodoroTime(totalMs: number): string {
  const safeSeconds = Math.max(0, Math.ceil(totalMs / 1000));
  const minutes = Math.floor(safeSeconds / 60)
    .toString()
    .padStart(2, '0');
  const seconds = (safeSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function resolveMaterial(plan: Plan, materials: StudyMaterial[]): StudyMaterial | null {
  if (plan.materialId) {
    const byId = materials.find((material) => material.id === plan.materialId);
    if (byId) return byId;
  }

  const materialName = plan.materialName?.trim();
  if (!materialName) return null;
  return materials.find((material) => material.name === materialName) ?? null;
}

function StudySessionView({
  initialTarget,
  restored,
  visible,
  onMinimize,
  userId,
  subjects,
  materials,
  onClose,
  onSaveActual,
}: {
  initialTarget: StudySessionTarget;
  restored?: StudySessionSnapshot;
  visible: boolean;
  onMinimize: () => void;
  userId: string;
  subjects: StudySubject[];
  materials: StudyMaterial[];
  onClose: (sessionId: string) => void;
  onSaveActual: (target: StudySessionTarget, draft: ActualDraft, sessionId: string) => Promise<void>;
}) {
  const [sessionIdentity] = useState(() => restored ? { sessionId: restored.sessionId, persistent: true } : createStudySessionIdentity(userId));
  const { sessionId } = sessionIdentity;
  const initialNow = useMemo(() => Date.now(), []);
  const [target, setTarget] = useState(restored?.target ?? initialTarget);
  const plan = target.kind === 'planned' ? target.plan : null;
  const [unplannedTitle, setUnplannedTitle] = useState(restored?.unplannedTitle ?? '');
  const [unplannedSubject, setUnplannedSubject] = useState(restored?.unplannedSubject ?? '');
  const [unplannedMaterialId, setUnplannedMaterialId] = useState(restored?.unplannedMaterialId ?? '');
  const [needsDateAdjustment, setNeedsDateAdjustment] = useState(restored?.needsDateAdjustment ?? false);
  const started = useRef(restored !== undefined);
  const savePending = useRef(false);
  const saveBlocked = useRef(restored?.requiresInspection ?? false);
  const recordedElapsedMs = useRef<number | null>(restored?.recordedElapsedMs ?? null);
  const [phase, setPhase] = useState<SessionPhase>(restored?.phase ?? 'timer');
  const pageRef = useRef<HTMLDivElement>(null);
  // A restored session keeps its own choice; a new one starts from the saved default, which this session may override.
  const { defaultStudyMode } = useWeeklyPlanningPersonalization();
  const [studyMode, setStudyMode] = useState<StudyMode>(restored?.studyMode ?? defaultStudyMode.mode);
  const [pomodoroSettings, setPomodoroSettings] = useState<PomodoroSettings>(
    () => restored?.pomodoroSettings ?? { ...defaultStudyMode.pomodoro, setCount: null },
  );
  const activePomodoro = useRef<ResolvedPomodoroSettings | null>(restored?.activePomodoro ?? null);
  const pomodoroCompletedAt = useRef<number | null>(restored?.pomodoroCompletedAt ?? null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreSettingsFocus = useRef(false);
  const phaseRef = useRef<SessionPhase>(restored?.phase ?? 'timer');
  const settingsRevision = useRef(0);
  const renderedSettingsRevision = settingsRevision.current;
  const [nowMs, setNowMs] = useState(initialNow);
  const [tracker, setTracker] = useState<TrackerState>(restored?.tracker ?? createInitialTracker);
  const [recordDraft, setRecordDraft] = useState<ActualDraft | null>(restored?.recordDraft ?? null);
  const [progressInput, setProgressInput] = useState(restored?.progressInput ?? '');
  const [observationProgressInput, setObservationProgressInput] = useState(restored?.observationProgressInput ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [requiresInspection, setRequiresInspection] = useState(restored?.requiresInspection ?? false);

  const [storageUnavailable, setStorageUnavailable] = useState(false);
  function persistSession(inspection = requiresInspection) {
    if (tracker.anchorMs === null) return;
    const persisted = sessionIdentity.persistent && supportsStudySessionRecovery() && writeStudySession({
      version: 1, sessionId, userId, initialTarget, target, tracker,
      phase: phase === 'record' ? 'record' : 'timer', studyMode, pomodoroSettings,
      activePomodoro: activePomodoro.current, pomodoroCompletedAt: pomodoroCompletedAt.current,
      recordedElapsedMs: recordedElapsedMs.current, recordDraft,
      unplannedTitle, unplannedSubject, unplannedMaterialId, progressInput,
      observationProgressInput, needsDateAdjustment, requiresInspection: inspection,
    });
    setStorageUnavailable(!persisted);
  }
  useLayoutEffect(() => {
    persistSession(requiresInspection || saving);
  }, [tracker, phase, studyMode, pomodoroSettings, target, recordDraft, unplannedTitle,
    unplannedSubject, unplannedMaterialId, progressInput, observationProgressInput,
    needsDateAdjustment, requiresInspection, saving]);

  useEffect(() => {
    const refresh = () => setNowMs(Date.now());
    if (visible) refresh();
    window.addEventListener?.('pageshow', refresh);
    document.addEventListener?.('visibilitychange', refresh);
    return () => {
      window.removeEventListener?.('pageshow', refresh);
      document.removeEventListener?.('visibilitychange', refresh);
    };
  }, [visible]);

  const plannedMinutes = plan ? Math.max(1, getEntryDurationMinutes(plan.startTime, plan.endTime)) : null;
  const plannedMs = plannedMinutes === null ? null : plannedMinutes * 60_000;
  const resolvedPomodoro = activePomodoro.current ?? resolvePomodoroSettings(pomodoroSettings, plannedMs);
  const readyConfiguration = useRef({ mode: studyMode, pomodoro: resolvedPomodoro });
  useLayoutEffect(() => {
    readyConfiguration.current = { mode: studyMode, pomodoro: resolvedPomodoro };
  }, [studyMode, resolvedPomodoro]);
  const measuredElapsedMs = getElapsedMs(tracker, nowMs);
  const pomodoroProgress = getPomodoroProgress(measuredElapsedMs, resolvedPomodoro);
  const isPomodoroComplete = studyMode === 'pomodoro' && pomodoroProgress.isComplete;
  const elapsedMs = studyMode === 'pomodoro' ? pomodoroProgress.elapsedMs : measuredElapsedMs;
  const isStarted = tracker.anchorMs !== null;
  const isRunning = tracker.runningFromMs !== null;
  // Moving to the record step, the timer's settings or back brings the new
  // step forward in place (the page itself already slid in). Starting,
  // pausing and resuming settle the timer ring once. A restored session and
  // the running clock itself never animate.
  const shownPhase = useRef(phase);
  const shownRunning = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const before = shownPhase.current;
    shownPhase.current = phase;
    if (before === phase) return;
    playStepChange(sessionPart(pageRef.current, '.study-session-content'));
  }, [phase]);
  useLayoutEffect(() => {
    const before = shownRunning.current;
    shownRunning.current = isRunning;
    if (before === null || before === isRunning) return;
    playSettle(sessionPart(pageRef.current, '.study-session-timer-ring'));
  }, [isRunning]);
  const remainingMs = plannedMs === null ? null : Math.max(plannedMs - elapsedMs, 0);
  const normalProgressDegrees = plannedMs === null ? 0 : clampPercent((elapsedMs / plannedMs) * 100) * 3.6;
  const pomodoroIsFocus = pomodoroProgress.phase === 'focus';
  const pomodoroPhaseRemainingMs = pomodoroProgress.phaseRemainingMs;
  const totalPomodoroSets = resolvedPomodoro.totalSets;
  const pomodoroPhaseLabel = isPomodoroComplete ? '完了' : pomodoroIsFocus ? '集中' : '休憩';

  const progressDegrees = studyMode === 'pomodoro'
    ? pomodoroProgress.progressDegrees
    : normalProgressDegrees;
  const material = plan ? resolveMaterial(plan, materials) : materials.find(item => item.id === unplannedMaterialId) ?? null;
  const sessionTitle = plan?.title ?? (unplannedTitle.trim() || '学習');
  const materialUnitLabel = material ? getMaterialUnitLabel(material) : '単位';
  const numericProgress = Number(progressInput);
  const validProgressDelta =
    progressInput.trim() !== '' && Number.isFinite(numericProgress) && numericProgress > 0
      ? numericProgress
      : 0;
  const previewCurrentUnit = material?.currentUnit ?? 0;
  const previewNextUnit = material
    ? Math.min(
        material.totalUnits ?? Number.POSITIVE_INFINITY,
        previewCurrentUnit + validProgressDelta,
      )
    : previewCurrentUnit;
  const previewCurrentPercent =
    material?.totalUnits && material.totalUnits > 0
      ? clampPercent((previewCurrentUnit / material.totalUnits) * 100)
      : null;
  const previewNextPercent =
    material?.totalUnits && material.totalUnits > 0
      ? clampPercent((previewNextUnit / material.totalUnits) * 100)
      : null;
  const ringStyle = {
    '--study-session-progress': `${progressDegrees}deg`,
  } as CSSProperties;
  const dialogLabel = phase === 'settings' ? 'ポモドーロ設定' : phase === 'record'
    ? '学習を記録'
    : isStarted
      ? '学習中'
      : '学習を開始';

  // The pane survives timer/record navigation so entry motion is not replayed.
  // Each screen starts at its own heading; edits and timer ticks retain reader position.
  useLayoutEffect(() => {
    if (pageRef.current) pageRef.current.scrollTop = 0;
    if (phase === 'settings') headingRef.current?.focus();
    else if (restoreSettingsFocus.current) {
      restoreSettingsFocus.current = false;
      settingsButtonRef.current?.focus();
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'timer' || tracker.runningFromMs === null) return undefined;

    const timerId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [phase, tracker.runningFromMs]);

  useEffect(() => {
    if (isPomodoroComplete && tracker.runningFromMs !== null) {
      pomodoroCompletedAt.current ??= getPomodoroCompletedAt(tracker, resolvedPomodoro, nowMs);
      setTracker(current => ({ ...current, runningFromMs: null, elapsedBeforeMs: pomodoroProgress.elapsedMs }));
    }
  }, [isPomodoroComplete, tracker.runningFromMs, pomodoroProgress.elapsedMs]);

  useEffect(() => {
    if (!visible) return;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
    };
  }, [visible]);

  function startTimer() {
    if (started.current || phaseRef.current !== 'timer') return;
    started.current = true;
    if (readyConfiguration.current.mode === 'pomodoro') activePomodoro.current = readyConfiguration.current.pomodoro;
    const startedAt = Date.now();
    setNowMs(startedAt);
    setTracker(current => startTracker(current, startedAt));
    setError('');
  }

  function pauseTimer() {
    if (phaseRef.current !== 'timer') return;
    const pausedAt = Date.now();
    setNowMs(pausedAt);
    setTracker(current => {
      if (activePomodoro.current) pomodoroCompletedAt.current ??= getPomodoroCompletedAt(current, activePomodoro.current, pausedAt);
      const paused = pauseTracker(current, pausedAt);
      return activePomodoro.current
        ? { ...paused, elapsedBeforeMs: getPomodoroProgress(paused.elapsedBeforeMs, activePomodoro.current).elapsedMs }
        : paused;
    });
  }

  function resumeTimer() {
    if (savePending.current || phaseRef.current !== 'timer') return;
    const resumedAt = Date.now();
    setNowMs(resumedAt);
    setTracker(current => {
      if (activePomodoro.current && getPomodoroProgress(getElapsedMs(current, resumedAt), activePomodoro.current).isComplete) return current;
      return resumeTracker(current, resumedAt);
    });
  }

  function finishTimer() {
    if (savePending.current || phaseRef.current !== 'timer' || tracker.anchorMs === null) return;

    const finishedAt = Date.now();
    const measurement = getStudySessionFinishMeasurement(tracker, finishedAt, activePomodoro.current, pomodoroCompletedAt.current);
    if (!measurement) return;
    const { anchorMs, elapsedMs: finalElapsedMs, storedDurationMs } = measurement;
    pomodoroCompletedAt.current = measurement.pomodoroCompletedAt;
    const draft = createStudySessionDraft(target, anchorMs, storedDurationMs, {
      title: unplannedTitle, subject: unplannedSubject, material,
    });
    const hasNewMeasurement = recordedElapsedMs.current !== finalElapsedMs;
    recordedElapsedMs.current = finalElapsedMs;
    if (target.kind === 'unplanned' && hasNewMeasurement) {
      setNeedsDateAdjustment(measurement.crossesLocalDate);
    }

    setNowMs(finishedAt);
    setTracker((current) => ({
      ...current,
      runningFromMs: null,
      elapsedBeforeMs: finalElapsedMs,
    }));
    // A paused round trip preserves all edits; only resumed measurement replaces the range.
    setRecordDraft(current => {
      if (!current) return draft;
      return hasNewMeasurement
        ? { ...current, actualStartTime: draft.actualStartTime, actualEndTime: draft.actualEndTime }
        : current;
    });
    phaseRef.current = 'record';
    setPhase('record');
    setError('');
  }

  function openSettings() {
    if (started.current || phaseRef.current !== 'timer') return;
    settingsRevision.current += 1;
    phaseRef.current = 'settings';
    setPhase('settings');
  }

  function closeSettings() {
    settingsRevision.current += 1;
    restoreSettingsFocus.current = true;
    phaseRef.current = 'timer';
    setPhase('timer');
  }

  function saveSettings(settings: PomodoroSettings) {
    if (started.current || phaseRef.current !== 'settings' || settingsRevision.current !== renderedSettingsRevision) return;
    readyConfiguration.current.pomodoro = resolvePomodoroSettings(settings, plannedMs);
    setPomodoroSettings(settings);
    closeSettings();
  }

  function handleBack() {
    if (phaseRef.current === 'settings') {
      closeSettings();
      return;
    }
    if (phase === 'record') {
      phaseRef.current = 'timer';
      setPhase('timer');
      setError('');
      return;
    }

    if (started.current) {
      onMinimize();
      return;
    }

    onClose(sessionId);
  }

  function editRecord(update: () => void) {
    if (!savePending.current) update();
  }

  async function saveRecord() {
    if (!recordDraft || savePending.current || saveBlocked.current) return;
    if (needsDateAdjustment) {
      setError('日付をまたいだ計測です。開始日の記録時刻を調整してください。翌日分は別の記録が必要です。');
      return;
    }
    const recordMinutes = minutesBetween(recordDraft.actualStartTime, recordDraft.actualEndTime);
    if (!Number.isFinite(recordMinutes) || recordMinutes <= 0) {
      setError('記録の終了時刻は開始時刻より後にしてください。');
      return;
    }
    if (!recordDraft.isAlignedToPlan && !recordDraft.title.trim()) {
      setError('実際にやった内容を入力してください。');
      return;
    }

    const observationSource = plan?.weeklyPlanningObservationSource;
    const observationProgress = Number(observationProgressInput);
    if (observationSource) {
      if (observationProgressInput.trim() === '') {
        setError(`この計測で進んだ${observationSource.unitLabel}数を入力してください。`);
        return;
      }
      if (
        !Number.isFinite(observationProgress) ||
        observationProgress < 0 ||
        observationProgress > observationSource.targetAmount
      ) {
        setError(`進んだ量は0〜${observationSource.targetAmount}${observationSource.unitLabel}で入力してください。`);
        return;
      }
    }

    const materialProgressUpdates = buildActualMaterialProgressUpdatesFromInput({
      materials,
      materialId: recordDraft.materialId,
      deltaUnitsInput: progressInput,
    });
    const weeklyPlanningObservationResult = observationSource
      ? {
          version: 1 as const,
          kind: 'memory_pace_calibration' as const,
          progressAmount: observationProgress,
          unitCode: observationSource.unitCode,
          unitLabel: observationSource.unitLabel,
        }
      : undefined;

    persistSession(true);
    savePending.current = true;
    setSaving(true);
    setError('');
    try {
      const save = () => onSaveActual(target, {
        ...recordDraft,
        materialProgressUpdates,
        weeklyPlanningObservationResult,
      }, sessionId);
      if (sessionIdentity.persistent) await saveStudySessionOnce(userId, sessionId, save, error => error instanceof ActualMutationAdmissionError);
      else await save();
    } catch (error) {
      savePending.current = false;
      setSaving(false);
      const uncertain = !(error instanceof ActualMutationAdmissionError);
      saveBlocked.current = uncertain;
      setRequiresInspection(uncertain);
      setError(`${error instanceof Error ? error.message : '記録の保存に失敗しました。'}${uncertain ? ` ${materialUncertainMessage}` : ''}`);
    }
  }

  return (
    <div
      className="study-session-overlay"
      hidden={!visible}
      style={!visible ? { display: 'none' } : undefined}
      role={visible ? "dialog" : undefined}
      aria-modal={visible ? true : undefined}
      aria-label={dialogLabel}
    >
      <div className="study-session-page" data-phase={phase} ref={pageRef}>
        <header className="study-session-header">
          <button type="button" className="study-session-icon-button" onClick={handleBack} aria-label="戻る">
            <ArrowLeft size={24} aria-hidden="true" />
          </button>
          <h1 ref={headingRef} tabIndex={-1}>{dialogLabel}</h1>
          <span className="study-session-header-spacer" aria-hidden="true" />
        </header>

        {storageUnavailable && isStarted ? <p role="status" className="study-session-error">この計測の一時保存ができません。ページを閉じたり再読み込みすると、この画面の計測や未保存の入力が失われることがあります。</p> : null}
        {phase === 'timer' ? (
          <main className="study-session-content study-session-timer-view">
            <section className="study-session-card study-session-primary-card">
              <div className={plan ? "study-session-setup has-plan" : "study-session-setup"}>
                {isStarted ? <h2>{sessionTitle}</h2> : null}
                {initialTarget.kind === 'planned' && !isStarted ? (
                  <label className="study-session-target-choice">
                    <select aria-label="学習内容" value={target.kind} onChange={event => { if (!started.current) setTarget(event.target.value === 'planned' ? initialTarget : { kind: 'unplanned', userId }); }}>
                      <option value="planned">この予定で学習: {initialTarget.plan.title}</option>
                      <option value="unplanned">予定にない学習</option>
                    </select>
                  </label>
                ) : null}
                {!plan && !isStarted ? (
                  <div className="study-session-field-grid study-session-unplanned-setup">
                    <label>勉強する内容<input aria-label="勉強する内容" value={unplannedTitle} placeholder="学習" onChange={event => setUnplannedTitle(event.target.value)} /></label>
                    <label>教材<select aria-label="教材" value={unplannedMaterialId} onChange={event => {
                      const selected = materials.find(item => item.id === event.target.value);
                      setUnplannedMaterialId(selected?.id ?? '');
                      setUnplannedSubject(selected?.subjectName ?? '');
                      setUnplannedTitle(current => !current || current === material?.name ? selected?.name ?? '' : current);
                    }}>
                      <option value="">教材なし</option>
                      {materials.filter(item => item.status !== 'archived').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select></label>
                  </div>
                ) : null}
                {plan ? <dl className="study-session-plan-meta study-session-plan-overview">
                  <div><dt><Clock3 size={16} aria-hidden="true" />予定</dt><dd>{plan.occurrenceDate ?? plan.date} {plan.startTime} - {plan.endTime} · {formatMinutesLabel(plannedMinutes ?? 0)}</dd></div>
                </dl> : null}
                {plan || (isStarted && material) ? (
                  <details className="study-session-details">
                    <summary>詳細</summary>
                    <dl>
                      {plan ? <div><dt>内容</dt><dd>{plan.title}</dd></div> : null}
                      {plan?.subject ? <div><dt>科目</dt><dd>{plan.subject}</dd></div> : null}
                      {material || plan?.materialName?.trim() ? <div><dt>教材</dt><dd>{material?.name ?? plan?.materialName}</dd></div> : null}
                      {plan && visiblePlanMemo(plan.memo).trim() ? <div><dt>メモ</dt><dd>{visiblePlanMemo(plan.memo)}</dd></div> : null}
                    </dl>
                  </details>
                ) : null}
              </div>

              <StudySessionModePicker value={studyMode} disabled={isStarted}
                onChange={mode => {
                  if (started.current || phaseRef.current !== 'timer') return;
                  readyConfiguration.current.mode = mode;
                  setStudyMode(mode);
                }} />

              <div className="study-session-timer-ring" style={ringStyle} data-study-mode={studyMode}>
                <div className="study-session-timer-inner">
                  {studyMode === 'pomodoro' ? (
                    <>
                      <div className="study-session-phase-clock">
                        <span data-pomodoro-phase>{pomodoroPhaseLabel}</span>
                        <strong data-study-session-phase-remaining>{formatPomodoroTime(pomodoroPhaseRemainingMs)}</strong>
                      </div>
                    </>
                  ) : (
                    <>
                      {isStarted ? <span>経過時間</span> : null}
                      <strong data-study-session-elapsed aria-label="経過時間">{formatDurationDisplay(elapsedMs)}</strong>
                      {plannedMs !== null && isStarted ? <b>残り {formatDurationDisplay(remainingMs ?? 0)}</b> : null}
                    </>
                  )}
                </div>
              </div>

              {studyMode === 'pomodoro' ? (
                <div className="study-session-pomodoro-status">
                  {!isStarted ? (
                    <button ref={settingsButtonRef} type="button" className="study-session-settings-button" onClick={openSettings} aria-label="集中と休憩の設定">
                      <Settings2 size={17} aria-hidden="true" />
                      {resolvedPomodoro.focusMs / 60_000}分 / {resolvedPomodoro.breakMs / 60_000}分 ・ {totalPomodoroSets === null ? '制限なし' : `${totalPomodoroSets}セット${pomodoroSettings.setCount === null ? '（目安）' : ''}`}
                    </button>
                  ) : isPomodoroComplete ? <strong role="status">全セット完了</strong> : <div className="study-session-pomodoro-flow" aria-label="ポモドーロの進行">
                    <span className={pomodoroIsFocus ? 'active' : ''}>集中</span>
                    <i aria-hidden="true">→</i>
                    <span className={!pomodoroIsFocus ? 'active' : ''}>休憩</span>
                    <i aria-hidden="true">→</i>
                    <span>集中</span>
                  </div>}
                  {isStarted ? <span className="study-session-total-elapsed">総経過 {formatDurationDisplay(elapsedMs)}</span> : null}
                </div>
              ) : null}

              {!isStarted ? (
                <button type="button" className="study-session-control primary study-session-start-button" onClick={startTimer}>
                  <Play size={22} aria-hidden="true" />スタート
                </button>
              ) : (
                <div className="study-session-controls">
                  <button
                    type="button"
                    className="study-session-control primary"
                    disabled={saving || isPomodoroComplete}
                    onClick={tracker.runningFromMs === null ? resumeTimer : pauseTimer}
                  >
                    {tracker.runningFromMs === null ? <Play size={22} aria-hidden="true" /> : <Pause size={22} aria-hidden="true" />}
                    {isPomodoroComplete ? '完了' : tracker.runningFromMs === null ? '再開' : '一時停止'}
                  </button>
                  <button type="button" className="study-session-control danger" disabled={saving} onClick={finishTimer}>
                    <Square size={19} aria-hidden="true" />終了する
                  </button>
                </div>
              )}
              {isStarted ? <button type="button" className="study-session-settings-button" disabled={saving} onClick={() => {
                if (!savePending.current && window.confirm('計測内容と未保存の入力を破棄しますか？')) onClose(sessionId);
              }}>計測を破棄</button> : null}
            </section>
          </main>
        ) : phase === 'settings' ? (
          <PomodoroSettingsView initialSettings={pomodoroSettings} planned={plannedMs !== null} onSave={saveSettings} />
        ) : recordDraft ? (
          <main className="study-session-content study-session-record-view">
            <section className="study-session-card study-session-record-summary">
              <div className="study-session-eyebrow"><BookOpen size={18} aria-hidden="true" />現在の学習対象</div>
              <h2>{sessionTitle}</h2>
              {plan ? <dl className="study-session-plan-meta compact">
                <div><dt><Clock3 size={18} aria-hidden="true" />予定</dt><dd>{plan.occurrenceDate ?? plan.date} {plan.startTime} - {plan.endTime}</dd></div>
                <div><dt><TimerReset size={18} aria-hidden="true" />予定時間</dt><dd>{formatMinutesLabel(plannedMinutes ?? 0)}</dd></div>
              </dl> : <p>予定にない学習 · {recordDraft.occurrenceDate}</p>}
              <div className="study-session-actual-time">
                <span>{plan ? '実際の学習時間' : '計測した時間'}</span>
                <strong>{formatMinutesLabel(Math.max(1, Math.round(elapsedMs / 60_000)))}</strong>
              </div>
              {needsDateAdjustment ? <p role="alert" className="study-session-error">日付をまたいだ計測です。開始日の記録時刻を調整してください。翌日分は別の記録が必要です。</p> : null}
              <details className="study-session-time-adjust" open={needsDateAdjustment || undefined}>
                <summary>記録時刻を調整</summary>
                <div>
                  <label>開始<input type="time" value={recordDraft.actualStartTime} disabled={saving} onChange={(event) => editRecord(() => { setRecordDraft({ ...recordDraft, actualStartTime: event.target.value }); setNeedsDateAdjustment(false); setError(''); })} /></label>
                  <label>終了<input type="time" value={recordDraft.actualEndTime} disabled={saving} onChange={(event) => editRecord(() => { setRecordDraft({ ...recordDraft, actualEndTime: event.target.value }); setNeedsDateAdjustment(false); setError(''); })} /></label>
                </div>
              </details>
            </section>

            <section className="study-session-card study-session-record-card">
              <h3>{plan ? '予定との対応' : '学習内容'}</h3>
              {plan ? <div className="study-session-segments">
                <button type="button" className={recordDraft.isAlignedToPlan ? 'active' : ''} disabled={saving} onClick={() => editRecord(() => setRecordDraft({ ...recordDraft, isAlignedToPlan: true, title: plan.title, subject: plan.subject, materialId: plan.materialId ?? null, materialName: plan.materialName ?? '' }))}>
                  予定通り <CheckCircle2 size={18} aria-hidden="true" />
                </button>
                <button type="button" className={!recordDraft.isAlignedToPlan ? 'active' : ''} disabled={saving} onClick={() => editRecord(() => setRecordDraft({ ...recordDraft, isAlignedToPlan: false }))}>違う内容</button>
              </div> : null}

              {plan && recordDraft.isAlignedToPlan ? (
                <div className="study-session-aligned-card"><strong>{plan.title}</strong>{plan.subject ? <span>{plan.subject}</span> : null}</div>
              ) : (
                <div className="study-session-field-grid">
                  <label>実際にやった内容<input value={recordDraft.title} disabled={saving} onChange={(event) => editRecord(() => setRecordDraft({ ...recordDraft, title: event.target.value }))} /></label>
                  <label>実際の科目
                    <select aria-label="登録済みの科目" value={subjects.find(subject => subject.name === recordDraft.subject)?.id ?? ''} disabled={saving}
                      onChange={(event) => editRecord(() => {
                        const subject = subjects.find(subject => subject.id === event.target.value);
                        setRecordDraft({ ...recordDraft, subject: subject?.name ?? '' });
                      })}>
                      <option value="">未設定・自由入力</option>
                      {subjects.map(subject => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
                    </select>
                  </label>
                  <label>科目を入力（任意）<input aria-label="科目を入力" placeholder="科目を入力（任意）" value={recordDraft.subject} disabled={saving} onChange={(event) => editRecord(() => setRecordDraft({ ...recordDraft, subject: event.target.value }))} />
                  </label>
                  <p className="muted">保存後も、日表示でこの記録を開くと科目を変更できます。</p>
                </div>
              )}
            </section>

            <section className="study-session-card study-session-record-detail-card">
              <div className="study-session-record-row">
                <span className="study-session-context-icon material"><BookOpen size={21} aria-hidden="true" /></span>
                <span><small>教材</small><strong>{material?.name ?? (recordDraft.materialName?.trim() || '教材未設定')}</strong></span>
              </div>

              {material?.paceEnabled ? (
                <div className="study-session-progress-editor">
                  <label htmlFor="study-session-progress">進捗</label>
                  <div className="study-session-progress-input-row">
                    <span>+</span>
                    <input
                      id="study-session-progress"
                      data-study-progress-input
                      type="number"
                      min="0"
                      step="any"
                      value={progressInput}
                      disabled={saving}
                      onChange={(event) => editRecord(() => setProgressInput(event.target.value))}
                      placeholder="0"
                    />
                    <span>{materialUnitLabel}</span>
                  </div>
                  {previewCurrentPercent !== null && previewNextPercent !== null ? (
                    <small>進捗を {Math.round(previewCurrentPercent)}% → {Math.round(previewNextPercent)}% に更新</small>
                  ) : null}
                </div>
              ) : null}

              {plan?.weeklyPlanningObservationSource ? (
                <div className="study-session-progress-editor">
                  <label htmlFor="study-session-observation-progress">
                    今回進んだ量（{plan.weeklyPlanningObservationSource.unitLabel}）
                  </label>
                  <div className="study-session-progress-input-row">
                    <input
                      id="study-session-observation-progress"
                      type="number"
                      min="0"
                      max={plan.weeklyPlanningObservationSource.targetAmount}
                      step="any"
                      value={observationProgressInput}
                      disabled={saving}
                      onChange={(event) => editRecord(() => setObservationProgressInput(event.target.value))}
                      placeholder="0"
                    />
                    <span>{plan.weeklyPlanningObservationSource.unitLabel}</span>
                  </div>
                  <small>この1回で進んだ量を次回以降の計画調整に使います。</small>
                </div>
              ) : null}

              <label className="study-session-note-field">
                <span><NotebookPen size={19} aria-hidden="true" />メモ・気づき</span>
                <textarea
                  rows={3}
                  value={recordDraft.note}
                  disabled={saving}
                  onChange={(event) => editRecord(() => setRecordDraft({ ...recordDraft, note: event.target.value }))}
                  placeholder="つまずいた点や気づき"
                />
              </label>
            </section>

            {error || requiresInspection ? <p className="study-session-error" role="alert">{error || materialUncertainMessage}</p> : null}
            <button type="button" className="study-session-save-button" onClick={() => void saveRecord()} disabled={saving || requiresInspection}>
              {saving ? '保存中...' : '記録を保存'}
            </button>
          </main>
        ) : null}
      </div>
    </div>
  );
}
