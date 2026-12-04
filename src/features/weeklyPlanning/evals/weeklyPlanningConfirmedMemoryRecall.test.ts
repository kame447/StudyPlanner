import { describe, expect, it } from 'vitest';
import { OWNER, cases, contrastCases, observe, summarize, validateGold, type SemanticRecallAdapter } from './vnextConfirmedMemoryRecallFixture';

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
