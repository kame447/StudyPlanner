import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUndoRedoHistory } from './useUndoRedoHistory';

const entry = (key: string) => ({ key, before: 1, after: 2 });
type Direction = 'undo' | 'redo';

describe('history while an action is awaiting persistence', () => {
  let renderer: ReactTestRenderer;
  let history: ReturnType<typeof useUndoRedoHistory<string, number>>;

  function Probe() {
    history = useUndoRedoHistory<string, number>({ limit: 2 });
    return null;
  }

  afterEach(() => { act(() => renderer.unmount()); });

  async function consume(direction: Direction) {
    const keys: string[] = [];
    await act(async () => {
      for (let i = 0; i < 4; i++) {
        if (!await history[direction]((item, value) => {
          expect(value).toBe(direction === 'undo' ? item.before : item.after);
          keys.push(item.key);
        })) break;
      }
    });
    return keys;
  }

  async function start(direction: Direction) {
    act(() => { renderer = create(<Probe />); });
    act(() => {
      history.record(entry('earlier'));
      history.record(entry('a'));
    });
    if (direction === 'redo') await act(async () => { await history.undo(() => {}); });
    let resolve!: () => void;
    let reject!: (reason: Error) => void;
    const ack = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    let pending!: Promise<boolean>;
    act(() => { pending = history[direction](() => ack); });
    expect(history.isBusy).toBe(true);
    expect(history.canUndo || history.canRedo).toBe(false);
    return async (succeed = true) => {
      await act(async () => {
        if (succeed) {
          resolve();
          await expect(pending).resolves.toBe(true);
        } else {
          reject(new Error('not saved'));
          await expect(pending).rejects.toThrow('not saved');
        }
      });
      expect(history.isBusy).toBe(false);
    };
  }

  it('undoes in reverse order and redoes in original order, with bounded capacity', async () => {
    act(() => { renderer = create(<Probe />); });
    act(() => {
      history.record(entry('evicted'));
      history.record(entry('a'));
      history.record(entry('b'));
    });
    expect(await consume('undo')).toEqual(['b', 'a']);
    expect(await consume('redo')).toEqual(['a', 'b']);
    expect(history.canRedo).toBe(false);
    expect(history.canUndo).toBe(true);
  });

  describe.each(['undo', 'redo'] as const)('%s', direction => {
    it('refuses a second undo or redo until the first settles', async () => {
      const finish = await start(direction);
      const nested = vi.fn();
      await expect(history.undo(nested)).resolves.toBe(false);
      await expect(history.redo(nested)).resolves.toBe(false);
      expect(nested).not.toHaveBeenCalled();
      await finish();
      expect(history.isBusy).toBe(false);
    });

    it('retains only the new branch after clear even if persistence rejects', async () => {
      const finish = await start(direction);
      act(() => {
        history.clear();
        history.record(entry('b'));
      });
      await finish(false);
      expect(history.canRedo).toBe(false);
      expect(await consume('undo')).toEqual(['b']);
    });

    it('keeps newer records and invalidates any previous redo branch', async () => {
      const finish = await start(direction);
      act(() => history.record(entry('b')));
      await finish();
      expect(history.canRedo).toBe(false);
      expect(await consume('undo')).toEqual(['b', direction === 'undo' ? 'earlier' : 'a']);
    });

    it('does not resurrect history after clear or accept overlapping actions', async () => {
      const finish = await start(direction);
      act(() => history.clear());
      act(() => history.record(entry('b')));
      const nested = vi.fn();
      await expect(history.undo(nested)).resolves.toBe(false);
      expect(nested).not.toHaveBeenCalled();
      await finish();
      expect(history.canRedo).toBe(false);
      expect(await consume('undo')).toEqual(['b']);
    });

    it('stays empty if cleared with no later record', async () => {
      const finish = await start(direction);
      act(() => history.clear());
      await finish();
      expect(history.hasHistory).toBe(false);
    });

    it('preserves the exact bounded suffix even with duplicate records', async () => {
      const finish = await start(direction);
      const duplicate = entry('duplicate');
      act(() => {
        history.record(entry('b'));
        history.record(duplicate);
        history.record(duplicate);
      });
      await finish();
      expect(history.canRedo).toBe(false);
      expect(await consume('undo')).toEqual(['duplicate', 'duplicate']);
    });

    it('retains independent records on rejection', async () => {
      const finish = await start(direction);
      act(() => history.record(entry('b')));
      await finish(false);
      expect(history.canRedo).toBe(false);
      expect(await consume('undo')).toEqual(['b', direction === 'undo' ? 'a' : 'earlier']);
    });

    it('allows retry on rejection if no other records arrived', async () => {
      const finish = await start(direction);
      await finish(false);
      expect(await consume(direction)).toEqual(direction === 'undo' ? ['a', 'earlier'] : ['a']);
    });

    it('transfers exactly one record on uncontested success', async () => {
      const finish = await start(direction);
      await finish();
      expect(history.canRedo).toBe(direction === 'undo');
      expect(await consume('undo')).toEqual(direction === 'undo' ? ['earlier'] : ['a', 'earlier']);
    });
  });
});
