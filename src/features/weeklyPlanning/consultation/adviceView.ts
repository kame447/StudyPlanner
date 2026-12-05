// What a conversation shows of the latest stored advice (#246 slice 3). Typed state only, never prose. Lives with the
// consultation contracts so the UI can name it without importing from the VNext composition.
import type { ConsultationSessionState } from './contracts';
import { findActiveAdvice, findAdviceReview } from './adviceReviewRead';

export interface AdviceView {
  status: 'reviewable' | 'approved' | 'withdrawn';
  adviceId: string;
  adviceRevision: number;
  consultationRevision: number;
  optionTitles: readonly string[];
}

export function projectAdviceView(consultation: ConsultationSessionState | undefined): AdviceView | null {
  if (!consultation) return null;
  const leaf = findActiveAdvice(consultation);
  if (!leaf) return null;
  const base = { adviceId: leaf.adviceId, adviceRevision: leaf.revision, consultationRevision: consultation.revision,
    optionTitles: leaf.answer.options.map(option => option.title) };
  if (leaf.withdrawnAt) return { ...base, status: 'withdrawn', optionTitles: [] };
  const review = findAdviceReview(consultation, leaf);
  if (!review) return { ...base, status: 'reviewable' };
  return review.action === 'approve' ? { ...base, status: 'approved' } : null;
}
