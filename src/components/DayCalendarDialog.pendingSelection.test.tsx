import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { resetMotionPreferenceForTests } from '../lib/motionPreference';
import { DayCalendarDialog } from './DayCalendarDialog';

it.each([
  ['翌月', '2026年6月'],
  ['前月', '2026年4月'],
])('does not commit an older date after navigating to %s', (direction, monthLabel) => {
  vi.useFakeTimers();
  resetMotionPreferenceForTests();
  vi.stubGlobal('window', {
    localStorage: { getItem: () => 'standard' },
    matchMedia: () => ({ matches: false }),
    setTimeout, clearTimeout,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: clearTimeout,
  });
  const onSelectDate = vi.fn();
  const onClose = vi.fn();
  let renderer!: ReactTestRenderer;
  try {
    act(() => {
      renderer = create(<DayCalendarDialog open selectedDate="2026-05-04"
        onSelectDate={onSelectDate} onClose={onClose} />, {
        createNodeMock: () => ({ getBoundingClientRect: () => ({ left:0, top:0, width:40, height:40 }) }),
      });
    });
    const stale = renderer.root.findAllByType('button').find(node =>
      node.props.className?.split(' ').includes('mini-calendar-day') &&
      !node.props.className?.split(' ').includes('is-outside') && node.children.includes('18'),
    )!;
    act(() => stale.props.onClick());
    act(() => { vi.advanceTimersByTime(70); });
    expect(onSelectDate).not.toHaveBeenCalled();
    const navigation = renderer.root.findByProps({ 'aria-label': direction });
    act(() => navigation.props.onClick());
    expect(JSON.stringify(renderer.toJSON())).toContain(monthLabel);

    act(() => { vi.advanceTimersByTime(250); });
    expect(onSelectDate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    act(() => renderer?.unmount());
    resetMotionPreferenceForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
