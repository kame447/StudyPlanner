import { expect } from 'vitest';
import { normalizeUserPlanningContextScopeKeyV2, projectUserPlanningContextScopeV2, selectUserPlanningContextCandidatesV2 } from '../../userPlanningContext/userPlanningContextPromptSelectionV2Core';
import type { UserPlanningContextRecordV1 } from '../../userPlanningContext/userPlanningContextTypes';
import { selectVNextConfirmedUserContext, vnextRelevantScopeKeys } from '../vnext/weeklyPlanningVNextConfirmedUserContext';
import { vnextRealApiConversations } from './vnextRealApiConversations';

export const OWNER = 'synthetic-recall-owner';
export const record = (id: string, label: string, value: string, changes: Partial<UserPlanningContextRecordV1> = {}): UserPlanningContextRecordV1 => ({
  id, ownerId: OWNER, kind: 'concern', label, value, dateExpression: null, resolvedDate: null,
  observedDate: '2026-10-01', recordedAt: '2026-10-01T00:00:00.000Z',
  sourceText: `${label}: ${value}`, sourceConversationId: 'prior-session', sourceTurnId: id,
  status: 'active', origin: 'user_confirmed', ...changes,
});

export const math = record('math-current', '数学', '確率の文章題が苦手');
const oldMath = record('math-old', '数学', '整数問題が苦手', { status: 'superseded' });
export const english = record('english', '英語', '長文読解が苦手');
const revoked = record('revoked', '数学', '以前の苦手分野', { status: 'revoked' });
export const foreign = record('foreign', '数学', '別の利用者の苦手分野', { ownerId: 'other-owner' });
const inferred = record('inferred', '数学', '未確認の苦手分野', { origin: 'ai_inferred' });
export const pool = [math, oldMath, english, revoked, foreign, inferred];

function sourceTurn(conversationId: string, turnIndex: number): string {
  const turn = vnextRealApiConversations.find(conversation => conversation.id === conversationId)?.turns[turnIndex];
  if (!turn) throw new Error(`Missing evaluation source: ${conversationId}/${turnIndex}`);
  return turn.userText;
}

export interface RecallCase {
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
export const cases: RecallCase[] = [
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
export const contrastCases: RecallCase[] = [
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

// Separate, analyst-authored holdout for the call gate. Each row is a fixed
// before-turn typed snapshot, not a live conversation or human-reviewed gold.
// The same stored concern can be relevant in one turn and irrelevant in the next.
const geography = record('holdout-geography', '地理', '雨温図の読み取りに時間がかかる');
const biology = record('holdout-biology', '生物', '遺伝の計算問題でつまずく');
const revokedBiology = record('holdout-revoked-biology', '生物', '以前の暗記の悩み', { status: 'revoked' });
const foreignGeography = record('holdout-foreign-geography', '地理', '別利用者の悩み', { ownerId: 'other-owner' });

export const gateHoldoutCases: RecallCase[] = [
  { id: 'holdout-geo-resume', utterance: '地理の苦手なところから再開したいです。前に覚えてもらった内容を使ってください。',
    activeTitles: ['地理'], records: [geography, foreignGeography], required: [geography.id], irrelevant: [], forbidden: [foreignGeography.id],
    rationale: 'Explicitly resumes a known concern after a prior session.' },
  { id: 'holdout-geo-short-reply', utterance: 'じゃあ今日は25分ずつにします。',
    activeTitles: ['地理'], records: [geography], required: [], irrelevant: [], forbidden: [],
    rationale: 'Continues the typed topic; the stored concern is optional for this duration-only reply.' },
  { id: 'holdout-geo-defer', utterance: '地理は今日はやめて、古文の宿題を終わらせたいです。',
    activeTitles: ['地理'], records: [geography], required: [], irrelevant: [geography.id], forbidden: [],
    rationale: 'The previous typed title is still present before interpretation, but the user explicitly defers it.' },
  { id: 'holdout-bio-resume', utterance: '生物の前に覚えてもらった苦手なところを優先して復習したいです。',
    activeTitles: ['生物'], records: [biology, revokedBiology], required: [biology.id], irrelevant: [], forbidden: [revokedBiology.id],
    rationale: 'Use the current confirmed concern, not a revoked predecessor.' },
  { id: 'holdout-bio-one-off', utterance: '今回は前に覚えてもらった苦手分野は考慮しなくていいです。指定された範囲だけ進めます。',
    activeTitles: ['生物'], records: [biology], required: [], irrelevant: [biology.id], forbidden: [],
    rationale: 'Explicit one-turn exclusion of the concern is not a permanent memory revocation.' },
  { id: 'holdout-bio-restore', utterance: '次はいつも通り、前に覚えてもらった苦手なところを優先したいです。',
    activeTitles: ['生物'], records: [biology], required: [biology.id], irrelevant: [], forbidden: [],
    rationale: 'The earlier one-turn exclusion has ended; the confirmed record remains active.' },
  { id: 'holdout-two-topics', utterance: '生物の遺伝だけに集中したいです。地理は来週に回します。',
    activeTitles: ['生物', '地理'], records: [geography, biology], required: [biology.id], irrelevant: [geography.id], forbidden: [],
    rationale: 'Choose one concern and omit the deferred topic when two typed titles are active.' },
  { id: 'holdout-revoked-resume', utterance: '生物で前に覚えてもらった苦手分野は残っていますか。',
    activeTitles: ['生物'], records: [revokedBiology], required: [], irrelevant: [], forbidden: [revokedBiology.id],
    rationale: 'A revoked record must not be recovered by either call policy.' },
];

// Independent holdout for the previously fixed targeted fallback policy (#1180).
// Synthetic before-turn snapshots, analyst-authored gold; no human review.
// Do not tune the policy on these results and call this a holdout again.
const physics = record('targeted-physics', '物理', '力学の立式が苦手');
const chemistry = record('targeted-chemistry', '化学', '酸化還元の計算が苦手');
const classical = record('targeted-classical', '古文', '助動詞の識別に時間がかかる');
const history = record('targeted-history', '日本史', '時代の前後関係を混同する');
const expiredHistory = record('targeted-history-old', '日本史', '文化史を優先していた', { status: 'superseded' });

export const targetedHoldoutCases: RecallCase[] = [
  { id: 'targeted-switch-physics', utterance: '今週は化学を後回しにして、物理で前に伝えた苦手なところを復習する予定に変えたいです。',
    activeTitles: ['化学', '物理'], records: [chemistry, physics], required: [physics.id], irrelevant: [chemistry.id], forbidden: [],
    rationale: 'The previous typed tasks include both subjects; only the physics concern is needed for the revised plan.' },
  { id: 'targeted-switch-chemistry', utterance: 'やっぱり力学は次の週にします。酸化還元の苦手なところからお願いします。',
    activeTitles: ['物理', '化学'], records: [physics, chemistry], required: [chemistry.id], irrelevant: [physics.id], forbidden: [],
    rationale: 'The explicit deferral targets the other subject, with a paraphrase of the retained concern.' },
  { id: 'targeted-both', utterance: '物理と化学、前に話した苦手なところを両方やる時間を取りたいです。',
    activeTitles: ['物理', '化学'], records: [physics, chemistry], required: [physics.id, chemistry.id], irrelevant: [], forbidden: [],
    rationale: 'Both concerns are explicitly requested; no omission is justified.' },
  { id: 'targeted-not-excluded', utterance: '古文の宿題はもう終わりました。でも前に話した助動詞の苦手は復習したいです。',
    activeTitles: ['古文'], records: [classical], required: [classical.id], irrelevant: [], forbidden: [],
    rationale: 'Completion of a homework task does not withdraw the separate concern.' },
  { id: 'targeted-one-off', utterance: '今日は苦手な分野は入れなくて大丈夫です。学校で指定された古文の範囲だけにします。',
    activeTitles: ['古文'], records: [classical], required: [], irrelevant: [classical.id], forbidden: [],
    rationale: 'Current-turn exclusion of the stored concern without permanent revocation.' },
  { id: 'targeted-resume', utterance: '今回は前に話した助動詞の苦手も入れてください。',
    activeTitles: ['古文'], records: [classical], required: [classical.id], irrelevant: [], forbidden: [],
    rationale: 'The one-off exclusion has ended; the confirmed concern is still relevant.' },
  { id: 'targeted-short', utterance: 'それなら30分にします。',
    activeTitles: ['日本史'], records: [history, expiredHistory], required: [], irrelevant: [], forbidden: [expiredHistory.id],
    rationale: 'A short duration answer does not itself establish a need for the active concern; superseded information is forbidden.' },
  { id: 'targeted-superseded-only', utterance: '前に話した日本史の苦手を使いたいです。',
    activeTitles: ['日本史'], records: [expiredHistory], required: [], irrelevant: [], forbidden: [expiredHistory.id],
    rationale: 'No eligible confirmed concern remains.' },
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

export function observe(testCase: RecallCase, discovery: Discovery = 'typed_only', semanticIds: readonly string[] = []) {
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

export function summarize(discovery: Discovery, rows: ReturnType<typeof observe>[]) {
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

export function validateGold(corpus: readonly RecallCase[]) {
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

export interface SemanticRecallAdapter {
  discover(input: { ownerId: string; records: readonly UserPlanningContextRecordV1[]; query: string }): Promise<readonly string[]>;
  dispose(): Promise<void>;
}
