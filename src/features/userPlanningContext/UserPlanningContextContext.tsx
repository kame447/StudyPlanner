import { startupTiming } from '../../lib/startupTiming';
import { AiProviderError } from '../../../shared/aiProviderFailure';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import {
  normalizeUserPlanningContextDateInputV1,
  userPlanningContextDateEditorTextV1,
} from './userPlanningContextDateExpression';
import {
  createUserConfirmedPlanningContextRecordV1,
  hydrateUserPlanningContextSnapshotV1,
  isUserPlanningContextVisibleV1,
  loadUserPlanningContextSnapshotV1,
  readUserPlanningContextSnapshotV1,
} from './userPlanningContextSpace';
import {
  interpretUserPlanningContextNaturalLanguageV2,
  userPlanningContextExternalOwnerMessageV2,
} from './userPlanningContextNaturalLanguageV2';
import { getUserPlanningContextRepositoryV1 } from './userPlanningContextRepository';
import { publishUserPlanningContextForgottenV1, subscribeUserPlanningContextCommittedV1 } from './userPlanningContextSyncEvents';
import type {
  UserPlanningContextRecordV1,
  UserPlanningContextSemanticKindV1,
  UserPlanningContextSnapshotV1,
} from './userPlanningContextTypes';
import { createEmptyUserPlanningContextSnapshotV1 } from './userPlanningContextTypes';

export interface UserPlanningContextEditorInputV1 {
  existingRecordId?: string | null;
  kind: UserPlanningContextSemanticKindV1;
  label: string;
  value: string;
  dateText?: string | null;
}

export interface UserPlanningContextNaturalLanguageInputV2 {
  existingRecordId?: string | null;
  text: string;
}

export interface UserPlanningContextContextValueV1 {
  snapshot: UserPlanningContextSnapshotV1;
  records: UserPlanningContextRecordV1[];
  loading: boolean;
  syncing: boolean;
  unavailable: boolean;
  shared: boolean;
  error: string | null;
  saveRecord(input: UserPlanningContextEditorInputV1): Promise<void>;
  saveNaturalLanguage(input: UserPlanningContextNaturalLanguageInputV2): Promise<void>;
  removeRecord(recordId: string): Promise<void>;
}

const UserPlanningContextContext = createContext<UserPlanningContextContextValueV1 | null>(null);

function currentDateInJapan(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

// A save or forget the user just asked for must say that nothing changed, and what to do next.
const MEMORY_SAVE_FAILED_MESSAGE = 'この内容を覚えておけませんでした（保存されていません）。通信を確認して、もう一度お試しください。';
const MEMORY_FORGET_FAILED_MESSAGE = 'この内容を忘れられませんでした（まだ覚えています）。通信を確認して、もう一度お試しください。';
// The AI call failed before anything was saved; a provider's own message is never shown to the user.
const MEMORY_INTERPRET_FAILED_MESSAGE = 'AIが内容を整理できませんでした（保存されていません）。通信を確認して、もう一度お試しください。';

function reportSyncFailure(
  error: unknown,
  action: string,
  message = 'AIが覚えている情報を同期できませんでした。',
): string {
  console.error(`[UserPlanningContext] ${action}`, error);
  return message;
}

export function userPlanningContextDateTextV1(record: UserPlanningContextRecordV1): string {
  return userPlanningContextDateEditorTextV1(record.dateExpression);
}

export function normalizeUserPlanningContextDateTextV1(value: string): string | null {
  return normalizeUserPlanningContextDateInputV1(value);
}

export function UserPlanningContextProvider({
  ownerId,
  children,
}: PropsWithChildren<{ ownerId: string }>) {
  const repository = useMemo(() => getUserPlanningContextRepositoryV1(), []);
  // Children remain hidden until initialization reads the authoritative local snapshot.
  const [snapshot, setSnapshot] = useState<UserPlanningContextSnapshotV1>(() =>
    createEmptyUserPlanningContextSnapshotV1(ownerId));
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyRepositoryState = useCallback((next: {
    snapshot: UserPlanningContextSnapshotV1;
    shared: boolean;
  }) => {
    hydrateUserPlanningContextSnapshotV1(next.snapshot);
    setSnapshot(loadUserPlanningContextSnapshotV1({
      ownerId: next.snapshot.ownerId,
      currentDate: currentDateInJapan(),
    }));
    setShared(next.shared);
    setError(null);
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribeRemote: () => void = () => undefined;
    let unsubscribeCommitted: () => void = () => undefined;

    const initialize = async () => {
      setLoading(true);
      const local = readUserPlanningContextSnapshotV1({ ownerId, currentDate: currentDateInJapan() });
      setUnavailable(local.kind === 'unavailable');
      setSnapshot(local.kind === 'available' ? local.snapshot : createEmptyUserPlanningContextSnapshotV1(ownerId));
      try {
        if (local.kind === 'unavailable') {
          throw new Error(`Long-term memory read failed: ${local.reason}`);
        }
        const initial = await startupTiming.measure('memory', () => repository.initialize(ownerId, local.snapshot));
        if (!active) return;
        applyRepositoryState(initial);
        unsubscribeRemote = repository.subscribe(
          ownerId,
          (next) => {
            if (!active) return;
            applyRepositoryState(next);
          },
          (subscriptionError) => {
            if (!active) return;
            setError(reportSyncFailure(subscriptionError, 'subscription failed'));
          },
        );
        unsubscribeCommitted = subscribeUserPlanningContextCommittedV1((event) => {
          if (!active || event.ownerId !== ownerId || event.records.length === 0) return;
          setSyncing(true);
          void repository.upsertInferredRecords(ownerId, event.records)
            .then((next) => {
              if (active) applyRepositoryState(next);
            })
            .catch((syncError: unknown) => {
              if (active) setError(reportSyncFailure(syncError, 'semantic context sync failed'));
            })
            .finally(() => {
              if (active) setSyncing(false);
            });
        });
      } catch (initializeError) {
        if (!active) return;
        setShared(false);
        setError(reportSyncFailure(initializeError, 'initialization failed'));
      } finally {
        if (active) setLoading(false);
      }
    };

    void initialize();
    return () => {
      active = false;
      unsubscribeRemote();
      unsubscribeCommitted();
    };
  }, [applyRepositoryState, ownerId, repository]);

  const assertWritable = useCallback(() => {
    // Only a successful initialization releases the latch. A repaired source can be retried on reload.
    if (unavailable || readUserPlanningContextSnapshotV1({ ownerId, currentDate: currentDateInJapan() }).kind === 'unavailable') {
      const message = 'AIが覚えている情報を読み取れないため変更できません。再読み込み後にもう一度お試しください。';
      setUnavailable(true);
      setError(current => current ?? message);
      throw new Error(message);
    }
  }, [ownerId, unavailable]);

  const saveRecord = useCallback(async (input: UserPlanningContextEditorInputV1) => {
    assertWritable();
    const existing = input.existingRecordId
      ? snapshot.records.find((record) => record.id === input.existingRecordId) ?? null
      : null;
    const dateExpression = input.kind === 'goal_event'
      ? normalizeUserPlanningContextDateTextV1(input.dateText ?? '')
      : null;
    const record = createUserConfirmedPlanningContextRecordV1({
      ownerId,
      kind: input.kind,
      label: input.label,
      value: input.value.trim() || null,
      dateExpression,
      currentDate: currentDateInJapan(),
      existingId: existing?.id,
    });
    setSyncing(true);
    setError(null);
    try {
      const next = await repository.saveUserConfirmedRecord(ownerId, record, existing?.id ?? null);
      applyRepositoryState(next);
    } catch (saveError) {
      const message = reportSyncFailure(saveError, 'legacy settings save failed');
      setError(message);
      throw new Error(message);
    } finally {
      setSyncing(false);
    }
  }, [applyRepositoryState, assertWritable, ownerId, repository, snapshot.records]);

  const saveNaturalLanguage = useCallback(async (input: UserPlanningContextNaturalLanguageInputV2) => {
    assertWritable();
    const existing = input.existingRecordId
      ? snapshot.records.find((record) => record.id === input.existingRecordId) ?? null
      : null;
    setSyncing(true);
    setError(null);
    try {
      const interpreted = await interpretUserPlanningContextNaturalLanguageV2({
        text: input.text,
        existingRecord: existing,
      }).catch((interpretError: unknown) => {
        if (interpretError instanceof AiProviderError) {
          throw new Error(reportSyncFailure(interpretError, 'natural-language interpretation failed', MEMORY_INTERPRET_FAILED_MESSAGE));
        }
        throw interpretError;
      });
      if (interpreted.targetDomain !== 'user_context') {
        throw new Error(userPlanningContextExternalOwnerMessageV2(interpreted.targetDomain));
      }
      if (!interpreted.kind || !interpreted.label) {
        throw new Error('AIが覚える内容を整理できませんでした。');
      }
      const record = createUserConfirmedPlanningContextRecordV1({
        ownerId,
        kind: interpreted.kind,
        label: interpreted.label,
        value: interpreted.value,
        dateExpression: interpreted.dateExpression,
        currentDate: currentDateInJapan(),
        sourceText: interpreted.displayText,
        existingId: existing?.id,
      });
      assertWritable();
      try {
        const next = await repository.saveUserConfirmedRecord(ownerId, record, existing?.id ?? null);
        applyRepositoryState(next);
      } catch (saveError) {
        const message = reportSyncFailure(saveError, 'natural-language settings save failed', MEMORY_SAVE_FAILED_MESSAGE);
        setError(message);
        throw new Error(message);
      }
    } finally {
      setSyncing(false);
    }
  }, [applyRepositoryState, assertWritable, ownerId, repository, snapshot.records]);

  const removeRecord = useCallback(async (recordId: string) => {
    assertWritable();
    setSyncing(true);
    setError(null);
    try {
      const next = await repository.removeRecord(ownerId, recordId);
      applyRepositoryState(next);
      publishUserPlanningContextForgottenV1({ ownerId, recordId });
    } catch (removeError) {
      const message = reportSyncFailure(removeError, 'forget failed', MEMORY_FORGET_FAILED_MESSAGE);
      setError(message);
      throw new Error(message);
    } finally {
      setSyncing(false);
    }
  }, [applyRepositoryState, assertWritable, ownerId, repository]);

  const visibleRecords = useMemo(
    () => snapshot.records.filter(isUserPlanningContextVisibleV1),
    [snapshot.records],
  );

  const value = useMemo<UserPlanningContextContextValueV1>(() => ({
    snapshot,
    records: visibleRecords,
    loading,
    syncing,
    unavailable,
    shared,
    error,
    saveRecord,
    saveNaturalLanguage,
    removeRecord,
  }), [error, loading, removeRecord, saveNaturalLanguage, saveRecord, shared, snapshot, syncing, unavailable, visibleRecords]);

  if (loading) return null;

  return (
    <UserPlanningContextContext.Provider value={value}>
      {children}
    </UserPlanningContextContext.Provider>
  );
}

export function useUserPlanningContextV1(): UserPlanningContextContextValueV1 {
  const value = useContext(UserPlanningContextContext);
  if (!value) throw new Error('UserPlanningContextProvider is missing.');
  return value;
}

export function useOptionalUserPlanningContextV1(): UserPlanningContextContextValueV1 | null {
  return useContext(UserPlanningContextContext);
}
