import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserEventTarget } from '../lib/timelineDragInteractionLock.testUtils';
import { MonthView } from './MonthView';
import { WeekView } from './WeekView';

vi.mock('react-dom', () => ({ createPortal: (node: unknown) => node }));
let renderer: ReactTestRenderer;
const change = vi.fn();
const openDay = vi.fn();
function Harness({ mode }: { mode: 'month' | 'week' }) {
  const [date, setDate] = useState(mode === 'month' ? '2026-12-01' : '2026-12-31');
  function navigate(value: string) { change(value); setDate(value); }
  return mode === 'month'
    ? <MonthView monthDate={date} selectedDate={date} userId="owner" plans={[]} actuals={[]} monthEvents={[]}
        onSelectDate={vi.fn()} onChangeMonth={navigate} onOpenWeek={vi.fn()} onSaveMonthEvent={vi.fn()} onDeleteMonthEvent={vi.fn()} />
    : <WeekView selectedDate={date} plans={[]} actuals={[]} onOpenDay={openDay} onChangeWeek={navigate} />;
}
const surface = () => renderer.root.findByType('section');
function swipe(x: number, y = 0) {
  const target = null;
  act(() => {
    surface().props.onTouchStart({ target, touches: [{ clientX: 150, clientY: 150 }] });
    surface().props.onTouchMove({ target, touches: [{ clientX: 150 + x, clientY: 150 + y }] });
    surface().props.onTouchEnd({ target });
  });
}
beforeEach(() => {
  vi.useFakeTimers(); change.mockClear(); openDay.mockClear();
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, performance });
  vi.stubGlobal('document', { body: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => { act(() => renderer?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('month/week reuse day swipe behavior', () => {
  it.each([
    ['month', '2027-01-01', '2026-12-01'],
    ['week', '2027-01-07', '2026-12-31'],
  ] as const)('navigates %s across the year boundary exactly once and keeps taps separate', (mode, next, previous) => {
    act(() => { renderer = create(<Harness mode={mode} />); });
    swipe(-100);
    act(() => surface().props.onTouchEnd({ target: null }));
    expect(change.mock.calls).toEqual([[next]]);
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    surface().props.onClickCapture(click);
    expect(click.preventDefault).toHaveBeenCalled();
    swipe(100); expect(change.mock.calls).toEqual([[next], [previous]]);
    swipe(40); swipe(100, 150); expect(change).toHaveBeenCalledTimes(2);
    expect(openDay).not.toHaveBeenCalled();
  });
  it.each([false, true])('cancels the week swipe when another finger starts outside (outside released first: %s)', outsideFirst => {
    const browser = Object.assign(new BrowserEventTarget(), { setTimeout, clearTimeout, performance });
    vi.stubGlobal('window', browser);
    act(() => { renderer = create(<Harness mode="week" />); });
    const first = { identifier: 1, clientX: 150, clientY: 120 };
    const moved = { ...first, clientX: 50 };
    const outside = { identifier: 2, clientX: 20, clientY: 600 };
    act(() => {
      surface().props.onTouchStart({ target: null, touches: [first] });
      surface().props.onTouchMove({ target: null, touches: [moved] });
      // The second finger's target is a sibling: only window capture observes its touchstart.
      browser.dispatchEvent(Object.assign(new Event('touchstart'), { touches: [moved, outside] }));
      if (outsideFirst) browser.dispatchEvent(Object.assign(new Event('touchend'), { touches: [moved] }));
      surface().props.onTouchEnd({ target: null, touches: outsideFirst ? [] : [outside] });
    });
    expect(change).not.toHaveBeenCalled();
    swipe(-100);
    expect(change.mock.calls).toEqual([['2027-01-07']]);
  });
  it('keeps a Week swipe pending when another control handles Escape', () => {
    const browser = Object.assign(new BrowserEventTarget(), { setTimeout, clearTimeout, performance });
    const page = Object.assign(new BrowserEventTarget(), { body: {} });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', page);
    act(() => { renderer = create(<Harness mode="week" />); });
    const first = { identifier: 1, clientX: 150, clientY: 120 };
    const moved = { ...first, clientX: 50 };
    act(() => {
      surface().props.onTouchStart({ target: null, touches: [first] });
      surface().props.onTouchMove({ target: null, touches: [moved] });
      const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
      escape.preventDefault();
      page.dispatchEvent(escape);
      surface().props.onTouchEnd({ target: null, touches: [] });
    });
    expect(change.mock.calls).toEqual([['2027-01-07']]);
  });
  it('does not change month while its day sheet is open', () => {
    act(() => { renderer = create(<Harness mode="month" />); });
    const cell = renderer.root.findAllByProps({ role: 'gridcell' })[10];
    act(() => cell.props.onClick());
    act(() => { vi.advanceTimersByTime(240); });
    swipe(-100); expect(change).not.toHaveBeenCalled();
  });
});
