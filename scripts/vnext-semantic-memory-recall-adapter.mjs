// Evaluation only. Reuse #732 without merging its runtime or installing its dependencies on main.
// In a separately prepared checkout of the pinned draft (with its own npm ci):
// LAPLANCE_MEMORY_SEMANTIC_CHECKOUT=/absolute/path/to/draft \
// LAPLANCE_MEMORY_SEMANTIC_EVAL_ADAPTER="$PWD/scripts/vnext-semantic-memory-recall-adapter.mjs" \
// npm run test:run -- src/features/weeklyPlanning/evals/weeklyPlanningConfirmedMemoryRecall.test.ts
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const draftHead = 'a97a251ac252e71e401f34d8490aa2ff846956f6';

export async function createSemanticRecallAdapter() {
  const checkout = process.env.LAPLANCE_MEMORY_SEMANTIC_CHECKOUT;
  if (!checkout) throw new Error('LAPLANCE_MEMORY_SEMANTIC_CHECKOUT is required');
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', 'HEAD') !== draftHead || git('status', '--porcelain', '--untracked-files=normal',
    '--', 'src/features/userPlanningContext', 'package.json', 'package-lock.json')) {
    throw new Error('Expected the unmodified pinned #732 source and dependency manifests');
  }
  const require = createRequire(resolve(checkout, 'package.json'));
  const { IDBFactory } = require('fake-indexeddb');
  const root = resolve(checkout, 'src/features/userPlanningContext/semanticMemory');
  const { SemanticMemoryIndex } = await import(/* @vite-ignore */ resolve(root, 'index/semanticMemoryIndex.ts'));
  const { createSemanticMemoryEvaluationEmbedder } = await import(/* @vite-ignore */
    resolve(root, 'evaluation/nodeRealModelAdapter.ts'));
  const embedder = await createSemanticMemoryEvaluationEmbedder();
  let view = { ownerId: 'synthetic-recall-owner', revision: 0, records: [] };
  const index = new SemanticMemoryIndex({
    ownerId: view.ownerId, embedder, getCanonicalView: () => view, factory: new IDBFactory(),
    access: async () => null, minScore: 0.84, topK: 5,
  });

  return {
    async discover({ ownerId, records, query }) {
      if (ownerId !== view.ownerId) throw new Error('Synthetic evaluation owner mismatch');
      if (JSON.stringify(records) !== JSON.stringify(view.records)) {
        view = { ...view, revision: view.revision + 1, records };
        const sync = await index.sync();
        if (sync.status !== 'ok' || sync.remaining !== 0) throw new Error('Index sync: ' + JSON.stringify(sync));
      }
      const result = await index.recall(query);
      if (result.status === 'unavailable') throw new Error('Index recall: ' + JSON.stringify(result));
      return result.status === 'ok' ? result.candidates.map(row => row.recordId) : [];
    },
    async dispose() {
      index.dispose();
      await embedder.dispose();
    },
  };
}
