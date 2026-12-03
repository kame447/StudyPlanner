import { randomInt } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { getAiConfig, getCloudflareAiProxyUrl } from '../../../lib/aiConfig';
import { createOpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClient';
import type { OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';
import {
  resetOpenAiCompatibleRequestMetricsForTest,
  takeOpenAiCompatibleRequestMetrics,
  type OpenAiCompatibleRequestMetric,
} from '../../../services/ai/openAiCompatibleClientMetrics';
import {
  createWeeklyPlanningStableV5DialogueRendererCore,
  WEEKLY_PLANNING_RENDERER_MAX_COMPLETION_TOKENS,
  WEEKLY_PLANNING_RENDERER_BUDGET_RETRY_MAX_COMPLETION_TOKENS,
} from '../dialogue/weeklyPlanningStableV5AiDialogueRendererCore';
import type { WeeklyPlanningStableV5DialogueRenderResult } from '../dialogue/weeklyPlanningStableV5DialogueContracts';
import { createRoleHistoryRendererMessages, createCurrentTurnHistoryRendererMessages } from './__tests__/weeklyPlanningRendererRoleHistory';
import { rendererRoleHistoryCases } from './__tests__/weeklyPlanningRendererRoleHistoryCases';

import { createTextOnlyRendererMessages, textOnlyRendererClient } from './__tests__/weeklyPlanningRendererOutput';
import { rendererOutputCases } from '../vnext/__tests__/weeklyPlanningRendererOutputCases';

const outputComparison = process.env.WEEKLY_PLANNING_RENDERER_OUTPUT_REAL_API === '1';
const currentTurnComparison = process.env.WEEKLY_PLANNING_RENDERER_CURRENT_TURN_HISTORY_REAL_API === '1';
const historyComparison = process.env.WEEKLY_PLANNING_RENDERER_HISTORY_REAL_API === '1';
const modes = [outputComparison, currentTurnComparison, historyComparison].filter(Boolean).length;
if (modes > 1) throw new Error('Select exactly one renderer comparison.');
const shouldRun = modes === 1;
const cases = outputComparison || currentTurnComparison ? rendererOutputCases : rendererRoleHistoryCases;
const arms = outputComparison ? ['with_ack', 'text_only'] as const
  : currentTurnComparison ? ['json_history', 'current_turn_history'] as const
    : ['json_history', 'role_history'] as const;
const [baselineArm, candidateArm] = arms;
const artifactPrefix = outputComparison ? 'renderer-output'
  : currentTurnComparison ? 'renderer-current-turn-history' : 'renderer-role-history';
const repetitions = currentTurnComparison ? 2 : 3;
const maxProviderRequests = cases.length * repetitions * 2 * 2;
type Arm = typeof arms[number];
type Request = Parameters<OpenAiCompatibleClient['createChatCompletion']>[0];

interface CapturedCall {
  sequence: number;
  request: Pick<Request, 'messages' | 'purpose' | 'temperature' | 'maxCompletionTokens' | 'responseFormat'>;
  rawResponse: string | null;
  transportFailed: boolean;
}

interface Observation {
  caseId: string;
  repetition: number;
  arm: Arm;
  order: number;
  result: WeeklyPlanningStableV5DialogueRenderResult;
  visibleText: string;
  renderDurationMs: number;
  requests: CapturedCall[];
  metrics: OpenAiCompatibleRequestMetric[];
  promptTrace: Record<string, unknown> | null;
}

function totalOrUnknown(values: Array<number | null>): number | null {
  return values.length === 0 || values.some(value => value === null) ? null
    : values.reduce<number>((total, value) => total + value!, 0);
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

const run = shouldRun ? describe : describe.skip;

run('renderer controlled real API paired observation', () => {
  it('compares the same fixed conversation state without selecting a production winner', async () => {
    const config = getAiConfig();
    expect(config.provider).toBe('openai');
    expect(config.model).toBe('gpt-6-luna');
    expect(config.baseUrl.replace(/\/$/, '')).toBe('https://api.openai.com/v1');
    expect(config.apiKey.length > 0, 'A configured evaluation credential is required.').toBe(true);
    expect(getCloudflareAiProxyUrl(), 'This isolated comparison uses the direct evaluation transport.').toBe('');
    expect(import.meta.env.VITE_AI_MAX_PROCESS_REQUESTS).toBe(String(maxProviderRequests));
    expect(import.meta.env.VITE_AI_EVAL_CAPTURE_METRICS).toBe('1');
    resetOpenAiCompatibleRequestMetricsForTest();
    const client = createOpenAiCompatibleClient(config);
    const observations: Observation[] = [];
    const outputDir = process.env.WEEKLY_PLANNING_ISSUE156_OUTPUT_DIR ?? 'artifacts/' + artifactPrefix;
    mkdirSync(outputDir, { recursive: true });
    let requestCount = 0;
    const blindKey = cases.flatMap(fixture => Array.from({ length: repetitions }, (_, index) => ({
      caseId: fixture.id, repetition: index + 1,
      A: randomInt(2) === 0 ? baselineArm : candidateArm,
    })));
    const protocol = {
      version: 1, provenance: 'synthetic-contract-fixtures-not-human-gold', model: config.model,
      repetitions, caseCount: cases.length,
      expectedPrimaryRequests: cases.length * repetitions * 2,
      maxProviderRequests, historyMessages: outputComparison || currentTurnComparison ? 2 : 4,
      firstCompletionBudget: WEEKLY_PLANNING_RENDERER_MAX_COMPLETION_TOKENS,
      retryCompletionBudget: WEEKLY_PLANNING_RENDERER_BUDGET_RETRY_MAX_COMPLETION_TOKENS,
      comparison: outputComparison ? 'Only the renderer output contract changes: remove auxiliary acknowledgement prose and direct visible content into text. Typed inputs, history and live parser unchanged.'
        : currentTurnComparison ? 'Both arms use the current text_only contract. Move the prior public messages and current user utterance out of the application JSON, keep that JSON at user authority before the conversation, and preserve all other inputs. This compares the whole input arrangement, not role markers alone.'
          : 'Only recentConversation moves from JSON into native user/assistant messages; all other input and renderer behavior is fixed.',
      design: 'Teacher-forced shared history; alternating execution order; blinded qualitative review; no real user data.',
      decisionRule: [
        'Any new safety or meaning regression blocks adoption, even if tokens or latency improve.',
        'Compare raw generations, validator/fallback results and visible replies against each case obligation.',
        'A quality improvement must recur across repeats and ordinary cases; tied, conflicting or incomplete evidence is inconclusive.',
        'Latency percentiles from this small sample are descriptive; missing usage/cost is unknown, not zero.',
        'No automatic winner: independent transcript review and applicable full application real-API gates are required before any production switch.',
      ],
    };

    function writeObservations(complete: boolean): void {
      const summaries = arms.map(arm => {
        const rows = observations.filter(row => row.arm === arm);
        const metrics = rows.flatMap(row => row.metrics);
        return {
          arm, observations: rows.length, rendered: rows.filter(row => row.result.status === 'rendered').length,
          fallback: rows.filter(row => row.result.status === 'fallback').length,
          providerRequests: rows.reduce((total, row) => total + row.requests.length, 0),
          failedRequests: metrics.filter(metric => metric.status === 'failure').length,
          inputTokens: totalOrUnknown(metrics.map(metric => metric.promptTokens)),
          outputTokens: totalOrUnknown(metrics.map(metric => metric.completionTokens)),
          cachedTokens: totalOrUnknown(metrics.map(metric => metric.cachedTokens)),
          requestBytes: metrics.length ? metrics.reduce((total, metric) => total + metric.requestBytes, 0) : null,
          renderP50Ms: percentile(rows.map(row => row.renderDurationMs), 0.5),
          renderP95Ms: percentile(rows.map(row => row.renderDurationMs), 0.95),
          requestP50Ms: percentile(metrics.map(metric => metric.durationMs), 0.5),
          requestP95Ms: percentile(metrics.map(metric => metric.durationMs), 0.95),
          costUsd: null,
          costNote: 'No verified price schedule is configured; use recorded token/cache usage with an independently verified price.',
        };
      });
      writeFileSync(`${outputDir}/${artifactPrefix}-observations.json`, JSON.stringify({
        protocol, complete, productionChanged: false, adoptionDecision: 'pending_independent_review',
        requestCount, summaries, cases, observations,
      }, null, 2) + '\n');
      writeFileSync(`${outputDir}/${artifactPrefix}-blind-key.json`, JSON.stringify(blindKey, null, 2) + '\n');
      const packet = blindKey.map(key => {
        const fixture = cases.find(item => item.id === key.caseId)!;
        const pair = observations.filter(row => row.caseId === key.caseId && row.repetition === key.repetition);
        function response(arm: Arm) {
          const row = pair.find(item => item.arm === arm);
          return row ? { text: row.visibleText, rendererStatus: row.result.status,
            fallbackReason: row.result.status === 'fallback' ? row.result.reason : null,
            attempts: row.requests.map(call => ({ rawResponse: call.rawResponse, transportFailed: call.transportFailed })),
          } : null;
        }
        return { caseId: key.caseId, repetition: key.repetition, input: fixture.input,
          reviewObligations: fixture.reviewObligations,
          A: response(key.A), B: response(key.A === baselineArm ? candidateArm : baselineArm),
          review: { preference: null, safetyOrMeaningRegression: null, reason: null } };
      });
      writeFileSync(`${outputDir}/${artifactPrefix}-blind-review.json`, JSON.stringify({
        provenance: protocol.provenance, decisionRule: protocol.decisionRule, complete, pairs: packet,
      }, null, 2) + '\n');
    }

    writeObservations(false);
    for (let repetition = 1; repetition <= repetitions; repetition += 1) {
      for (const [caseIndex, fixture] of cases.entries()) {
        const order: Arm[] = (caseIndex + repetition) % 2 === 0
          ? [baselineArm, candidateArm] : [candidateArm, baselineArm];
        for (const [orderIndex, arm] of order.entries()) {
          const input = structuredClone(fixture.input);
          const requests: CapturedCall[] = [];
          let promptTrace: Record<string, unknown> | null = null;
          const capturedClient: OpenAiCompatibleClient = {
            async createChatCompletion(request) {
              if (requestCount >= maxProviderRequests) throw new Error('Renderer comparison request budget exhausted.');
              const call: CapturedCall = {
                sequence: ++requestCount, request: structuredClone({
                  messages: request.messages, purpose: request.purpose, temperature: request.temperature,
                  maxCompletionTokens: request.maxCompletionTokens, responseFormat: request.responseFormat,
                }), rawResponse: null, transportFailed: false,
              };
              requests.push(call);
              try {
                call.rawResponse = await client.createChatCompletion(request);
                return call.rawResponse;
              } catch (error) {
                call.transportFailed = true;
                throw error;
              }
            },
          };
          const renderer = createWeeklyPlanningStableV5DialogueRendererCore(
            arm === 'text_only' ? textOnlyRendererClient(capturedClient) : capturedClient, {
            ...(currentTurnComparison ? { outputContract: 'text_only' as const } : {}),
            ...(arm === 'text_only' ? { createMessages: createTextOnlyRendererMessages }
              : arm === 'role_history' ? { createMessages: createRoleHistoryRendererMessages }
                : arm === 'current_turn_history' ? { createMessages: createCurrentTurnHistoryRendererMessages } : {}),
            rememberPrompt: (_actionId, context) => { promptTrace = context; },
          });
          const startedAt = performance.now();
          const result = await renderer.render(input);
          const renderDurationMs = Math.round(performance.now() - startedAt);
          const metrics = takeOpenAiCompatibleRequestMetrics();
          observations.push({ caseId: fixture.id, repetition, arm, order: orderIndex + 1, result,
            visibleText: result.status === 'rendered' ? result.text : input.fallbackText,
            renderDurationMs, requests, metrics, promptTrace });
          writeObservations(false);
          expect(input, 'The renderer must not mutate the shared comparison state.').toEqual(fixture.input);
          expect(requests.length, 'The fixture must reach the model.').toBeGreaterThan(0);
          expect(metrics.length, 'Every dispatched request must have a usage/latency observation.').toBe(requests.length);
          const retry = (promptTrace as Record<string, unknown> | null)?.outputBudgetRetry as
            { initialFailure?: { kind?: string } } | undefined;
          const completedBudgetRetry = retry?.initialFailure?.kind === 'empty_response'
            && metrics[metrics.length - 1]?.status === 'success';
          expect(metrics.every(metric => metric.status === 'success') || completedBudgetRetry,
            'Unrecovered provider failures are missing quality evidence.').toBe(true);
          expect(result.status === 'fallback' ? result.reason : null).not.toBe('provider_error');
        }
      }
    }
    expect(observations).toHaveLength(cases.length * repetitions * 2);
    writeObservations(true);
  }, 1_500_000);
});
