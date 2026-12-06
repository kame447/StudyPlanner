import {
  LEARNING_CONSULTATION_FINGERPRINT_VERSION,
  type ContextFingerprint,
  type ContextFingerprintInput,
  type ContextSourceEnvelope,
  type ContextSourceBinding,
} from './contracts';

export interface ContextEnvelopeValidationResult {
  valid: boolean;
  errors: readonly string[];
}

export function validateContextSourceEnvelope(
  envelope: ContextSourceEnvelope,
): ContextEnvelopeValidationResult {
  const errors: string[] = [];

  if (envelope.sourceDomain.trim().length === 0) errors.push('sourceDomain is required');
  if (envelope.sourceIdentity.trim().length === 0) errors.push('sourceIdentity is required');
  if (envelope.authority.trim().length === 0) errors.push('authority is required');
  if (envelope.observedAt.trim().length === 0) errors.push('observedAt is required');

  if (envelope.status === 'empty' && envelope.items.length !== 0) {
    errors.push('empty source must not contain items');
  }
  if ((envelope.status === 'unavailable' || envelope.status === 'omitted') && envelope.items.length !== 0) {
    errors.push(`${envelope.status} source must not expose items as current data`);
  }
  if (envelope.status === 'available' && envelope.items.length === 0) {
    errors.push('successful zero-item read must use empty status');
  }
  if ((envelope.status === 'available' || envelope.status === 'empty' || envelope.status === 'stale')
      && (!envelope.semanticDigest || envelope.semanticDigest.trim().length === 0)) {
    errors.push(`${envelope.status} source requires a semanticDigest`);
  }

  return { valid: errors.length === 0, errors };
}

export interface ContextReadiness {
  ready: boolean;
  blockedSources: readonly string[];
}

export function assessRequiredContextReadiness(
  sources: readonly ContextSourceEnvelope[],
): ContextReadiness {
  const blockedSources = sources
    .filter((source) => source.requirement === 'required')
    .filter((source) => source.status !== 'available' && source.status !== 'empty')
    .map((source) => source.sourceIdentity)
    .sort();

  return {
    ready: blockedSources.length === 0,
    blockedSources,
  };
}

function stableRecord(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableRecord);
  if (typeof value !== 'object' || value === null) return value;

  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, stableRecord(record[key])]),
  );
}

function stableSerialize(value: unknown): string {
  return JSON.stringify(stableRecord(value)) ?? 'null';
}

function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function sourceBinding(source: ContextSourceBinding): ContextSourceBinding {
  return {
    sourceDomain: source.sourceDomain,
    sourceIdentity: source.sourceIdentity,
    requirement: source.requirement,
    status: source.status,
    sourceBasis: source.sourceBasis,
    semanticDigest: source.semanticDigest,
    authority: source.authority,
  };
}

export type ConsumedSourceBindings =
  | { ready: true; bindings: readonly ContextSourceBinding[] }
  | { ready: false; sourceIdentity: string; reason: 'duplicate_dependency' | 'duplicate_read' | 'missing_read' | 'invalid_read' | 'non_current_read' };

/**
 * Select the same application-owned dependency identities from each owner read (before answering and on re-read).
 * This does not perform the read or prove its authority; the caller must obtain current owner envelopes.
 * Unconsumed sources cannot affect the fingerprint. A consumed source, even if optional, must be current.
 */
export function selectConsumedSourceBindings(
  consumedIdentities: readonly string[],
  sources: readonly ContextSourceEnvelope[],
): ConsumedSourceBindings {
  const requested = new Set<string>();
  for (const identity of consumedIdentities) {
    if (requested.has(identity)) return { ready: false, sourceIdentity: identity, reason: 'duplicate_dependency' };
    requested.add(identity);
  }
  const byIdentity = new Map<string, ContextSourceEnvelope>();
  for (const source of sources) {
    const identity = source.sourceIdentity;
    if (!requested.has(identity)) continue;
    if (byIdentity.has(identity)) return { ready: false, sourceIdentity: identity, reason: 'duplicate_read' };
    byIdentity.set(identity, source);
  }
  const bindings: ContextSourceBinding[] = [];
  for (const identity of consumedIdentities) {
    const source = byIdentity.get(identity);
    if (!source) return { ready: false, sourceIdentity: identity, reason: 'missing_read' };
    if (!validateContextSourceEnvelope(source).valid) return { ready: false, sourceIdentity: identity, reason: 'invalid_read' };
    if (source.status !== 'available' && source.status !== 'empty') {
      return { ready: false, sourceIdentity: identity, reason: 'non_current_read' };
    }
    bindings.push(sourceBinding(source));
  }
  return { ready: true, bindings };
}

export function buildContextFingerprint(input: ContextFingerprintInput): ContextFingerprint {
  const canonicalSources = input.sources
    .map(sourceBinding)
    .sort((left, right) => left.sourceIdentity.localeCompare(right.sourceIdentity));

  const canonicalSignals = [...input.deterministicSignals]
    .map((signal) => ({
      signalId: signal.signalId,
      kind: signal.kind,
      value: signal.value,
      unit: signal.unit,
      basisRefs: [...signal.basisRefs].sort(),
      calculationVersion: signal.calculationVersion,
    }))
    .sort((left, right) => left.signalId.localeCompare(right.signalId));

  const payload = {
    requestTemporalContext: input.requestTemporalContext,
    sources: canonicalSources,
    deterministicSignals: canonicalSignals,
    evidenceDigests: [...input.evidenceDigests].sort(),
    materialBindingBasis: [...input.materialBindingBasis].sort(),
  };

  const canonicalBasis = stableSerialize(payload);
  return {
    version: LEARNING_CONSULTATION_FINGERPRINT_VERSION,
    digest: fnv1a32(canonicalBasis),
    canonicalBasis,
  };
}

export function sameContextFingerprint(
  left: ContextFingerprint,
  right: ContextFingerprint,
): boolean {
  return left.version === right.version && left.canonicalBasis === right.canonicalBasis;
}
