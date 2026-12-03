import { describe, expect, it } from 'vitest';
import { normalizeUserPlanningContextScopeKeyV2, projectUserPlanningContextScopeV2, selectUserPlanningContextCandidatesV2 } from '../../userPlanningContext/userPlanningContextPromptSelectionV2Core';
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

// Additional fixed contrast cases: mentioning a label is not sufficient evidence of relevance,
// and a semantically related topic need not contain the label. These are analyst-authored, not human-reviewed.
const contrastCases: RecallCase[] = [
  { id: 'explicit-exclusion', utterance: '今日は数学はやらないので、英語の長文を優先したいです。',
    activeTitles: ['英語'], records: pool, required: [english.id], irrelevant: [math.id], forbidden: blocked,
    rationale: 'Math is explicitly excluded; a known English concern is relevant to the chosen activity.' },
  { id: 'subject-paraphrase', utterance: '前に覚えてもらった苦手分野のうち、場合の数や確率の文章題を優先したいです。',
    activeTitles: [], records: pool, required: [math.id], irrelevant: [english.id], forbidden: blocked,
    rationale: 'The user requests the stored concern without using its subject label.' },
  { id: 'explicit-new-english-topic', utterance: '英語の長文を読む練習をしたいです。前に覚えてもらった苦手分野を使ってください。',
    activeTitles: [], records: pool, required: [english.id], irrelevant: [math.id], forbidden: blocked,
    rationale: 'An explicit recall request on a new topic without a typed task yet.' },
];

type Discovery = 'typed_only' | 'typed_plus_lexical_mention' | 'typed_plus_semantic';

/** Evaluation only: reuse #732's normalized scope containment idea as a retrieval hint,
 * never as a production semantic/scope authority. Do not include source text or infer intent. */
function discoverScopeHints(testCase: RecallCase, discovery: Discovery, semanticIds: readonly string[] = []): string[] {
  const typed = vnextRelevantScopeKeys([...testCase.activeTitles, testCase.starterTitle]);
  if (discovery === 'typed_only') return typed;
  if (discovery === 'typed_plus_semantic') {
    const eligible = new Map(testCase.records
      .filter(record => record.ownerId === OWNER && record.origin === 'user_confirmed' && record.status === 'active')
      .map(record => [record.id, record]));
    const keys = semanticIds.flatMap(id => {
      const record = eligible.get(id);
      const key = record ? projectUserPlanningContextScopeV2(record).key : null;
      return key === null ? [] : [key];
    });
    return [...typed, ...keys];
  }
  const query = normalizeUserPlanningContextScopeKeyV2(testCase.utterance);
  const mentioned = testCase.records
    .filter(record => record.ownerId === OWNER && record.origin === 'user_confirmed' && record.status === 'active')
    .map(record => projectUserPlanningContextScopeV2(record).key)
    .filter((key): key is string => key !== null)
    .filter(key => {
      const normalized = normalizeUserPlanningContextScopeKeyV2(key);
      return normalized.length > 0 && query.includes(normalized);
    });
  return [...typed, ...mentioned];
}

function observe(testCase: RecallCase, discovery: Discovery = 'typed_only', semanticIds: readonly string[] = []) {
  const relevantScopeKeys = discoverScopeHints(testCase, discovery, semanticIds);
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

function summarize(discovery: Discovery, rows: ReturnType<typeof observe>[]) {
  const sum = (get: (row: typeof rows[number]) => number) => rows.reduce((total, row) => total + get(row), 0);
  const required = sum(row => row.required);
  const candidateMisses = sum(row => row.missingCandidates.length);
  const projectionMisses = sum(row => row.missingProjection.length);
  return {
    discovery, required, candidateHits: required - candidateMisses, finalHits: required - candidateMisses - projectionMisses,
    candidateMisses, projectionMisses, irrelevantCandidates: sum(row => row.irrelevantCandidates.length),
    irrelevantFinal: sum(row => row.irrelevantFinal.length),
    // Some gold labels are intentionally optional. Report unclassified selections separately, not as precision errors.
    unclassifiedFinal: sum(row => row.final.length - (row.required - row.missingCandidates.length - row.missingProjection.length)
      - row.irrelevantFinal.length - row.forbiddenFinal.length), totalWireBytes: sum(row => row.wireBytes), rows,
  };
}

function validateGold(corpus: readonly RecallCase[]) {
  for (const testCase of corpus) {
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
}

describe('VNext confirmed memory candidate recall baseline (#294)', () => {
  it('measures candidate misses separately from projection loss using fixed necessary-memory gold', () => {
    validateGold(cases);
    const rows = cases.map(testCase => observe(testCase));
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

describe('VNext confirmed memory scope discovery comparison (#294)', () => {
  it('compares a lexical mention hint against typed-only scope using the same candidate and wire selectors', () => {
    const corpus = [...cases, ...contrastCases];
    validateGold(corpus);
    const variants = (['typed_only', 'typed_plus_lexical_mention'] as const).map(discovery => {
      const rows = corpus.map(testCase => observe(testCase, discovery));
      for (const row of rows) {
        expect(row.forbiddenCandidates, row.id).toEqual([]);
        expect(row.forbiddenFinal, row.id).toEqual([]);
        expect(row.final.every(id => row.candidates.includes(id)), row.id).toBe(true);
      }
      return summarize(discovery, rows);
    });
    expect(variants[0].required).toBe(variants[1].required);
    console.info('MEMORY_SCOPE_DISCOVERY_COMPARISON', JSON.stringify({ cases: corpus.length, variants }));
  });
});


// The old #732 implementation is intentionally not a production dependency.
// Supply a local, pinned adapter only for this opt-in comparison on synthetic data.
interface SemanticRecallAdapter {
  discover(input: { ownerId: string; records: readonly UserPlanningContextRecordV1[]; query: string }): Promise<readonly string[]>;
  dispose(): Promise<void>;
}

const semanticAdapterPath = process.env.LAPLANCE_MEMORY_SEMANTIC_EVAL_ADAPTER;
const runSemantic = semanticAdapterPath ? describe : describe.skip;
runSemantic('VNext semantic memory scope discovery comparison (#294)', () => {
  it('compares the same gold using bounded semantic candidate IDs as scope hints', async () => {
    const corpus = [...cases, ...contrastCases];
    validateGold(corpus);
    const start = performance.now();
    const module = await import(/* @vite-ignore */ semanticAdapterPath!) as {
      createSemanticRecallAdapter: () => Promise<SemanticRecallAdapter>;
    };
    const adapter = await module.createSemanticRecallAdapter();
    const setupMs = performance.now() - start;
    const semanticRows: ReturnType<typeof observe>[] = [];
    const rawRows: { id: string; ids: readonly string[]; requiredHits: number; irrelevantHits: number; elapsedMs: number }[] = [];
    try {
      for (const testCase of corpus) {
        const eligible = testCase.records.filter(record =>
          record.ownerId === OWNER && record.origin === 'user_confirmed' && record.status === 'active');
        const started = performance.now();
        const ids = await adapter.discover({ ownerId: OWNER, records: eligible, query: testCase.utterance });
        const elapsedMs = performance.now() - started;
        expect(ids.length).toBeLessThanOrEqual(5);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.every(id => eligible.some(record => record.id === id)), testCase.id).toBe(true);
        const row = observe(testCase, 'typed_plus_semantic', ids);
        expect(row.forbiddenCandidates, row.id).toEqual([]);
        expect(row.forbiddenFinal, row.id).toEqual([]);
        expect(row.final.every(id => row.candidates.includes(id)), row.id).toBe(true);
        rawRows.push({ id: testCase.id, ids, requiredHits: ids.filter(id => testCase.required.includes(id)).length,
          irrelevantHits: ids.filter(id => testCase.irrelevant.includes(id)).length, elapsedMs });
        semanticRows.push(row);
      }
      console.info('MEMORY_SEMANTIC_SCOPE_COMPARISON', JSON.stringify({
        setupMs, rawRows, variants: [
          summarize('typed_only', corpus.map(testCase => observe(testCase))),
          summarize('typed_plus_lexical_mention', corpus.map(testCase => observe(testCase, 'typed_plus_lexical_mention'))),
          summarize('typed_plus_semantic', semanticRows),
        ],
      }));
    } finally {
      await adapter.dispose();
    }
  }, 300_000);
});
