import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const nativePurpose = 'weekly_planning_semantic_normalizer';
const nativeSchemas = new Set(['weekly_planning_vnext_native_v1', 'weekly_planning_vnext_label_repair_v1']);
const contextKeys = new Set([
  'clock', 'graphRevision', 'activeFacts', 'projectedOwners', 'openQuestions',
  'presentedQuestion', 'presentedText', 'userText', 'recentConversation',
  'supplementalContext', 'selectedStarterTarget', 'studyRecords',
  'pendingStudyRecordQuestion', 'confirmedUserContext',
]);
const check = (condition, reason) => {
  if (!condition) throw new Error(reason);
};
const count = value => Number.isSafeInteger(value) && value >= 0;

function measure(request, metric) {
  check(metric.transport === 'direct' && typeof metric.model === 'string', 'Expected direct evaluation transport');
  const roles = request.messages.map(message => message.role).join(',');
  check(roles === 'system,user' || roles === 'system,user,assistant,user', 'Unexpected native message sequence');
  const repair = roles !== 'system,user';
  const payload = {
    model: metric.model,
    temperature: request.temperature,
    messages: request.messages,
    response_format: request.responseFormat,
    max_completion_tokens: request.maxCompletionTokens,
  };
  check(bytes(payload) === metric.requestBytes, 'Reconstructed body does not match measured request bytes');
  const [system, initial, ...additional] = request.messages;
  const components = {
    schema: bytes(request.responseFormat),
    systemMessage: bytes(system),
    initialUserMessage: bytes(initial),
    repairMessages: additional.reduce((sum, message) => sum + bytes(message), 0),
  };
  components.envelope = metric.requestBytes - Object.values(components).reduce((sum, value) => sum + value, 0);
  check(components.envelope >= 0, 'Invalid request component accounting');
  const context = JSON.parse(initial.content);
  check(context && typeof context === 'object' && !Array.isArray(context), 'Expected initial user context object');
  // These sizes describe the inner JSON before the message content is escaped
  // on the wire. They are not additive with the outer request components.
  check(JSON.stringify(context) === initial.content, 'Initial context is not compact JSON');
  const contextBytes = {};
  for (const [key, value] of Object.entries(context)) {
    const bucket = contextKeys.has(key) ? key : 'other';
    contextBytes[bucket] = (contextBytes[bucket] ?? 0) + bytes({ [key]: value }) - 2;
  }
  contextBytes.objectFraming = 2 + Math.max(0, Object.keys(context).length - 1);
  check(Object.values(contextBytes).reduce((sum, value) => sum + value, 0) === Buffer.byteLength(initial.content),
    'Invalid initial context accounting');
  return { repair, components, contextBytes, metric };
}

function aggregate(rows) {
  const sumBuckets = field => {
    const totals = {};
    for (const row of rows) {
      for (const [key, size] of Object.entries(row[field])) totals[key] = (totals[key] ?? 0) + size;
    }
    return totals;
  };
  const total = field => {
    const values = rows.map(row => row.metric[field]);
    return { samples: values.filter(count).length, total: values.every(count) ? values.reduce((sum, value) => sum + value, 0) : null };
  };
  const latencies = rows.map(row => row.metric.durationMs).sort((a, b) => a - b);
  const percentile = fraction => latencies.length && latencies.every(count)
    ? latencies[Math.ceil(latencies.length * fraction) - 1] : null;
  return {
    calls: rows.length,
    failedCalls: rows.filter(row => row.metric.status === 'failure').length,
    wireBytes: total('requestBytes'),
    wireComponents: sumBuckets('components'),
    initialContextBytes: sumBuckets('contextBytes'),
    promptTokens: total('promptTokens'),
    completionTokens: total('completionTokens'),
    cachedTokens: total('cachedTokens'),
    cacheWriteTokens: total('cacheWriteTokens'),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
  };
}

export function summarizeSemanticRequests(artifact) {
  check(artifact.complete === true && artifact.productionChanged === false && Array.isArray(artifact.rows),
    'Expected completed isolated comparison artifact');
  let requests = 0;
  const native = [];
  for (const row of artifact.rows) {
    const calls = row.conversation.turns.flatMap(turn => turn.rawProviderCalls);
    check(calls.length === row.metrics.length, 'Provider call/metric count mismatch');
    for (const [index, call] of calls.entries()) {
      const metric = row.metrics[index];
      const request = call.request;
      check(metric.purpose === request.purpose, 'Provider call/metric purpose mismatch');
      check(metric.status === 'success' || metric.status === 'failure', 'Invalid metric status');
      const schema = request.responseFormat?.json_schema?.name;
      const isNative = nativeSchemas.has(schema);
      check(isNative === (metric.requestKind === 'native'), 'Unknown or mismatched native schema');
      if (isNative) {
        check(request.purpose === nativePurpose, 'Unexpected native purpose');
        native.push(measure(request, metric));
      }
      requests++;
    }
  }
  check(requests === artifact.requestCount && native.length > 0, 'Incomplete native request evidence');
  return {
    source: 'isolated direct-API comparison; bytes are not token attribution',
    requests,
    native: aggregate(native),
    initial: aggregate(native.filter(row => !row.repair)),
    repair: aggregate(native.filter(row => row.repair)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path] = process.argv.slice(2);
  check(path, 'Usage: node scripts/summarize-vnext-semantic-request.mjs <synthetic-observations.json>');
  // Deliberately output only aggregates, never source content or arbitrary keys.
  console.log(JSON.stringify(summarizeSemanticRequests(JSON.parse(readFileSync(path, 'utf8'))), null, 2));
}
