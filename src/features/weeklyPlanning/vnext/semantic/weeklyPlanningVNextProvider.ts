import type { WeeklyPlanningVNextInterpretation, WeeklyPlanningVNextInterpretationInput,
  WeeklyPlanningVNextInterpreter } from '../weeklyPlanningVNextInterpretationContract';
import type { VNextTurnDelta, VNextTurnError, VNextWorkloadAmountContract } from '../weeklyPlanningVNextTypes';
import { expandProvisionalDeferScope, resolveWeeklyPlanningVNextTurnDelta } from '../application/weeklyPlanningVNextAnswerBinding';
import { applyWeeklyPlanningVNextTurn } from './weeklyPlanningVNextTransaction';
import { buildWeeklyPlanningVNextProviderMessages } from './weeklyPlanningVNextProviderPrompt';
import { decodeVNextProviderOutput, describeVNextProviderField, VNEXT_ESTIMATE_ANSWER_REQUIREMENT,
  vnextProviderResponseFormat, type VNextProviderReading } from './weeklyPlanningVNextProviderSchema';
import { validateVNextProviderLabelEvidence } from './weeklyPlanningVNextProviderLabelEvidence';
import { applyVNextStudyRecords } from '../weeklyPlanningVNextStudyRecords';
import { resolveVNextEventRegistrationActs } from '../weeklyPlanningVNextEventRegistration';
import { createVNextProviderReferences } from './weeklyPlanningVNextProviderReferences';
import { AI_PROXY_CHAT_REQUEST_LIMITS } from '../../../../../shared/aiProxyContract';

/**
 * The production Worker clamps every chat completion to AI_PROXY_CHAT_REQUEST_LIMITS.maxOutputTokens, so a
 * larger request is only a promise the Worker silently breaks (and lets direct-API evals see a budget
 * production never gives). Real-API run 41238397000: 204 native calls, largest completion 1241 tokens
 * including 956 reasoning; a finish_reason=length stops the turn as a provider error, never a partial reading.
 */
export const VNEXT_PROVIDER_MAX_COMPLETION_TOKENS = AI_PROXY_CHAT_REQUEST_LIMITS.maxOutputTokens;

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value);

function hasContributions(value: unknown): boolean {
  return record(value) && ((Array.isArray(value.conversationActs) && value.conversationActs.length > 0)
    || (Array.isArray(value.studyRecords) && value.studyRecords.length > 0) || (Array.isArray(value.studyRestDays) && value.studyRestDays.length > 0) || (value.studyRecordQuestion !== null && value.studyRecordQuestion !== undefined)
    || (value.answer !== null && value.answer !== undefined)
    || (record(value.delta) && Object.values(value.delta).some(items => Array.isArray(items) && items.length > 0)));
}

interface Address { collection: string; index: number; field: string[]; localId: string | null }
function repairAddress(error: VNextTurnError, original: RecordValue): Address | null {
  // Paths describe typed JSON fields, never Japanese source text.
  const path = error.path.replace(/^delta\./, '').replace(/:.*$/, '');
  const match = /^(add|patch|remove|relate|defer)\[(\d+)\](?:\.([A-Za-z][A-Za-z0-9_.]*))?$/.exec(path);
  if (!match || !match[3]) return null; // replacing/removing a whole clause is not formal repair
  const items = record(original.delta) && original.delta[match[1]];
  const item = Array.isArray(items) ? items[Number(match[2])] : null;
  if (!record(item)) return null;
  const localId = typeof item.localId === 'string' ? item.localId : null;
  if (error.localId && error.localId !== localId) return null;
  if (match[1] !== 'add' && match[1] !== 'patch') return null; // these have no stable local IDs
  if (!localId || match[3] === 'localId') return null;
  return { collection: match[1], index: Number(match[2]), field: match[3].split('.'), localId };
}

/** Only addressed fields move from the repair; reordered/replaced unrelated clauses cannot enter. */
function spliceRepair(original: unknown, repaired: unknown, errors: VNextTurnError[]): unknown | null {
  if (!record(original) || !record(repaired) || !record(original.delta) || !record(repaired.delta)) return null;
  const next = structuredClone(original);
  for (const error of errors) {
    const address = repairAddress(error, original);
    if (!address) return null;
    const repairs = repaired.delta[address.collection];
    if (!Array.isArray(repairs)) return null;
    const matches = repairs.filter(item => record(item) && item.localId === address.localId);
    if (matches.length !== 1) return null;
    let from: unknown = matches[0];
    const items = (next.delta as RecordValue)[address.collection] as RecordValue[];
    let to: RecordValue = items[address.index];
    for (const key of address.field.slice(0, -1)) {
      if (!record(from) || !record(from[key]) || !record(to[key])) return null;
      from = from[key]; to = to[key] as RecordValue;
    }
    if (!record(from)) return null;
    const key = address.field[address.field.length - 1];
    // Removing an unknown property is a legal shape repair; null still never means clearing a fact field.
    if (Object.prototype.hasOwnProperty.call(from, key)) Object.defineProperty(to, key,
      { value: structuredClone(from[key]), enumerable: true, writable: true, configurable: true });
    else delete to[key];
  }
  return next;
}

/** The transaction uses the bound turn; repair addresses must still name the provider's original clauses.
 * The answer resolver prepends its own operations. Its generated clauses have no editable wire field.
 * Deferral expansion may also change indices, but deferrals are never eligible for field splicing.
 */
function readingErrors(errors: VNextTurnError[], bound: VNextTurnDelta, original: VNextTurnDelta): VNextTurnError[] {
  return errors.map(error => {
    if (error.path === 'proposalDecision') return { ...error, path: 'answer', localId: null };
    const match = /^(add|patch|remove|relate)\[(\d+)\](.*)$/.exec(error.path);
    if (!match) return error;
    const collection = match[1] as 'add' | 'patch' | 'remove' | 'relate';
    const index = Number(match[2]) - (bound[collection].length - original[collection].length);
    return index < 0 ? { ...error, path: 'answer', localId: null }
      : { ...error, path: `${collection}[${index}]${match[3]}` };
  });
}

// Dry-run through the session's shared answer resolver and transaction with the
// same clock/horizons. A second validity rule here would admit readings the session
// rejects. Provider.test.ts guards answer conflicts and dry-run/final date agreement.
function validateReading(input: WeeklyPlanningVNextInterpretationInput, reading: VNextProviderReading, workloadAmountContract: VNextWorkloadAmountContract): VNextTurnError[] {
  const labelErrors = validateVNextProviderLabelEvidence(input, reading, reading.labelEvidence);
  if (labelErrors.length) return labelErrors;
  const evidence = reading.planningRequestEvidence;
  if (evidence && (reading.planningIntent !== 'create_plan' || !reading.answer || !input.presentedQuestion
    || evidence.questionKey !== input.presentedQuestion.key || !evidence.quote.trim()
    || !input.userText.includes(evidence.quote))) {
    return [{ code: 'invalid_value', path: 'planningRequestEvidence', localId: null, factId: null }];
  }
  const resolved = resolveWeeklyPlanningVNextTurnDelta({ presentationFresh: true,
    presented: input.presentedQuestion
      ? { questionKey: input.presentedQuestion.key, graphRevision: input.projection.graphRevision } : null,
    projection: input.projection, graph: input.state.graph, interpreted: reading });
  if (resolved.status === 'conflict') return resolved.errors;
  if (reading.studyRecords?.length || reading.studyRestDays?.length) {
    // The same pure rule the session applies, so a reading the session would reject is repaired here.
    const records = applyVNextStudyRecords({ records: [], readings: reading.studyRecords ?? [], restDays: reading.studyRestDays, acceptedDate: input.clock.currentDate, ownerId: 'native-provider-dry-run' });
    if (records.status === 'rejected') return records.errors;
  }
  // Validate the same combined turn the session would apply. An unbound answer remains a
  // presentation concern; keep validating its independent reading without inventing a binding.
  const delta = resolved.status === 'delta' ? resolved.delta : expandProvisionalDeferScope(reading.delta, input.projection);
  const result = !delta.proposalDecision && ![delta.add, delta.patch, delta.remove, delta.relate, delta.defer].some(items => items.length)
    ? { status: 'noop' as const, state: input.state } : applyWeeklyPlanningVNextTurn(input.state, delta, {
    workloadAmountContract, observedMemoryPace: input.observedMemoryPace,
    expectedRevision: input.state.graph.revision,
    acceptedDate: input.clock.currentDate,
    weekStartsOn: input.clock.weekStartsOn,
    planningHorizon: { startDate: input.clock.planningStartDate, endDate: input.clock.planningEndDate },
    defaultPlanningHorizon: input.clock.defaultPlanningHorizon,
    turnKey: `native-dry-run:${input.state.graph.revision}`,
    conversationId: 'native-provider-dry-run', turnId: 'native-provider-dry-run', sourceText: input.userText,
  });
  if (result.status === 'rejected') return readingErrors(result.errors, delta, reading.delta);
  const registration = resolveVNextEventRegistrationActs({ state: result.state, delta,
    acts: reading.conversationActs, currentTurnId: 'native-provider-dry-run' });
  return registration.status === 'rejected' ? registration.errors : [];
}

/**
 * Untrusted meaning enters here; lifecycle, binding and persistence remain outside.
 * Change model requirements in the schema-owned constants: their descriptions feed
 * both prompt and repair. One repair only: splice addressed fields, or reread the
 * whole utterance when no safe address exists. Never merge unrelated repair edits
 * or replace a nonempty reading with silence (Provider.test.ts regressions).
 */
export function createWeeklyPlanningVNextProviderInterpreter(workloadAmountContract: VNextWorkloadAmountContract = 'explicit_basis'): WeeklyPlanningVNextInterpreter {
  return async input => {
    const started = Date.now();
    const metrics = { calls: 0, repairs: 0, latencyMs: 0 };
    const finish = (result: Omit<Extract<WeeklyPlanningVNextInterpretation, { status: 'failed' }>, 'metrics'>
      | Omit<Extract<WeeklyPlanningVNextInterpretation, { status: 'interpreted' }>, 'metrics'>): WeeklyPlanningVNextInterpretation =>
      ({ ...result, metrics: { ...metrics, latencyMs: Math.max(0, Date.now() - started) } });
    const references = createVNextProviderReferences();
    const messages = buildWeeklyPlanningVNextProviderMessages(input, references, workloadAmountContract);
    const accept = ({ labelEvidence: _labelEvidence, ...reading }: VNextProviderReading) =>
      finish({ status: 'interpreted', ...reading });
    const decode = (value: unknown, allowLabelEvidence = false) => {
      const shaped = decodeVNextProviderOutput(value, allowLabelEvidence);
      return shaped.status === 'decoded' ? references.decodeReading(shaped.reading) : shaped;
    };
    const request = async (labelRepair = false) => {
      metrics.calls++;
      return input.client.createChatCompletion({ messages, responseFormat: vnextProviderResponseFormat(workloadAmountContract, labelRepair),
        purpose: 'weekly_planning_semantic_normalizer', maxCompletionTokens: VNEXT_PROVIDER_MAX_COMPLETION_TOKENS });
    };
    let raw: string;
    try { raw = await request(); }
    catch { return finish({ status: 'failed', reason: 'provider_error', errors: [] }); }
    let original: unknown;
    try { original = JSON.parse(raw); }
    catch { return finish({ status: 'failed', reason: 'unparseable', errors: [] }); }
    const decoded = decode(original);
    const errors = decoded.status === 'rejected' ? decoded.errors : validateReading(input, decoded.reading, workloadAmountContract);
    if (!errors.length && decoded.status === 'decoded') return accept(decoded.reading);
    const labelRepair = errors.some(error => error.path === 'labelEvidence');
    const formal = record(original) && errors.every(error => repairAddress(error, original));
    messages.push({ role: 'assistant', content: raw }, { role: 'user', content: JSON.stringify({
      instruction: formal
        ? 'Formal repair only. Return the full schema document with exactly these addressed fields corrected. Keep every other field unchanged. Match elements by localId, not array position. Do not re-read meaning or add/remove clauses.'
        : `Re-read the original utterance against the supplied state and clock. Keep every clause of the first reading and fix only the reported problems. Return a new full schema document, retaining all independent contributions of that utterance. Use only the same supplied short reference aliases. ${VNEXT_ESTIMATE_ANSWER_REQUIREMENT} This is the single allowed new reading.`,
      errors: errors.map(({ path, localId }) => {
        const requirement = describeVNextProviderField(path, original);
        return { path, localId, ...(requirement ? { requirement } : {}) };
      }),
    }) });
    metrics.repairs++;
    try { raw = await request(labelRepair); }
    catch { return finish({ status: 'failed', reason: 'provider_error', errors }); }
    let repaired: unknown;
    try { repaired = JSON.parse(raw); }
    catch { return finish({ status: 'failed', reason: 'unparseable', errors }); }
    const spliced = formal ? spliceRepair(original, repaired, errors) : repaired;
    if (!spliced) return finish({ status: 'failed', reason: 'rejected_after_repair', errors });
    const final = decode(spliced, labelRepair);
    if (!formal && final.status === 'decoded' && hasContributions(original) && !hasContributions(final.reading)) {
      return finish({ status: 'failed', reason: 'rejected_after_repair', errors });
    }
    const finalErrors = final.status === 'rejected' ? final.errors : validateReading(input, final.reading, workloadAmountContract);
    return final.status === 'decoded' && !finalErrors.length
      ? accept(final.reading)
      : finish({ status: 'failed', reason: 'rejected_after_repair', errors: finalErrors });
  };
}
