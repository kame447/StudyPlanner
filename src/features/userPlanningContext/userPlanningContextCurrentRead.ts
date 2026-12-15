import type { CurrentUserPlanningContextReadV1 } from './userPlanningContextRepository';
import type { UserPlanningContextRecordV1 } from './userPlanningContextTypes';

export type CurrentConsumedMemoryRead =
  | { status: 'available'; records: readonly UserPlanningContextRecordV1[] }
  | { status: 'unavailable' | 'changed' };

/** Resolve only the consumed IDs from the current owner read. This proves eligibility,
 * not equality to what an earlier model saw or authority to adopt its answer. */
export function resolveCurrentConsumedMemory(
  current: CurrentUserPlanningContextReadV1 | undefined,
  ownerId: string,
  consumedIds: readonly string[],
): CurrentConsumedMemoryRead {
  if (current?.status !== 'available' || !current.state.shared || current.state.snapshot.ownerId !== ownerId) {
    return { status: 'unavailable' };
  }
  const required = new Set(consumedIds);
  const matched = new Map<string, UserPlanningContextRecordV1>();
  for (const record of current.state.snapshot.records) {
    if (!required.has(record.id)) continue;
    if (matched.has(record.id) || record.ownerId !== ownerId || record.origin !== 'user_confirmed' || record.status !== 'active') {
      return { status: 'changed' };
    }
    matched.set(record.id, record);
  }
  if (matched.size !== required.size) return { status: 'changed' };
  return { status: 'available', records: [...matched.values()] };
}
