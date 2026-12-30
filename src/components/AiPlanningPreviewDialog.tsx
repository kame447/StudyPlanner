import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import type { WeeklyPlanDraftBlock } from '../features/weeklyPlanning/types';
import { useDataChangeMotion } from '../hooks/useDataChangeMotion';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTimelineDragController } from '../hooks/useTimelineDragController';
import { useUndoRedoHistory } from '../hooks/useUndoRedoHistory';
import {
  minutesBetween,
  minutesFromTime,
  parseTimeToMinutes,
  sortByDateTime,
} from '../lib/date';
import { getEntryDurationMinutes } from '../lib/entryTimeRange';
import type { WeekPlanMoveTarget } from '../lib/weekPlanDrag';
import { buildLanes, type WeekViewLane } from '../lib/weekViewLayout';
import type { Plan } from '../types/domain';
import { DragUndoRedoControls } from './DragUndoRedoControls';
import { TimelineDragOverlay } from './TimelineDragOverlay';
import { WeeklyPlanningAllocationSummary } from './WeeklyPlanningAllocationSummary';
import {
  buildAiPlanningPreviewDatePages,
  clampAiPlanningPreviewPageIndex,
  getAiPlanningPreviewDateRange,
} from './aiPlanningPreviewPeriod';
import { INITIAL_PREVIEW_PROPOSAL, nextPreviewProposal } from './aiPlanningPreviewIdentity';

interface AiPlanningPreviewDialogProps {
  blocks: WeeklyPlanDraftBlock[];
  plans: Plan[];
  error: string;
  checkpointNotice?: ReactNode;
  hasLocalPreview: boolean;
  isBusy: boolean;
  isSaving: boolean;
  canSave: boolean;
  onClose: () => void;
  onAdjust: () => void;
  onRemove: (blockId: string) => void;
  onPromote: (blocks: WeeklyPlanDraftBlock[]) => void;
  onSave: (blocks: WeeklyPlanDraftBlock[]) => void;
  /** Study records to confirm, a section of their own that never shares the plan's save button (#973). */
  actualRecordsSection?: ReactNode;
}

interface PreviewGroup {
  date: string;
  blocks: Array<WeeklyPlanDraftBlock & WeekViewLane>;
  existingPlans: Array<Plan & WeekViewLane & { layoutEndTime: string }>;
}

function existingPlanLayoutEndTime(plan: Plan): string {
  if (plan.classTemplateId || plan.sourceType === 'timetable') return plan.endTime;
  const duration = getEntryDurationMinutes(plan.startTime, plan.endTime);
  return duration > 0 && minutesFromTime(plan.startTime) + duration > MINUTES_PER_DAY
    ? '24:00'
    : plan.endTime;
}

function previewGroupForDate(date: string, blocks: WeeklyPlanDraftBlock[], plans: Plan[]): PreviewGroup {
  const entries = buildLanes([
    ...blocks.filter(block => block.date === date).map(block => ({ ...block, previewKind: 'draft' as const })),
    ...sortByDateTime(plans.filter(plan => plan.date === date)).map(plan => ({
      plan,
      previewKind: 'existing' as const,
      startTime: plan.startTime,
      endTime: existingPlanLayoutEndTime(plan),
    })),
  ]);
  return { date,
    blocks: entries.filter(entry => entry.previewKind === 'draft'),
    // Keep saved clocks and identity; only the preview layout uses the clipped end.
    existingPlans: entries.filter(entry => entry.previewKind === 'existing')
      .map(({ plan, endTime: layoutEndTime, lane, laneCount }) => ({ ...plan, layoutEndTime, lane, laneCount })),
  };
}

interface PreviewActionPress {
  blockId: string;
  inputKind: 'pointer' | 'touch';
  startX: number;
  startY: number;
  startedAt: number;
  moved: boolean;
  timerId: number | null;
}

const HOURS = Array.from({ length: 25 }, (_, hour) => hour);
const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
const MINUTES_PER_DAY = 24 * 60;
const DAY_DETAIL_HOUR_HEIGHT = 38;
const PREVIEW_ACTION_LONG_PRESS_MS = 240;
const PREVIEW_ACTION_MOVE_TOLERANCE_PX = 9;

function formatDateLabel(date: string): string {
  const value = new Date(`${date}T00:00:00`);
  return `${value.getMonth() + 1}/${value.getDate()} ${WEEKDAY_LABELS[value.getDay()] ?? ''}`;
}

function toneClass(block: WeeklyPlanDraftBlock): string {
  const key = (block.label || block.subject || block.title || block.id).trim();
  const index =
    Array.from(key).reduce((sum, character) => sum + character.charCodeAt(0), 0) % 8;
  return `weekly-draft-tone-${index + 1}`;
}

function overviewMarkerStyle(hour: number): CSSProperties {
  return { top: `${(hour / 24) * 100}%` };
}

function previewLaneStyle(entry?: WeekViewLane): CSSProperties {
  if (!entry || entry.laneCount === 1) return {};
  const laneWidth = 100 / entry.laneCount;
  return { left: `calc(${entry.lane * laneWidth}% + 2px)`, width: `calc(${laneWidth}% - 4px)`,
    right: 'auto', minWidth: 0 };
}

function overviewBlockStyle(startTime: string, endTime: string, entry?: WeekViewLane): CSSProperties {
  const start = Math.max(0, minutesFromTime(startTime));
  const end = Math.min(MINUTES_PER_DAY, parseTimeToMinutes(endTime, 'end'));
  const duration = Math.max(end - start, 1);
  return {
    top: `${(start / MINUTES_PER_DAY) * 100}%`,
    height: `max(${(duration / MINUTES_PER_DAY) * 100}%, 12px)`,
    ...previewLaneStyle(entry),
  };
}

function detailMarkerStyle(hour: number): CSSProperties {
  return { top: `${hour * DAY_DETAIL_HOUR_HEIGHT}px` };
}

function detailBlockStyle(startTime: string, endTime: string, entry?: WeekViewLane): CSSProperties {
  const start = Math.max(0, minutesFromTime(startTime));
  const end = Math.min(MINUTES_PER_DAY, parseTimeToMinutes(endTime, 'end'));
  const duration = Math.max(end - start, 1);
  return {
    top: `${(start / 60) * DAY_DETAIL_HOUR_HEIGHT}px`,
    height: `${Math.max((duration / 60) * DAY_DETAIL_HOUR_HEIGHT, 24)}px`,
    ...previewLaneStyle(entry),
  };
}

function activateByKeyboard(event: KeyboardEvent<HTMLElement>, action: () => void) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
}

export function AiPlanningPreviewDialog({
  blocks,
  plans,
  error,
  checkpointNotice,
  hasLocalPreview,
  isBusy,
  isSaving,
  canSave,
  onClose,
  onAdjust,
  onRemove,
  onPromote,
  onSave,
  actualRecordsSection,
}: AiPlanningPreviewDialogProps) {
  const [mode, setMode] = useState<'overview' | 'day'>('overview');
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedDate, setSelectedDate] = useState('');
  const [editableBlocks, setEditableBlocks] = useState<WeeklyPlanDraftBlock[]>(blocks);
  const [activeActionBlockId, setActiveActionBlockId] = useState<string | null>(null);
  const actionPressRef = useRef<PreviewActionPress | null>(null);
  const moveHistory = useUndoRedoHistory<string, WeekPlanMoveTarget>();
  const previewBodyRef = useRef<HTMLDivElement | null>(null);
  // Initial focus, Escape, Tab containment and focus return, as for the other dialogs.
  const { dialogRef } = useDialogFocus<HTMLElement>(true, onClose);
  // Promotion disables the focused promote button; keep keyboard focus inside the
  // dialog on an inert target instead of moving it to Save (#751).
  const promoteHadFocus = useRef(false);
  useEffect(() => {
    if (hasLocalPreview || !promoteHadFocus.current) return;
    promoteHadFocus.current = false;
    dialogRef.current?.focus({ preventScroll: true });
  }, [hasLocalPreview]);
  const previewIdentity = useRef(INITIAL_PREVIEW_PROPOSAL);
  const sourceSignature = useMemo(
    () =>
      blocks
        .map(
          (block) =>
            `${block.id}:${block.date}:${block.startTime}:${block.endTime}:${block.updatedAt}`,
        )
        .join('|'),
    [blocks],
  );
  // Follows the blocks actually shown, so a new proposal's view and its rows
  // change in the same commit (the shown blocks catch up with `blocks` one
  // commit later).
  const previewGeneration = useMemo(() => {
    previewIdentity.current = nextPreviewProposal(previewIdentity.current, editableBlocks.map((block) => block.id));
    return previewIdentity.current.generation;
  }, [editableBlocks]);
  const dateRange = useMemo(() => getAiPlanningPreviewDateRange(blocks), [blocks]);
  const datePages = useMemo(() => buildAiPlanningPreviewDatePages(blocks), [blocks]);
  const activePageIndex = clampAiPlanningPreviewPageIndex(pageIndex, datePages.length);
  const pageDates = datePages[activePageIndex] ?? [];
  const allDates = useMemo(() => datePages.flat(), [datePages]);
  const selectedDateIndex = selectedDate ? allDates.indexOf(selectedDate) : -1;
  const totalMinutes = useMemo(
    () =>
      editableBlocks.reduce(
        (sum, block) => sum + minutesBetween(block.startTime, block.endTime),
        0,
      ),
    [editableBlocks],
  );
  const groups = useMemo<PreviewGroup[]>(
    () =>
      pageDates.map(date => previewGroupForDate(date, editableBlocks, plans)),
    [editableBlocks, pageDates, plans],
  );
  const selectedGroup = useMemo<PreviewGroup | null>(() => {
    if (!selectedDate) return null;
    return previewGroupForDate(selectedDate, editableBlocks, plans);
  }, [editableBlocks, plans, selectedDate]);
  const activeActionBlock = useMemo(
    () =>
      activeActionBlockId
        ? editableBlocks.find((block) => block.id === activeActionBlockId) ?? null
        : null,
    [activeActionBlockId, editableBlocks],
  );
  const overviewGridStyle = {
    gridTemplateColumns: `46px repeat(${Math.max(groups.length, 1)}, minmax(0, 1fr))`,
  } satisfies CSSProperties;
  const detailTimelineHeight = 24 * DAY_DETAIL_HOUR_HEIGHT;
  // Moving, restoring (undo/redo) or excluding a proposed block is explained
  // in place: the block lands at its new time, and the day counts update.
  // Paging, switching overview/day and a new proposal only show the view.
  useDataChangeMotion(
    previewBodyRef,
    `${mode}:${activePageIndex}:${mode === 'day' ? selectedDate : ''}:${previewGeneration}`,
    [editableBlocks, plans],
  );

  function clearActionPress() {
    const press = actionPressRef.current;
    if (press?.timerId !== null && press?.timerId !== undefined) {
      window.clearTimeout(press.timerId);
    }
    actionPressRef.current = null;
  }

  function startActionPress(
    blockId: string,
    inputKind: PreviewActionPress['inputKind'],
    x: number,
    y: number,
    revealWhileHeld: boolean,
  ) {
    clearActionPress();
    const press: PreviewActionPress = {
      blockId,
      inputKind,
      startX: x,
      startY: y,
      startedAt: Date.now(),
      moved: false,
      timerId: null,
    };
    actionPressRef.current = press;

    if (!revealWhileHeld) return;
    press.timerId = window.setTimeout(() => {
      if (actionPressRef.current !== press || press.moved) return;
      setActiveActionBlockId(blockId);
    }, PREVIEW_ACTION_LONG_PRESS_MS);
  }

  function updateActionPress(x: number, y: number) {
    const press = actionPressRef.current;
    if (!press || press.moved) return;
    if (
      Math.hypot(x - press.startX, y - press.startY) <=
      PREVIEW_ACTION_MOVE_TOLERANCE_PX
    ) {
      return;
    }

    press.moved = true;
    if (press.timerId !== null) {
      window.clearTimeout(press.timerId);
      press.timerId = null;
    }
    if (activeActionBlockId === press.blockId) {
      setActiveActionBlockId(null);
    }
  }

  function finishTouchActionPress(blockId: string): boolean {
    const press = actionPressRef.current;
    const shouldReveal =
      press?.inputKind === 'touch' &&
      press.blockId === blockId &&
      !press.moved &&
      Date.now() - press.startedAt >= PREVIEW_ACTION_LONG_PRESS_MS;
    clearActionPress();
    return shouldReveal;
  }

  function applyBlockTarget(blockId: string, target: WeekPlanMoveTarget) {
    const updatedAt = new Date().toISOString();
    setEditableBlocks((current) =>
      current.map((block) =>
        block.id === blockId
          ? {
              ...block,
              date: target.date,
              startTime: target.startTime,
              endTime: target.endTime,
              userEdited: true,
              updatedAt,
            }
          : block,
      ),
    );
  }

  const dragController = useTimelineDragController<WeeklyPlanDraftBlock>({
    onCommit: (descriptor, before, after) => {
      applyBlockTarget(descriptor.item.id, after);
      moveHistory.record({
        key: descriptor.item.id,
        before,
        after,
      });
    },
    deferTouchDragUntilMoveAfterLongPress: true,
  });

  useEffect(() => {
    setEditableBlocks(blocks);
    moveHistory.clear();
    setMode('overview');
    setPageIndex(0);
    setSelectedDate('');
    setActiveActionBlockId(null);
    clearActionPress();
  }, [sourceSignature]);

  useEffect(
    () => () => {
      const press = actionPressRef.current;
      if (press?.timerId !== null && press?.timerId !== undefined) {
        window.clearTimeout(press.timerId);
      }
    },
    [],
  );

  function openDay(date: string) {
    setSelectedDate(date);
    const nextPageIndex = datePages.findIndex((page) => page.includes(date));
    if (nextPageIndex >= 0) setPageIndex(nextPageIndex);
    setMode('day');
  }

  function chooseDayMode() {
    if (selectedDate && allDates.includes(selectedDate)) {
      setMode('day');
      return;
    }
    const firstDate = pageDates[0] ?? allDates[0];
    if (firstDate) openDay(firstDate);
  }

  function moveDay(offset: number) {
    if (selectedDateIndex < 0) return;
    const nextDate = allDates[selectedDateIndex + offset];
    if (!nextDate) return;
    openDay(nextDate);
  }

  function handleUndoMove() {
    void moveHistory.undo((entry, target) => applyBlockTarget(entry.key, target));
  }

  function handleRedoMove() {
    void moveHistory.redo((entry, target) => applyBlockTarget(entry.key, target));
  }

  return (
    <>
      <div className="ai-planning-preview-overlay ai-planning-preview-overlay-v2" onClick={onClose}>
        <section
          ref={dialogRef}
          tabIndex={-1}
          className="ai-planning-preview-modal ai-planning-preview-dialog-v2"
          role="dialog"
          aria-modal="true"
          aria-label="計画プレビュー"
          onClick={(event) => event.stopPropagation()}
          onPointerDownCapture={(event) => {
            if (!activeActionBlockId) return;
            const target = event.target as HTMLElement;
            const actionBlock = target.closest<HTMLElement>('[data-ai-preview-action-block]');
            if (actionBlock?.dataset.aiPreviewActionBlock === activeActionBlockId) return;
            setActiveActionBlockId(null);
          }}
        >
          <header className="ai-planning-preview-header">
            <button type="button" onClick={onClose}>
              <X size={18} aria-hidden="true" />閉じる
            </button>
            <div>
              <h2>計画プレビュー</h2>
              <p>
                {dateRange
                  ? `${formatDateLabel(dateRange.startDate)} - ${formatDateLabel(dateRange.endDate)}`
                  : '-'}
              </p>
            </div>
            <span>{editableBlocks.length}件</span>
          </header>

          <div className="ai-planning-preview-mode-tabs" role="tablist" aria-label="計画プレビュー表示">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'overview'}
              className={mode === 'overview' ? 'active' : ''}
              onClick={() => setMode('overview')}
            >
              全体
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'day'}
              className={mode === 'day' ? 'active' : ''}
              onClick={chooseDayMode}
              disabled={allDates.length === 0}
            >
              日別
            </button>
          </div>

          {mode === 'overview' ? (
            <>
              <div className="ai-planning-preview-period-nav" aria-label="計画期間の表示範囲">
                <button
                  type="button"
                  aria-label="前の期間を表示"
                  disabled={activePageIndex <= 0}
                  onClick={() =>
                    setPageIndex((current) =>
                      clampAiPlanningPreviewPageIndex(current - 1, datePages.length),
                    )
                  }
                >
                  <ChevronLeft size={18} aria-hidden="true" />
                  <span>前の7日</span>
                </button>
                <div>
                  <strong>
                    {pageDates.length > 0
                      ? `${formatDateLabel(pageDates[0]!)} - ${formatDateLabel(pageDates[pageDates.length - 1]!)}`
                      : '-'}
                  </strong>
                  <small>{datePages.length > 0 ? `${activePageIndex + 1} / ${datePages.length}` : '0 / 0'}</small>
                </div>
                <button
                  type="button"
                  aria-label="次の期間を表示"
                  disabled={activePageIndex >= datePages.length - 1}
                  onClick={() =>
                    setPageIndex((current) =>
                      clampAiPlanningPreviewPageIndex(current + 1, datePages.length),
                    )
                  }
                >
                  <span>次の7日</span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              </div>

              <p className="ai-planning-preview-hint">予定を長押しすると下の操作バーから除外できます。長押ししたまま動かすと日時を調整できます。日付をタップすると日別表示します。</p>

              <div className="ai-planning-preview-scroll ai-planning-preview-overview-scroll">
                <div ref={previewBodyRef} className="ai-planning-week-grid ai-planning-preview-overview-grid">
                  <div className="ai-planning-week-header" style={overviewGridStyle}>
                    <span>時間</span>
                    {groups.map((group) => (
                      <div
                        key={group.date}
                        role="button"
                        tabIndex={0}
                        aria-label={`${formatDateLabel(group.date)}を日別表示`}
                        onClick={() => openDay(group.date)}
                        onKeyDown={(event) => activateByKeyboard(event, () => openDay(group.date))}
                      >
                        <strong>{formatDateLabel(group.date)}</strong>
                        <small data-motion-key={`count:${group.date}`} data-motion-signature={String(group.blocks.length)}>
                          {group.blocks.length}件
                        </small>
                      </div>
                    ))}
                  </div>
                  <div className="ai-planning-week-body ai-planning-preview-overview-body" style={overviewGridStyle}>
                    <div className="ai-planning-time-axis" aria-hidden="true">
                      {HOURS.map((hour) => (
                        <span key={hour} style={overviewMarkerStyle(hour)}>
                          {String(hour).padStart(2, '0')}:00
                        </span>
                      ))}
                    </div>
                    {groups.map((group) => {
                      const targetGhost =
                        dragController.dragVisual?.target.date === group.date
                          ? dragController.dragVisual
                          : null;

                      return (
                        <div
                          className="ai-planning-day-column ai-planning-preview-overview-day"
                          key={group.date}
                          role="button"
                          tabIndex={0}
                          aria-label={`${formatDateLabel(group.date)}の予定を日別表示`}
                          onClick={() => openDay(group.date)}
                          onKeyDown={(event) => activateByKeyboard(event, () => openDay(group.date))}
                        >
                          {HOURS.map((hour) => (
                            <span
                              className="ai-planning-hour-line"
                              key={hour}
                              style={overviewMarkerStyle(hour)}
                            />
                          ))}
                          {targetGhost ? (
                            <span
                              className={`schedule-week-drop-ghost ${targetGhost.toneClass}`}
                              style={overviewBlockStyle(
                                targetGhost.target.startTime,
                                targetGhost.target.endTime,
                              )}
                              aria-hidden="true"
                            >
                              <strong>{targetGhost.title}</strong>
                              <small>
                                {targetGhost.target.startTime}-{targetGhost.target.endTime}
                              </small>
                            </span>
                          ) : null}
                          {group.existingPlans.map((plan) => (
                            <div
                              className="ai-planning-existing-block ai-planning-preview-overview-block"
                              key={plan.id}
                              data-motion-key={`plan:${plan.id}`}
                              data-motion-signature={`${plan.startTime}-${plan.endTime} ${plan.title}`}
                              style={overviewBlockStyle(plan.startTime, plan.layoutEndTime, plan)}
                              title={`${plan.title} ${plan.startTime}-${plan.endTime}`}
                            >
                              <strong>{plan.title}</strong>
                              <small>{plan.startTime}-{plan.endTime}</small>
                            </div>
                          ))}
                          {group.blocks.map((block) => {
                            const dragDescriptor = !isBusy
                              ? {
                                  key: `overview:${block.id}`,
                                  item: block,
                                  title: block.title,
                                  toneClass: toneClass(block),
                                  original: {
                                    date: block.date,
                                    startTime: block.startTime,
                                    endTime: block.endTime,
                                  },
                                  dates: pageDates,
                                  allowDateChange: true,
                                  dayColumnSelector: '.ai-planning-preview-overview-day',
                                  scrollSelector: '.ai-planning-preview-overview-scroll',
                                }
                              : null;
                            const isActionActive = activeActionBlockId === block.id;

                            return (
                              <div
                                className={[
                                  'ai-planning-draft-block',
                                  'ai-planning-preview-overview-block',
                                  toneClass(block),
                                  dragDescriptor ? 'schedule-week-plan-button' : '',
                                  dragController.isDragging(`overview:${block.id}`)
                                    ? 'is-drag-source'
                                    : '',
                                  isActionActive ? 'is-action-active' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                data-ai-preview-action-block={block.id}
                                data-motion-key={`block:${block.id}`}
                                data-motion-signature={`${block.date} ${block.startTime}-${block.endTime} ${block.title}`}
                                key={block.id}
                                style={{
                                  ...overviewBlockStyle(block.startTime, block.endTime, block),
                                  pointerEvents: dragDescriptor ? 'auto' : 'none',
                                  overflow: 'hidden',
                                  zIndex: isActionActive ? 6 : undefined,
                                }}
                                title={`${block.title} ${block.startTime}-${block.endTime}`}
                                aria-label={`${block.title} ${block.startTime}から${block.endTime}。長押しで操作、長押しして動かすと移動`}
                                onClick={(event) => {
                                  if (!isActionActive && !dragController.shouldSuppressClick()) return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                }}
                                onPointerDown={
                                  dragDescriptor
                                    ? (event) => {
                                        if (
                                          event.pointerType !== 'touch' &&
                                          event.button === 0 &&
                                          event.isPrimary
                                        ) {
                                          startActionPress(
                                            block.id,
                                            'pointer',
                                            event.clientX,
                                            event.clientY,
                                            true,
                                          );
                                        }
                                        dragController.handlePointerDown(event, dragDescriptor);
                                      }
                                    : undefined
                                }
                                onPointerMove={
                                  dragDescriptor
                                    ? (event) => {
                                        if (event.pointerType !== 'touch') {
                                          updateActionPress(event.clientX, event.clientY);
                                        }
                                        dragController.handlePointerMove(event);
                                      }
                                    : undefined
                                }
                                onPointerUp={
                                  dragDescriptor
                                    ? (event) => {
                                        if (event.pointerType !== 'touch') clearActionPress();
                                        dragController.handlePointerUp(event);
                                      }
                                    : undefined
                                }
                                onPointerCancel={
                                  dragDescriptor
                                    ? () => {
                                        clearActionPress();
                                        dragController.handlePointerCancel();
                                      }
                                    : undefined
                                }
                                onTouchStart={
                                  dragDescriptor
                                    ? (event) => {
                                        const touch = event.touches[0];
                                        if (touch) {
                                          startActionPress(
                                            block.id,
                                            'touch',
                                            touch.clientX,
                                            touch.clientY,
                                            true,
                                          );
                                        }
                                        dragController.handleTouchStart(event, dragDescriptor);
                                      }
                                    : undefined
                                }
                                onTouchMove={
                                  dragDescriptor
                                    ? (event) => {
                                        const touch = event.touches[0];
                                        if (touch) updateActionPress(touch.clientX, touch.clientY);
                                        dragController.handleTouchMove(event);
                                      }
                                    : undefined
                                }
                                onTouchEnd={
                                  dragDescriptor
                                    ? (event) => {
                                        const shouldReveal = finishTouchActionPress(block.id);
                                        dragController.handleTouchEnd(event);
                                        if (shouldReveal) setActiveActionBlockId(block.id);
                                      }
                                    : undefined
                                }
                                onTouchCancel={
                                  dragDescriptor
                                    ? () => {
                                        clearActionPress();
                                        dragController.handleTouchCancel();
                                      }
                                    : undefined
                                }
                                onContextMenu={
                                  dragDescriptor ? (event) => event.preventDefault() : undefined
                                }
                              >
                                <strong>{block.title}</strong>
                                <small>{block.startTime}-{block.endTime}</small>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div ref={previewBodyRef} className="ai-planning-preview-day-detail">
              <div className="ai-planning-preview-day-nav">
                <button
                  type="button"
                  aria-label="前日を表示"
                  disabled={selectedDateIndex <= 0}
                  onClick={() => moveDay(-1)}
                >
                  <ChevronLeft size={18} aria-hidden="true" />前日
                </button>
                <div>
                  <strong>{selectedDate ? formatDateLabel(selectedDate) : '日別表示'}</strong>
                  <small
                    data-motion-key={`count:${selectedDate}`}
                    data-motion-signature={String(selectedGroup?.blocks.length ?? 0)}
                  >
                    {selectedGroup?.blocks.length ?? 0}件
                  </small>
                </div>
                <button
                  type="button"
                  aria-label="翌日を表示"
                  disabled={selectedDateIndex < 0 || selectedDateIndex >= allDates.length - 1}
                  onClick={() => moveDay(1)}
                >
                  翌日<ChevronRight size={18} aria-hidden="true" />
                </button>
              </div>

              <div className="ai-planning-preview-day-scroll">
                <div className="ai-planning-preview-day-grid">
                  <div className="ai-planning-preview-day-axis" style={{ height: `${detailTimelineHeight}px` }}>
                    {HOURS.map((hour) => (
                      <span key={hour} style={detailMarkerStyle(hour)}>
                        {String(hour).padStart(2, '0')}:00
                      </span>
                    ))}
                  </div>
                  <div className="ai-planning-preview-day-column-detail" style={{ height: `${detailTimelineHeight}px` }}>
                    {HOURS.map((hour) => (
                      <span
                        className="ai-planning-hour-line"
                        key={hour}
                        style={detailMarkerStyle(hour)}
                      />
                    ))}
                    {dragController.dragVisual &&
                    dragController.dragVisual.target.date === selectedDate ? (
                      <span
                        className={`schedule-week-drop-ghost ${dragController.dragVisual.toneClass}`}
                        style={{
                          ...detailBlockStyle(
                            dragController.dragVisual.target.startTime,
                            dragController.dragVisual.target.endTime,
                          ),
                          left: '4px',
                          width: 'calc(100% - 8px)',
                        }}
                        aria-hidden="true"
                      >
                        <strong>{dragController.dragVisual.title}</strong>
                        <small>
                          {dragController.dragVisual.target.startTime}-{dragController.dragVisual.target.endTime}
                        </small>
                      </span>
                    ) : null}
                    {selectedGroup?.existingPlans.map((plan) => (
                      <div
                        className="ai-planning-existing-block ai-planning-preview-detail-block"
                        key={plan.id}
                        data-motion-key={`plan:${plan.id}`}
                        data-motion-signature={`${plan.startTime}-${plan.endTime} ${plan.title}`}
                        style={detailBlockStyle(plan.startTime, plan.layoutEndTime, plan)}
                      >
                        <strong>{plan.title}</strong>
                        <small>{plan.startTime}-{plan.endTime}</small>
                      </div>
                    ))}
                    {selectedGroup?.blocks.map((block) => {
                      const dragDescriptor = !isBusy
                        ? {
                            key: `day:${block.id}`,
                            item: block,
                            title: block.title,
                            toneClass: toneClass(block),
                            original: {
                              date: block.date,
                              startTime: block.startTime,
                              endTime: block.endTime,
                            },
                            dates: [block.date],
                            allowDateChange: false,
                            dayColumnSelector: '.ai-planning-preview-day-column-detail',
                          }
                        : null;
                      const isActionActive = activeActionBlockId === block.id;

                      return (
                        <div
                          className={[
                            'ai-planning-draft-block',
                            'ai-planning-preview-detail-block',
                            toneClass(block),
                            dragDescriptor ? 'schedule-week-plan-button' : '',
                            dragController.isDragging(`day:${block.id}`)
                              ? 'is-drag-source'
                              : '',
                            isActionActive ? 'is-action-active' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-ai-preview-action-block={block.id}
                          data-motion-key={`block:${block.id}`}
                          data-motion-signature={`${block.date} ${block.startTime}-${block.endTime} ${block.title}`}
                          key={block.id}
                          style={detailBlockStyle(block.startTime, block.endTime, block)}
                          title={`${block.title} ${block.startTime}-${block.endTime}`}
                          aria-label={`${block.title} ${block.startTime}から${block.endTime}。長押しで操作、長押しして動かすと移動`}
                          onPointerDown={
                            dragDescriptor
                              ? (event) => {
                                  if (
                                    event.pointerType !== 'touch' &&
                                    event.button === 0 &&
                                    event.isPrimary
                                  ) {
                                    startActionPress(
                                      block.id,
                                      'pointer',
                                      event.clientX,
                                      event.clientY,
                                      true,
                                    );
                                  }
                                  dragController.handlePointerDown(event, dragDescriptor);
                                }
                              : undefined
                          }
                          onPointerMove={
                            dragDescriptor
                              ? (event) => {
                                  if (event.pointerType !== 'touch') {
                                    updateActionPress(event.clientX, event.clientY);
                                  }
                                  dragController.handlePointerMove(event);
                                }
                              : undefined
                          }
                          onPointerUp={
                            dragDescriptor
                              ? (event) => {
                                  if (event.pointerType !== 'touch') clearActionPress();
                                  dragController.handlePointerUp(event);
                                }
                              : undefined
                          }
                          onPointerCancel={
                            dragDescriptor
                              ? () => {
                                  clearActionPress();
                                  dragController.handlePointerCancel();
                                }
                              : undefined
                          }
                          onTouchStart={
                            dragDescriptor
                              ? (event) => {
                                  const touch = event.touches[0];
                                  if (touch) {
                                    startActionPress(
                                      block.id,
                                      'touch',
                                      touch.clientX,
                                      touch.clientY,
                                      true,
                                    );
                                  }
                                  dragController.handleTouchStart(event, dragDescriptor);
                                }
                              : undefined
                          }
                          onTouchMove={
                            dragDescriptor
                              ? (event) => {
                                  const touch = event.touches[0];
                                  if (touch) updateActionPress(touch.clientX, touch.clientY);
                                  dragController.handleTouchMove(event);
                                }
                              : undefined
                          }
                          onTouchEnd={
                            dragDescriptor
                              ? (event) => {
                                  const shouldReveal = finishTouchActionPress(block.id);
                                  dragController.handleTouchEnd(event);
                                  if (shouldReveal) setActiveActionBlockId(block.id);
                                }
                              : undefined
                          }
                          onTouchCancel={
                            dragDescriptor
                              ? () => {
                                  clearActionPress();
                                  dragController.handleTouchCancel();
                                }
                              : undefined
                          }
                          onContextMenu={
                            dragDescriptor ? (event) => event.preventDefault() : undefined
                          }
                        >
                          <strong>{block.title}</strong>
                          <small>{block.startTime}-{block.endTime}</small>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {actualRecordsSection}

          <div className="ai-planning-preview-total" aria-label="計画全体の集計">
            <span>全{editableBlocks.length}件</span>
            <span>合計 {Math.floor(totalMinutes / 60)}時間{totalMinutes % 60 > 0 ? `${totalMinutes % 60}分` : ''}</span>
            <WeeklyPlanningAllocationSummary blocks={editableBlocks} />
          </div>

          {error ? <p className="ai-planning-preview-error" role="alert">{error}</p> : null}

          <footer className="ai-planning-preview-actions">
            {checkpointNotice}
            {/* Save keeps its own row before and after promotion, so promoting
                neither shifts the layout nor puts Save under the pointer (#751). */}
            <button
              key="save"
              className="ai-planning-primary-action ai-planning-preview-save-action"
              type="button"
              disabled={hasLocalPreview || isBusy || !canSave}
              onClick={() => { if (!hasLocalPreview) onSave(editableBlocks); }}
            >
              {isSaving ? '保存中...' : 'この内容で保存'}
            </button>
            <button key="adjust" className="ai-planning-secondary-action" type="button" onClick={onAdjust}>
              さらに調整
            </button>
            {/* Keep the promotion target/focus in its own bottom-row slot.
                A second click/tap or held key must never become approval. */}
            <button
              key="promote"
              className="ai-planning-primary-action"
              type="button"
              disabled={isBusy || !hasLocalPreview}
              onClick={(event) => {
                if (!hasLocalPreview) return;
                promoteHadFocus.current = document.activeElement === event.currentTarget;
                onPromote(editableBlocks);
              }}
            >
              {hasLocalPreview ? 'この内容で仮予定にする' : '仮予定にしました'}
            </button>
          </footer>
        </section>
      </div>
      <TimelineDragOverlay visual={dragController.dragVisual} placement="preview" />
      <DragUndoRedoControls
        visible={moveHistory.hasHistory || Boolean(activeActionBlock)}
        canUndo={moveHistory.canUndo}
        canRedo={moveHistory.canRedo}
        isBusy={moveHistory.isBusy}
        placement="preview"
        ariaLabel="予定の編集操作"
        centerAction={
          activeActionBlock ? (
            <button
              className="drag-undo-redo-delete"
              type="button"
              aria-label={`${activeActionBlock.title}を計画から除外`}
              title="この予定を除外"
              disabled={isBusy}
              onClick={() => {
                const blockId = activeActionBlock.id;
                setActiveActionBlockId(null);
                onRemove(blockId);
              }}
            >
              <Trash2 size={20} strokeWidth={2.2} aria-hidden="true" />
            </button>
          ) : null
        }
        onUndo={handleUndoMove}
        onRedo={handleRedoMove}
      />
    </>
  );
}
