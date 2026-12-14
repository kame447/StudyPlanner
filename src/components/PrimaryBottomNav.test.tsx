import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { PrimaryBottomNav } from './PrimaryBottomNav';

const navigation = {
  onOpenAiPlanning: vi.fn(),
  onOpenSchedule: vi.fn(),
  onOpenHome: vi.fn(),
  onOpenBookshelf: vi.fn(),
  onOpenTimetable: vi.fn(),
};

describe('PrimaryBottomNav', () => {
  it('renders one shared five-item navigation and marks exactly one item active', () => {
    const html = renderToStaticMarkup(
      <PrimaryBottomNav active="bookshelf" {...navigation} />,
    );

    for (const label of ['AI計画', '予定', 'ホーム', '教材', '時間割']) {
      expect(html).toContain(label);
    }

    expect(html.match(/class="active"/g)).toHaveLength(1);
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('primary-bottom-nav');
    expect(html.match(/class="primary-nav-icon-slot"/g)).toHaveLength(5);
    expect(html.match(/class="primary-nav-accent-plate"/g)).toHaveLength(5);
    expect(html).not.toContain('home-nav-active-circle');
  });

  it('keeps track of the active page in a renderer without a browser document', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', undefined);
    let renderer: ReactTestRenderer | undefined;
    try {
      act(() => {
        renderer = create(<PrimaryBottomNav active="home" {...navigation} />);
      });
      expect(renderer!.root.findByProps({ 'aria-current': 'page' }).props['data-nav-item']).toBe('home');
      act(() => {
        renderer!.update(<PrimaryBottomNav active="schedule" {...navigation} />);
      });
      expect(renderer!.root.findByProps({ 'aria-current': 'page' }).props['data-nav-item']).toBe('schedule');
    } finally {
      try {
        act(() => renderer?.unmount());
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });
});
