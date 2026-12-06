// Review and withdrawal of the stored advice (#246 slice 3), and what the UI shows of it. A review is the user's own
// explicit action on the one active proposal: adopting it records the decision and nothing else. It is not a fact,
// not a plan input and not a save; promotion into planning is a later slice.
import type { ConsultationSessionState, ReviewDecision } from '../../consultation/contracts';
import { applyReviewDecision } from '../../consultation/state';
import { findActiveAdvice } from '../../consultation/adviceReviewRead';
import type { CurrentUserPlanningContextReadV1 } from '../../../userPlanningContext/userPlanningContextRepository';
import { withdrawProposalsDerivedFrom } from '../../consultation/storage';
import { serializeWeeklyPlanningVNextSessionCheckpoint } from './weeklyPlanningVNextSessionCheckpoint';
import { readWeeklyPlanningVNextExperimentalSession } from './weeklyPlanningVNextSessionRead';
import type { WeeklyPlanningVNextExperimentalPorts, WeeklyPlanningVNextExperimentalScope } from './weeklyPlanningVNextExperimentalSession';

type Scope = Pick<WeeklyPlanningVNextExperimentalScope, 'ownerId' | 'weekStartDate' | 'conversationId'>;
type Ports = Pick<WeeklyPlanningVNextExperimentalPorts, 'checkpoint' | 'legacyV5Checkpoint' | 'now'>;

export { projectAdviceView as projectWeeklyPlanningVNextAdvice, type AdviceView as WeeklyPlanningVNextAdviceView } from '../../consultation/adviceView';

export interface WeeklyPlanningVNextAdviceReviewRequest {
  adviceId: string;
  adviceRevision: number;
  /** The consultation revision the user was shown; a newer one rejects the review. */
  consultationRevision: number;
  action: 'approve' | 'dismiss';
  /** Absent adopts or declines the whole proposal; set for one option. */
  optionIndex?: number;
}

export type WeeklyPlanningVNextAdviceReviewResult =
  | { status: 'reviewed'; consultation: ConsultationSessionState }
  | { status: 'rejected'; reason: string }
  | { status: 'unreadable' };

function write(scope: Scope, ports: Ports, read: Extract<ReturnType<typeof readWeeklyPlanningVNextExperimentalSession>, { status: 'ready' }>,
  consultation: ConsultationSessionState): boolean {
  const raw = serializeWeeklyPlanningVNextSessionCheckpoint({ ownerId: scope.ownerId, weekStartDate: scope.weekStartDate, conversationId: scope.conversationId,
    vnext: { ...read.checkpoint, consultation }, savedAt: ports.now() });
  if (raw === null) return false;
  ports.checkpoint.write(raw);
  return true;
}

interface ReviewMemoryPort {
  readCurrentMemory?: (ownerId: string) => Promise<CurrentUserPlanningContextReadV1>;
  isCurrent?: () => boolean;
}

/** One checkpoint write; check only the memory dependencies of a valid explicit adoption.
 * This is a rejection gate for known drift, not a generation-time fingerprint or promotion authority. */
export async function reviewWeeklyPlanningVNextAdvice(scope: Scope, ports: Ports, request: WeeklyPlanningVNextAdviceReviewRequest,
  memory: ReviewMemoryPort = {}): Promise<WeeklyPlanningVNextAdviceReviewResult> {
  const rawBefore = ports.checkpoint.read();
  const read = readWeeklyPlanningVNextExperimentalSession(scope, { ...ports, checkpoint: { ...ports.checkpoint, read: () => rawBefore } });
  if (read.status !== 'ready') return { status: 'unreadable' };
  const consultation = read.checkpoint.consultation;
  if (!consultation) return { status: 'rejected', reason: 'no_consultation' };
  const stamp = ports.now().replace(/\D/g, '').slice(0, 40);
  const decision: ReviewDecision = { decisionId: `decision-${stamp}-${consultation.revision}`, consultationId: consultation.consultationId,
    targetAdviceId: request.adviceId, expectedAdviceRevision: request.adviceRevision, expectedConsultationRevision: request.consultationRevision,
    targetScope: request.optionIndex === undefined ? { kind: 'proposal' } : { kind: 'option', optionIndex: request.optionIndex },
    action: request.action, feedback: null, sourceTurnId: 'ui-review', decidedAt: ports.now() };
  const result = applyReviewDecision(consultation, { ownerId: scope.ownerId, conversationId: scope.conversationId, decision });
  if (!result.accepted) return { status: 'rejected', reason: result.reason };
  const proposal = findActiveAdvice(consultation);
  if (request.action === 'approve' && proposal?.derivedFromRecordIds?.length) {
    let current: CurrentUserPlanningContextReadV1 | undefined;
    try { current = await memory.readCurrentMemory?.(scope.ownerId); } catch { /* no current authority */ }
    // Do not apply an observation to a different chat, owner or revision after the asynchronous read.
    if (memory.isCurrent?.() === false || ports.checkpoint.read() !== rawBefore) {
      return { status: 'rejected', reason: 'review_context_changed' };
    }
    if (current?.status !== 'available' || !current.state.shared || current.state.snapshot.ownerId !== scope.ownerId) {
      return { status: 'rejected', reason: 'advice_memory_unavailable' };
    }
    const required = new Set(proposal.derivedFromRecordIds);
    const matched = new Set<string>();
    const created = Date.parse(proposal.createdAt);
    for (const record of current.state.snapshot.records) {
      if (!required.has(record.id)) continue;
      const recorded = Date.parse(record.recordedAt);
      // Record IDs survive a user edit. A later recordedAt, a missing record, or a non-active
      // record is sufficient to reject. An earlier/equal timestamp does NOT prove what the model read.
      if (matched.has(record.id) || record.ownerId !== scope.ownerId || record.origin !== 'user_confirmed' || record.status !== 'active'
        || !Number.isFinite(recorded) || recorded > created) {
        return { status: 'rejected', reason: 'advice_memory_changed' };
      }
      matched.add(record.id);
    }
    if (matched.size !== required.size) return { status: 'rejected', reason: 'advice_memory_changed' };
  } else if (memory.isCurrent?.() === false) return { status: 'rejected', reason: 'review_context_changed' };
  return write(scope, ports, read, result.state) ? { status: 'reviewed', consultation: result.state } : { status: 'unreadable' };
}

/** A forgotten memory withdraws the advice written from it: its words go, its identity and any decision stay. Returns whether it wrote. */
export function withdrawWeeklyPlanningVNextAdviceForRecords(scope: Scope, ports: Ports, recordIds: ReadonlySet<string>): boolean {
  if (recordIds.size === 0) return false;
  const read = readWeeklyPlanningVNextExperimentalSession(scope, ports);
  if (read.status !== 'ready' || !read.checkpoint.consultation) return false;
  const withdrawn = withdrawProposalsDerivedFrom(read.checkpoint.consultation, recordIds, ports.now());
  return withdrawn.changed && write(scope, ports, read, withdrawn.state);
}
