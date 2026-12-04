// Opt-in, synthetic evaluation only. Reuse the pinned Wrangler remote-preview
// credential route; never read/export the Worker secret or deploy production.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadVerifiedWrangler } from './verified-wrangler.mjs';
import type { ExclusionDiagnostic, MemorySelectionInput } from './vnext-memory-jev-selection';
import type { DecisionProviderAttempt } from '../workers/ai-proxy/src/decision/decisionProvider';

export async function startMemoryJevPreview(inputs: readonly MemorySelectionInput[], diagnostics?: readonly ExclusionDiagnostic[]) {
  if (process.env.LAPLANCE_MEMORY_JEV_REMOTE !== '1' || process.env.CI) throw new Error('Local opt-in required');
  if (inputs.length > 9 || inputs.some(input => input.candidates.length > 2)) throw new Error('Unsupported evaluation size');
  if (diagnostics && (diagnostics.length !== inputs.length || diagnostics.some(value => value !== 'topic' && value !== 'memory_use'))) throw new Error('Invalid diagnostic arms');
  const { unstable_dev } = await loadVerifiedWrangler({ purpose: 'synthetic memory relevance evaluation', missingMessage: 'Pinned Wrangler unavailable' });
  const directory = await mkdtemp(join(tmpdir(), 'laplance-memory-jev-'));
  const token = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(token).digest('hex');
  const expires = Date.now() + 300_000;
  let worker: { fetch: typeof fetch; stop(): Promise<void> } | undefined;
  const stop = async () => { try { await worker?.stop(); } finally { await rm(directory, { recursive: true, force: true }); } };
  try {
    const entry = join(directory, 'preview.ts');
    const config = join(directory, 'wrangler.json');
    // Inputs are the fixed synthetic fixture, not user data. The authenticated
    // endpoint accepts only a fixture index, never arbitrary model requests.
    await writeFile(entry, `
import { evaluateMemorySelection } from ${JSON.stringify(resolve('scripts/vnext-memory-jev-selection.ts'))};
const inputs = ${JSON.stringify(inputs)};
const diagnostics = ${JSON.stringify(diagnostics ?? inputs.map(() => 'topic'))};
const digest = ${JSON.stringify(digest)};
export default { async fetch(request, env) {
  const missing = () => new Response('Not found', { status: 404 });
  if (Date.now() >= ${expires}) return missing();
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  if (Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') !== digest) return missing();
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path === '/ready') return Response.json({ ready: Boolean(env.OPENROUTER_API_KEY?.trim()) });
  const index = Number(path.slice(6));
  if (request.method !== 'POST' || !Number.isInteger(index) || path !== '/case/' + index) return missing();
  const input = inputs[index];
  if (!input || !input.candidates.length) return missing();
  return Response.json(await evaluateMemorySelection(input, env.OPENROUTER_API_KEY, undefined, diagnostics[index]));
} };
`);
    await writeFile(config, JSON.stringify({ name: 'studyplanner-ai-proxy', main: 'preview.ts', compatibility_date: '2026-04-10' }));
    worker = await unstable_dev(entry, { config, local: false, ip: '127.0.0.1', port: 0, inspect: false, logLevel: 'none',
      experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false, showInteractiveDevSession: false, enableIpc: false } });
    const headers = { Authorization: 'Bearer ' + token };
    const ready = await worker!.fetch('/ready', { headers, signal: AbortSignal.timeout(45_000) });
    if (!ready.ok || !(await ready.json() as { ready: boolean }).ready) throw new Error('Existing Jev binding unavailable');
    return { async evaluate(index: number): Promise<DecisionProviderAttempt<string>> {
      const response = await worker!.fetch('/case/' + index, { method: 'POST', headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error('Preview evaluation unavailable');
      return await response.json() as DecisionProviderAttempt<string>;
    }, stop };
  } catch { await stop(); throw new Error('Isolated memory Jev preview startup failed'); }
}
