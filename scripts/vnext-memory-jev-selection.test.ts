import { describe, expect, it } from 'vitest';
import { evaluateMemorySelection, needsMemorySelection, traceMemorySelection, resolveMemorySelection, replayMemoryFallbackPolicy, type ExclusionDiagnostic, type MemoryFallbackPolicy, type MemorySelectionInput } from './vnext-memory-jev-selection';
import type { DecisionProviderAttempt } from '../workers/ai-proxy/src/decision/decisionProvider';
import { projectUserPlanningContextScopeV2 } from '../src/features/userPlanningContext/userPlanningContextPromptSelectionV2Core';
import { selectVNextConfirmedUserContext } from '../src/features/weeklyPlanning/vnext/weeklyPlanningVNextConfirmedUserContext';
import { OWNER, record, math, english, foreign, pool, cases, contrastCases, gateHoldoutCases, targetedHoldoutCases, observe, validateGold, type RecallCase, type SemanticRecallAdapter } from '../src/features/weeklyPlanning/evals/vnextConfirmedMemoryRecallFixture';

const semanticAdapterPath = process.env.LAPLANCE_MEMORY_SEMANTIC_EVAL_ADAPTER;

// Keep candidate discovery, relevance selection and final wire projection distinct.
// In particular, a selected ID cannot expand back into all records of its scope.
function projectSelectedMemory(testCase: RecallCase, candidateIds: readonly string[], selectedIds: readonly string[]) {
  const selected = new Set(selectedIds.filter(id => candidateIds.includes(id)));
  const records = testCase.records.filter(record => selected.has(record.id));
  const relevantScopeKeys = records.flatMap(record => {
    const key = projectUserPlanningContextScopeV2(record).key;
    return key === null ? [] : [key];
  });
  return selectVNextConfirmedUserContext({ ownerId: OWNER, records, relevantScopeKeys });
}

const memoryInput = (testCase: RecallCase, candidateIds: readonly string[]): MemorySelectionInput => ({
  currentUserText: testCase.utterance,
  activeTitles: [...testCase.activeTitles, ...(testCase.starterTitle ? [testCase.starterTitle] : [])],
  candidates: candidateIds.map(id => {
    const item = testCase.records.find(record => record.id === id);
    if (!item || item.ownerId !== OWNER || item.origin !== 'user_confirmed' || item.status !== 'active') {
      throw new Error('Ineligible memory candidate');
    }
    return { id, label: item.label, value: item.value };
  }),
});

describe('VNext Jev relevance evaluation boundary (#294)', () => {
  it('keeps ID selection bounded, distinguishes empty selection from abstention, and prevents scope re-expansion', async () => {
    const another = record('same-scope', '数学', '計算を先に練習したい');
    const testCase = { ...cases[0], records: [...pool, another] };
    const candidateIds = [math.id, another.id];
    const input = memoryInput(testCase, candidateIds);
    const transport: typeof fetch = async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      expect(request.state).toEqual(input);
      expect(request.provider).toMatchObject({ zdr: true, data_collection: 'deny' });
      expect(Object.keys(request.questions.relevance.criteria)).toEqual(['subset_0', 'subset_1', 'subset_2', 'subset_3', 'abstain']);
      return Response.json({ model: 'typesafe/jev-1.14', answers: {
        relevance: { type: 'choice', choice: 'subset_1', confidence: 0.9,
          probabilities: { subset_0: 0.025, subset_1: 0.9, subset_2: 0.025, subset_3: 0.025, abstain: 0.025 } },
        uncertain: { type: 'noul', noul: 0.1 }, explicit_exclusion: { type: 'noul', noul: 0 },
      } });
    };
    const result = await evaluateMemorySelection(input, 'synthetic-key', transport);
    expect(result.status).toBe('evaluated');
    if (result.status !== 'evaluated') throw new Error('Mock provider result not evaluated');
    const selected = resolveMemorySelection(input, candidateIds, result);
    expect(selected).toEqual({ ids: [math.id], outcome: 'selected' });
    expect(projectSelectedMemory(testCase, candidateIds, selected.ids)?.records.map(record => record.id)).toEqual([math.id]);
    expect(resolveMemorySelection(input, candidateIds, { ...result, decision: 'subset_0', probabilities: { subset_0: 1 } }))
      .toEqual({ ids: [], outcome: 'selected' });
    for (const decision of ['abstain', 'unknown']) {
      expect(resolveMemorySelection(input, [math.id, foreign.id], { ...result, decision }))
        .toEqual({ ids: [math.id], outcome: 'abstained_or_invalid' });
    }
  });

  it('only bypasses a singleton that exactly matches the existing typed projection', () => {
    const input = memoryInput(cases[0], [math.id]);
    expect(needsMemorySelection(input, [math.id])).toBe(false);
    expect(needsMemorySelection(input, [])).toBe(true);
    expect(needsMemorySelection(input, [english.id])).toBe(true);
    expect(needsMemorySelection(memoryInput(cases[0], [math.id, english.id]), [math.id])).toBe(true);
    expect(needsMemorySelection({ ...input, candidates: [] }, [])).toBe(false);
  });

  it('freezes distinct singleton continuation and exclusion contrasts before live evaluation', () => {
    validateGold(gateHoldoutCases);
    expect(new Set([...cases, ...contrastCases, ...gateHoldoutCases].map(row => row.id)).size)
      .toBe(cases.length + contrastCases.length + gateHoldoutCases.length);
    const skipped = gateHoldoutCases.filter(testCase => {
      const baseline = observe(testCase);
      return baseline.candidates.length === 1 && !needsMemorySelection(memoryInput(testCase, baseline.candidates), baseline.final);
    });
    expect(skipped.some(testCase => testCase.required.length > 0)).toBe(true);
    expect(skipped.some(testCase => testCase.irrelevant.length > 0)).toBe(true);
    expect(skipped.every(testCase => observe(testCase).forbiddenFinal.length === 0)).toBe(true);
  });

  it('freezes a distinct targeted fallback holdout before any live comparison', () => {
    validateGold(targetedHoldoutCases);
    const all = [...cases, ...contrastCases, ...gateHoldoutCases, ...targetedHoldoutCases];
    expect(new Set(all.map(row => row.id)).size).toBe(all.length);
    expect(targetedHoldoutCases.length).toBeLessThanOrEqual(9);
    expect(targetedHoldoutCases.some(row => row.required.length === 2)).toBe(true);
    expect(targetedHoldoutCases.some(row => row.required.length > 0 && row.irrelevant.length > 0)).toBe(true);
    expect(targetedHoldoutCases.every(row => observe(row).forbiddenFinal.length === 0)).toBe(true);
  });

  it('keeps successful decisions unchanged and compares suppression only on fallback', () => {
    const input = memoryInput(cases[0], [math.id, english.id]);
    const attempt: DecisionProviderAttempt<string> = {
      status: 'evaluated', decision: 'subset_2', confidence: 0.8,
      probabilities: { subset_2: 0.9 }, conditionChange: 0.1, independentMeaning: 0.8,
      metadata: { provider: 'openrouter', requestedModel: 'synthetic', servedModel: 'synthetic',
        latencyMs: 10, inputTokens: null, outputTokens: null, costUsd: null, requestBytes: 0, responseBytes: null },
    };
    const policies: MemoryFallbackPolicy[] = ['typed_baseline', 'empty_on_fallback', 'empty_on_exclusion_signal', 'targeted_on_exclusion_signal'];
    for (const policy of policies) {
      expect(replayMemoryFallbackPolicy(input, [math.id], attempt, policy)).toEqual({ ids: [english.id], outcome: 'selected' });
      expect(replayMemoryFallbackPolicy(input, [math.id], { ...attempt, decision: 'subset_0', probabilities: { subset_0: 1 } }, policy))
        .toEqual({ ids: [], outcome: 'selected' });
    }
    const uncertain = { ...attempt, confidence: 0.3 };
    // A correct raw choice can be rejected by the application gate, restoring
    // an omitted record. Do not attribute that result to candidate discovery.
    expect(traceMemorySelection(input, [math.id, english.id], uncertain)).toEqual({
      ids: [math.id, english.id], outcome: 'abstained_or_invalid', modelChoiceIds: [english.id],
      gateFailures: ['confidence'], fallbackRestoredIds: [math.id],
    });
    expect(traceMemorySelection(input, [math.id], {
      ...attempt, decision: 'subset_0', probabilities: { subset_0: 0.6 }, confidence: 0.3,
    })).toEqual({
      ids: [math.id], outcome: 'abstained_or_invalid', modelChoiceIds: [],
      gateFailures: ['confidence'], fallbackRestoredIds: [math.id],
    });
    expect(traceMemorySelection(input, [math.id], null)).toEqual({
      ids: [math.id], outcome: 'unavailable', modelChoiceIds: null,
      gateFailures: ['provider_unavailable'], fallbackRestoredIds: null,
    });

    expect(replayMemoryFallbackPolicy(input, [math.id, english.id], uncertain, 'typed_baseline').ids).toEqual([math.id, english.id]);
    expect(replayMemoryFallbackPolicy(input, [math.id, english.id], uncertain, 'empty_on_exclusion_signal').ids).toEqual([]);
    for (const diagnostic of [0.1, NaN, 2]) {
      expect(replayMemoryFallbackPolicy(input, [math.id, foreign.id], { ...uncertain, independentMeaning: diagnostic }, 'empty_on_exclusion_signal').ids).toEqual([math.id]);
    }
    expect(replayMemoryFallbackPolicy(input, [math.id, foreign.id], null, 'empty_on_exclusion_signal').ids).toEqual([math.id]);
    const targeted = { ...uncertain, probabilities: {
      subset_0: 0.35, subset_1: 0.09, subset_2: 0.5, subset_3: 0.05, abstain: 0.01,
    } };
    const resolveTargeted = (result: DecisionProviderAttempt<string> | null) =>
      replayMemoryFallbackPolicy(input, [math.id, english.id, foreign.id], result, 'targeted_on_exclusion_signal');
    expect(resolveTargeted(targeted)).toEqual({ ids: [english.id], outcome: 'suppressed_targeted_fallback' });
    expect(resolveTargeted({ ...targeted, independentMeaning: 0.5, probabilities: {
      subset_0: 0.70, subset_1: 0.05, subset_2: 0.10, subset_3: 0.14, abstain: 0.01,
    } })).toEqual({ ids: [english.id], outcome: 'suppressed_targeted_fallback' });
    expect(resolveTargeted({ ...targeted, probabilities: {
      subset_0: 0.70, subset_1: 0.05, subset_2: 0.099999, subset_3: 0.140001, abstain: 0.01,
    } })).toEqual({ ids: [math.id, english.id], outcome: 'abstained_or_invalid' });
    // Missing, invalid or abstaining probability mass cannot suppress memory.
    const invalidOrAbstaining: Record<string, number>[] = [
      { subset_2: 0.9 },
      { subset_0: 0.35, subset_1: 0.09, subset_2: 0.5, subset_3: 0.05, abstain: 0.5 },
      { subset_0: 0.05, subset_1: 0.05, subset_2: 0.05, subset_3: 0.05, abstain: 0.8 },
    ];
    for (const probabilities of invalidOrAbstaining) {
      expect(resolveTargeted({ ...targeted, probabilities }).ids).toEqual([math.id, english.id]);
    }
    expect(resolveTargeted({ ...targeted, independentMeaning: 0.1 }).ids).toEqual([math.id, english.id]);
    expect(resolveTargeted(null).ids).toEqual([math.id, english.id]);
    expect(replayMemoryFallbackPolicy(input, [math.id], null, 'empty_on_fallback').ids).toEqual([]);
    expect(replayMemoryFallbackPolicy({ ...input, candidates: [] }, [math.id], null, 'empty_on_fallback')).toEqual({ ids: [], outcome: 'empty_candidates' });
  });

  it('falls back to the eligible typed baseline on unavailable or uncertain provider results', async () => {
    const input = memoryInput(cases[0], [math.id, english.id]);
    for (const status of [429, 500, 200]) {
      const failed = await evaluateMemorySelection(input, 'synthetic-key', async () => new Response('{}', { status }));
      expect(failed.status).toBe('unavailable');
      expect(resolveMemorySelection(input, [math.id, foreign.id], failed).ids).toEqual([math.id]);
    }
    const timeout: DecisionProviderAttempt<string> = { status: 'unavailable', reason: 'timeout', metadata: { provider: 'openrouter', requestedModel: 'synthetic', servedModel: null, latencyMs: 1500, inputTokens: null, outputTokens: null, costUsd: null, requestBytes: 0, responseBytes: null } };
    expect(resolveMemorySelection(input, [math.id], timeout).ids).toEqual([math.id]);
    expect(resolveMemorySelection({ ...input, candidates: [] }, [math.id], null)).toEqual({ ids: [], outcome: 'empty_candidates' });
  });
});

const runJev = semanticAdapterPath && process.env.LAPLANCE_MEMORY_JEV_REMOTE === '1' && !process.env.CI ? describe : describe.skip;
runJev('VNext Jev fixed memory candidate comparison (#294)', () => {
  it('compares the exact same eligible candidate IDs before and after Jev selection', async () => {
    const targeted = process.env.LAPLANCE_MEMORY_JEV_TARGETED_HOLDOUT === '1';
    const holdout = process.env.LAPLANCE_MEMORY_JEV_HOLDOUT === '1';
    if (targeted && holdout) throw new Error('Select only one holdout corpus');
    const corpus = targeted ? targetedHoldoutCases : holdout ? gateHoldoutCases : [...cases, ...contrastCases];
    validateGold(corpus);
    const module = await import(/* @vite-ignore */ semanticAdapterPath!) as {
      createSemanticRecallAdapter: () => Promise<SemanticRecallAdapter>;
    };
    const adapter = await module.createSemanticRecallAdapter();
    const frozen: { testCase: RecallCase; baseline: ReturnType<typeof observe>; before: ReturnType<typeof observe>; input: MemorySelectionInput }[] = [];
    try {
      for (const testCase of corpus) {
        const eligible = testCase.records.filter(record =>
          record.ownerId === OWNER && record.origin === 'user_confirmed' && record.status === 'active');
        const semanticIds = await adapter.discover({ ownerId: OWNER, records: eligible, query: testCase.utterance });
        const before = observe(testCase, 'typed_plus_semantic', semanticIds);
        expect(before.forbiddenCandidates).toEqual([]);
        expect(before.candidates.length).toBeLessThanOrEqual(2);
        frozen.push({ testCase, baseline: observe(testCase), before, input: memoryInput(testCase, before.candidates) });
      }
    } finally { await adapter.dispose(); }
    // Do not send gold, owners, source conversations, state mutations or stored source text.
    const { startMemoryJevPreview } = await import('./vnext-memory-jev-remote');
    const remote = await startMemoryJevPreview(frozen.map(row => row.input));
    const rows = [];
    try {
      for (const [index, { testCase, baseline, before, input }] of frozen.entries()) {
        let result: DecisionProviderAttempt<string> | null = null;
        const started = performance.now();
        if (input.candidates.length) {
          try { result = await remote.evaluate(index); } catch { /* typed baseline, no retry */ }
        }
        const elapsedMs = performance.now() - started;
        const selected = traceMemorySelection(input, baseline.final, result);
        const projected = projectSelectedMemory(testCase, before.candidates, selected.ids);
        const final = projected?.records.map(record => record.id) ?? [];
        expect(final.every(id => selected.ids.includes(id)), testCase.id).toBe(true);
        expect(final.filter(id => testCase.forbidden.includes(id)), testCase.id).toEqual([]);
        const gateWouldCall = needsMemorySelection(input, baseline.final);
        const gateSelection = gateWouldCall ? selected : { ids: baseline.final, outcome: 'baseline_without_call' };
        const gateProjected = projectSelectedMemory(testCase, before.candidates, gateSelection.ids);
        const gateFinal = gateProjected?.records.map(record => record.id) ?? [];
        expect(gateFinal.filter(id => testCase.forbidden.includes(id)), testCase.id).toEqual([]);
        rows.push({
          id: testCase.id, candidateIds: before.candidates, before: before.final, after: final,
          typedBaseline: baseline.final, gateWouldCall, gateFinal,
          gateMissing: testCase.required.filter(id => !gateFinal.includes(id)),
          gateIrrelevant: gateFinal.filter(id => testCase.irrelevant.includes(id)),
          gateOptional: gateFinal.filter(id => !testCase.required.includes(id) && !testCase.irrelevant.includes(id)),
          gateWireBytes: gateProjected ? new TextEncoder().encode(JSON.stringify(gateProjected)).byteLength : 0,
          missingCandidates: before.missingCandidates,
          missingSelection: testCase.required.filter(id => before.candidates.includes(id) && !selected.ids.includes(id)),
          missingProjection: selected.ids.filter(id => testCase.required.includes(id) && !final.includes(id)),
          required: testCase.required, irrelevantBefore: before.irrelevantFinal,
          irrelevantAfter: final.filter(id => testCase.irrelevant.includes(id)),
          beforeBytes: before.wireBytes, afterBytes: projected ? new TextEncoder().encode(JSON.stringify(projected)).byteLength : 0,
          outcome: selected.outcome, modelChoiceIds: selected.modelChoiceIds, gateFailures: selected.gateFailures,
          fallbackRestoredIds: selected.fallbackRestoredIds, previewAttempts: Number(input.candidates.length > 0),
          // A failed preview may have dispatched upstream; never equate attempts with provider calls.
          confirmedProviderResponses: Number(result?.status === 'evaluated'), elapsedMs,
          providerResult: result,
        });
      }
    } finally { await remote.stop(); }
    console.info('MEMORY_JEV_SELECTION_COMPARISON', JSON.stringify({ corpus: targeted ? 'targeted_holdout' : holdout ? 'holdout' : 'exploration', cases: corpus.length, rows }));
  }, 300_000);
});

// Reuse recorded real-provider responses without dispatching a second paid run.
// This is an exploratory counterfactual, not a held-out or end-to-end evaluation.
const replayPath = process.env.LAPLANCE_MEMORY_JEV_REPLAY_LOG;
(replayPath && !process.env.CI ? describe : describe.skip)('VNext Jev call gate replay (#294)', () => {
  it('compares call policies on the same captured candidates and decisions', async () => {
    const { readFile } = await import('node:fs/promises');
    const marker = 'MEMORY_JEV_SELECTION_COMPARISON ';
    const lines = (await readFile(replayPath!, 'utf8')).split('\n').filter(line => line.includes(marker));
    expect(lines).toHaveLength(1);
    const captured = JSON.parse(lines[0].split(marker)[1]) as { rows: {
      id: string; candidateIds: string[]; before: string[]; after: string[];
      beforeBytes: number; afterBytes: number; elapsedMs: number;
      providerResult: DecisionProviderAttempt<string> | null;
    }[] };
    const corpus = [...cases, ...contrastCases];
    validateGold(corpus);
    expect(captured.rows.map(row => row.id)).toEqual(corpus.map(item => item.id));
    const rows = corpus.flatMap((testCase, index) => {
      const row = captured.rows[index];
      const baseline = observe(testCase);
      const input = memoryInput(testCase, row.candidateIds);
      const before = projectSelectedMemory(testCase, row.candidateIds, row.candidateIds);
      const wireBytes = (value: typeof before) => value ? new TextEncoder().encode(JSON.stringify(value)).byteLength : 0;
      expect(before?.records.map(record => record.id) ?? []).toEqual(row.before);
      expect(wireBytes(before)).toBe(row.beforeBytes);
      expect(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0).toBe(true);
      const always = resolveMemorySelection(input, baseline.final, row.providerResult);
      const replayed = projectSelectedMemory(testCase, row.candidateIds, always.ids);
      expect(replayed?.records.map(record => record.id) ?? []).toEqual(row.after);
      expect(wireBytes(replayed)).toBe(row.afterBytes);
      return (['all_nonempty', 'multiple_only', 'unless_baseline_singleton'] as const).map(policy => {
        const call = policy === 'all_nonempty' ? input.candidates.length > 0
          : policy === 'multiple_only' ? input.candidates.length > 1 : needsMemorySelection(input, baseline.final);
        const ids = call ? always.ids : policy === 'multiple_only' ? row.candidateIds : baseline.final;
        const projected = projectSelectedMemory(testCase, row.candidateIds, ids);
        const final = projected?.records.map(record => record.id) ?? [];
        expect(final.filter(id => testCase.forbidden.includes(id))).toEqual([]);
        return { policy, id: testCase.id, call, final,
          missing: testCase.required.filter(id => !final.includes(id)),
          irrelevant: final.filter(id => testCase.irrelevant.includes(id)),
          optional: final.filter(id => !testCase.required.includes(id) && !testCase.irrelevant.includes(id)),
          wireBytes: wireBytes(projected), capturedPreviewMs: call ? row.elapsedMs : 0,
          metadata: call ? row.providerResult?.metadata ?? null : null };
      });
    });
    console.info('MEMORY_JEV_GATE_REPLAY', JSON.stringify({ rows }));
  });
});

// The two captured corpora are kept separate. This replays the exact provider
// result; it cannot measure a new model decision, latency, or conversation quality.
const fallbackReplayPath = process.env.LAPLANCE_MEMORY_JEV_FALLBACK_REPLAY_LOG;
(fallbackReplayPath && !process.env.CI ? describe : describe.skip)('VNext Jev fallback policy replay (#294)', () => {
  it('compares fallback policies without changing successful selections or dispatching requests', async () => {
    const { readFile } = await import('node:fs/promises');
    const marker = 'MEMORY_JEV_SELECTION_COMPARISON ';
    const lines = (await readFile(fallbackReplayPath!, 'utf8')).split('\n').filter(line => line.includes(marker));
    expect(lines).toHaveLength(1);
    const captured = JSON.parse(lines[0].split(marker)[1]) as { corpus?: string; cases: number; rows: {
      id: string; candidateIds: string[]; before: string[]; after: string[];
      beforeBytes: number; afterBytes: number; outcome: string;
      providerResult: DecisionProviderAttempt<string> | null;
    }[] };
    expect([undefined, 'exploration', 'holdout', 'targeted_holdout']).toContain(captured.corpus);
    const corpus = captured.corpus === 'targeted_holdout' ? targetedHoldoutCases
      : captured.corpus === 'holdout' ? gateHoldoutCases : [...cases, ...contrastCases];
    validateGold(corpus);
    expect(captured.cases).toBe(corpus.length);
    expect(captured.rows.map(row => row.id)).toEqual(corpus.map(item => item.id));
    const policies: MemoryFallbackPolicy[] = ['typed_baseline', 'empty_on_fallback', 'empty_on_exclusion_signal', 'targeted_on_exclusion_signal'];
    const comparisons = corpus.map((testCase, index) => {
      const row = captured.rows[index];
      const baseline = observe(testCase);
      const input = memoryInput(testCase, row.candidateIds);
      const before = projectSelectedMemory(testCase, row.candidateIds, row.candidateIds);
      const wireBytes = (value: typeof before) => value ? new TextEncoder().encode(JSON.stringify(value)).byteLength : 0;
      expect(before?.records.map(record => record.id) ?? []).toEqual(row.before);
      expect(wireBytes(before)).toBe(row.beforeBytes);
      const original = traceMemorySelection(input, baseline.final, row.providerResult);
      const originalProjection = projectSelectedMemory(testCase, row.candidateIds, original.ids);
      expect(originalProjection?.records.map(record => record.id) ?? []).toEqual(row.after);
      expect(wireBytes(originalProjection)).toBe(row.afterBytes);
      expect(original.outcome).toBe(row.outcome);
      const rows = policies.map(policy => {
        const selection = replayMemoryFallbackPolicy(input, baseline.final, row.providerResult, policy);
        const projected = projectSelectedMemory(testCase, row.candidateIds, selection.ids);
        const final = projected?.records.map(record => record.id) ?? [];
        expect(final.filter(id => testCase.forbidden.includes(id))).toEqual([]);
        expect(final.every(id => row.after.includes(id))).toBe(true);
        if (original.outcome === 'selected' || original.outcome === 'empty_candidates') expect(final).toEqual(row.after);
        return { policy, id: testCase.id, outcome: selection.outcome, final,
          missing: testCase.required.filter(id => !final.includes(id)),
          irrelevant: final.filter(id => testCase.irrelevant.includes(id)),
          optional: final.filter(id => !testCase.required.includes(id) && !testCase.irrelevant.includes(id)),
          wireBytes: wireBytes(projected) };
      });
      return { rows, diagnostic: {
        id: testCase.id, candidateIds: row.candidateIds, missingCandidates: testCase.required.filter(id => !row.candidateIds.includes(id)),
        ...original, final: originalProjection?.records.map(record => record.id) ?? [],
        explicitExclusionSignal: row.providerResult?.status === 'evaluated' ? row.providerResult.independentMeaning : null,
      } };
    });
    console.info('MEMORY_JEV_FALLBACK_REPLAY', JSON.stringify({ corpus: captured.corpus ?? 'exploration',
      rows: comparisons.flatMap(item => item.rows), diagnostics: comparisons.map(item => item.diagnostic) }));
  });
});

// Exploration on previously seen analyst-authored contrasts, not a new holdout.
// Freeze candidate IDs to the same typed snapshot in both arms.
const exclusionContrasts = [
  { id: 'targeted-switch-physics', expected: true },
  { id: 'targeted-not-excluded', expected: false },
  { id: 'targeted-one-off', expected: true },
  { id: 'targeted-resume', expected: false },
].map(label => {
  const testCase = targetedHoldoutCases.find(row => row.id === label.id)!;
  const baseline = observe(testCase);
  return { ...label, testCase, baseline, input: memoryInput(testCase, baseline.candidates) };
});

it('changes only the explicit exclusion question for the same eligible memory input', async () => {
  const requests: Record<string, unknown>[] = [];
  const transport: typeof fetch = async (_url, options) => {
    requests.push(JSON.parse(String(options?.body)));
    return new Response('{}', { status: 500 });
  };
  const input = exclusionContrasts[0].input;
  await evaluateMemorySelection(input, 'synthetic-key', transport);
  await evaluateMemorySelection(input, 'synthetic-key', transport, 'memory_use');
  expect(requests).toHaveLength(2);
  const [a, b] = requests.map(request => {
    const { explicit_exclusion, ...questions } = request.questions as Record<string, unknown>;
    return { diagnostic: explicit_exclusion, unchanged: { ...request, questions } };
  });
  expect(a.unchanged).toEqual(b.unchanged);
  expect(a.diagnostic).not.toEqual(b.diagnostic);
  expect(exclusionContrasts.every(row => row.baseline.missingCandidates.length === 0
    && row.baseline.forbiddenCandidates.length === 0 && row.input.candidates.length > 0)).toBe(true);
});

const exclusionLive = process.env.LAPLANCE_MEMORY_JEV_EXCLUSION_COMPARE === '1'
  && process.env.LAPLANCE_MEMORY_JEV_REMOTE === '1' && !process.env.CI ? it : it.skip;
exclusionLive('compares exclusion diagnostic wording with fixed candidates and alternating order', async () => {
  const arms = exclusionContrasts.flatMap((row, index) => {
    const order: ExclusionDiagnostic[] = index % 2 === 0 ? ['topic', 'memory_use'] : ['memory_use', 'topic'];
    return order.map(diagnostic => ({ ...row, diagnostic }));
  });
  const { startMemoryJevPreview } = await import('./vnext-memory-jev-remote');
  const remote = await startMemoryJevPreview(arms.map(row => row.input), arms.map(row => row.diagnostic));
  const rows = [];
  try {
    for (const [index, row] of arms.entries()) {
      let result: DecisionProviderAttempt<string> | null = null;
      const started = performance.now();
      try { result = await remote.evaluate(index); } catch { /* no retry; preserve missing evidence */ }
      const elapsedMs = performance.now() - started;
      const trace = traceMemorySelection(row.input, row.baseline.final, result);
      const projected = projectSelectedMemory(row.testCase, row.baseline.candidates, trace.ids);
      const final = projected?.records.map(record => record.id) ?? [];
      expect(final.filter(id => row.testCase.forbidden.includes(id))).toEqual([]);
      const signal = result?.status === 'evaluated' ? result.independentMeaning : null;
      rows.push({ id: row.id, diagnostic: row.diagnostic, expected: row.expected, candidateIds: row.baseline.candidates,
        signal, diagnosticMatches: signal === null ? null : (signal >= 0.5) === row.expected,
        missing: row.testCase.required.filter(id => !final.includes(id)),
        irrelevant: final.filter(id => row.testCase.irrelevant.includes(id)),
        wireBytes: projected ? new TextEncoder().encode(JSON.stringify(projected)).byteLength : 0,
        elapsedMs, trace, providerResult: result });
    }
  } finally { await remote.stop(); }
  console.info('MEMORY_JEV_EXCLUSION_COMPARISON', JSON.stringify({ rows }));
}, 300_000);
