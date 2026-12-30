import { useCallback, useRef, useState } from 'react';

export interface UndoRedoHistoryEntry<TKey, TValue> {
  key: TKey;
  before: TValue;
  after: TValue;
}

interface UndoRedoHistoryOptions {
  limit?: number;
}

export function useUndoRedoHistory<TKey, TValue>(
  options: UndoRedoHistoryOptions = {},
) {
  const limit = Math.max(1, Math.round(options.limit ?? 40));
  type Entry = UndoRedoHistoryEntry<TKey, TValue>;
  type Stacks = { undo: Entry[]; redo: Entry[] };
  type Apply = (entry: Entry, target: TValue) => void | Promise<void>;

  const historyRef = useRef<Stacks>({ undo: [], redo: [] });
  const pendingRef = useRef<Stacks | null>(null);
  const busyRef = useRef(false);
  const [isBusy, setIsBusy] = useState(false);
  const [, forceRender] = useState(0);

  const refresh = useCallback(() => {
    forceRender((current) => current + 1);
  }, []);

  const record = useCallback(
    (entry: Entry) => {
      // Independent edits can finish before the pending undo/redo. Keep
      // the same bounded suffix whether that earlier action succeeds or fails.
      const append = (stacks: Stacks): Stacks => ({
        undo: [...stacks.undo, entry].slice(-limit),
        redo: [],
      });
      historyRef.current = append(historyRef.current);
      if (pendingRef.current) pendingRef.current = append(pendingRef.current);
      refresh();
    },
    [limit, refresh],
  );

  const clear = useCallback(() => {
    historyRef.current = { undo: [], redo: [] };
    // Do not let an old completion repopulate the cleared history.
    pendingRef.current = null;
    refresh();
  }, [refresh]);

  const transfer = useCallback(
    async (direction: 'undo' | 'redo', apply: Apply) => {
      if (busyRef.current) return false;
      const stacks = historyRef.current;
      const source = stacks[direction];
      const entry = source[source.length - 1];
      if (!entry) return false;

      const isUndo = direction === 'undo';
      pendingRef.current = isUndo
        ? { undo: source.slice(0, -1), redo: [...stacks.redo, entry].slice(-limit) }
        : { undo: [...stacks.undo, entry].slice(-limit), redo: source.slice(0, -1) };
      busyRef.current = true;
      setIsBusy(true);
      try {
        await apply(entry, isUndo ? entry.before : entry.after);
        if (pendingRef.current) {
          historyRef.current = pendingRef.current;
          refresh();
        }
        return true;
      } finally {
        pendingRef.current = null;
        busyRef.current = false;
        setIsBusy(false);
      }
    },
    [limit, refresh],
  );

  const undo = useCallback((apply: Apply) => transfer('undo', apply), [transfer]);
  const redo = useCallback((apply: Apply) => transfer('redo', apply), [transfer]);
  const stacks = historyRef.current;
  return {
    record,
    clear,
    undo,
    redo,
    isBusy,
    hasHistory: stacks.undo.length > 0 || stacks.redo.length > 0,
    canUndo: stacks.undo.length > 0 && !isBusy,
    canRedo: stacks.redo.length > 0 && !isBusy,
  };
}
