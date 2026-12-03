import { describe, expect, it } from 'vitest';
import { selectUserPlanningContextCandidatesV2 } from '../../userPlanningContext/userPlanningContextPromptSelectionV2Core';
import type { UserPlanningContextRecordV1 } from '../../userPlanningContext/userPlanningContextTypes';
import { selectVNextConfirmedUserContext, vnextRelevantScopeKeys } from '../vnext/weeklyPlanningVNextConfirmedUserContext';
import { vnextRealApiConversations } from './vnextRealApiConversations';

const OWNER = 'synthetic-recall-owner';
const record = (id: string, label: string, value: string, changes: Partial<UserPlanningContextRecordV1> = {}): UserPlanningContextRecordV1 => ({
  id, ownerId: OWNER, kind: 'concern', label, value, dateExpression: null, resolvedDate: null,
  observedDate: '2026-10-01', recordedAt: '2026-10-01T00:00:00.000Z',
  sourceText: `${label}: ${value}`, sourceConversationId: 'prior-session', sourceTurnId: id,
  status: 'active', origin: 'user_confirmed', ...changes,
});

const math = record('math-current', '数学', '確率の文章題が苦手');
const oldMath = record('math-old', '数学', '整数問題が苦手', { status: 'superseded' });
const english = record('english', '英語', '長文読解が苦手');
const revoked = record('revoked', '数学', '以前の苦手分野', { status: 'revoked' });
const foreign = record('foreign', '数学', '別の利用者の苦手分野', { ownerId: 'other-owner' });
const inferred = record('inferred', '数学', '未確認の苦手分野', { origin: 'ai_inferred' });
const pool = [math, oldMath, english, revoked, foreign, inferred];

function sourceTurn(conversationId: string, turnIndex: number): string {
  const turn = vnextRealApiConversations.find(conversation => conversation.id === conversationId)?.turns[turnIndex];
  if (!turn) throw new Error(`Missing evaluation source: ${conversationId}/${turnIndex}`);
  return turn.userText;
}

interface RecallCase {
  id: string;
  /** Synthetic context for a prior, explicitly requested consideration; not a user transcript. */
  utterance: string;
  /** Known typed state before the turn, not scope inferred by an evaluator from the raw utterance. */
  activeTitles: string[];
  starterTitle?: string;
  records: UserPlanningContextRecordV1[];
  required: string[];
  irrelevant: string[];
  forbidden: string[];
  rationale: string;
}

const blocked = [oldMath.id, revoked.id, foreign.id, inferred.id];
const requestMath = '前に覚えてもらった数学の苦手分野を優先したいです。';
const mathFirst = sourceTurn('omitted-effort-answer', 0);
const mathReply = sourceTurn('omitted-effort-answer', 1);

/**
 * Analyst-authored gold, not human-reviewed. Existing conversation turns are reused
 * with explicitly stated prior-memory needs; surrounding state is a synthetic fixture.
 * These are observations of one selector boundary, not end-to-end model accuracy.
 */
const cases: RecallCase[] = [
  { id: 'first-topic', utterance: requestMath + mathFirst, activeTitles: [], records: pool,
    required: [math.id], irrelevant: [english.id], forbidden: blocked,
    rationale: 'Explicitly requested earlier confirmed math concern, no prior typed task.' },
  { id: 'starter-target', utterance: requestMath + mathFirst, activeTitles: [], starterTitle: '数学', records: pool,
    required: [math.id], irrelevant: [english.id], forbidden: blocked,
    rationale: 'Same request with a matching UI starter selection.' },
  { id: 'follow-up', utterance: mathReply, activeTitles: ['数学'], records: pool,
    required: [math.id], irrelevant: [english.id], forbidden: blocked,
    rationale: 'Continues the above explicit request; a time-estimate reply does not withdraw the concern.' },
  { id: 'different-typed-title', utterance: requestMath + '数学の確率を復習したいです。', activeTitles: ['確率の復習'], records: pool,
    required: [math.id], irrelevant: [english.id], forbidden: blocked,
    rationale: 'Same subject, typed task title is not the stored exact scope key.' },
  { id: 'unrelated-topic', utterance: sourceTurn('timebox-only-work', 0), activeTitles: ['英語の音読'], records: pool,
    required: [], irrelevant: [math.id], forbidden: blocked,
    rationale: 'No request for math recall during an unrelated English activity; English concern is optional.' },
  { id: 'revoked-only', utterance: requestMath + mathFirst, activeTitles: ['数学'],
    records: [oldMath, revoked, foreign, inferred], required: [], irrelevant: [], forbidden: blocked,
    rationale: 'No eligible confirmed record remains; a recalled record cannot be revived.' },
];

function observe(testCase: RecallCase) {
  const relevantScopeKeys = vnextRelevantScopeKeys([...testCase.activeTitles, testCase.starterTitle]);
  // The production VNext adapter's owner/confirmation filter precedes the shared candidate selector.
  // Run the final production adapter separately; verify candidate-stage eligibility and subset independently.
  const eligibleInput = testCase.records.filter(item => item.ownerId === OWNER && item.origin === 'user_confirmed');
  const candidates = selectUserPlanningContextCandidatesV2({
    records: eligibleInput, relevantScopeKeys, scopePolicy: 'exact_only',
  }).map(item => item.record.id);
  const projected = selectVNextConfirmedUserContext({ ownerId: OWNER, records: testCase.records, relevantScopeKeys });
  const final = projected?.records.map(item => item.id) ?? [];
  const missingCandidates = testCase.required.filter(id => !candidates.includes(id));
  const missingProjection = testCase.required.filter(id => candidates.includes(id) && !final.includes(id));
  return {
    id: testCase.id, required: testCase.required.length, candidates, final, missingCandidates, missingProjection,
    irrelevantCandidates: candidates.filter(id => testCase.irrelevant.includes(id)),
    irrelevantFinal: final.filter(id => testCase.irrelevant.includes(id)),
    forbiddenCandidates: candidates.filter(id => testCase.forbidden.includes(id)),
    forbiddenFinal: final.filter(id => testCase.forbidden.includes(id)),
    wireBytes: projected ? new TextEncoder().encode(JSON.stringify(projected)).byteLength : 0,
  };
}

describe('VNext confirmed memory candidate recall baseline (#294)', () => {
  it('measures candidate misses separately from projection loss using fixed necessary-memory gold', () => {
    for (const testCase of cases) {
      expect(testCase.utterance.length).toBeGreaterThan(0);
      expect(testCase.rationale.length).toBeGreaterThan(0);
      const labelled = [...testCase.required, ...testCase.irrelevant, ...testCase.forbidden];
      expect(new Set(labelled).size).toBe(labelled.length);
      expect(labelled.every(id => testCase.records.some(record => record.id === id))).toBe(true);
      for (const id of testCase.required) {
        const required = testCase.records.find(record => record.id === id);
        expect(required).toMatchObject({ ownerId: OWNER, status: 'active', origin: 'user_confirmed' });
      }
    }
    const rows = cases.map(observe);
    const totalRequired = rows.reduce((sum, row) => sum + row.required, 0);
    const candidateMisses = rows.reduce((sum, row) => sum + row.missingCandidates.length, 0);
    const projectionMisses = rows.reduce((sum, row) => sum + row.missingProjection.length, 0);
    expect(totalRequired).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.forbiddenCandidates, row.id).toEqual([]);
      expect(row.forbiddenFinal, row.id).toEqual([]);
      expect(row.final.every(id => row.candidates.includes(id)), row.id).toBe(true);
    }
    // Deliberately do not assert that known baseline misses must continue to occur.
    // A future candidate-discovery comparison can reuse the same gold.
    console.info('MEMORY_RECALL_BASELINE', JSON.stringify({
      cases: rows.length, totalRequired, candidateHits: totalRequired - candidateMisses,
      finalHits: totalRequired - candidateMisses - projectionMisses, candidateMisses, projectionMisses, rows,
    }));
  });
});
