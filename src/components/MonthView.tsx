import type { MonthEventEditRequest } from '../domain/recurringMonthEvent';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDataChangeMotion } from '../hooks/useDataChangeMotion';
import { useExitMotion } from '../hooks/useExitMotion';
import { usePeriodNavigationMotion } from '../hooks/usePeriodNavigationMotion';
import { useSwipeNavigation } from '../hooks/useSwipeNavigation';
import { addMonths, todayIsoDate } from '../lib/date';
import { buildMonthGrid } from '../lib/monthViewProjection';
import { MonthDaySheet } from './MonthDaySheet';
import { MonthEventDialog } from './MonthEventDialog';
import { MonthGridPanel } from './MonthGridPanel';
import type {
  Actual,
  MonthEvent,
  MonthEventDraft,
  Plan,
  ScheduleTemplate,
  TimetableTerm,
} from '../types/domain';

interface MonthViewProps {
  monthDate: string;
  selectedDate: string;
  userId: string;
  plans: Plan[];
  actuals: Actual[];
  monthEvents: MonthEvent[];
  showTimetable?: boolean;
  scheduleTemplates?: ScheduleTemplate[];
  timetableTermId?: string;
  timetableTerm?: TimetableTerm | null;
  timetableTerms?: TimetableTerm[];
  createRequestId?: number;
  initialCreateRequestId?: number;
  onSelectDate: (date: string) => void;
  onChangeMonth: (date: string) => void;
  onOpenWeek: (date: string) => void;
  onOpenDay?: (date: string) => void;
  onSaveMonthEvent: (draft: MonthEventDraft, targetMonthEventId?: string, edit?: MonthEventEditRequest) => Promise<void>;
  onDeleteMonthEvent: (monthEvent: MonthEvent) => Promise<void>;
}

export function MonthView({
  monthDate,
  selectedDate,
  userId,
  plans,
  actuals,
  monthEvents,
  showTimetable = true,
  scheduleTemplates = [],
  timetableTermId,
  timetableTerm,
  timetableTerms = [],
  createRequestId = 0,
  initialCreateRequestId = createRequestId,
  onSelectDate,
  onChangeMonth,
  onOpenWeek,
  onOpenDay,
  onSaveMonthEvent,
  onDeleteMonthEvent,
}: MonthViewProps) {
  const [eventModalDate, setEventModalDate] = useState<string | null>(null);
  const [eventModalInitialEventId, setEventModalInitialEventId] = useState<string | null>(null);
  const [daySheetDate, setDaySheetDate] = useState<string | null>(null);
  const daySheetKeyboardLauncher = useRef<HTMLButtonElement | null>(null);
  const skipDaySheetKeyboardRestore = useRef(false);
  const keyboardEditorDay = useRef<string | null>(null);
  const pendingEditorFocusReturn = useRef<string | null>(null);
  const { isExiting: isEventModalClosing, requestExit: requestCloseMonthEventEditor } =
    useExitMotion(() => {
      pendingEditorFocusReturn.current = null;
      if (keyboardEditorDay.current && typeof document !== 'undefined') {
        const active = document.activeElement;
        if (active === document.body || active?.closest('.month-event-dialog-motion')) {
          pendingEditorFocusReturn.current = keyboardEditorDay.current;
        }
      }
      keyboardEditorDay.current = null;
      setEventModalDate(null);
      setEventModalInitialEventId(null);
    });
  const grid = useMemo(() => buildMonthGrid(monthDate).cells, [monthDate]);
  const gridIndexByDate = useMemo(
    () => new Map(grid.map((cell, index) => [cell.date, index])),
    [grid],
  );
  const cellRefs = useRef(new Map<string, HTMLButtonElement>());
  const viewRef = useRef<HTMLElement | null>(null);
  const monthGridRef = useRef<HTMLDivElement | null>(null);
  usePeriodNavigationMotion(monthGridRef, monthDate);
  // Added, changed and pushed-aside items in the month grid explain a save.
  useDataChangeMotion(monthGridRef, monthDate, [plans, actuals, monthEvents]);
  const shouldFocusSelectedCell = useRef(false);
  const pendingCellClickTimeout = useRef<number | null>(null);
  const lastCellClick = useRef<{ date: string; at: number } | null>(null);
  const lastCreateRequestId = useRef(initialCreateRequestId);
  const todayDate = todayIsoDate();
  const swipeNavigation = useSwipeNavigation({
    onPrevious: () => onChangeMonth(addMonths(monthDate, -1)),
    onNext: () => onChangeMonth(addMonths(monthDate, 1)),
    disabled: Boolean(eventModalDate || daySheetDate),
  });

  const registerCellRef = useCallback((date: string, node: HTMLButtonElement | null) => {
    if (node) {
      cellRefs.current.set(date, node);
      return;
    }

    cellRefs.current.delete(date);
  }, []);

  useEffect(() => {
    if (!shouldFocusSelectedCell.current) {
      return;
    }

    cellRefs.current.get(selectedDate)?.focus({ preventScroll: true });
    shouldFocusSelectedCell.current = false;
  }, [monthDate, selectedDate]);

  const moveSelectionByKeyboard = useCallback(
    (currentDate: string, offset: number) => {
      const currentIndex = gridIndexByDate.get(currentDate);

      if (currentIndex === undefined) {
        return;
      }

      const nextIndex = currentIndex + offset;

      if (nextIndex < 0 || nextIndex >= grid.length) {
        return;
      }

      const nextDate = grid[nextIndex]?.date;

      if (!nextDate) {
        return;
      }

      shouldFocusSelectedCell.current = true;
      onSelectDate(nextDate);
    },
    [grid, gridIndexByDate, onSelectDate],
  );

  useEffect(() => {
    if (eventModalDate || !pendingEditorFocusReturn.current) return;
    const day = pendingEditorFocusReturn.current;
    pendingEditorFocusReturn.current = null;
    const cell = cellRefs.current.get(day);
    if (document.activeElement === document.body && cell?.getClientRects().length) {
      cell.focus({ preventScroll: true });
    }
  }, [eventModalDate]);

  function openMonthEventEditor(date: string, initialEventId: string | null = null, fromKeyboard = false) {
    skipDaySheetKeyboardRestore.current = true;
    keyboardEditorDay.current = fromKeyboard ? date : null;
    onSelectDate(date);
    setDaySheetDate(null);
    setEventModalInitialEventId(initialEventId);
    setEventModalDate(date);
  }


  useEffect(() => {
    if (createRequestId <= 0 || createRequestId === lastCreateRequestId.current) {
      return;
    }

    lastCreateRequestId.current = createRequestId;
    openMonthEventEditor(selectedDate);
  }, [createRequestId, selectedDate]);

  function handleCellClick(date: string, keyboardLauncher?: HTMLButtonElement) {
    const clickTimestamp = window.performance.now();

    if (
      lastCellClick.current &&
      lastCellClick.current.date === date &&
      clickTimestamp - lastCellClick.current.at <= 320
    ) {
      if (pendingCellClickTimeout.current !== null) {
        window.clearTimeout(pendingCellClickTimeout.current);
        pendingCellClickTimeout.current = null;
      }

      lastCellClick.current = null;
      openMonthEventEditor(date);
      return;
    }

    lastCellClick.current = { date, at: clickTimestamp };

    if (pendingCellClickTimeout.current !== null) {
      window.clearTimeout(pendingCellClickTimeout.current);
      pendingCellClickTimeout.current = null;
    }

    pendingCellClickTimeout.current = window.setTimeout(() => {
      skipDaySheetKeyboardRestore.current = false;
      daySheetKeyboardLauncher.current = keyboardLauncher ?? null;
      onSelectDate(date);
      setDaySheetDate(date);
      pendingCellClickTimeout.current = null;
      lastCellClick.current = null;
    }, 240);
  }

  useEffect(() => {
    function handleWindowKeyDown(event: KeyboardEvent) {
      // Settings retains this view while hiding it; its shortcuts must pause too.
      if (!viewRef.current?.getClientRects().length) return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }

      if (eventModalDate || daySheetDate) {
        return;
      }

      const target = event.target;

      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase();
        const isTypingField =
          tagName === 'input' ||
          tagName === 'textarea' ||
          tagName === 'select' ||
          target.isContentEditable;

        if (isTypingField) {
          return;
        }
      }

      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          moveSelectionByKeyboard(selectedDate, -1);
          break;
        case 'ArrowRight':
          event.preventDefault();
          moveSelectionByKeyboard(selectedDate, 1);
          break;
        case 'ArrowUp':
          event.preventDefault();
          moveSelectionByKeyboard(selectedDate, -7);
          break;
        case 'ArrowDown':
          event.preventDefault();
          moveSelectionByKeyboard(selectedDate, 7);
          break;
        default:
          break;
      }
    }

    window.addEventListener('keydown', handleWindowKeyDown);

    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
  }, [daySheetDate, eventModalDate, moveSelectionByKeyboard, selectedDate]);

  // A pending single click belongs to the displayed month. Retire it before
  // the browser can run its callback after a newer month has committed.
  useLayoutEffect(() => {
    return () => {
      if (pendingCellClickTimeout.current !== null) {
        window.clearTimeout(pendingCellClickTimeout.current);
        pendingCellClickTimeout.current = null;
      }

      lastCellClick.current = null;
    };
  }, [monthDate]);

  return (
    <section ref={viewRef} className="panel schedule-month-view" {...swipeNavigation}>
      <div ref={monthGridRef} className="schedule-month-static-grid">
        <MonthGridPanel
          monthDate={monthDate}
          isCurrent
          selectedDate={selectedDate}
          todayDate={todayDate}
          userId={userId}
          plans={plans}
          actuals={actuals}
          monthEvents={monthEvents}
          showTimetable={showTimetable}
          scheduleTemplates={scheduleTemplates}
          timetableTermId={timetableTermId}
          timetableTerm={timetableTerm}
          timetableTerms={timetableTerms}
          registerCellRef={registerCellRef}
          onCellClick={handleCellClick}
          onMoveSelection={moveSelectionByKeyboard}
          onOpenMonthEventEditor={(date) => openMonthEventEditor(date)}
        />
      </div>

      <MonthDaySheet
        openDate={daySheetDate}
        keyboardLauncher={daySheetDate ? daySheetKeyboardLauncher.current : null}
        skipKeyboardRestoreRef={skipDaySheetKeyboardRestore}
        userId={userId}
        plans={plans}
        monthEvents={monthEvents}
        showTimetable={showTimetable}
        scheduleTemplates={scheduleTemplates}
        timetableTermId={timetableTermId}
        timetableTerm={timetableTerm}
        timetableTerms={timetableTerms}
        onCreate={(date) => openMonthEventEditor(date)}
        onCreateFromKeyboard={(date) => openMonthEventEditor(date, null, true)}
        onEdit={(event) => openMonthEventEditor(daySheetDate ?? event.date, event.id)}
        onOpenDay={(date) => {
          skipDaySheetKeyboardRestore.current = true;
          setDaySheetDate(null);
          (onOpenDay ?? onOpenWeek)(date);
        }}
        onClose={() => setDaySheetDate(null)}
      />

      {eventModalDate
        ? createPortal(
            <div
              className={`month-event-dialog-motion ${
                isEventModalClosing ? 'is-closing' : 'is-open'
              }`}
            >
              <MonthEventDialog
                openDate={eventModalDate}
                userId={userId}
                monthEvents={monthEvents}
                initialEventId={eventModalInitialEventId}
                onSave={onSaveMonthEvent}
                onDelete={onDeleteMonthEvent}
                onClose={requestCloseMonthEventEditor}
                manageKeyboardFocus={keyboardEditorDay.current === eventModalDate}
              />
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}
