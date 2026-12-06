import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type {
  AdviceOption,
  ContextFingerprint,
  ContextSourceEnvelope,
  ProposalAnswer,
  DeterministicSignal,
  RequestTemporalContext,
} from './contracts';
import {
  assessRequiredContextReadiness,
  buildContextFingerprint,
  sameContextFingerprint,
  selectConsumedSourceBindings,
  validateContextSourceEnvelope,
} from './context';
import { evaluatePromotionCoverage, prepareApprovedPromotionScope } from './promotion';
import { CONSULTATION_NO_FRESHNESS_FINGERPRINT } from './persistence';
import { applyReviewDecision, commitAdviceProposal, createConsultationSession } from './state';
import { withdrawProposalsDerivedFrom } from './storage';
import { resolveTemporalCandidate } from './temporal';

const temporalContext: RequestTemporalContext = {
  currentDate: '2026-09-02',
  currentDateTime: '2026-09-02T01:00:00+09:00',
  timezone: 'Asia/Tokyo',
  weekStartsOn: 1,
  authoritativeDates: {
    'exam:common-test': '2027-01-16',
  },
};

function source(overrides: Partial<ContextSourceEnvelope> = {}): ContextSourceEnvelope {
  return {
    sourceDomain: 'bookshelf',
    sourceIdentity: 'bookshelf:user-1',
    requirement: 'required',
    status: 'available',
    sourceBasis: 'revision-7',
    semanticDigest: 'bookshelf-digest-7',
    observedAt: '2026-09-02T00:59:00.000Z',
    authority: 'bookshelf_repository',
    items: [{ materialId: 'material-1' }],
    ...overrides,
  };
}

const signal: DeterministicSignal = {
  signalId: 'remaining-work',
  kind: 'remaining_workload',
  value: 800,
  unit: 'words',
  basisRefs: ['bookshelf:user-1'],
  calculationVersion: 'remaining-v1',
};

describe('learning consultation context and freshness foundation', () => {
  it('distinguishes successful empty from unavailable and stale reads', () => {
    expect(validateContextSourceEnvelope(source({ status: 'empty', items: [], semanticDigest: 'empty-digest' })).valid).toBe(true);
    expect(validateContextSourceEnvelope(source({ status: 'unavailable', items: [], semanticDigest: null })).valid).toBe(true);
    expect(validateContextSourceEnvelope(source({ status: 'stale', items: [{ materialId: 'material-old' }] })).valid).toBe(true);

    expect(validateContextSourceEnvelope(source({ status: 'empty', items: [{ materialId: 'impossible' }] })).valid).toBe(false);
    expect(validateContextSourceEnvelope(source({ status: 'available', items: [] })).valid).toBe(false);
  });

  it('fails closed when a required source is unavailable, omitted, or stale', () => {
    expect(assessRequiredContextReadiness([
      source({ status: 'empty', items: [], semanticDigest: 'empty-digest' }),
    ])).toEqual({ ready: true, blockedSources: [] });

    expect(assessRequiredContextReadiness([
      source({ status: 'stale' }),
      source({
        sourceDomain: 'goals',
        sourceIdentity: 'goals:user-1',
        status: 'unavailable',
        items: [],
        semanticDigest: null,
      }),
    ])).toEqual({
      ready: false,
      blockedSources: ['bookshelf:user-1', 'goals:user-1'],
    });
  });

  it('fingerprints owner digests and bases instead of prompt text or array order', () => {
    const first = buildContextFingerprint({
      requestTemporalContext: temporalContext,
      sources: [source(), source({
        sourceDomain: 'goals',
        sourceIdentity: 'goals:user-1',
        sourceBasis: 'revision-2',
        semanticDigest: 'goal-digest-2',
        items: [{ goal: '75点' }],
      })],
      deterministicSignals: [signal],
      evidenceDigests: ['evidence-b', 'evidence-a'],
      materialBindingBasis: ['material:b', 'material:a'],
    });

    const reordered = buildContextFingerprint({
      requestTemporalContext: temporalContext,
      sources: [
        source({
          sourceDomain: 'goals',
          sourceIdentity: 'goals:user-1',
          sourceBasis: 'revision-2',
          semanticDigest: 'goal-digest-2',
          items: [{ completelyDifferentPromptProjection: true }],
        }),
        source({ items: [{ anotherPromptProjection: true }] }),
      ],
      deterministicSignals: [signal],
      evidenceDigests: ['evidence-a', 'evidence-b'],
      materialBindingBasis: ['material:a', 'material:b'],
    });

    expect(sameContextFingerprint(first, reordered)).toBe(true);

    const changedOwnerDigest = buildContextFingerprint({
      requestTemporalContext: temporalContext,
      sources: [source({ semanticDigest: 'bookshelf-digest-8' })],
      deterministicSignals: [signal],
      evidenceDigests: [],
      materialBindingBasis: [],
    });
    const original = buildContextFingerprint({
      requestTemporalContext: temporalContext,
      sources: [source()],
      deterministicSignals: [signal],
      evidenceDigests: [],
      materialBindingBasis: [],
    });
    expect(sameContextFingerprint(original, changedOwnerDigest)).toBe(false);
  });

  it('reselects only consumed owner sources without retaining prompt items or read time', () => {
    const goals = source({ sourceDomain: 'goals', sourceIdentity: 'goals:user-1',
      requirement: 'optional', status: 'empty', items: [], semanticDigest: 'empty-goals' });
    const identities = ['bookshelf:user-1', 'goals:user-1'];
    const original = selectConsumedSourceBindings(identities, [source(), goals]);
    const current = selectConsumedSourceBindings(identities, [
      goals, source({ observedAt: '2026-09-02T02:00:00Z', items: [{ anotherProjection: true }] }),
      source({ sourceIdentity: 'unconsumed:user-1', status: 'unavailable', items: [], semanticDigest: null }),
    ]);
    expect(original.ready && current.ready).toBe(true);
    if (!original.ready || !current.ready) throw new Error('expected current bindings');
    expect(current.bindings).toEqual(original.bindings);
    expect(current.bindings[0]).not.toHaveProperty('items');
    expect(current.bindings[0]).not.toHaveProperty('observedAt');
    const rest = { requestTemporalContext: temporalContext, deterministicSignals: [signal],
      evidenceDigests: [], materialBindingBasis: [] };
    const baseline = buildContextFingerprint({ ...rest, sources: original.bindings });
    expect(baseline).toEqual(buildContextFingerprint({ ...rest, sources: [source(), goals] }));
    expect(sameContextFingerprint(baseline, buildContextFingerprint({ ...rest, sources: current.bindings }))).toBe(true);
    const changed = selectConsumedSourceBindings(identities, [source({ semanticDigest: 'edited-bookshelf' }), goals]);
    if (!changed.ready) throw new Error('expected current but changed source');
    expect(sameContextFingerprint(baseline, buildContextFingerprint({ ...rest, sources: changed.bindings }))).toBe(false);
  });

  it('refuses missing, ambiguous or non-current consumed reads instead of treating them as empty', () => {
    const identity = 'bookshelf:user-1';
    expect(selectConsumedSourceBindings([identity], [])).toEqual({ ready: false, sourceIdentity: identity, reason: 'missing_read' });
    expect(selectConsumedSourceBindings([identity], [source(), source()])).toMatchObject({ ready: false, reason: 'duplicate_read' });
    expect(selectConsumedSourceBindings([identity, identity], [source()])).toMatchObject({ ready: false, reason: 'duplicate_dependency' });
    expect(selectConsumedSourceBindings([identity], [source({ status: 'available', items: [] })])).toMatchObject({ ready: false, reason: 'invalid_read' });
    for (const status of ['unavailable', 'omitted', 'stale'] as const) {
      expect(selectConsumedSourceBindings([identity], [source({ status, requirement: 'optional', items: [] })]))
        .toMatchObject({ ready: false, reason: 'non_current_read' });
    }
    expect(selectConsumedSourceBindings([identity], [source({ status: 'empty', items: [] })])).toMatchObject({ ready: true });
  });

  it('keeps fingerprint stable under arbitrary dependency ordering', () => {
    fc.assert(fc.property(fc.shuffledSubarray(['a', 'b', 'c'], { minLength: 3, maxLength: 3 }), (order) => {
      const inputs = order.map((identity) => source({
        sourceIdentity: `source:${identity}`,
        semanticDigest: `digest:${identity}`,
        items: [{ identity }],
      }));
      const baseline = buildContextFingerprint({
        requestTemporalContext: temporalContext,
        sources: [
          source({ sourceIdentity: 'source:a', semanticDigest: 'digest:a', items: [{ identity: 'a' }] }),
          source({ sourceIdentity: 'source:b', semanticDigest: 'digest:b', items: [{ identity: 'b' }] }),
          source({ sourceIdentity: 'source:c', semanticDigest: 'digest:c', items: [{ identity: 'c' }] }),
        ],
        deterministicSignals: [],
        evidenceDigests: [],
        materialBindingBasis: [],
      });
      const candidate = buildContextFingerprint({
        requestTemporalContext: temporalContext,
        sources: inputs,
        deterministicSignals: [],
        evidenceDigests: [],
        materialBindingBasis: [],
      });
      return sameContextFingerprint(baseline, candidate);
    }));
  });
});

describe('learning consultation temporal normalization', () => {
  it('resolves month end once from the structured candidate', () => {
    expect(resolveTemporalCandidate({ kind: 'month_end', year: 2026, month: 11 }, temporalContext)).toMatchObject({
      resolved: true,
      value: {
        canonicalStartDate: '2026-11-30',
        canonicalEndDate: '2026-11-30',
      },
    });
  });

  it('uses an authoritative exam date for relative targets', () => {
    expect(resolveTemporalCandidate({
      kind: 'relative_to_exam',
      examRef: 'exam:common-test',
      offsetDays: -14,
    }, temporalContext)).toMatchObject({
      resolved: true,
      value: {
        canonicalStartDate: '2027-01-02',
        canonicalEndDate: '2027-01-02',
      },
    });
  });

  it('fails closed when the authoritative exam date is missing', () => {
    expect(resolveTemporalCandidate({
      kind: 'relative_to_exam',
      examRef: 'exam:unknown',
      offsetDays: -14,
    }, temporalContext)).toEqual({
      resolved: false,
      reason: 'missing_authoritative_exam_date',
    });
  });
});

describe('learning consultation promotion coverage', () => {
  const recommendations = [
    { recommendationKey: 'option-0:recommendation-0', planningRelevant: true },
    { recommendationKey: 'option-0:recommendation-1', planningRelevant: false },
  ] as const;

  it('requires every recommendation to be explicitly accounted for', () => {
    expect(evaluatePromotionCoverage(recommendations, [
      { recommendationKey: 'option-0:recommendation-0', disposition: 'mapped', reason: null },
    ])).toMatchObject({ promotable: false, reason: 'incomplete_promotion_coverage' });
  });

  it('blocks silent partial promotion of planning-relevant content', () => {
    expect(evaluatePromotionCoverage(recommendations, [
      { recommendationKey: 'option-0:recommendation-0', disposition: 'blocked', reason: 'unresolved material' },
      { recommendationKey: 'option-0:recommendation-1', disposition: 'advisory_only', reason: null },
    ])).toMatchObject({
      promotable: false,
      reason: 'planning_relevant_recommendation_blocked',
    });
  });

  it('retains structural error precedence even when a planning-relevant item is blocked', () => {
    const blocked = { recommendationKey: 'option-0:recommendation-0', disposition: 'blocked', reason: 'unresolved' } as const;
    expect(evaluatePromotionCoverage(recommendations, [blocked])).toMatchObject({ promotable: false, reason: 'incomplete_promotion_coverage' });
    expect(evaluatePromotionCoverage(recommendations, [blocked, blocked])).toMatchObject({ promotable: false, reason: 'duplicate_recommendation_disposition' });
    expect(evaluatePromotionCoverage(recommendations, [blocked, { ...blocked, recommendationKey: 'unknown' }]))
      .toMatchObject({ promotable: false, reason: 'unknown_recommendation_disposition' });
    expect(evaluatePromotionCoverage([recommendations[0], recommendations[0]], [blocked]))
      .toMatchObject({ promotable: false, reason: 'duplicate_recommendation_key' });
  });

  it('allows promotion only after complete non-blocking accounting', () => {
    expect(evaluatePromotionCoverage(recommendations, [
      { recommendationKey: 'option-0:recommendation-0', disposition: 'mapped', reason: null },
      { recommendationKey: 'option-0:recommendation-1', disposition: 'advisory_only', reason: null },
    ])).toMatchObject({ promotable: true });
  });
});

describe('approved promotion scope', () => {
  const owner = { ownerId: 'student-1', conversationId: 'weekly-1' };
  const fingerprint = buildContextFingerprint({
    requestTemporalContext: temporalContext, sources: [source()], deterministicSignals: [signal],
    evidenceDigests: [], materialBindingBasis: [],
  });
  const option = (title: string): AdviceOption => ({
    title, strategySummary: title, tradeoffs: [],
    recommendations: [{ recommendationKind: 'study_method', rationale: title, assumptionRefs: [], evidenceRefs: [], uncertainty: 'low' }],
  });
  const answer: ProposalAnswer = {
    schemaVersion: 'learning-consultation-answer.v1', kind: 'proposal', userFacingAnswer: '学習方針の案',
    options: [option('語彙を先に進める'), option('文法を先に進める')], assumptions: [], overallUncertainty: 'low',
  };
  function approved(targetScope: Parameters<typeof applyReviewDecision>[1]['decision']['targetScope'],
    storedFingerprint: ContextFingerprint = fingerprint, proposalAnswer = answer) {
    const initial = createConsultationSession({ ...owner, consultationId: 'consultation-1' });
    const proposed = commitAdviceProposal(initial, {
      adviceId: 'advice-1', expectedConsultationRevision: 0, sourceQuestionTurnId: 'turn-1',
      answer: proposalAnswer, contextFingerprint: storedFingerprint, createdAt: temporalContext.currentDateTime,
    });
    if (!proposed.accepted) throw new Error(proposed.reason);
    const reviewed = applyReviewDecision(proposed.state, { ...owner, decision: {
      decisionId: 'review-1', consultationId: initial.consultationId, targetAdviceId: 'advice-1',
      expectedAdviceRevision: 1, expectedConsultationRevision: 1, targetScope, action: 'approve',
      feedback: null, sourceTurnId: 'ui-review', decidedAt: temporalContext.currentDateTime,
    } });
    if (!reviewed.accepted) throw new Error(reviewed.reason);
    return reviewed.state;
  }
  const request = { ...owner, expectedConsultationRevision: 2, currentFingerprint: fingerprint };

  it('selects just the adopted option, or the sole option for a whole-proposal approval, without changing state', () => {
    const state = approved({ kind: 'option', optionIndex: 1 });
    const before = structuredClone(state);
    expect(prepareApprovedPromotionScope(state, request)).toMatchObject({
      ready: true, optionIndex: 1, option: answer.options[1], decision: { decisionId: 'review-1' },
    });
    expect(state).toEqual(before);
    const single = approved({ kind: 'proposal' }, fingerprint, { ...answer, options: [answer.options[0]] });
    expect(prepareApprovedPromotionScope(single, request)).toMatchObject({ ready: true, optionIndex: 0, option: answer.options[0] });
    expect(prepareApprovedPromotionScope(approved({ kind: 'proposal' }), request))
      .toEqual({ ready: false, reason: 'ambiguous_approved_option' });
  });

  it('requires current owner evidence; matching the old no-freshness placeholder or a short digest is not enough', () => {
    const state = approved({ kind: 'option', optionIndex: 0 });
    expect(prepareApprovedPromotionScope(state, { ...request, currentFingerprint: null }))
      .toEqual({ ready: false, reason: 'non_revalidatable_advice' });
    const old = approved({ kind: 'option', optionIndex: 0 }, CONSULTATION_NO_FRESHNESS_FINGERPRINT);
    expect(prepareApprovedPromotionScope(old, { ...request, currentFingerprint: CONSULTATION_NO_FRESHNESS_FINGERPRINT }))
      .toEqual({ ready: false, reason: 'non_revalidatable_advice' });
    expect(prepareApprovedPromotionScope(state, { ...request, currentFingerprint: { ...fingerprint, canonicalBasis: 'changed-owner-basis' } }))
      .toEqual({ ready: false, reason: 'stale_advice' });
  });

  it('does not convert a different owner, stale revision, unapproved or withdrawn advice, or a previously claimed decision', () => {
    const state = approved({ kind: 'option', optionIndex: 0 });
    expect(prepareApprovedPromotionScope(state, { ...request, ownerId: 'another-student' }))
      .toEqual({ ready: false, reason: 'owner_or_conversation_mismatch' });
    expect(prepareApprovedPromotionScope(state, { ...request, expectedConsultationRevision: 1 }))
      .toEqual({ ready: false, reason: 'stale_consultation_revision' });
    const next = commitAdviceProposal(state, {
      adviceId: 'advice-2', expectedConsultationRevision: state.revision, sourceQuestionTurnId: 'turn-2',
      answer, contextFingerprint: fingerprint, createdAt: temporalContext.currentDateTime,
    });
    if (!next.accepted) throw new Error(next.reason);
    expect(prepareApprovedPromotionScope(next.state, { ...request, expectedConsultationRevision: next.state.revision }))
      .toEqual({ ready: false, reason: 'no_active_approved_advice' });
    const derived = { ...state, proposals: state.proposals.map(proposal => ({ ...proposal, derivedFromRecordIds: ['memory-1'] })) };
    const withdrawn = withdrawProposalsDerivedFrom(derived, new Set(['memory-1']), temporalContext.currentDateTime).state;
    expect(prepareApprovedPromotionScope(withdrawn, { ...request, expectedConsultationRevision: withdrawn.revision }))
      .toEqual({ ready: false, reason: 'no_active_approved_advice' });
    const claimed = { ...state, promotionOperations: [{ operationId: 'operation-1', sourceDecisionId: 'review-1',
      targetAdviceId: 'advice-1', expectedAdviceRevision: 1, expectedConsultationRevision: state.revision, expectedFingerprint: fingerprint }] };
    expect(prepareApprovedPromotionScope(claimed, request))
      .toEqual({ ready: false, reason: 'promotion_already_claimed' });
  });
});
