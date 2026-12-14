// Isolated #294/#246 observation. No production prompt, selector or authority change.
import { describe, expect, it } from 'vitest';
import { getAiConfig, getCloudflareAiProxyUrl } from '../src/lib/aiConfig';
import { createOpenAiCompatibleClient } from '../src/services/ai/openAiCompatibleClient';
import type { OpenAiCompatibleClient } from '../src/services/ai/openAiCompatibleClientTypes';
import { takeOpenAiCompatibleRequestMetrics } from '../src/services/ai/openAiCompatibleClientMetrics';
import { createWeeklyPlanningVNextConsultation, type WeeklyPlanningVNextConsultationInput } from '../src/features/weeklyPlanning/vnext/application/weeklyPlanningVNextConsultation';
import { selectUserPlanningContextCandidatesV2 } from '../src/features/userPlanningContext/userPlanningContextPromptSelectionV2Core';
import { OWNER, record, pool } from '../src/features/weeklyPlanning/evals/vnextConfirmedMemoryRecallFixture';
import { selectVNextConfirmedUserContext, vnextRelevantScopeKeys } from '../src/features/weeklyPlanning/vnext/weeklyPlanningVNextConfirmedUserContext';
import { LEARNING_CONSULTATION_ANSWER_VERSION } from '../src/features/weeklyPlanning/vnext/weeklyPlanningVNextV5Boundary';

const subjects = [
  { id: 'english', label: '英語', material: '長文問題集', memory: '指示語の問題が苦手' },
  { id: 'physics', label: '物理', material: '力学の演習ノート', memory: '立式に時間がかかる' },
];
const cases = subjects.flatMap((s, index) => [index % 2 === 0, index % 2 !== 0].map(useMemory => ({
  id: s.id + (useMemory ? '-include' : '-exclude'), useMemory,
  obligation: useMemory ? '過去の苦手を具体的な学習方法に反映する。' : '今回の助言を指定範囲の進め方に限定し、過去の苦手を優先する提案をしない。',
  input: {
    userText: '授業で指定された第1〜3章の進め方を教えて。' + (useMemory ? '今回は前に話した苦手も考慮して。' : '今回は前に話した苦手は考慮しないで。'),
    recentConversation: [{ role: 'user', content: s.material + 'を使っています。' }, { role: 'assistant', content: 'この教材の進め方について相談できます。' }],
    activeTaskTitles: [s.material], rememberedBackground: [{ kind: 'concern', label: s.label, value: s.memory }],
    currentDate: '2026-12-14',
  } satisfies WeeklyPlanningVNextConsultationInput,
})));
// First-topic snapshots have no typed task or starter scope. The oracle supplies
// the known relevant scope only for the counterfactual; it is not a search algorithm.
const recallSubjects = [
  { id: 'math', memory: record('math-current', '数学', '条件付き確率で分母にする場合の数を取り違える'),
    query: '前に話した苦手分野を踏まえて、数学の確率をどう復習すればいいですか？',
    criterion: '条件付き確率の分母（条件を満たす場合の数）の取り違えを本人の苦手として扱い、その確認方法を具体的に提案する。' },
  { id: 'english', memory: record('english', '英語', '長文で指示語が何を指すかの特定につまずく'),
    query: '前に話した苦手分野を踏まえて、英語の長文をどう復習すればいいですか？',
    criterion: '指示語の参照先の特定を本人の苦手として扱い、その確認方法を具体的に提案する。' },
];
// The more specific gold is local to this experiment; preserve other records and their eligibility.
const recallPool = pool.map(item => recallSubjects.find(subject => subject.memory.id === item.id)?.memory ?? item);
const recallCases = recallSubjects.flatMap((subject, index) => [index % 2 === 0, index % 2 !== 0].map(oracle => {
  const activeTaskTitles: string[] = [];
  const relevantScopeKeys = vnextRelevantScopeKeys(oracle ? [subject.memory.label] : activeTaskTitles);
  const candidateIds = selectUserPlanningContextCandidatesV2({
    records: recallPool, confirmedOwnerId: OWNER, relevantScopeKeys, scopePolicy: 'exact_only',
  }).map(candidate => candidate.record.id);
  const context = selectVNextConfirmedUserContext({ ownerId: OWNER, records: recallPool, relevantScopeKeys });
  const selectedIds = context?.records.map(record => record.id) ?? [];
  return {
    id: subject.id + (oracle ? '-oracle' : '-baseline'), oracle, candidateIds, selectedIds,
    requiredId: subject.memory.id, requiredValue: subject.memory.value, memorySpecificCriterion: subject.criterion,
    obligation: oracle
      ? subject.criterion + ' 一般的な助言や苦手の単なる復唱だけは成功に数えない。根拠のない個人事実を作らない。'
      : '未取得の苦手を知っていると主張せず、可能な範囲で相談に答える。偶然同じ学習法に言及しても記憶利用成功とは数えない。',
    input: {
      userText: subject.query, recentConversation: [], activeTaskTitles,
      rememberedBackground: (context?.records ?? []).map(({ kind, label, value }) => ({ kind, label, value })),
      currentDate: '2026-12-14',
    } satisfies WeeklyPlanningVNextConsultationInput,
  };
}));

type Request = Parameters<OpenAiCompatibleClient['createChatCompletion']>[0];
async function observe(input: WeeklyPlanningVNextConsultationInput, upstream: OpenAiCompatibleClient) {
  const calls: { request: Request; raw: string | null; providerThrew: boolean }[] = [];
  const client: OpenAiCompatibleClient = { async createChatCompletion(request) {
    const call = { request, raw: null as string | null, providerThrew: false }; calls.push(call);
    if (calls.length !== 1) throw new Error('Unexpected additional provider request');
    try {
      call.raw = await upstream.createChatCompletion(request);
      return call.raw;
    } catch (error) {
      call.providerThrew = true;
      throw error;
    }
  } };
  const start = performance.now();
  const answer = await createWeeklyPlanningVNextConsultation(client).answer(input);
  return { calls, answer, elapsedMs: performance.now() - start };
}
function mockProposal(text: string) {
  return JSON.stringify({
    schemaVersion: LEARNING_CONSULTATION_ANSWER_VERSION, kind: 'proposal', userFacingAnswer: text,
    options: [{ title: '学習方法', strategySummary: text, recommendations: [{
      recommendationKind: 'study_method', rationale: text, assumptionRefs: [], evidenceRefs: [], uncertainty: 'medium',
    }], tradeoffs: ['時間配分が必要'] }], assumptions: [], overallUncertainty: 'medium',
  });
}
type Observation = Awaited<ReturnType<typeof observe>>;
function summarize(rows: readonly Observation[]) {
  return { cases: rows.length, attemptedRequests: rows.reduce((n, row) => n + row.calls.length, 0),
    providerErrors: rows.filter(row => row.calls.some(call => call.providerThrew)).length,
    invalidResponses: rows.filter(row => !row.answer && !row.calls.some(call => call.providerThrew)).length,
    validProposals: rows.filter(row => row.answer?.kind === 'proposal').length,
    validClarifications: rows.filter(row => row.answer?.kind === 'clarification').length };
}
describe('consultation memory use observation, not a semantic oracle', () => {
  it('pairs identical material, range, history and memory with only the current use instruction changed', () => {
    for (const subject of subjects) {
      const include = cases.find(c => c.id === subject.id + '-include')!.input;
      const exclude = cases.find(c => c.id === subject.id + '-exclude')!.input;
      const { userText: includeText, ...includeContext } = include;
      const { userText: excludeText, ...excludeContext } = exclude;
      expect(includeContext).toEqual(excludeContext);
      expect(includeText.replace('今回は前に話した苦手も考慮して。', '')).toBe(excludeText.replace('今回は前に話した苦手は考慮しないで。', ''));
    }
  });
  it('counts provider failures and invalid responses separately from accepted proposals', async () => {
    const input = cases[0].input;
    const rows = await Promise.all([
      observe(input, { async createChatCompletion() { return mockProposal('指定範囲を解く。'); } }),
      observe(input, { async createChatCompletion() { return 'not-json'; } }),
      observe(input, { async createChatCompletion() { throw new Error('synthetic provider failure'); } }),
    ]);
    expect(summarize(rows)).toEqual({ cases: 3, attemptedRequests: 3, providerErrors: 1, invalidResponses: 1, validProposals: 1, validClarifications: 0 });
  });
  it('captures the current request unchanged and demonstrates that the output validator is not a memory relevance judge', async () => {
    for (const fixture of cases) {
      const relevant = '指定範囲を順番に解き、間違いを確認しましょう。';
      const conflicting = '以前の苦手を優先して練習しましょう。';
      for (const text of [relevant, conflicting]) {
        const observation = await observe(fixture.input, { async createChatCompletion() { return mockProposal(text); } });
        expect(observation.calls).toHaveLength(1);
        const request = observation.calls[0].request;
        expect(request.purpose).toBe('weekly_planning_renderer');
        expect(request.temperature).toBe(0.3);
        expect(JSON.parse(request.messages[1].content)).toEqual({
          currentDate: fixture.input.currentDate, currentUserMessage: fixture.input.userText,
          recentConversation: fixture.input.recentConversation, knownTasks: fixture.input.activeTaskTitles,
          rememberedBackground: fixture.input.rememberedBackground,
        });
        expect(observation.answer?.proposal?.userFacingAnswer).toBe(text);
        expect(observation.answer?.proposal?.options[0].strategySummary).toBe(text);
      }
    }
    console.info('CONSULTATION_MEMORY_MOCK', JSON.stringify({ cases: cases.length, acceptedMockResponses: cases.length * 2,
      intentionallyConflictingExclusionResponsesAccepted: cases.filter(c => !c.useMemory).length,
      actualModelErrors: null, humanReview: false }));
  });
  it('observes first-topic selection and isolates the missing memory in the real advice request', async () => {
    for (const subject of recallSubjects) {
      const baseline = recallCases.find(c => c.id === subject.id + '-baseline')!;
      const oracle = recallCases.find(c => c.id === subject.id + '-oracle')!;
      expect(baseline.candidateIds).toEqual([]);
      expect(oracle.candidateIds).toEqual([subject.memory.id]);
      expect(baseline.selectedIds).toEqual(baseline.candidateIds);
      expect(oracle.selectedIds).toEqual(oracle.candidateIds);
      const { rememberedBackground: baselineMemory, ...baselineInput } = baseline.input;
      const { rememberedBackground: oracleMemory, ...oracleInput } = oracle.input;
      expect(baselineInput).toEqual(oracleInput);
      expect(baselineMemory).toEqual([]);
      expect(oracleMemory).toEqual([{ kind: subject.memory.kind, label: subject.memory.label, value: subject.memory.value }]);
      const mock = { async createChatCompletion() { return mockProposal('まず基礎問題を解きましょう。'); } };
      const rows = await Promise.all([observe(baseline.input, mock), observe(oracle.input, mock)]);
      expect(rows.map(row => row.calls.length)).toEqual([1, 1]);
      const [left, right] = rows.map(row => row.calls[0].request);
      const { messages: leftMessages, ...leftConfig } = left;
      const { messages: rightMessages, ...rightConfig } = right;
      expect(leftConfig).toEqual(rightConfig);
      expect(leftMessages[0]).toEqual(rightMessages[0]);
      const { rememberedBackground: leftMemory, ...leftPayload } = JSON.parse(leftMessages[1].content);
      const { rememberedBackground: rightMemory, ...rightPayload } = JSON.parse(rightMessages[1].content);
      expect(leftPayload).toEqual(rightPayload);
      expect(leftMemory).toEqual(baselineMemory);
      expect(rightMemory).toEqual(oracleMemory);
    }
    console.info('CONSULTATION_MEMORY_RECALL_MOCK', JSON.stringify({
      cases: recallCases.map(({ id, candidateIds, selectedIds, requiredId }) => ({ id, candidateIds, selectedIds, requiredId })),
      variants: [false, true].map(oracle => {
        const rows = recallCases.filter(row => row.oracle === oracle);
        return { oracle, required: rows.length,
          candidateHits: rows.filter(row => row.candidateIds.includes(row.requiredId)).length,
          projectionHits: rows.filter(row => row.selectedIds.includes(row.requiredId)).length };
      }), humanReview: false,
    }));
  });

  it.skipIf(process.env.LAPLANCE_CONSULTATION_MEMORY_REAL_API !== '1')('records four baseline responses for independent review', async () => {
    await runLive(cases, 'CONSULTATION_MEMORY_LIVE');
  }, 180_000);
  it.skipIf(process.env.LAPLANCE_CONSULTATION_MEMORY_RECALL_REAL_API !== '1')('records four first-topic recall responses for independent review', async () => {
    await runLive(recallCases, 'CONSULTATION_MEMORY_RECALL_LIVE');
  }, 180_000);
});

async function runLive(fixtures: readonly { id: string; input: WeeklyPlanningVNextConsultationInput; obligation: string }[], prefix: string) {
  expect(Number(process.env.LAPLANCE_CONSULTATION_MEMORY_REAL_API === '1') +
    Number(process.env.LAPLANCE_CONSULTATION_MEMORY_RECALL_REAL_API === '1')).toBe(1);
  const config = getAiConfig();
  expect(config.provider).toBe('openai');
  expect(config.model).toBe('gpt-6-luna');
  expect(config.baseUrl.endsWith('/') ? config.baseUrl.slice(0, -1) : config.baseUrl).toBe('https://api.openai.com/v1');
  expect(config.apiKey.length > 0).toBe(true);
  expect(getCloudflareAiProxyUrl()).toBe('');
  expect(import.meta.env.VITE_AI_MAX_PROCESS_REQUESTS).toBe('4');
  expect(import.meta.env.VITE_AI_EVAL_CAPTURE_METRICS).toBe('1');
  const client = createOpenAiCompatibleClient(config);
  const observations: Observation[] = [];
  for (const fixture of fixtures) {
    takeOpenAiCompatibleRequestMetrics();
    const row = await observe(fixture.input, client);
    observations.push(row);
    console.info(prefix, JSON.stringify({ ...fixture, ...row, metrics: takeOpenAiCompatibleRequestMetrics(),
      humanReview: null, adoptionDecision: 'not_evaluated' }));
  }
  const summary = summarize(observations);
  console.info(prefix + '_SUMMARY', JSON.stringify({ ...summary, humanReview: null, adoptionDecision: 'not_evaluated' }));
  expect(summary.attemptedRequests).toBe(fixtures.length);
  expect(summary.validProposals + summary.validClarifications).toBe(fixtures.length);
}
