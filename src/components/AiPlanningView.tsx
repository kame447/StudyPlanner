import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { WeeklyPlanningApplication } from '../features/weeklyPlanning/application/useWeeklyPlanningApplication';

import { applyEditedPreviewPositions } from '../features/weeklyPlanning/preview/weeklyPlanningPreviewEdits';
import {
  createWeeklyDraftBlocksFromPreviewCandidates,
  createWeeklyPlanningPreviewBlocks,
  createWeeklyPlanningPreviewDisplayBlock,
} from '../features/weeklyPlanning/preview/weeklyPlanningPreviewBlocks';
import type { WeeklyPlanDraftBlock } from '../features/weeklyPlanning/types';
import { handleExplicitDialogTab, useDialogFocus } from '../hooks/useDialogFocus';
import { useExitMotion } from '../hooks/useExitMotion';
import type { Plan } from '../types/domain';
import { normalizeAiPlanningPreviewBlocks } from './aiPlanningPreviewPeriod';
import { AiPlanningPreviewDialog } from './AiPlanningPreviewDialog';
import { AiPlanningActualRecordsSection } from './AiPlanningActualRecordsSection';
import { AiPlanningAdviceReview } from './AiPlanningAdviceReview';
import { AiPlanningView as AiPlanningViewLegacy, type AiPlanningStarterCatalog } from './AiPlanningViewLegacy';
import './AiPlanningPreviewDialog.css';
import './AiPlanningPreviewDialogLayout.css';
import './AiPlanningPreviewBottomSheet.css';
import './AiPlanningCheckpointNotice.css';

interface AiPlanningViewProps {
  application: WeeklyPlanningApplication;
  userId: string;
  selectedDate: string;
  plans: Plan[];
  active?: boolean;
  starterCatalog?: AiPlanningStarterCatalog;
  starterSuggestionsEnabled?: boolean;
  onOpenConversationSyncSettings?: () => void;
}

const EMPTY_ACTUAL_RECORDS: NonNullable<AiPlanningViewProps['application']['pendingActualRecords']> = [];

export function AiPlanningView(props: AiPlanningViewProps) {
  return <OwnerScopedAiPlanningView key={props.userId} {...props} />;
}

function OwnerScopedAiPlanningView(props: AiPlanningViewProps) {
  const { application, userId, plans, active = true } = props;
  const { state, pendingDraftBlocks, approvalAvailability } = application;
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [entrySuppressed, setEntrySuppressed] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [actualError, setActualError] = useState('');
  const [isSavingActuals, setIsSavingActuals] = useState(false);
  // Repeated activations before React commits must not each start a save (state alone is stale in that window).
  const actualSaveInFlight = useRef(false);
  const actualRecords = application.pendingActualRecords ?? EMPTY_ACTUAL_RECORDS;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const cancellationEpoch = useRef(0);
  const presentationActive = useRef(active);
  useLayoutEffect(() => { presentationActive.current = active; return () => { presentationActive.current = false; }; }, [active]);
  const { isExiting: isPreviewClosing, requestExit: requestClosePreview } =
    useExitMotion(() => setIsPreviewOpen(false));
  const previewCandidates = state.previewCandidates ?? [];
  // Candidate arrays are immutable application snapshots. Consume that exact
  // preview synchronously: React may not commit between repeated activations.
  const promotedPreviews = useRef(new WeakSet<NonNullable<typeof state.previewCandidates>>());
  const localPreviewBlocks = useMemo(
    () =>
      createWeeklyPlanningPreviewBlocks(previewCandidates).map((block) =>
        createWeeklyPlanningPreviewDisplayBlock(block, userId),
      ),
    [previewCandidates, userId],
  );
  const hasLocalPreview = localPreviewBlocks.length > 0;
  const allPreviewBlocks = useMemo(
    () =>
      normalizeAiPlanningPreviewBlocks(
        hasLocalPreview ? localPreviewBlocks : pendingDraftBlocks,
      ),
    [hasLocalPreview, localPreviewBlocks, pendingDraftBlocks],
  );
  const isBusy = Boolean(state.pendingTurn || state.pendingApproval || application.chat.requiresInitialization);
  const showingPreview = active && isPreviewOpen && (allPreviewBlocks.length > 0 || actualRecords.length > 0);
  const { dialogRef: actualConfirmationRef } = useDialogFocus<HTMLElement>(
    showingPreview && allPreviewBlocks.length === 0,
    requestClosePreview,
  );

  useLayoutEffect(() => {
    if (!active) {
      setIsPreviewOpen(false);
      setEntrySuppressed(false);
    }
  }, [active]);

  useLayoutEffect(() => {
    if (!showingPreview) return;
    const conversation = shellRef.current?.querySelector<HTMLElement>(
      '.ai-planning-conversation',
    );
    if (!conversation) return;

    const root = document.documentElement;
    const body = document.body;
    const lockedConversationScrollTop = conversation.scrollTop;
    const lockedWindowScrollX = window.scrollX;
    const lockedWindowScrollY = window.scrollY;
    const previousRootOverflow = root.style.overflow;
    const previousRootOverscrollBehavior = root.style.overscrollBehavior;
    const previousBodyOverflow = body.style.overflow;
    const previousBodyOverscrollBehavior = body.style.overscrollBehavior;
    const previousBodyPosition = body.style.position;
    const previousBodyTop = body.style.top;
    const previousBodyLeft = body.style.left;
    const previousBodyRight = body.style.right;
    const previousBodyWidth = body.style.width;

    const keepBackgroundScrollPinned = () => {
      if (conversation.scrollTop !== lockedConversationScrollTop) {
        conversation.scrollTop = lockedConversationScrollTop;
      }
    };

    root.style.overflow = 'hidden';
    root.style.overscrollBehavior = 'none';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';
    body.style.position = 'fixed';
    body.style.top = `-${lockedWindowScrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';

    keepBackgroundScrollPinned();
    conversation.addEventListener('scroll', keepBackgroundScrollPinned, { passive: true });
    return () => {
      conversation.removeEventListener('scroll', keepBackgroundScrollPinned);
      root.style.overflow = previousRootOverflow;
      root.style.overscrollBehavior = previousRootOverscrollBehavior;
      body.style.overflow = previousBodyOverflow;
      body.style.overscrollBehavior = previousBodyOverscrollBehavior;
      body.style.position = previousBodyPosition;
      body.style.top = previousBodyTop;
      body.style.left = previousBodyLeft;
      body.style.right = previousBodyRight;
      body.style.width = previousBodyWidth;
      window.scrollTo(lockedWindowScrollX, lockedWindowScrollY);
    };
  }, [showingPreview]);

  function persistActiveChatSnapshot() {
    return application.chat.checkpoint();
  }

  function handleLegacySurfaceClickCapture(event: ReactMouseEvent<HTMLDivElement>) {
    if (!presentationActive.current) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.ai-planning-chat-menu-button') || target.closest('.ai-planning-preview-button')) {
      // The overlay changes this route's fade duration to zero. Complete its
      // current entry first, so a quick close cannot restore an unfinished fade.
      const view = shellRef.current?.querySelector<HTMLElement>('.ai-planning-view');
      for (const animation of view?.getAnimations?.() ?? []) {
        if ('animationName' in animation && animation.animationName === 'ui-surface-fade' && animation.playState === 'running') {
          animation.finish();
        }
      }
      setEntrySuppressed(true);
    }
    const trigger = target.closest('.ai-planning-preview-button');
    if (!trigger) return;

    event.preventDefault();
    event.stopPropagation();
    setPreviewError('');
    setIsPreviewOpen(true);
  }

  function removePreviewBlock(blockId: string) {
    if (!presentationActive.current || isBusy) return;
    if (hasLocalPreview) {
      application.removePreviewCandidate(blockId);
    } else {
      application.removeDraftBlock(blockId);
    }
    // The application dispatch updates its authoritative state ref synchronously.
    // Persist before the deletion can close the dialog or navigation discards a
    // queued frame; otherwise chat restoration can revive the removed block.
    persistActiveChatSnapshot();
  }

  function promotePreview(editedPreviewBlocks: WeeklyPlanDraftBlock[]) {
    if (!presentationActive.current || isBusy || previewCandidates.length === 0 ||
      editedPreviewBlocks.length === 0 || promotedPreviews.current.has(previewCandidates)) return;
    const blockIds = new Set(editedPreviewBlocks.map((block) => block.id));
    const candidates = previewCandidates.filter((candidate) =>
      blockIds.has(candidate.stableKey),
    );
    const generatedBlocks = createWeeklyDraftBlocksFromPreviewCandidates({
      candidates,
      userId,
      createdAt: new Date().toISOString(),
    });
    if (generatedBlocks.length === 0) return;

    const { blocks } = applyEditedPreviewPositions(
      generatedBlocks,
      editedPreviewBlocks,
    );
    if (pendingDraftBlocks.length > 0) {
      application.clearDraftBlocks();
    }
    // Mark the preview consumed only once the application accepted it; a
    // rejected promotion (pending turn, open repair question) stays retryable.
    if (application.createDraftBlocks(blocks)) promotedPreviews.current.add(previewCandidates);
    persistActiveChatSnapshot();
  }

  async function saveDrafts(editedPreviewBlocks: WeeklyPlanDraftBlock[]) {
    if (
      !presentationActive.current || pendingDraftBlocks.length === 0 ||
      approvalAvailability.kind !== 'eligible'
    ) {
      return;
    }

    setPreviewError('');
    try {
      const edited = applyEditedPreviewPositions(
        pendingDraftBlocks,
        editedPreviewBlocks,
      );
      if (edited.changed) {
        application.clearDraftBlocks();
        application.createDraftBlocks(edited.blocks);
      }
      await application.approveDraftBlocks();
      persistActiveChatSnapshot();
      requestClosePreview();
    } catch (error) {
      setPreviewError(
        error instanceof Error ? error.message : '週間計画を保存できませんでした。',
      );
      persistActiveChatSnapshot();
    }
  }

  async function saveActualRecords() {
    if (!presentationActive.current || isBusy || actualSaveInFlight.current || actualRecords.length === 0 || !application.approveActualRecords) return;
    actualSaveInFlight.current = true;
    setActualError('');
    setIsSavingActuals(true);
    try {
      await application.approveActualRecords();
    } catch (error) {
      // Every record stays pending, so the same button retries the whole batch.
      setActualError(error instanceof Error ? error.message : '学習実績を保存できませんでした。保存はされていません。');
    } finally {
      actualSaveInFlight.current = false;
      setIsSavingActuals(false);
      persistActiveChatSnapshot();
    }
  }

  const actualRecordsSection = (
    <AiPlanningActualRecordsSection
      records={actualRecords}
      isSaving={isSavingActuals}
      disabled={isBusy || !application.approveActualRecords}
      error={actualError}
      onSave={() => void saveActualRecords()}
    />
  );

  function closePreviewForAdjustment() {
    requestClosePreview();
  }

  function cancelPendingTurn() {
    if (!presentationActive.current || !state.pendingTurn) return;
    const cancelled = application.cancelTurn();
    if (cancelled) {
      cancellationEpoch.current += 1;
      persistActiveChatSnapshot();
    }
  }

  const localCheckpointNotice = application.chat.result?.status === 'blocked' ? (
    <div className="ai-planning-error ai-planning-checkpoint-notice" role="alert">
      {application.chat.requiresInitialization
        ? '保存済みチャットを読み込めません。保存データは変更していません。再試行してください。'
        : application.chat.result.reason === 'target-unavailable'
          ? 'このチャットの保存データを開けません。今の会話は変更していません。'
          : 'チャットの保存を完了できませんでした。今の内容は保持しています。画面を閉じずに再試行してください。'}
      {application.chat.dirty || application.chat.requiresInitialization ? (
        <button type="button" aria-label="チャットの保存を再試行" onClick={() => application.chat.retry()}>
          {application.chat.requiresInitialization ? '読み込みを再試行' : '保存を再試行'}
        </button>
      ) : null}
      {application.chat.canStartWithoutRestoring ? (
        <button type="button" aria-label="読み込めないチャットを残して新規作成" onClick={() => {
          if (window.confirm('今表示している未保存内容は引き継がれません。読み込めなかった保存済みチャットは残して、新しいチャットを開始しますか？')) {
            application.chat.startWithoutRestoring();
          }
        }}>
          保存済みチャットを残して新しく開始
        </button>
      ) : null}
    </div>
  ) : null;

  const sync = application.conversationSync;
  // Keep ordinary sync status and management out of the composer. Only
  // explain a blocked action or a risk to the current conversation here.
  // Dirty memory also marks a normal in-progress local write. A warning
  // should only claim a save problem once the controller reports a failure.
  const syncSaveFailed = sync?.unpersisted && (sync.status === 'error' || sync.status === 'offline'
    || (sync.status === 'paused' && Boolean(sync.message)));
  const syncAttention = syncSaveFailed
    ? '会話の変更を保存できていません。画面を閉じずに同期の設定を確認してください。'
    : sync?.status === 'conflict' ? '別の端末で会話が変更されました。同期の設定で続ける内容を選んでください。'
    : sync?.status === 'locked' ? '別のタブでこの会話を開いています。そのタブを閉じて、同期の設定から再試行してください。'
    : sync?.status === 'error' ? (sync.message || '会話を同期できませんでした。同期の設定から再試行してください。')
    : null;
  const syncAttentionNotice = syncAttention ? (
    <div className="ai-planning-error ai-planning-checkpoint-notice" role="alert">
      {syncAttention}
      {props.onOpenConversationSyncSettings ? (
        <button type="button" onClick={event => {
          // Safari does not focus pointer-activated buttons; settings Back
          // should restore this specific shortcut when it is still present.
          event.currentTarget.focus({ preventScroll: true });
          props.onOpenConversationSyncSettings?.();
        }}>同期の設定を開く</button>
      ) : null}
    </div>
  ) : null;
  const checkpointNotice = localCheckpointNotice || syncAttentionNotice
    ? <>{localCheckpointNotice}{syncAttentionNotice}</>
    : null;
  const adviceReview = application.pendingAdvice && application.reviewAdvice ? (
    <AiPlanningAdviceReview advice={application.pendingAdvice} disabled={isBusy}
      onReview={(action, optionIndex) => { if (presentationActive.current && !isBusy) void application.reviewAdvice?.(action, optionIndex); }} />
  ) : null;

  return (
    <div
      ref={shellRef}
      hidden={!active}
      data-planner-week-start={state.weekStartDate}
      data-conversation-sync-state={sync?.status}
      className={`ai-planning-view-shell-v2 ${[showingPreview && 'is-preview-open', entrySuppressed && 'is-entry-suppressed'].filter(Boolean).join(' ')}`}
      onClickCapture={handleLegacySurfaceClickCapture}
    >
      <AiPlanningViewLegacy
        {...props}
        cancellationEpoch={cancellationEpoch}
        onCancelPendingTurn={cancelPendingTurn}
        checkpointNotice={showingPreview ? null : <>{adviceReview}{checkpointNotice}</>}
      />
      {showingPreview ? (
        <div
          className={`ai-planning-preview-motion ${isPreviewClosing ? 'is-closing' : 'is-open'}`}
        >
          {allPreviewBlocks.length === 0 ? (
            <div className="ai-planning-preview-overlay ai-planning-preview-overlay-v2" onClick={() => requestClosePreview()}>
              <section
                className="ai-planning-preview-modal ai-planning-preview-dialog-v2"
                ref={actualConfirmationRef}
                role="dialog"
                aria-modal="true"
                aria-label="仮実績の確認"
                tabIndex={-1}
                onKeyDown={handleExplicitDialogTab}
                onClick={(event) => event.stopPropagation()}
              >
                <header className="ai-planning-preview-header">
                  <button type="button" onClick={() => requestClosePreview()}>閉じる</button>
                  <div><h2>仮実績の確認</h2></div>
                </header>
                {actualRecordsSection}
              </section>
            </div>
          ) : (
          <AiPlanningPreviewDialog
            actualRecordsSection={actualRecordsSection}
            blocks={allPreviewBlocks}
            plans={plans}
            error={previewError}
            checkpointNotice={checkpointNotice}
            hasLocalPreview={hasLocalPreview}
            isBusy={isBusy}
            isSaving={Boolean(state.pendingApproval)}
            canSave={approvalAvailability.kind === 'eligible'}
            onClose={() => requestClosePreview()}
            onAdjust={closePreviewForAdjustment}
            onRemove={removePreviewBlock}
            onPromote={promotePreview}
            onSave={(blocks) => void saveDrafts(blocks)}
          />
          )}
        </div>
      ) : null}
    </div>
  );
}
