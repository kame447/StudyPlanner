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

describe('Week timeline mode buttons during the swipe click guard', () => {
  function modeButton(label: '予定' | '記録') {
    return surface().findAllByType('button').find(button => button.props.children === label)!;
  }
  const actualIsSelected = () => modeButton('記録').props.className === 'segment active';
  function keyEvent(key: string, currentTarget: object, overrides = {}) {
    return {
      key, currentTarget, isTrusted: true, defaultPrevented: false, repeat: false,
      nativeEvent: { isComposing: false },
      preventDefault() { this.defaultPrevented = true; },
      ...overrides,
    };
  }
  function click(label: '予定' | '記録', detail: number) {
    const event = {
      detail, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation: vi.fn(),
    };
    act(() => {
      surface().props.onClickCapture(event);
      if (!event.defaultPrevented) modeButton(label).props.onClick();
    });
    return event;
  }
  function startGuardedWeek() {
    act(() => { renderer = create(<Harness mode="week" />); });
    swipe(-100);
    expect(change.mock.calls).toEqual([['2027-01-07']]);
    expect(actualIsSelected()).toBe(false);
  }
  function activateWithKey(label: '予定' | '記録', key: string) {
    const button = {};
    const down = keyEvent(key, button);
    const up = keyEvent(key, button);
    act(() => modeButton(label).props.onKeyDown?.(down));
    if (key === ' ') expect(actualIsSelected()).toBe(label === '予定');
    act(() => modeButton(label).props.onKeyUp?.(up));
    const activatingEvent = key === ' ' ? up : down;
    if (!activatingEvent.defaultPrevented) click(label, 0);
    return activatingEvent;
  }

  it.each(['Enter', ' '])('allows the two mode buttons by %j at 699ms without allowing a following click', key => {
    startGuardedWeek();
    vi.advanceTimersByTime(699);
    expect(activateWithKey('記録', key).defaultPrevented).toBe(true);
    expect(actualIsSelected()).toBe(true);
    for (const detail of [0, 1]) {
      const ghost = click('予定', detail);
      expect(ghost.defaultPrevented).toBe(true);
      expect(ghost.stopPropagation).toHaveBeenCalledOnce();
      expect(actualIsSelected()).toBe(true);
    }
    expect(activateWithKey('予定', key).defaultPrevented).toBe(true);
    expect(actualIsSelected()).toBe(false);
    expect(change).toHaveBeenCalledOnce();
  });

  it.each(['Enter', ' '])('uses the native default for %j at 700ms', key => {
    startGuardedWeek();
    vi.advanceTimersByTime(700);
    expect(activateWithKey('記録', key).defaultPrevented).toBe(false);
    expect(actualIsSelected()).toBe(true);
  });

  it('does not arm Space from an orphan keyup, a repeat, focus loss or another button', () => {
    startGuardedWeek();
    const first = {}, other = {};
    function attemptRelease(target: object) {
      const up = keyEvent(' ', target);
      act(() => modeButton('記録').props.onKeyUp?.(up));
      expect(up.defaultPrevented).toBe(false);
      expect(actualIsSelected()).toBe(false);
    }
    attemptRelease(first);
    act(() => modeButton('記録').props.onKeyDown?.(keyEvent(' ', first, { repeat: true })));
    attemptRelease(first);
    act(() => {
      modeButton('記録').props.onKeyDown?.(keyEvent(' ', first));
      modeButton('記録').props.onBlur?.();
    });
    attemptRelease(first);
    act(() => modeButton('記録').props.onKeyDown?.(keyEvent(' ', first)));
    attemptRelease(other);
  });

  it('leaves modified, composing, already prevented and synthetic keys to native handling', () => {
    startGuardedWeek();
    for (const overrides of [
      { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
      { nativeEvent: { isComposing: true } }, { defaultPrevented: true }, { isTrusted: false },
    ]) {
      const event = keyEvent('Enter', {}, overrides);
      act(() => modeButton('記録').props.onKeyDown?.(event));
      expect(event.defaultPrevented).toBe(overrides.defaultPrevented === true);
      expect(actualIsSelected()).toBe(false);
    }
  });

  it('leaves a Space pressed before the deadline to native activation if released at expiry', () => {
    startGuardedWeek();
    vi.advanceTimersByTime(699);
    const button = {};
    const down = keyEvent(' ', button);
    act(() => modeButton('記録').props.onKeyDown?.(down));
    expect(actualIsSelected()).toBe(false);
    vi.advanceTimersByTime(1);
    const up = keyEvent(' ', button);
    act(() => modeButton('記録').props.onKeyUp?.(up));
    expect(up.defaultPrevented).toBe(false);
    expect(click('記録', 0).defaultPrevented).toBe(false);
    expect(actualIsSelected()).toBe(true);
  });
});
