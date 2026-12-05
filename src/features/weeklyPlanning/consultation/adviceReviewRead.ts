import type { AdviceProposal, ConsultationSessionState, ReviewDecision } from './contracts';

/** Locate the formal active revision, never a proposal reconstructed from the conversation text. */
export function findActiveAdvice(state: ConsultationSessionState): AdviceProposal | null {
  if (state.lifecycle !== 'active' || !state.activeAdviceId || state.activeAdviceRevision === null) return null;
  return state.proposals.find(proposal => proposal.adviceId === state.activeAdviceId
    && proposal.revision === state.activeAdviceRevision) ?? null;
}

/** One review per advice revision. The stored decision also carries the adopted scope. */
export function findAdviceReview(state: ConsultationSessionState, proposal: AdviceProposal): ReviewDecision | undefined {
  return state.reviewDecisions.find(decision => decision.targetAdviceId === proposal.adviceId
    && decision.expectedAdviceRevision === proposal.revision);
}
