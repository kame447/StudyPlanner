import type { StudyProgressPreferences } from '../lib/studyProgressPolicy';
import { usePublicPageNavigation } from './PublicPageLink';
import type { HomeAddEntry } from './home/TodayScheduleAddMenu';
import { useHomeDisplayClock } from './home/HomeDisplayClockContext';
import { useHomeTextReflow } from './home/useHomeTextReflow';
import type { HomeScenePreferences } from '../lib/homeScenePreferences';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { buildHomeDashboardModel } from '../lib/homeDashboard';
import type { Actual, MonthEvent, Plan, StudyMaterial, TodoTask } from '../types/domain';
import {
  AttentionSection,
  DEFAULT_HOME_SECTION_ORDER,
  GettingStartedSection,
  MaterialProgressSection,
  NextPlanSection,
  TodayScheduleSection,
  type HomeSectionId,
} from './home/HomeSections';
import { WeeklyProgressSection } from './home/WeeklyProgressSection';

interface HomeViewProps {
  progressPreferences?: StudyProgressPreferences;
  homeScenePreferences?: HomeScenePreferences;
  plans: Plan[];
  actuals: Actual[];
  monthEvents?: MonthEvent[];
  todos: TodoTask[];
  studyMaterials: StudyMaterial[];
  primaryHeaderRef: RefObject<HTMLDivElement | null>;
  primaryBottomNavRef: RefObject<HTMLElement | null>;
  onOpenAiPlanning: () => void;
  onOpenSchedule: () => void;
  onAddEntry: (entry: HomeAddEntry) => void;
  onOpenDay: (date: string) => void;
  onOpenTodo: () => void;
  onOpenBookshelf: () => void;
  onOpenReport: () => void;
}

interface HomeLayoutRelaxation {
  hero: number;
  row: number;
  scheduleSide: number;
  todaySide: number;
  alertSide: number;
  progressSide: number;
  topbar: number;
  materialSide: number;
  gap: number;
}

const CORE_HOME_SECTION_ORDER = DEFAULT_HOME_SECTION_ORDER.filter(
  (sectionId) => sectionId !== 'material-progress',
);
const MAX_SUPPLEMENTAL_MATERIAL_ROWS = 3;
const MAX_VISIBLE_TODAY_ROWS = 4;
const MIN_SCROLLABLE_SCHEDULE_HEIGHT = 40;
const TARGET_BOTTOM_GAP = 8;
const MATERIAL_FIT_HYSTERESIS_PX = 4;
const MAX_LAYOUT_CONVERGENCE_PASSES = 4;
const DEFAULT_MAX_NEXT_CARD_HEIGHT = 234;
const TALL_MAX_NEXT_CARD_HEIGHT = 318;
const WIDE_TALL_MAX_NEXT_CARD_HEIGHT = 350;
const DEFAULT_MAX_SCHEDULE_ROW_HEIGHT = 50;
const WIDE_TALL_MAX_SCHEDULE_ROW_HEIGHT = 70;
const DEFAULT_MAX_TOPBAR_HEIGHT = 62;
const WIDE_TALL_MAX_TOPBAR_HEIGHT = 94;
const TALL_VIEWPORT_MIN_HEIGHT = 1000;
const WIDE_VIEWPORT_MIN_WIDTH = 700;
const SHORT_VIEWPORT_MAX_HEIGHT = 700;

function emptyLayoutRelaxation(): HomeLayoutRelaxation {
  return {
    hero: 0,
    row: 0,
    scheduleSide: 0,
    todaySide: 0,
    alertSide: 0,
    progressSide: 0,
    topbar: 0,
    materialSide: 0,
    gap: 0,
  };
}

function hasLayoutRelaxation(relaxation: HomeLayoutRelaxation): boolean {
  return [
    relaxation.hero,
    relaxation.row,
    relaxation.scheduleSide,
    relaxation.todaySide,
    relaxation.alertSide,
    relaxation.progressSide,
    relaxation.materialSide,
    relaxation.gap,
  ].some((value) => value > 0.25);
}

function preferredScheduleListHeight(scheduleList: HTMLElement): number {
  const rows = Array.from(scheduleList.children).filter(
    (element): element is HTMLElement => element instanceof HTMLElement,
  );
  const borderHeight = scheduleList.offsetHeight - scheduleList.clientHeight;
  if (rows.length <= MAX_VISIBLE_TODAY_ROWS) return scheduleList.scrollHeight + borderHeight;

  return rows
    .slice(0, MAX_VISIBLE_TODAY_ROWS)
    .reduce((height, row) => height + row.getBoundingClientRect().height, borderHeight);
}

export function HomeView({
  progressPreferences,
  homeScenePreferences,
  plans,
  actuals,
  monthEvents,
  todos,
  studyMaterials,
  primaryHeaderRef,
  primaryBottomNavRef,
  onOpenAiPlanning,
  onOpenSchedule,
  onAddEntry,
  onOpenDay,
  onOpenTodo,
  onOpenBookshelf,
  onOpenReport,
}: HomeViewProps) {
  const publicPageOpen = usePublicPageNavigation()?.isPublicPage ?? false;
  const now = useHomeDisplayClock();
  const dashboard = useMemo(
    () => buildHomeDashboardModel({ plans, actuals, monthEvents, todos, now, progressPreferences }),
    [actuals, monthEvents, plans, todos, now, progressPreferences],
  );
  const isGettingStarted =
    plans.length === 0 &&
    actuals.length === 0 &&
    todos.length === 0 &&
    (monthEvents?.length ?? 0) === 0 &&
    studyMaterials.length === 0;
  const activeStudyMaterials = useMemo(
    () =>
      studyMaterials
        .filter((material) => material.status !== 'archived')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [studyMaterials],
  );
  const supplementalMaterialCandidates = useMemo(() => {
    if (activeStudyMaterials.length === 0) return [0];
    return Array.from(
      { length: Math.min(MAX_SUPPLEMENTAL_MATERIAL_ROWS, activeStudyMaterials.length) },
      (_, index) => index + 1,
    );
  }, [activeStudyMaterials]);
  const coreSectionsRef = useRef<HTMLDivElement | null>(null);
  const homeTextSize = useHomeTextReflow(coreSectionsRef, isGettingStarted);
  const materialProbeRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const layoutRelaxationRef = useRef<HomeLayoutRelaxation>(emptyLayoutRelaxation());
  const [initialLayoutReady, setInitialLayoutReady] = useState(isGettingStarted);
  const [supplementalMaterialRows, setSupplementalMaterialRows] = useState<number | null>(null);
  const supplementalStudyMaterials = useMemo(() => {
    if (supplementalMaterialRows === null) return [];
    return activeStudyMaterials.slice(0, supplementalMaterialRows);
  }, [activeStudyMaterials, supplementalMaterialRows]);

  useEffect(() => {
    if (publicPageOpen) return undefined;
    if (isGettingStarted) {
      setInitialLayoutReady(true);
      setSupplementalMaterialRows(null);
      return undefined;
    }

    let active = true;
    let cancelMeasurement = () => {};
    let convergencePass = 0;
    const measure = () => {
      if (!active) return;
      cancelMeasurement();
      const fit = () => {
        if (!active) return;
        const core = coreSectionsRef.current;
        const header = primaryHeaderRef.current;
        const nav = primaryBottomNavRef.current;
        const dashboardElement = core?.closest('.home-dashboard-default');
        const todayPanel = core?.querySelector<HTMLElement>('[data-home-section="today-schedule"]');
        const scheduleList = todayPanel?.querySelector<HTMLElement>('.home-schedule-list');
        const nextCard = core?.querySelector<HTMLElement>('[data-home-section="next-plan"]');
        const alertGrid = core?.querySelector<HTMLElement>('[data-home-section="attention"]');
        const topbar = header?.querySelector<HTMLElement>('.home-topbar');
        if (
          !core ||
          !core.getClientRects().length ||
          !header ||
          !nav ||
          !(dashboardElement instanceof HTMLElement) ||
          !todayPanel ||
          !scheduleList ||
          !nextCard ||
          !alertGrid ||
          !topbar
        ) {
          setInitialLayoutReady(true);
          return;
        }

        // Desktop uses a two-column content layout. The compact fit algorithm
        // below assumes vertically stacked sections and would stretch/clamp the
        // wrong rows here. Keep one supplemental material and let long content
        // scroll without reducing text size.
        if (window.innerWidth >= 1200) {
          for (const property of Array.from(dashboardElement.style)) {
            if (property.startsWith('--home-relax-') || property === '--home-dynamic-schedule-max') {
              dashboardElement.style.removeProperty(property);
            }
          }
          header.style.removeProperty('--home-relax-topbar');
          delete header.dataset.homeChromeViewport;
          layoutRelaxationRef.current = emptyLayoutRelaxation();
          setSupplementalMaterialRows(supplementalMaterialCandidates[0] ?? null);
          setInitialLayoutReady(true);
          return;
        }

        if (dashboardElement.dataset.contentScroll === 'true') {
          setInitialLayoutReady(true);
          return;
        }

        const chromeViewportKey = `${window.innerWidth}x${window.innerHeight}`;
        let chromeLocked = header.dataset.homeChromeViewport === chromeViewportKey;
        let persistedTopbarRelaxation =
          Number.parseFloat(header.style.getPropertyValue('--home-relax-topbar')) || 0;

        if (!chromeLocked && header.dataset.homeChromeViewport) {
          header.style.removeProperty('--home-relax-topbar');
          delete header.dataset.homeChromeViewport;
          persistedTopbarRelaxation = 0;
        }

        if (
          Math.abs(layoutRelaxationRef.current.topbar - persistedTopbarRelaxation) > 0.1
        ) {
          layoutRelaxationRef.current = {
            ...layoutRelaxationRef.current,
            topbar: persistedTopbarRelaxation,
          };
        }

        const lockPrimaryChrome = () => {
          header.dataset.homeChromeViewport = chromeViewportKey;
          chromeLocked = true;
        };

        const isTallViewport = window.innerHeight >= TALL_VIEWPORT_MIN_HEIGHT;
        const isWideViewport = window.innerWidth >= WIDE_VIEWPORT_MIN_WIDTH;
        const isWideTallViewport = isTallViewport && isWideViewport;
        const allowSupplementalMaterial = window.innerHeight > SHORT_VIEWPORT_MAX_HEIGHT;
        const maxNextCardHeight = isWideTallViewport
          ? WIDE_TALL_MAX_NEXT_CARD_HEIGHT
          : isTallViewport
            ? TALL_MAX_NEXT_CARD_HEIGHT
            : DEFAULT_MAX_NEXT_CARD_HEIGHT;
        const maxScheduleRowHeight = isWideTallViewport
          ? WIDE_TALL_MAX_SCHEDULE_ROW_HEIGHT
          : DEFAULT_MAX_SCHEDULE_ROW_HEIGHT;
        const maxTopbarHeight = isWideTallViewport
          ? WIDE_TALL_MAX_TOPBAR_HEIGHT
          : DEFAULT_MAX_TOPBAR_HEIGHT;
        const maxScheduleSideRelaxation = isWideTallViewport ? 11 : isTallViewport ? 11 : 2;
        const maxTodaySideRelaxation = isWideTallViewport ? 14 : isTallViewport ? 12 : 5;
        const maxAlertSideRelaxation = isWideTallViewport ? 8 : isTallViewport ? 6 : 2;
        const maxProgressSideRelaxation = isWideTallViewport ? 22 : 0;
        const maxMaterialSideRelaxation = isWideTallViewport ? 14 : isTallViewport ? 14 : 6;
        const maxSectionGap = isWideTallViewport ? 20 : isTallViewport ? 18 : 12;

        const setRelaxationProperty = (name: string, value: number) => {
          const target = name === '--home-relax-topbar' ? header : dashboardElement;
          if (value <= 0.05) {
            target.style.removeProperty(name);
          } else {
            target.style.setProperty(name, `${value.toFixed(2)}px`);
          }
        };
        const applyLayoutRelaxation = (next: HomeLayoutRelaxation) => {
          const current = layoutRelaxationRef.current;
          const changed = (Object.keys(next) as Array<keyof HomeLayoutRelaxation>).some(
            (key) => Math.abs(next[key] - current[key]) > 0.1,
          );
          if (!changed) return false;

          layoutRelaxationRef.current = next;
          setRelaxationProperty('--home-relax-hero', next.hero);
          setRelaxationProperty('--home-relax-row', next.row);
          setRelaxationProperty('--home-relax-schedule-side', next.scheduleSide);
          setRelaxationProperty('--home-relax-today-side', next.todaySide);
          setRelaxationProperty('--home-relax-alert-side', next.alertSide);
          setRelaxationProperty('--home-relax-progress-side', next.progressSide);
          setRelaxationProperty('--home-relax-topbar', next.topbar);
          setRelaxationProperty('--home-relax-material-side', next.materialSide);
          setRelaxationProperty('--home-relax-gap', next.gap);
          return true;
        };
        const resetLayoutRelaxation = () => {
          const reset = emptyLayoutRelaxation();
          if (chromeLocked) reset.topbar = persistedTopbarRelaxation;
          return applyLayoutRelaxation(reset);
        };

        const coreRect = core.getBoundingClientRect();
        const todayRect = todayPanel.getBoundingClientRect();
        const navTop = nav.getBoundingClientRect().top;
        const rowGap = Number.parseFloat(window.getComputedStyle(dashboardElement).rowGap) || 0;
        const visibleScheduleChildren = Array.from(scheduleList.children)
          .filter((element): element is HTMLElement => element instanceof HTMLElement)
          .slice(0, MAX_VISIBLE_TODAY_ROWS);
        const scheduleRows = Array.from(
          scheduleList.querySelectorAll<HTMLElement>('.home-schedule-row'),
        ).slice(0, MAX_VISIBLE_TODAY_ROWS);
        const availableCoreHeight = Math.max(0, navTop - coreRect.top);
        const preferredListHeight = preferredScheduleListHeight(scheduleList);
        const todayChromeHeight = Math.max(0, todayRect.height - scheduleList.offsetHeight);
        const preferredTodayHeight = todayChromeHeight + preferredListHeight;
        const preferredCoreHeight = coreRect.height - todayRect.height + preferredTodayHeight;
        const needsFourRowCap = scheduleList.children.length > MAX_VISIBLE_TODAY_ROWS;
        const currentRelaxation = layoutRelaxationRef.current;
        const internalCoreGapCount = Math.max(0, core.children.length - 1);
        const compactCoreRelaxationImpact =
          currentRelaxation.hero +
          currentRelaxation.row * scheduleRows.length +
          currentRelaxation.scheduleSide * 2 * visibleScheduleChildren.length +
          currentRelaxation.todaySide * 2 +
          currentRelaxation.alertSide * 2 +
          currentRelaxation.progressSide * 2 +
          currentRelaxation.gap * internalCoreGapCount;
        const compactPreferredCoreHeight = Math.max(
          0,
          preferredCoreHeight - compactCoreRelaxationImpact,
        );
        const compactAvailableCoreHeight = availableCoreHeight + currentRelaxation.topbar;
        const compactOuterGap = Math.max(0, rowGap - currentRelaxation.gap);

        const setScheduleMaxHeight = (maxHeight: number | null) => {
          const propertyName = '--home-dynamic-schedule-max';
          if (maxHeight === null) {
            if (dashboardElement.style.getPropertyValue(propertyName)) {
              dashboardElement.style.removeProperty(propertyName);
            }
            return;
          }
          const nextValue = `${Math.max(0, Math.floor(maxHeight))}px`;
          if (dashboardElement.style.getPropertyValue(propertyName) !== nextValue) {
            dashboardElement.style.setProperty(propertyName, nextValue);
          }
        };

        let largestCandidateThatFits: number | null = null;
        if (allowSupplementalMaterial) {
          for (const rowCount of supplementalMaterialCandidates) {
            const probe = materialProbeRefs.current.get(rowCount);
            if (!probe) continue;
            const measuredHeight = probe.getBoundingClientRect().height;
            const compactMeasuredHeight = Math.max(
              0,
              measuredHeight - currentRelaxation.materialSide * 2,
            );
            const fitSlack =
              compactAvailableCoreHeight -
              (compactPreferredCoreHeight + compactOuterGap + compactMeasuredHeight);
            const requiredSlack =
              rowCount === supplementalMaterialRows ? -0.5 : MATERIAL_FIT_HYSTERESIS_PX;
            if (fitSlack >= requiredSlack) {
              largestCandidateThatFits = rowCount;
            }
          }
        }

        if (largestCandidateThatFits !== supplementalMaterialRows) {
          if (hasLayoutRelaxation(currentRelaxation)) {
            if (resetLayoutRelaxation()) measure();
            return;
          }
          setScheduleMaxHeight(needsFourRowCap ? preferredListHeight : null);
          setSupplementalMaterialRows(largestCandidateThatFits);
          return;
        }

        if (compactPreferredCoreHeight > compactAvailableCoreHeight + 0.5) {
          if (hasLayoutRelaxation(currentRelaxation)) {
            if (resetLayoutRelaxation()) measure();
            return;
          }

          const coreHeightWithoutPreferredList = preferredCoreHeight - preferredListHeight;
          const emergencyScheduleHeight = Math.min(
            preferredListHeight,
            Math.max(
              MIN_SCROLLABLE_SCHEDULE_HEIGHT,
              availableCoreHeight - coreHeightWithoutPreferredList,
            ),
          );
          setScheduleMaxHeight(emergencyScheduleHeight);
          setSupplementalMaterialRows((current) => (current === null ? current : null));
          if (!chromeLocked) lockPrimaryChrome();
          if (supplementalMaterialRows === null) setInitialLayoutReady(true);
          return;
        }

        setScheduleMaxHeight(needsFourRowCap ? preferredListHeight : null);

        const selectedMaterialProbe =
          supplementalMaterialRows === null
            ? null
            : materialProbeRefs.current.get(supplementalMaterialRows) ?? null;
        const selectedMaterialHeight =
          selectedMaterialProbe?.getBoundingClientRect().height ?? 0;
        const currentUsedHeight =
          preferredCoreHeight +
          (supplementalMaterialRows === null ? 0 : rowGap + selectedMaterialHeight);
        const currentSlack = availableCoreHeight - currentUsedHeight;

        if (currentSlack < -0.5 && hasLayoutRelaxation(currentRelaxation)) {
          if (resetLayoutRelaxation()) measure();
          return;
        }

        let remaining = currentSlack - TARGET_BOTTOM_GAP;
        if (remaining <= 0.5) {
          if (!chromeLocked) lockPrimaryChrome();
          setInitialLayoutReady(true);
          return;
        }

        const nextRelaxation = { ...currentRelaxation };

        const heroCapacity = Math.max(
          0,
          maxNextCardHeight - nextCard.getBoundingClientRect().height,
        );
        const heroAddition = Math.min(heroCapacity, remaining);
        nextRelaxation.hero += heroAddition;
        remaining -= heroAddition;

        let scheduleHeightAddition = 0;
        if (remaining > 0.5 && scheduleRows.length > 0) {
          const rowCapacity = Math.max(
            0,
            Math.min(
              ...scheduleRows.map((row) =>
                maxScheduleRowHeight - row.getBoundingClientRect().height,
              ),
            ),
          );
          const rowAddition = Math.min(rowCapacity, remaining / scheduleRows.length);
          nextRelaxation.row += rowAddition;
          remaining -= rowAddition * scheduleRows.length;
          if (rowAddition > 0.05 && needsFourRowCap) {
            scheduleHeightAddition += rowAddition * scheduleRows.length;
            setScheduleMaxHeight(preferredListHeight + scheduleHeightAddition);
          }
        }

        if (remaining > 0.5 && visibleScheduleChildren.length > 0) {
          const sideCapacity = Math.max(
            0,
            maxScheduleSideRelaxation - nextRelaxation.scheduleSide,
          );
          const sideAddition = Math.min(
            sideCapacity,
            remaining / (2 * visibleScheduleChildren.length),
          );
          nextRelaxation.scheduleSide += sideAddition;
          const scheduleImpact = sideAddition * 2 * visibleScheduleChildren.length;
          remaining -= scheduleImpact;
          if (sideAddition > 0.05 && needsFourRowCap) {
            scheduleHeightAddition += scheduleImpact;
            setScheduleMaxHeight(preferredListHeight + scheduleHeightAddition);
          }
        }

        if (remaining > 0.5) {
          const sideCapacity = Math.max(
            0,
            maxTodaySideRelaxation - nextRelaxation.todaySide,
          );
          const sideAddition = Math.min(sideCapacity, remaining / 2);
          nextRelaxation.todaySide += sideAddition;
          remaining -= sideAddition * 2;
        }

        if (remaining > 0.5) {
          const sideCapacity = Math.max(
            0,
            maxAlertSideRelaxation - nextRelaxation.alertSide,
          );
          const sideAddition = Math.min(sideCapacity, remaining / 2);
          nextRelaxation.alertSide += sideAddition;
          remaining -= sideAddition * 2;
        }

        if (remaining > 0.5 && maxProgressSideRelaxation > 0) {
          const sideCapacity = Math.max(
            0,
            maxProgressSideRelaxation - nextRelaxation.progressSide,
          );
          const sideAddition = Math.min(sideCapacity, remaining / 2);
          nextRelaxation.progressSide += sideAddition;
          remaining -= sideAddition * 2;
        }

        if (remaining > 0.5 && !chromeLocked) {
          const topbarCapacity = Math.max(
            0,
            maxTopbarHeight - topbar.getBoundingClientRect().height,
          );
          const topbarAddition = Math.min(topbarCapacity, remaining);
          nextRelaxation.topbar += topbarAddition;
          remaining -= topbarAddition;
        }

        if (remaining > 0.5 && supplementalMaterialRows !== null) {
          const sideCapacity = Math.max(
            0,
            maxMaterialSideRelaxation - nextRelaxation.materialSide,
          );
          const sideAddition = Math.min(sideCapacity, remaining / 2);
          nextRelaxation.materialSide += sideAddition;
          remaining -= sideAddition * 2;
        }

        if (remaining > 0.5) {
          const gapCapacity = Math.max(0, maxSectionGap - rowGap);
          const activeGapCount =
            internalCoreGapCount + (supplementalMaterialRows === null ? 0 : 1);
          if (gapCapacity > 0 && activeGapCount > 0) {
            const gapAddition = Math.min(gapCapacity, remaining / activeGapCount);
            nextRelaxation.gap += gapAddition;
            remaining -= gapAddition * activeGapCount;
          }
        }

        const relaxationChanged = applyLayoutRelaxation(nextRelaxation);
        if (!chromeLocked) lockPrimaryChrome();
        if (relaxationChanged && convergencePass < MAX_LAYOUT_CONVERGENCE_PASSES) {
          convergencePass += 1;
          measure();
        } else {
          setInitialLayoutReady(true);
        }
      };

      // The native slide holds paint until the incoming Home is fitted.
      // WebKit also holds rAF during this wait, so finish only this
      // pending fit in a normal task instead of waiting on the next paint.
      const core = coreSectionsRef.current;
      const page = core?.closest<HTMLElement>('main');
      const dashboard = core?.closest<HTMLElement>('.home-dashboard-default');
      if (page?.dataset.primaryPage === 'home' && page.dataset.primarySlideLive !== undefined &&
          dashboard?.dataset.initialLayoutPending !== undefined) {
        const task = window.setTimeout(fit, 0);
        cancelMeasurement = () => window.clearTimeout(task);
      } else {
        const frame = window.requestAnimationFrame(fit);
        cancelMeasurement = () => window.cancelAnimationFrame(frame);
      }
    };

    const restartMeasurement = () => {
      convergencePass = 0;
      measure();
    };

    restartMeasurement();
    window.addEventListener('resize', restartMeasurement);
    window.visualViewport?.addEventListener('resize', restartMeasurement);

    void document.fonts.ready.then(restartMeasurement, () => undefined);

    return () => {
      active = false;
      cancelMeasurement();
      window.removeEventListener('resize', restartMeasurement);
      window.visualViewport?.removeEventListener('resize', restartMeasurement);
    };
  }, [
    publicPageOpen,
    homeTextSize,
    dashboard.todayPlans.length,
    dashboard.upcomingPlans.length,
    isGettingStarted,
    primaryBottomNavRef,
    primaryHeaderRef,
    supplementalMaterialCandidates,
    supplementalMaterialRows,
  ]);

  function renderSection(sectionId: HomeSectionId) {
    switch (sectionId) {
      case 'next-plan':
        return (
          <NextPlanSection
            homeScenePreferences={homeScenePreferences}
            key={sectionId}
            dashboard={dashboard}
            studyMaterials={studyMaterials}
            onOpenAiPlanning={onOpenAiPlanning}
            onOpenDay={onOpenDay}
          />
        );
      case 'today-schedule':
        return (
          <TodayScheduleSection
            key={sectionId}
            dashboard={dashboard}
            studyMaterials={studyMaterials}
            onOpenDay={onOpenDay}
            onAddEntry={onAddEntry}
          />
        );
      case 'attention':
        return (
          <AttentionSection
            key={sectionId}
            dashboard={dashboard}
            onOpenTodo={onOpenTodo}
            onOpenDay={onOpenDay}
          />
        );
      case 'weekly-progress':
        return (
          <WeeklyProgressSection
            key={sectionId}
            dashboard={dashboard}
            onOpenReport={onOpenReport}
          />
        );
      case 'material-progress':
        return (
          <MaterialProgressSection
            key={sectionId}
            studyMaterials={studyMaterials}
            onOpenBookshelf={onOpenBookshelf}
          />
        );
      case 'getting-started':
        return (
          <GettingStartedSection
            key={sectionId}
            onOpenAiPlanning={onOpenAiPlanning}
            onOpenSchedule={onOpenSchedule}
            onOpenTodo={onOpenTodo}
            onOpenBookshelf={onOpenBookshelf}
          />
        );
      default:
        return null;
    }
  }

  const dashboardClassName = isGettingStarted
    ? 'home-dashboard home-dashboard-setup'
    : 'home-dashboard home-dashboard-default';

  return (
    <>
    {!initialLayoutReady && <span className="home-initial-layout-status" role="status">ホームを準備しています</span>}
    <section
      className={dashboardClassName}
      aria-label="ホーム"
      aria-hidden={!initialLayoutReady || undefined}
      data-initial-layout-pending={!initialLayoutReady || undefined}
      {...(!initialLayoutReady ? { inert: '' } : {})}
    >
      {!initialLayoutReady && <div className="home-initial-layout-placeholder" aria-hidden="true" />}
      {isGettingStarted ? (
        <GettingStartedSection
          onOpenAiPlanning={onOpenAiPlanning}
          onOpenSchedule={onOpenSchedule}
          onOpenTodo={onOpenTodo}
          onOpenBookshelf={onOpenBookshelf}
        />
      ) : (
        <>
          <div className="home-core-sections" ref={coreSectionsRef}>
            {CORE_HOME_SECTION_ORDER.map(renderSection)}
          </div>
          {supplementalMaterialRows !== null ? (
            <MaterialProgressSection
              studyMaterials={supplementalStudyMaterials}
              onOpenBookshelf={onOpenBookshelf}
            />
          ) : null}
          <div className="home-material-measurements" aria-hidden="true">
            {supplementalMaterialCandidates.map((rowCount) => (
              <div
                className="home-material-measurement"
                key={rowCount}
                ref={(node) => {
                  if (node) materialProbeRefs.current.set(rowCount, node);
                  else materialProbeRefs.current.delete(rowCount);
                }}
              >
                <MaterialProgressSection
                  studyMaterials={activeStudyMaterials.slice(0, rowCount)}
                  onOpenBookshelf={onOpenBookshelf}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
    </>
  );
}
