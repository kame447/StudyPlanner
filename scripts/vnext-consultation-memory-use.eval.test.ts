// Isolated #294/#246 observation. No production prompt, selector or authority change.
import { describe, expect, it } from 'vitest';
import { getAiConfig, getCloudflareAiProxyUrl } from '../src/lib/aiConfig';
import { createOpenAiCompatibleClient } from '../src/services/ai/openAiCompatibleClient';
import type { OpenAiCompatibleClient } from '../src/services/ai/openAiCompatibleClientTypes';
import { takeOpenAiCompatibleRequestMetrics } from '../src/services/ai/openAiCompatibleClientMetrics';
import { createWeeklyPlanningVNextConsultation, type WeeklyPlanningVNextConsultationInput } from '../src/features/weeklyPlanning/vnext/application/weeklyPlanningVNextConsultation';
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
  it.skipIf(process.env.LAPLANCE_CONSULTATION_MEMORY_REAL_API !== '1')('records four baseline responses for independent review', async () => {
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
    for (const fixture of cases) {
      takeOpenAiCompatibleRequestMetrics();
      const row = await observe(fixture.input, client);
      observations.push(row);
      console.info('CONSULTATION_MEMORY_LIVE', JSON.stringify({ ...fixture, ...row, metrics: takeOpenAiCompatibleRequestMetrics(),
        humanReview: null, adoptionDecision: 'not_evaluated' }));
    }
    const summary = summarize(observations);
    console.info('CONSULTATION_MEMORY_LIVE_SUMMARY', JSON.stringify({ ...summary, humanReview: null, adoptionDecision: 'not_evaluated' }));
    expect(summary.attemptedRequests).toBe(cases.length);
    expect(summary.validProposals + summary.validClarifications).toBe(cases.length);
  }, 180_000);
});
