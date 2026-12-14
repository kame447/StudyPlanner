import { Component, forwardRef, useImperativeHandle, useRef, type ComponentType, type RefObject } from 'react';
import {
  BookOpen,
  CalendarDays,
  CalendarRange,
  House,
  MessageCircle,
  type LucideProps,
} from 'lucide-react';
import { MOTION_DURATION_MS } from '../lib/motionEffects';
import { getMotionLevel, subscribeMotion } from '../lib/motionPreference';

export type PrimaryNavItem =
  | 'ai-planning'
  | 'schedule'
  | 'home'
  | 'bookshelf'
  | 'timetable';

interface PrimaryBottomNavProps {
  active: PrimaryNavItem;
  onOpenAiPlanning: () => void;
  onOpenSchedule: () => void;
  onOpenHome: () => void;
  onOpenBookshelf: () => void;
  onOpenTimetable: () => void;
  className?: string;
}

interface PrimaryNavDefinition {
  id: PrimaryNavItem;
  label: string;
  Icon: ComponentType<LucideProps>;
  onSelect: () => void;
}

type CellBox = { center: number; width: number };
const measureCell = (button: HTMLElement): CellBox => {
  const { left, width } = button.getBoundingClientRect();
  return { center: left + width / 2, width };
};

type MotionProps = PrimaryBottomNavProps & { navRef: RefObject<HTMLElement> };

class PrimaryBottomNavMotion extends Component<MotionProps> {
  private animations = new Set<Animation>();
  private observer?: ResizeObserver;
  private unsubscribe?: () => void;
  private stopAnimations = () => {
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
  };

  componentDidMount() {
    this.unsubscribe = subscribeMotion(this.stopAnimations);
    window.addEventListener('resize', this.stopAnimations);
    document.fonts?.addEventListener('loadingdone', this.stopAnimations);
    const nav = this.props.navRef.current;
    if (nav && typeof ResizeObserver !== 'undefined') {
      let width = nav.clientWidth;
      let height = nav.clientHeight;
      this.observer = new ResizeObserver(() => {
        if (width === nav.clientWidth && height === nav.clientHeight) return;
        width = nav.clientWidth;
        height = nav.clientHeight;
        this.stopAnimations();
      });
      this.observer.observe(nav);
    }
  }

  componentWillUnmount() {
    this.observer?.disconnect();
    window.removeEventListener('resize', this.stopAnimations);
    document.fonts?.removeEventListener('loadingdone', this.stopAnimations);
    this.unsubscribe?.();
    this.stopAnimations();
  }

  getSnapshotBeforeUpdate(previous: MotionProps): CellBox[] | null {
    // Measure the live start before React changes the CSS track allocation,
    // including interrupted motion and changes not driven by a pointer.
    if (previous.active === this.props.active || getMotionLevel() !== 'standard') return null;
    const nav = this.props.navRef.current;
    return nav ? Array.from(nav.querySelectorAll<HTMLButtonElement>('button[data-nav-item]'), measureCell) : null;
  }

  componentDidUpdate(_previous: MotionProps, _state: unknown, boxes: CellBox[] | null) {
    if (!boxes) return;
    const nav = this.props.navRef.current;
    if (!nav) return;
    this.stopAnimations();
    if (getMotionLevel() !== 'standard') return;
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>('button[data-nav-item]'));
    if (!buttons.length) return;
    const destinations = buttons.map(measureCell);
    const easing = getComputedStyle(buttons[0]).getPropertyValue('--primary-nav-selection-ease').trim();
    const start = document.timeline?.currentTime ?? null;
    const options = { duration: MOTION_DURATION_MS.slow, easing };
    const play = (element: HTMLElement | SVGElement, frames: Keyframe[]) => {
      const animation = element.animate(frames, options);
      if (start !== null) animation.startTime = start;
      this.animations.add(animation);
      const remove = () => { this.animations.delete(animation); };
      void animation.finished.then(remove, remove);
    };
    for (const [index, button] of buttons.entries()) {
      const before = boxes[index];
      const after = destinations[index];
      if (!before || !after.width || !before.width || typeof button.animate !== 'function') continue;
      const x = before.center - after.center;
      const ratio = before.width / after.width;
      if (Math.abs(x) < 0.1 && Math.abs(ratio - 1) < 0.001) continue;
      // Shared start and easing mean common edges interpolate together.
      // Hit testing follows the real button and its contents.
      play(button, [
        { translate: `${x}px 0`, scale: `${ratio} 1` },
        { translate: '0 0', scale: '1 1' },
      ]);
      // The icon and label travel with their button, without stretching
      // horizontally as the button and plate expand.
      const counter = Array.from({ length: 17 }, (_, step) => ({
        scale: `${1 / (ratio + (1 - ratio) * step / 16)} 1`,
      }));
      button.querySelectorAll<HTMLElement | SVGElement>('.primary-nav-label, .primary-nav-icon-slot > svg')
        .forEach(child => play(child, counter));
    }
  }

  render() {
    const {
      active, onOpenAiPlanning, onOpenSchedule, onOpenHome, onOpenBookshelf,
      onOpenTimetable, className, navRef,
    } = this.props;
    const items: PrimaryNavDefinition[] = [
      { id: 'ai-planning', label: 'AI計画', Icon: MessageCircle, onSelect: onOpenAiPlanning },
      { id: 'schedule', label: '予定', Icon: CalendarDays, onSelect: onOpenSchedule },
      { id: 'home', label: 'ホーム', Icon: House, onSelect: onOpenHome },
      { id: 'bookshelf', label: '教材', Icon: BookOpen, onSelect: onOpenBookshelf },
      { id: 'timetable', label: '時間割', Icon: CalendarRange, onSelect: onOpenTimetable },
    ];
    const navClassName = ['home-bottom-nav', 'primary-bottom-nav', 'print-hide', className]
      .filter(Boolean)
      .join(' ');

    return (
      <nav
        ref={navRef}
        className={navClassName}
        aria-label="主要ナビゲーション"
        style={{ gridTemplateColumns: items.map(({ id }) =>
          id === active ? 'minmax(min-content, var(--primary-nav-active-track))' : 'minmax(min-content, 1fr)'
        ).join(' ') }}
      >
        {items.map(({ id, label, Icon, onSelect }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              className={isActive ? 'active' : undefined}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              data-nav-item={id}
              onClick={onSelect}
            >
              <span className="primary-nav-icon-slot" aria-hidden="true">
                <span className="primary-nav-accent-plate" />
                <Icon key="glyph" aria-hidden="true" />
              </span>
              <span className="primary-nav-label">{label}</span>
            </button>
          );
        })}
      </nav>
    );
  }
}

export const PrimaryBottomNav = forwardRef<HTMLElement, PrimaryBottomNavProps>(
  function PrimaryBottomNav(props, ref) {
    const navRef = useRef<HTMLElement>(null);
    useImperativeHandle(ref, () => navRef.current!, []);
    return <PrimaryBottomNavMotion {...props} navRef={navRef} />;
  },
);
