import type {
  AdviceOption,
  AdviceProposal,
  ConsultationSessionState,
  ContextFingerprint,
  PromotionDisposition,
  PromotionRecommendation,
  ReviewDecision,
} from './contracts';
import { findActiveAdvice, findAdviceReview } from './adviceReviewRead';
import { sameContextFingerprint } from './context';
import { CONSULTATION_NO_FRESHNESS_FINGERPRINT } from './persistence';

export type ApprovedPromotionScope =
  | { ready: true; proposal: AdviceProposal; decision: ReviewDecision; optionIndex: number; option: AdviceOption }
  | { ready: false; reason: 'owner_or_conversation_mismatch' | 'stale_consultation_revision'
      | 'no_active_approved_advice' | 'ambiguous_approved_option' | 'non_revalidatable_advice'
      | 'stale_advice' | 'promotion_already_claimed' };

/**
 * Resolve the exact adopted option before any planning conversion. The current fingerprint must come from
 * the same authoritative owner dependencies, not conversation prose or a model. This is not a write,
 * a promotion receipt, or permission to save a plan. The mapper/atomic writer must still prove coverage
 * and recheck the revision at commit.
 */
export function prepareApprovedPromotionScope(
  state: ConsultationSessionState,
  request: { ownerId: string; conversationId: string; expectedConsultationRevision: number;
    currentFingerprint: ContextFingerprint | null },
): ApprovedPromotionScope {
  if (state.ownerId !== request.ownerId || state.conversationId !== request.conversationId) {
    return { ready: false, reason: 'owner_or_conversation_mismatch' };
  }
  if (state.revision !== request.expectedConsultationRevision) {
    return { ready: false, reason: 'stale_consultation_revision' };
  }
  const proposal = findActiveAdvice(state);
  if (!proposal || proposal.withdrawnAt) return { ready: false, reason: 'no_active_approved_advice' };
  const decision = findAdviceReview(state, proposal);
  if (!decision || decision.action !== 'approve') return { ready: false, reason: 'no_active_approved_advice' };

  // A whole-proposal approval of a single option is unambiguous. Never combine alternatives implicitly.
  const optionIndex = decision.targetScope.kind === 'option' ? decision.targetScope.optionIndex
    : proposal.answer.options.length === 1 ? 0 : -1;
  const option = proposal.answer.options[optionIndex];
  if (!option) return { ready: false, reason: 'ambiguous_approved_option' };

  const current = request.currentFingerprint;
  if (!current || sameContextFingerprint(proposal.contextFingerprint, CONSULTATION_NO_FRESHNESS_FINGERPRINT)
    || sameContextFingerprint(current, CONSULTATION_NO_FRESHNESS_FINGERPRINT)) {
    return { ready: false, reason: 'non_revalidatable_advice' };
  }
  if (!sameContextFingerprint(proposal.contextFingerprint, current)) return { ready: false, reason: 'stale_advice' };
  if (state.promotionOperations.some(operation => operation.sourceDecisionId === decision.decisionId)) {
    return { ready: false, reason: 'promotion_already_claimed' };
  }
  return { ready: true, proposal, decision, optionIndex, option };
}

export type PromotionCoverageResult =
  | { promotable: true; dispositions: readonly PromotionDisposition[] }
  | { promotable: false; dispositions: readonly PromotionDisposition[]; reason: string };

export function evaluatePromotionCoverage(
  recommendations: readonly PromotionRecommendation[],
  dispositions: readonly PromotionDisposition[],
): PromotionCoverageResult {
  const recommendationByKey = new Map<string, PromotionRecommendation>();
  for (const recommendation of recommendations) {
    const key = recommendation.recommendationKey;
    if (recommendationByKey.has(key)) {
      return { promotable: false, dispositions, reason: 'duplicate_recommendation_key' };
    }
    recommendationByKey.set(key, recommendation);
  }

  const dispositionKeys = new Set<string>();
  let planningRelevantBlocked = false;
  for (const disposition of dispositions) {
    const key = disposition.recommendationKey;
    const recommendation = recommendationByKey.get(key);
    if (!recommendation) {
      return { promotable: false, dispositions, reason: 'unknown_recommendation_disposition' };
    }
    if (dispositionKeys.has(key)) {
      return { promotable: false, dispositions, reason: 'duplicate_recommendation_disposition' };
    }
    dispositionKeys.add(key);
    if (recommendation.planningRelevant && disposition.disposition === 'blocked') planningRelevantBlocked = true;
  }

  if (dispositionKeys.size !== recommendationByKey.size) {
    return { promotable: false, dispositions, reason: 'incomplete_promotion_coverage' };
  }
  if (planningRelevantBlocked) {
    return { promotable: false, dispositions, reason: 'planning_relevant_recommendation_blocked' };
  }

  return { promotable: true, dispositions };
}
