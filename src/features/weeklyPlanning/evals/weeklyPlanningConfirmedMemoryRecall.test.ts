import { describe, expect, it } from 'vitest';
import { OWNER, cases, contrastCases, gateHoldoutCases, targetedHoldoutCases, observe, summarize, validateGold, type SemanticRecallAdapter } from './vnextConfirmedMemoryRecallFixture';

describe('VNext confirmed memory candidate recall (#294)', () => {
  it('measures the fixed typed baseline by corpus and compares lexical hints only on exploration cases', () => {
    const exploration = [...cases, ...contrastCases];
    const corpora = [
      { name: 'exploration', cases: exploration },
      { name: 'gate_holdout', cases: gateHoldoutCases },
      { name: 'targeted_holdout', cases: targetedHoldoutCases },
    ];
    const assertSafeProjection = (rows: ReturnType<typeof observe>[]) => {
      for (const row of rows) {
        expect(row.forbiddenCandidates, row.id).toEqual([]);
        expect(row.forbiddenFinal, row.id).toEqual([]);
        expect(row.final.every(id => row.candidates.includes(id)), row.id).toBe(true);
      }
    };
    // These are existing synthetic snapshots, not human-reviewed transcripts.
    // Holdouts describe the unchanged production baseline; do not use them to tune a candidate.
    const baselineByCorpus = corpora.map(corpus => {
      validateGold(corpus.cases);
      const rows = corpus.cases.map(testCase => observe(testCase));
      assertSafeProjection(rows);
      const summary = summarize('typed_only', rows);
      expect(summary.required).toBeGreaterThan(0);
      return { corpus: corpus.name, cases: rows.length, ...summary };
    });
    // Preserve the original baseline report without observing the first six rows twice.
    const rows = baselineByCorpus[0].rows.slice(0, cases.length);
    const { required: totalRequired, candidateHits, finalHits, candidateMisses, projectionMisses } =
      summarize('typed_only', rows);
    console.info('MEMORY_RECALL_BASELINE', JSON.stringify({
      cases: rows.length, totalRequired, candidateHits, finalHits, candidateMisses, projectionMisses, rows,
    }));
    // Candidate hits bound what a reranker can recover from the fixed candidate set.
    // Keep the groups separate: this is not a pooled accuracy estimate.
    console.info('MEMORY_RECALL_BY_CORPUS', JSON.stringify({ baselineByCorpus }));

    const lexicalRows = exploration.map(testCase => observe(testCase, 'typed_plus_lexical_mention'));
    assertSafeProjection(lexicalRows);
    const variants = [summarize('typed_only', baselineByCorpus[0].rows),
      summarize('typed_plus_lexical_mention', lexicalRows)];
    expect(variants[0].required).toBe(variants[1].required);
    console.info('MEMORY_SCOPE_DISCOVERY_COMPARISON', JSON.stringify({ cases: exploration.length, variants }));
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
