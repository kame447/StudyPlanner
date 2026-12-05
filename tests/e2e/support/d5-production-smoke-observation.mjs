// All exported diagnostics are bounded enums. Never copy request/error text into evidence.
// UI observation only: provider request90s (openAiCompatibleClient/durableTurnProvider),
// plus durable poll HTTP20s and maximum poll backoff10s (weeklyPlanningDurableTurnClient).
// A timeout means observation incomplete, not that the durable14min execution deadline elapsed.
export const D5_UI_TURN_WAIT_MS = 90_000 + 20_000 + 10_000;
export const D5_UI_TEST_TIMEOUT_MS = 2 * D5_UI_TURN_WAIT_MS + 180_000; // Two turns + existing setup/readback budget.
const COMPOSER_READINESS = ['ready', 'busy_turn', 'pending_approval', 'approval_recovery', 'chat_initialization',
  'listening', 'local_interaction_busy', 'not_present', 'unreadable', 'unobserved'];
export const redactedComposerReadiness = value => COMPOSER_READINESS.includes(value) ? value : 'unreadable';
export function classifyComposerReadiness(state) {
  if (!state?.present) return 'not_present';
  if (!state.readable) return 'unreadable';
  if (state.approvalRecovery) return 'approval_recovery';
  if (state.pendingApproval) return 'pending_approval';
  if (state.busyTurn) return 'busy_turn';
  if (state.initializationBlocked) return 'chat_initialization';
  if (state.listening) return 'listening';
  return state.disabled ? 'local_interaction_busy' : 'ready';
}
export async function waitForProductionComposer({ observe, wait, evidence, phase }) {
  evidence.composerWaitPhase = ['view_entry', 'before_send', 'after_send'].includes(phase) ? phase : 'unknown';
  await wait(async () => {
    try { evidence.composerReadiness = classifyComposerReadiness(await observe()); }
    catch { evidence.composerReadiness = 'unreadable'; }
    return evidence.composerReadiness === 'ready';
  }, D5_UI_TURN_WAIT_MS);
}

const STEPS = {
  target_preflight: 'production target verification', login: 'test-account login',
  server_snapshot_before: 'initial server readback', fresh_conversation: 'fresh conversation setup',
  setup_question: 'pending effort question', d5_capture: 'D5 capture', answer_turn: 'answer completion',
  answer_state: 'answer state readback', jev_evaluation: 'Jev evaluation', d5_consumption: 'D5 consumption',
  active_estimate: 'active estimate verification', visible_ack: 'visible ACK verification',
  off_capture: 'OFF capture verification', off_candidate: 'bound OFF candidate verification',
  off_consumption: 'OFF consumption verification', luna_fallback: 'Luna fallback verification',
  network_evidence: 'network evidence verification', server_snapshot_after: 'final server readback',
  recompute: 'persisted preview recomputation', reload: 'real page reload', reload_state: 'reloaded chat persistence',
  approval_readback: 'approval readback', write_scope: 'Firestore write verification',
};
export const redactedSmokeStep = step => Object.hasOwn(STEPS, step) ? step : 'unknown_step';
export function redactedSmokeError(error, step) {
  const category = error?.name === 'TimeoutError' ? 'timeout'
    : error?.name === 'AssertionError' || error?.matcherResult ? 'assertion' : 'execution';
  return boundedSmokeError({ category }, step);
}
export function boundedSmokeError(value, step) {
  if (!value) return null;
  const category = ['timeout', 'assertion', 'execution'].includes(value.category) ? value.category : 'execution';
  const label = STEPS[redactedSmokeStep(step)] ?? 'unclassified smoke step';
  return { category, message: `${category} failure during ${label}.` };
}

/** Run every finalizer, retain the original error as the primary cause, never turn failures into PASS. */
export async function runProductionSmoke({ evidence, body, readback, persist }) {
  const errors = [];
  try { await body(); } catch (error) {
    errors.push(error);
    evidence.failingStep = redactedSmokeStep(evidence.step);
    evidence.bodyError = redactedSmokeError(error, evidence.failingStep);
  }
  try { await readback(); } catch (error) {
    errors.push(error);
    evidence.readbackStep = redactedSmokeStep(evidence.step);
    evidence.readbackError = redactedSmokeError(error, evidence.readbackStep);
  }
  if (errors.length && evidence.outcome !== 'non_production') evidence.outcome = 'incomplete';
  try { await persist(); } catch (error) { errors.push(error); }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'D5 smoke failed; additional finalizer failures retained.', { cause: errors[0] });
}

const PROTECTED_COLLECTIONS = new Set([
  'schedule_events', 'plans', 'month_events', 'weekly_planning_approval_operations', 'weekly_planning_approval_items',
  'schedule_event_migrations', 'actuals', 'todos', 'study_subjects', 'study_materials', 'day_notes',
  'schedule_templates', 'timetable_terms', 'timetable_periods', 'study_rest_days', 'class_attendance',
]);
// Root collections only. Auth may initialize/normalize a profile (firebaseAuthRepository.ts:ensureProfile).
const ALLOWED_COLLECTIONS = new Set(['profiles']);
// Production uses remote/noop traces; direct trace writes are denied by Rules and fail classification.
// Retain only their public collection names for the redacted failure evidence.
const KNOWN_COLLECTIONS = new Set([...PROTECTED_COLLECTIONS, ...ALLOWED_COLLECTIONS,
  'weekly_planning_trace_sessions', 'weekly_planning_trace_entries', 'user_planning_contexts',
  'weekly_planning_conversations', 'sessions']);
export function redactedWriteObservation(value) {
  return {
    transport: ['write_channel', 'commit', 'batch_write', 'rest'].includes(value?.transport) ? value.transport : 'unknown',
    classification: ['protocol', 'allowed', 'forbidden', 'unclassified'].includes(value?.classification) ? value.classification : 'unclassified',
    operationKinds: [...new Set((Array.isArray(value?.operationKinds) ? value.operationKinds : [])
      .map(kind => ['update', 'delete', 'transform', 'verify', 'empty'].includes(kind) ? kind : 'unknown'))].sort(),
    collections: [...new Set((Array.isArray(value?.collections) ? value.collections : [])
      .map(name => KNOWN_COLLECTIONS.has(name) ? name : 'unknown_collection'))].sort(),
  };
}

/** Decode the Firebase SDK's sendRawJson WebChannel form or a REST JSON WriteRequest. */
export function classifyFirestoreWrite({ url: rawUrl, method, postData }, { withOperations = false, matchesDocument = null } = {}) {
  const url = new URL(rawUrl);
  if (url.hostname !== 'firestore.googleapis.com') return null;
  const channel = url.pathname.endsWith('/google.firestore.v1.Firestore/Write/channel');
  const commit = /:commit$/u.test(url.pathname);
  const batch = /:batchWrite$/u.test(url.pathname);
  const rest = /\/documents(?:\/|$)/u.test(url.pathname) && ['PATCH', 'PUT', 'DELETE', 'POST'].includes(method)
    && !/:runQuery$|:batchGet$|:runAggregationQuery$/u.test(url.pathname);
  if (!channel && !commit && !batch && !rest) return null;
  const transport = channel ? 'write_channel' : commit ? 'commit' : batch ? 'batch_write' : 'rest';
  const operationKinds = [];
  const operations = []; // additive, redacted per-write list: { kind, collection } (leaf collection name only; no ids, paths or bodies)
  // Opt-in (`withOperations`) so every existing caller's result shape is unchanged.
  const result = (classification, collections = []) => ({
    ...redactedWriteObservation({ transport, classification, collections, operationKinds }),
    ...(withOperations ? { operations: operations.map(({ kind, collection, targetMatched }) => ({
      kind: ['update', 'delete', 'transform', 'verify'].includes(kind) ? kind : 'unknown',
      collection: KNOWN_COLLECTIONS.has(collection) ? collection : 'unknown_collection',
      // Opt-in equality evidence only; document names/ids never enter the observation.
      ...(matchesDocument ? { targetMatched: targetMatched === true && !malformed } : {}),
    })) } : {}),
  });
  const unknown = (collections = []) => result('unclassified', collections);
  const targets = [];
  const verifiedTargets = [];
  const allowedConversationUpdates = new Set();
  let malformed = false;
  let currentKind = 'unknown';
  const target = (name, destination = targets) => {
    if (typeof name !== 'string') { malformed = true; return; }
    const match = name.match(/^projects\/[^/]+\/databases\/[^/]+\/documents\/(.+)$/u);
    const parts = match?.[1].split('/');
    if (!parts || parts.length < 2 || parts.length % 2 || parts.some(part => !part)) { malformed = true; return; }
    const collectionNames = parts.filter((_, index) => index % 2 === 0);
    destination.push(collectionNames);
    // Default-on conversation sync updates the owner root and its direct sessions.
    // This does not authorize formal plan/actual writes, arbitrary nested collections, or deletes.
    if (currentKind === 'update' && collectionNames[0] === 'weekly_planning_conversations'
      && (collectionNames.length === 1 || collectionNames.length === 2 && collectionNames[1] === 'sessions')) {
      allowedConversationUpdates.add(collectionNames);
    }
    operations.push({ kind: currentKind, collection: collectionNames[collectionNames.length - 1],
      ...(matchesDocument ? { targetMatched: matchesDocument(name) === true } : {}) });
  };
  const envelope = message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)
      || Object.keys(message).some(key => !['database', 'streamToken', 'streamId', 'writes', 'labels', 'transaction'].includes(key))) {
      malformed = true; return;
    }
    if (Array.isArray(message.writes) && message.writes.length) {
      for (const write of message.writes) {
        if (!write || typeof write !== 'object') { malformed = true; continue; }
        const actions = ['update', 'delete', 'transform', 'verify'].filter(key => Object.hasOwn(write, key));
        if (actions.length !== 1 || Object.keys(write).some(key => ![
          'update', 'delete', 'transform', 'verify', 'updateMask', 'updateTransforms', 'currentDocument',
        ].includes(key))) { malformed = true; continue; }
        operationKinds.push(actions[0]);
        currentKind = actions[0];
        if (actions[0] === 'verify') {
          // SDK Transaction.commit emits VerifyMutation for reads without a mutation.
          // No masks/transforms may smuggle an operation into a verify-only entry.
          const condition = write.currentDocument;
          if (!commit || Object.keys(write).some(key => !['verify', 'currentDocument'].includes(key))
            || condition !== undefined && (!condition || typeof condition !== 'object' || Array.isArray(condition)
              || Object.keys(condition).length !== 1 || !(typeof condition.exists === 'boolean'
                || typeof condition.updateTime === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u.test(condition.updateTime)
                  && Number.isFinite(Date.parse(condition.updateTime))))) { malformed = true; continue; }
          target(write.verify, verifiedTargets);
        } else target(actions[0] === 'update' ? write.update?.name : actions[0] === 'delete' ? write.delete : write.transform?.document);
      }
      return;
    }
    if (Array.isArray(message.writes) && message.writes.length === 0 && commit) {
      operationKinds.push('empty');
      return; // SDK commit of a transaction with no reads/mutations.
    }
    // Handshake/token-only/empty-drain messages contain no mutation. SDK PersistentWriteStream.ra/ea.
    const handshake = typeof message.database === 'string' && /^projects\/[^/]+\/databases\/[^/]+$/u.test(message.database);
    const token = typeof message.streamToken === 'string';
    if (!channel || (!handshake && !token) || message.writes !== undefined && (!Array.isArray(message.writes) || message.writes.length)) malformed = true;
  };
  try {
    if (channel && method === 'GET' && !postData && (url.searchParams.get('RID') === 'rpc' || url.searchParams.get('TYPE') === 'terminate')) return result('protocol');
    if (channel || commit || batch) {
      if (method !== 'POST' || typeof postData !== 'string' || !postData) return unknown();
      if (postData.trim().startsWith('{')) envelope(JSON.parse(postData));
      else if (channel) {
        const form = new URLSearchParams(postData);
        const count = form.get('count');
        const messages = [...form.entries()].filter(([key]) => /^req\d+___data__$/u.test(key));
        // encodeInitMessageHeaders puts credentials in this opaque form field. Never read/export its value.
        if (!/^\d+$/u.test(count ?? '') || Number(count) !== messages.length
          || new Set(form.keys()).size !== [...form.keys()].length
          || [...form.keys()].some(key => !['count', 'ofs', 'headers'].includes(key) && !/^req\d+___data__$/u.test(key))) return unknown();
        for (let i = 0; i < messages.length; i++) {
          const data = form.get(`req${i}___data__`);
          if (data === null) { malformed = true; continue; }
          envelope(JSON.parse(data));
        }
      } else return unknown();
    } else {
      operationKinds.push(method === 'DELETE' ? 'delete' : 'update');
      currentKind = method === 'DELETE' ? 'delete' : 'update';
      const resource = decodeURIComponent(url.pathname.replace(/^\/v1\//u, ''));
      if (method === 'POST') {
        const body = JSON.parse(postData);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return unknown();
        target(`${resource}/__created_document__`);
        if (body.name !== undefined) target(body.name);
      } else target(resource);
    }
  } catch { return unknown([...targets.flat(), ...verifiedTargets.flat()]); }
  const collections = [...targets.flat(), ...verifiedTargets.flat()];
  if (targets.flat().some(name => PROTECTED_COLLECTIONS.has(name))) return result('forbidden', collections);
  if (malformed || targets.some(path => !allowedConversationUpdates.has(path) && (path.length !== 1 || !ALLOWED_COLLECTIONS.has(path[0])))) return unknown(collections);
  return result(targets.length ? 'allowed' : 'protocol', collections);
}
