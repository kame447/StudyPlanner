import { forwardRef, type ComponentType } from 'react';
import {
  BookOpen,
  CalendarDays,
  CalendarRange,
  House,
  MessageCircle,
  type LucideProps,
} from 'lucide-react';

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

export const PrimaryBottomNav = forwardRef<HTMLElement, PrimaryBottomNavProps>(
  function PrimaryBottomNav(
    {
      active,
      onOpenAiPlanning,
      onOpenSchedule,
      onOpenHome,
      onOpenBookshelf,
      onOpenTimetable,
      className,
    },
    ref,
  ) {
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
      <nav ref={ref} className={navClassName} aria-label="主要ナビゲーション">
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
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    );
  },
);