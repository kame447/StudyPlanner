import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserEventTarget } from '../lib/timelineDragInteractionLock.testUtils';
import type { Plan } from '../types/domain';
import { SCHEDULE_LONG_PRESS_MS } from '../lib/scheduleGestureTiming';
import type { WeekView as WeekViewComponent } from './WeekView';

vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: ReactNode) => children,
}));

const plan: Plan = {
  id: 'plan', seriesId: 'plan', userId: 'owner', title: '数学', subject: '数学', type: 'study',
  date: '2026-10-07', startTime: '09:00', endTime: '10:00', repeat: 'none', repeatUntil: null,
  excludedDates: [], recurrenceRules: [], memo: '',
  createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
};

describe('WeekView touch drag lifecycle', () => {
  let WeekView: typeof WeekViewComponent;
  let renderer: ReactTestRenderer | undefined;
  let browserWindow: BrowserEventTarget;
  let browserDocument: BrowserEventTarget & { visibilityState: string };
  let classes: Set<string>;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    classes = new Set();
    browserWindow = Object.assign(new BrowserEventTarget(), {
      setTimeout, clearTimeout, matchMedia: () => ({ matches: false }),
    });
    browserDocument = Object.assign(new BrowserEventTarget(), {
      visibilityState: 'visible',
      documentElement: {
        classList: {
          add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name),
          contains: (name: string) => classes.has(name),
        },
        style: { overflow: '', overscrollBehavior: '' },
      },
      body: { style: { overflow: '', overscrollBehavior: '' } },
    });
    vi.stubGlobal('window', browserWindow);
    vi.stubGlobal('document', browserDocument);
    vi.stubGlobal('navigator', { vibrate: vi.fn() });
    ({ WeekView } = await import('./WeekView'));
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const isLocked = () => classes.has('is-timeline-drag-interaction-locked');
  function nativeMove() {
    const event = new Event('touchmove', { cancelable: true });
    browserWindow.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const overlays = () => renderer!.root.findAll(node =>
    typeof node.props.className === 'string' && node.props.className.includes('schedule-week-drag-overlay'),
  );

  function mount() {
    const onMovePlan = vi.fn(async () => undefined);
    const scroll = {
      scrollLeft: 35, scrollTop: 120, scrollWidth: 900, clientWidth: 300,
      getBoundingClientRect: () => ({ left: 0, right: 300 }),
    };
    const column = { getBoundingClientRect: () => ({ width: 300, height: 1440 }) };
    const card = {
      isConnected: true,
      closest: (selector: string) => selector === '.schedule-week-preview-scroll' ? scroll : column,
      getBoundingClientRect: () => ({ left: 20, top: 80, width: 260, height: 60 }),
    };
    act(() => {
      renderer = create(<WeekView selectedDate={plan.date} plans={[plan]} actuals={[]}
        onOpenDay={vi.fn()} onMovePlan={onMovePlan} />);
    });
    const handlers = renderer!.root.findAllByType('button').find(button =>
      button.props.className?.includes('schedule-week-plan-button'),
    )!.props;
    const touch = (y = 100, count = 1) => ({
      currentTarget: card,
      touches: Array.from({ length: count }, (_, identifier) => ({ identifier, clientX: 100, clientY: y })),
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    return {
      onMovePlan, scroll, card,
      start() { act(() => handlers.onTouchStart(touch())); },
      arm(ms = SCHEDULE_LONG_PRESS_MS) { act(() => { vi.advanceTimersByTime(ms); }); },
      move() {
        const event = touch(160);
        act(() => handlers.onTouchMove(event));
        return event;
      },
      async end() { await act(async () => handlers.onTouchEnd(touch(160, 0))); },
      cancel() { act(() => handlers.onTouchCancel()); },
      unmount() { act(() => renderer!.unmount()); renderer = undefined; },
      showActuals() {
        card.isConnected = false;
        const button = renderer!.root.findAllByType('button').find(node => node.children.join('') === '記録');
        act(() => button!.props.onClick());
      },
    };
  }

  it('blocks the first native movement after a stationary long press, then commits and unlocks', async () => {
    const f = mount();
    f.start();
    expect(nativeMove()).toBe(false);
    f.arm();
    expect(isLocked()).toBe(true);
    expect(overlays()).toHaveLength(0);
    expect(nativeMove()).toBe(true);
    f.move();
    expect(overlays()).toHaveLength(1);
    expect(f.scroll.scrollLeft).toBe(35);
    expect(f.scroll.scrollTop).toBe(120);
    await f.end();
    expect(f.onMovePlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: plan.id }), {
      date: plan.date, startTime: '10:00', endTime: '11:00',
    });
    expect(isLocked()).toBe(false);
    expect(nativeMove()).toBe(false);
    expect(overlays()).toHaveLength(0);
  });

  it('moving just under the hold threshold scrolls; just over it starts the drag', async () => {
    const early = mount();
    early.start();
    early.arm(SCHEDULE_LONG_PRESS_MS - 1);
    expect(isLocked()).toBe(false);
    expect(early.move().preventDefault).not.toHaveBeenCalled();
    expect(overlays()).toHaveLength(0);
    await early.end();
    expect(early.onMovePlan).not.toHaveBeenCalled();
    early.unmount();

    const held = mount();
    held.start();
    held.arm(SCHEDULE_LONG_PRESS_MS - 1);
    held.arm(1);
    expect(isLocked()).toBe(true);
    expect(held.move().preventDefault).toHaveBeenCalled();
    expect(overlays()).toHaveLength(1);
    await held.end();
    expect(held.onMovePlan).toHaveBeenCalledOnce();
  });

  it('keeps an ordinary pre-long-press swipe scrollable without moving the plan', async () => {
    const f = mount();
    f.start();
    const event = f.move();
    f.arm();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(isLocked()).toBe(false);
    expect(nativeMove()).toBe(false);
    expect(overlays()).toHaveLength(0);
    await f.end();
    expect(f.onMovePlan).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'multitouch', 'hidden', 'unmount'])('unlocks an active weekly drag on %s without saving', interruption => {
    const f = mount();
    f.start();
    f.arm();
    f.move();
    expect(isLocked()).toBe(true);
    if (interruption === 'cancel') f.cancel();
    if (interruption === 'unmount') f.unmount();
    if (interruption === 'hidden') {
      browserDocument.visibilityState = 'hidden';
      act(() => { browserDocument.dispatchEvent(new Event('visibilitychange')); });
    }
    if (interruption === 'multitouch') {
      const event = new Event('touchstart');
      Object.defineProperty(event, 'touches', { value: [{ identifier: 0 }, { identifier: 1 }] });
      act(() => { browserWindow.dispatchEvent(event); });
    }
    expect(isLocked()).toBe(false);
    expect(nativeMove()).toBe(false);
    expect(f.onMovePlan).not.toHaveBeenCalled();
    if (renderer) expect(overlays()).toHaveLength(0);
  });

  it.each(['pending', 'armed', 'active'])('unlocks when changing to actuals removes the card in the %s phase', async phase => {
    const f = mount();
    f.start();
    if (phase !== 'pending') f.arm();
    if (phase === 'active') f.move();
    f.showActuals();
    f.arm();
    f.move();
    expect(isLocked()).toBe(false);
    expect(nativeMove()).toBe(false);
    expect(overlays()).toHaveLength(0);
    await f.end();
    expect(f.onMovePlan).not.toHaveBeenCalled();
  });

  it.each([
    ['undo', 'pointer'], ['redo', 'pointer'],
    ['undo', 'touch'], ['redo', 'touch'],
    ['undo', 'rejected'], ['redo', 'rejected'],
    ['undo', 'fifo'], ['redo', 'fifo'],
  ] as const)('retains a newer independent drag during %s (%s)', async (operation, order) => {
    let rows = [plan, { ...plan, id: 'other', seriesId: 'other', title: '国語', startTime: '13:00', endTime: '14:00' }];
    let ack: Promise<void> | undefined;
    const onMovePlan = vi.fn(async (item: Plan, target: { date: string; startTime: string; endTime: string }) => {
      // Mirror the optimistic UI update; persistence may settle later.
      rows = rows.map(row => row.id === item.id ? { ...row, ...target } : row);
      renderer!.update(tree());
      try {
        await ack;
      } catch (error) {
        rows = rows.map(row => row.id === item.id ? item : row);
        renderer!.update(tree());
        throw error;
      }
    });
    function tree() {
      return <WeekView selectedDate={plan.date} plans={rows} actuals={[]} onOpenDay={vi.fn()} onMovePlan={onMovePlan} />;
    }
    act(() => { renderer = create(tree()); });
    const history = (label: string) => renderer!.root.findByProps({ 'aria-label': label });
    const undo = () => history('変更を元に戻す');
    const redo = () => history('変更をやり直す');
    const scroll = { scrollLeft: 0, scrollTop: 23, scrollWidth: 300, clientWidth: 300 };
    const column = { getBoundingClientRect: () => ({ width: 300, height: 1440 }) };
    const card = {
      isConnected: true, setPointerCapture: vi.fn(),
      closest: (s: string) => s === '.schedule-week-preview-scroll' ? scroll : column,
      getBoundingClientRect: () => ({ left: 20, top: 80, width: 260, height: 60 }),
    };
    const button = (name: string) => renderer!.root.findAllByType('button').find(node =>
      node.props.className?.includes('schedule-week-plan-button') && node.props.title?.startsWith(name),
    )!;
    const swipe = (y: number) => ({ currentTarget: card, touches: [{ identifier: 1, clientX: 100, clientY: y }],
      preventDefault: vi.fn(), stopPropagation: vi.fn() });
    async function drag(name: string) {
      if (order !== 'pointer') {
        act(() => button(name).props.onTouchStart(swipe(100)));
        act(() => { vi.advanceTimersByTime(SCHEDULE_LONG_PRESS_MS); });
        expect(isLocked()).toBe(true);
        act(() => button(name).props.onTouchMove(swipe(160)));
        expect(overlays()).toHaveLength(1);
        await act(async () => { button(name).props.onTouchEnd({ ...swipe(160), touches: [] }); });
        expect(isLocked()).toBe(false);
        expect(overlays()).toHaveLength(0);
        return;
      }
      const evt = { pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, currentTarget: card,
        clientX: 100, clientY: 100, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      act(() => button(name).props.onPointerDown(evt));
      act(() => button(name).props.onPointerMove({ ...evt, clientY: 160 }));
      expect(overlays()).toHaveLength(1);
      await act(async () => { button(name).props.onPointerUp({ ...evt, clientY: 160 }); });
      expect(overlays()).toHaveLength(0);
    }
    await drag('数学');
    expect(rows[0].startTime).toBe('10:00');
    if (operation === 'redo') await act(async () => { undo().props.onClick(); });
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    ack = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    await act(async () => { (operation === 'undo' ? undo() : redo()).props.onClick(); });
    ack = undefined;
    expect(undo().props.disabled && redo().props.disabled).toBe(true);
    expect(rows[0].startTime).toBe(operation === 'undo' ? '09:00' : '10:00');
    const beforeRepeat = onMovePlan.mock.calls.length;
    await act(async () => { undo().props.onClick(); redo().props.onClick(); });
    expect(onMovePlan).toHaveBeenCalledTimes(beforeRepeat);
    if (order === 'fifo') await act(async () => { resolve(); });
    await drag('国語');
    expect(rows[1].startTime).toBe('14:00');
    expect(undo().props.disabled && redo().props.disabled).toBe(order !== 'fifo');
    // The very next swipe is below the long-press threshold. It must neither
    // claim the drag lock nor submit a third movement, even with a late save.
    const count = onMovePlan.mock.calls.length;
    const movement = swipe(24);
    act(() => button('国語').props.onTouchStart(swipe(100)));
    act(() => button('国語').props.onTouchMove(movement));
    expect(movement.preventDefault).not.toHaveBeenCalled();
    expect(nativeMove()).toBe(false);
    act(() => button('国語').props.onTouchEnd({ ...swipe(24), touches: [] }));
    expect(onMovePlan).toHaveBeenCalledTimes(count);
    if (order !== 'fifo') await act(async () => {
      if (order === 'rejected') reject(new Error('save failed'));
      else resolve();
    });
    const aAtOrigin = (operation === 'undo') !== (order === 'rejected');
    const expectedA = aAtOrigin ? '09:00' : '10:00';
    expect(undo().props.disabled).toBe(false);
    const staleRedo = !redo().props.disabled;
    await act(async () => { undo().props.onClick(); });
    expect({ staleRedo, target: onMovePlan.mock.calls[onMovePlan.mock.calls.length - 1][0].id, starts: rows.map(row => row.startTime) })
      .toEqual({ staleRedo: false, target: 'other', starts: [expectedA, '13:00'] });
    expect(undo().props.disabled).toBe(aAtOrigin);
    expect(redo().props.disabled).toBe(false);
    expect(scroll.scrollTop).toBe(23);
  });
});
