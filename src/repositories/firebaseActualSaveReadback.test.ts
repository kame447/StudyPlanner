import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vnextActualRecordId } from '../features/weeklyPlanning/vnext/weeklyPlanningVNextStudyRecords';
import { ActualSaveReadbackUnknownError, type ActualSaveIntentRecord } from '../features/weeklyPlanning/vnext/weeklyPlanningVNextActualSaveReadback';
import { readAndClassifyActualSaveFromServer } from '../features/weeklyPlanning/vnext/weeklyPlanningVNextActualSaveServerReadback';

const sdk = vi.hoisted(() => ({ getDocs: vi.fn(), getDocsFromServer: vi.fn() }));
vi.mock('firebase/firestore', () => ({ ...sdk,
  collection: (_db: unknown, name: string) => ({ name }),
  documentId: () => '__name__',
  where: (field: string, op: string, value: string | readonly string[]) => ({ field, op, value }),
  and: (...filters: unknown[]) => ({ op: 'and', filters }),
  or: (...filters: unknown[]) => ({ op: 'or', filters }),
  query: (source: unknown, ...constraints: unknown[]) => ({ source, constraints }),
}));

const OWNER = 'owner-a';
const attempted: ActualSaveIntentRecord[] = ['数学', '英語', '国語', '化学', '物理', '生物'].map((subject, index) => {
  const occurrenceDate = `2026-10-${26 + index}`;
  return { id: vnextActualRecordId(OWNER, occurrenceDate, subject), occurrenceDate, subject, minutes: 30 + index * 5 };
});
const saved = (record: ActualSaveIntentRecord) => ({ id: record.id, userId: OWNER,
  occurrenceDate: record.occurrenceDate, subject: record.subject, actualDurationMinutes: record.minutes });
const db = {} as Firestore;
const authState: { currentUser: { uid: string } | null } = { currentUser: { uid: OWNER } };
const auth = authState as unknown as Auth;
const run = () => readAndClassifyActualSaveFromServer({ firestoreDb: db, firebaseAuth: auth, ownerId: OWNER, attempted });

type Filter = { field: string; op: string; value: string } | { op: string; filters: Filter[] };
function requestedIds(request: { source: { name: string }; constraints: Filter[] }): string[] {
  expect(request.source.name).toBe('actuals');
  expect(request.constraints).toHaveLength(1);
  const group = request.constraints[0];
  if (!('filters' in group)) throw new Error('Expected owner AND ranges');
  expect(group.op).toBe('and');
  expect(group.filters).toHaveLength(2);
  const [owner, batch] = group.filters;
  expect(owner).toEqual({ field: 'userId', op: '==', value: OWNER });
  if (!('filters' in batch)) throw new Error('Expected OR ranges');
  expect(batch.op).toBe('or');
  expect(batch.filters.length).toBeLessThanOrEqual(30);
  return batch.filters.map(range => {
    if (!('filters' in range)) throw new Error('Expected exact range');
    expect(range.op).toBe('and');
    expect(range.filters).toHaveLength(2);
    const [lower, upper] = range.filters;
    if (!('value' in lower)) throw new Error('Expected ID');
    expect(lower).toEqual({ field: '__name__', op: '>=', value: lower.value });
    expect(upper).toEqual({ field: '__name__', op: '<=', value: lower.value });
    return lower.value;
  });
}

describe('actual-save server-only readback port', () => {
  beforeEach(() => {
    vi.clearAllMocks(); authState.currentUser = { uid: OWNER };
    sdk.getDocsFromServer.mockResolvedValue({ docs: [], metadata: { fromCache: false, hasPendingWrites: false } });
  });

  it.each([
    { label: 'zero', rows: [], status: 'not_saved', confirmed: 0, conflicts: 0 },
    { label: 'six', rows: attempted.map(saved), status: 'saved', confirmed: 6, conflicts: 0 },
    { label: 'partial', rows: attempted.slice(0, 3).map(saved), status: 'partial', confirmed: 3, conflicts: 0 },
    { label: 'different minutes', rows: attempted.map((record, index) => ({ ...saved(record),
      actualDurationMinutes: index === 5 ? record.minutes + 1 : record.minutes })), status: 'partial', confirmed: 5, conflicts: 1 },
  ])('classifies $label from one exact owner batch without cache reads', async ({ rows, status, confirmed, conflicts }) => {
    sdk.getDocsFromServer.mockImplementation(async request => {
      expect(requestedIds(request)).toEqual(attempted.map(record => record.id));
      // Firestore's query order need not match the order of the attempted IDs.
      return { docs: [...rows].reverse().map(row => ({ id: row.id, data: () => row })),
        metadata: { fromCache: false, hasPendingWrites: false } };
    });
    const result = await run();
    expect(result.status).toBe(status);
    expect(result.confirmedIds).toHaveLength(confirmed);
    expect(result.conflictingIds).toHaveLength(conflicts);
    expect(sdk.getDocsFromServer).toHaveBeenCalledTimes(1);
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });

  it.each([31, 200])('reads %i distinct IDs in bounded owner batches and classifies in intent order', async count => {
    const records = Array.from({ length: count }, (_, index) => {
      const subject = '科目' + index;
      const occurrenceDate = '2026-10-26';
      return { id: vnextActualRecordId(OWNER, occurrenceDate, subject), occurrenceDate, subject, minutes: 30 };
    });
    const rows = records.filter((_, index) => index % 3 !== 0).map(saved);
    sdk.getDocsFromServer.mockImplementation(async request => {
      const ids = requestedIds(request);
      return { docs: rows.filter(row => ids.includes(row.id)).reverse().map(row => ({ id: row.id, data: () => row })),
        metadata: { fromCache: false, hasPendingWrites: false } };
    });
    const result = await readAndClassifyActualSaveFromServer({ firestoreDb: db, firebaseAuth: auth, ownerId: OWNER, attempted: records });
    expect(result.status).toBe('partial');
    expect(result.confirmedIds).toEqual(rows.map(row => row.id));
    expect(result.unconfirmedRecords).toEqual(records.filter((_, index) => index % 3 === 0));
    expect(result.conflictingIds).toEqual([]);
    expect(sdk.getDocsFromServer).toHaveBeenCalledTimes(Math.ceil(count / 30));
    expect(sdk.getDocsFromServer.mock.calls.flatMap(([request]) => requestedIds(request)))
      .toEqual(records.map(record => record.id));
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });

  it.each([
    { metadata: { fromCache: true, hasPendingWrites: false }, reason: 'unconfirmed_snapshot' },
    { metadata: { fromCache: false, hasPendingWrites: true }, reason: 'unconfirmed_snapshot' },
    { metadata: undefined, reason: 'unconfirmed_snapshot' },
  ])('keeps unconfirmed metadata unknown: $metadata', async ({ metadata, reason }) => {
    sdk.getDocsFromServer.mockResolvedValue({ docs: [], metadata });
    await expect(run()).rejects.toMatchObject({ name: 'ActualSaveReadbackUnknownError', reason });
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });

  it.each([{ code: 'unavailable', reason: 'unavailable' }, { code: 'permission-denied', reason: 'permission_denied' }])
  ('keeps $code unknown without a fallback', async ({ code, reason }) => {
    sdk.getDocsFromServer.mockRejectedValue({ code });
    await expect(run()).rejects.toMatchObject({ name: 'ActualSaveReadbackUnknownError', reason });
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'unavailable', reason: 'unavailable' },
    { failure: 'cached', reason: 'unconfirmed_snapshot' },
    { failure: 'pending', reason: 'unconfirmed_snapshot' },
  ])('does not classify a successful batch when the other is $failure', async ({ failure, reason }) => {
    const records = Array.from({ length: 31 }, (_, index) => {
      const subject = '科目' + index;
      const occurrenceDate = '2026-10-26';
      return { id: vnextActualRecordId(OWNER, occurrenceDate, subject), occurrenceDate, subject, minutes: 30 };
    });
    sdk.getDocsFromServer.mockResolvedValueOnce({
      docs: records.slice(0, 30).map(record => ({ id: record.id, data: () => saved(record) })),
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    if (failure === 'unavailable') sdk.getDocsFromServer.mockRejectedValueOnce({ code: 'unavailable' });
    else sdk.getDocsFromServer.mockResolvedValueOnce({ docs: [],
      metadata: { fromCache: failure === 'cached', hasPendingWrites: failure === 'pending' } });
    await expect(readAndClassifyActualSaveFromServer({ firestoreDb: db, firebaseAuth: auth,
      ownerId: OWNER, attempted: records })).rejects.toMatchObject({ reason });
    expect(sdk.getDocsFromServer).toHaveBeenCalledTimes(2);
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });

  it('rejects missing or changed auth before accepting any server result', async () => {
    authState.currentUser = null;
    await expect(run()).rejects.toBeInstanceOf(ActualSaveReadbackUnknownError);
    expect(sdk.getDocsFromServer).not.toHaveBeenCalled();
    authState.currentUser = { uid: OWNER };
    sdk.getDocsFromServer.mockImplementation(async () => {
      authState.currentUser = { uid: 'other-owner' };
      return { docs: [], metadata: { fromCache: false, hasPendingWrites: false } };
    });
    await expect(run()).rejects.toMatchObject({ reason: 'auth_mismatch' });
    expect(sdk.getDocs).not.toHaveBeenCalled();
  });
});
