// Shared identity rules for the VNext core: lineage, unit identity, quantity
// basis, and which amount of work a workload stands for. Pure and deterministic.
import { filterActiveWeeklyPlanningFactsV5 } from '../semantic/weeklyPlanningFactLifecycleV5';
import type { WorkloadFactV5 } from './weeklyPlanningVNextV5Boundary';
import type {
  VNextEffortWorkBinding,
  VNextWorkRelation,
  WeeklyPlanningVNextGraph,
} from './weeklyPlanningVNextTypes';

/**
 * Lineage of every fact that has a lifecycle entry: the first version of its
 * supersede chain. A removed fact ends its lineage; a fact added afterwards
 * starts a new one even when its values are equal.
 * Each version's root is resolved once per call and reused by the versions after it,
 * so a long correction history costs linear, not quadratic, work (it is resolved in
 * the transaction, projection, provider and renderer alike). Nothing is cached across
 * calls. A malformed cycle still stops at the first repeated version and is not reused.
 * Tests: __tests__/weeklyPlanningVNextWorkIdentity.test.ts (lineage).
 */
export function vnextLineageIdByFactId(
  graph: Pick<WeeklyPlanningVNextGraph, 'factLifecycles'>,
): Map<string, string> {
  const predecessor = new Map<string, string>();
  for (const entry of graph.factLifecycles) {
    if (entry.status === 'superseded' && entry.supersededByFactId) {
      predecessor.set(entry.supersededByFactId, entry.factId);
    }
  }
  const lineage = new Map<string, string>();
  // Roots of versions whose walk ended at a first version; only these are reused.
  const settled = new Map<string, string>();
  for (const entry of graph.factLifecycles) {
    const path = [entry.factId];
    const seen = new Set(path);
    let root = entry.factId;
    let resolved = settled.get(root);
    let cyclic = false;
    while (resolved === undefined && predecessor.has(root)) {
      root = predecessor.get(root)!;
      if (seen.has(root)) { cyclic = true; break; } // malformed cycle: stop rather than loop
      seen.add(root);
      resolved = settled.get(root);
      path.push(root);
    }
    if (cyclic) {
      lineage.set(entry.factId, root);
    } else {
      for (const factId of path) settled.set(factId, resolved ?? root);
      lineage.set(entry.factId, resolved ?? root);
    }
  }
  return lineage;
}

export interface VNextLineageResolver {
  lineageOf(factId: string): string;
  /** Active version of the fact's lineage, or null when the lineage ended. */
  leafOf(factId: string): string | null;
  /** Owner identity that survives a task/component patch. */
  ownerKeyOf(fact: { taskId: string; componentId: string | null }): string;
}

export function createVNextLineageResolver(
  graph: Pick<WeeklyPlanningVNextGraph, 'factLifecycles'>,
): VNextLineageResolver {
  const lineage = vnextLineageIdByFactId(graph);
  const lineageOf = (factId: string) => lineage.get(factId) ?? factId;
  const leafByLineage = new Map<string, string>();
  for (const entry of graph.factLifecycles) {
    if (entry.status === 'active') leafByLineage.set(lineageOf(entry.factId), entry.factId);
  }
  return {
    lineageOf,
    leafOf: (factId) => leafByLineage.get(lineageOf(factId)) ?? null,
    ownerKeyOf: (fact) => `${lineageOf(fact.taskId)}/${fact.componentId === null ? '' : lineageOf(fact.componentId)}`,
  };
}

/** The fact references a graph carries, by collection: the one list both scheduling and dialogue follow. */
interface VNextReferencingFacts {
  readonly studyContexts: ReadonlyArray<{ taskId: string }>;
  readonly components: ReadonlyArray<{ taskId: string; parentComponentId: string | null }>;
  readonly workloads: ReadonlyArray<{ taskId: string; componentId: string | null }>;
  readonly effortEstimates: ReadonlyArray<{ taskId: string; targetFactId: string }>;
  readonly temporalConstraints: ReadonlyArray<{ taskId: string; targetFactId: string }>;
  readonly taskDateRules: ReadonlyArray<{ taskId: string; targetFactId: string }>;
  readonly recurrences: ReadonlyArray<{ taskId: string; targetFactId: string }>;
  readonly relations: ReadonlyArray<{ fromTaskId: string; toTaskId: string }>;
}

/**
 * The same facts with every reference naming the current version of the fact it points to (a
 * renamed task keeps its work). Pure and read-only: stored facts keep their history.
 * Every consumer that follows references (scheduling, the renderer's view) uses this; a new
 * reference-bearing collection is added here once. Breaks if a consumer maps its own list: it
 * misses a field and loses renamed owners (Astra VP03, user audit S03). Tests: SchedulerGraph
 * "uses the renamed task in the scheduling view…", ExperimentalSession integration "explains
 * each result through the Stable V5 renderer…" (rename case).
 */
export function withCurrentVNextReferences<G extends VNextReferencingFacts>(graph: G, current: (id: string) => string): G {
  const orNull = (id: string | null) => (id === null ? null : current(id));
  const owned = <T extends { taskId: string; targetFactId: string }>(fact: T): T =>
    ({ ...fact, taskId: current(fact.taskId), targetFactId: current(fact.targetFactId) });
  return {
    ...graph,
    studyContexts: graph.studyContexts.map((fact) => ({ ...fact, taskId: current(fact.taskId) })),
    components: graph.components.map((fact) => ({ ...fact, taskId: current(fact.taskId), parentComponentId: orNull(fact.parentComponentId) })),
    workloads: graph.workloads.map((fact) => ({ ...fact, taskId: current(fact.taskId), componentId: orNull(fact.componentId) })),
    effortEstimates: graph.effortEstimates.map(owned),
    temporalConstraints: graph.temporalConstraints.map(owned),
    taskDateRules: graph.taskDateRules.map(owned),
    recurrences: graph.recurrences.map(owned),
    relations: graph.relations.map((fact) => ({ ...fact, fromTaskId: current(fact.fromTaskId), toTaskId: current(fact.toTaskId) })),
  };
}

/** Unit identity: the unit code, plus the NFKC-normalized label for custom units. */
export function vnextUnitIdentity(unit: { unitCode: string | null; unitLabel: string | null }): string {
  const label = unit.unitCode === 'custom' ? (unit.unitLabel ?? '').normalize('NFKC').trim() : '';
  return `${unit.unitCode ?? ''}|${label}`;
}

/** Numeric comparison of typed time quantities; labels never establish unit meaning. */
export function vnextMinutesPerQuantityUnit(unitCode: string | null | undefined): number | null {
  return unitCode === 'hour' ? 60 : unitCode === 'minute' ? 1 : null;
}

// Normalizing this constant has no effects; disabled builds must not retain its initializer.
const PERCENT_UNIT_IDENTITY = /*#__PURE__*/ vnextUnitIdentity({ unitCode: 'custom', unitLabel: '%' });

export function isVNextPercentUnit(unit: { unitCode: string | null; unitLabel: string | null }): boolean {
  return vnextUnitIdentity(unit) === PERCENT_UNIT_IDENTITY;
}

/** Quantity basis: unit identity, range, per-occurrence and period. */
export function vnextQuantityBasisKey(workload: Pick<WorkloadFactV5,
  'unitCode' | 'unitLabel' | 'rangeStart' | 'rangeEnd' | 'perOccurrence' | 'periodExpression'>): string {
  return [
    vnextUnitIdentity(workload),
    workload.rangeStart ?? '',
    workload.rangeEnd ?? '',
    workload.perOccurrence ? '1' : '0',
    workload.periodExpression ?? '',
  ].join('|');
}

/**
 * The one validity rule for a stated quantity's basis: a range has both ends.
 * The transaction rejects violations; the projector asks about them in data
 * that was saved before VNext (V5 accepted a one-ended range into its graph).
 */
export function isValidVNextQuantityBasis(workload: Pick<WorkloadFactV5, 'rangeStart' | 'rangeEnd'>): boolean {
  return (workload.rangeStart === null) === (workload.rangeEnd === null);
}

/** Numbered units whose range "from N to M" counts every item, both ends included (pages 30–50 are 21 pages). */
const RANGE_COUNTED_UNIT_CODES: ReadonlySet<string> = new Set(['page', 'problem', 'word', 'lesson', 'chapter', 'section']);
const plainInteger = (value: string | null): number | null => {
  const text = value?.normalize('NFKC').trim() ?? '';
  return /^\d{1,6}$/.test(text) ? Number(text) : null;
};

/**
 * The amount a stated range itself fixes: both ends plain integers (start ≤ end) on a numbered unit. Anything else
 * (a non-numeric end such as 「第3章」, a percentage or time unit, a reversed range) fixes nothing and returns null, so the
 * stated amount stands. The model's own arithmetic on a range is unreliable (30〜50 came back as 30, 40 and 50); the typed
 * ends are exact. The caller must establish that the range defines this amount; material identity alone is insufficient.
 */
export function vnextRangeFixedAmount(workload: Pick<WorkloadFactV5, 'unitCode' | 'rangeStart' | 'rangeEnd'>): number | null {
  if (!RANGE_COUNTED_UNIT_CODES.has(workload.unitCode)) return null;
  const start = plainInteger(workload.rangeStart);
  const end = plainInteger(workload.rangeEnd);
  return start !== null && end !== null && start <= end ? end - start + 1 : null;
}

export interface VNextWorkUnit {
  workLineageId: string;
  definingFactId: string;
  ownerKey: string;
  basisKey: string;
  role: 'target' | 'remaining';
  derivedFromTotal: boolean;
  amount: number;
  workload: WorkloadFactV5;
}

export type VNextWorkUnitIssue =
  | { code: 'quantity_role_unresolved'; ownerKey: string; lineageIds: string[] }
  | { code: 'quantity_basis_invalid'; ownerKey: string; lineageIds: string[] }
  | { code: 'duplicate_quantity'; ownerKey: string; basisKey: string; lineageIds: string[] }
  | { code: 'completed_exceeds_total'; ownerKey: string; basisKey: string; lineageIds: string[] }
  | {
      code: 'remaining_inconsistent';
      ownerKey: string;
      basisKey: string;
      lineageIds: string[];
      /** Null when a percent total of 100 is implied. */
      totalFactId: string | null;
      completedFactId: string;
      remainingFactId: string;
      totalAmount: number;
      derivedAmount: number;
      statedAmount: number;
    };

export interface VNextWorkUnitsByOwner {
  ownerKey: string;
  taskId: string;
  componentId: string | null;
  units: VNextWorkUnit[];
  /** First blocking issue of the owner; units are empty when set. */
  issue: VNextWorkUnitIssue | null;
}

function byRole(group: WorkloadFactV5[], role: WorkloadFactV5['quantityRole']): WorkloadFactV5[] {
  return group.filter((workload) => workload.quantityRole === role);
}

/**
 * Amount of work per owner and basis, from active stated workloads and explicit relations only.
 * A single target governs its basis; independent target-only pairs stay separate when all are distinct.
 * Otherwise a stated remaining, or total − completed
 * (no completed counts as 0; percent without a total uses 100). Completed work
 * alone is a record of progress, not work. A zero amount is not work.
 */
export function computeVNextWorkUnits(graph: WeeklyPlanningVNextGraph, workRelations: readonly VNextWorkRelation[] = []): VNextWorkUnitsByOwner[] {
  const stated = computeUnits(graph, workRelations, null);
  if (!stated.some(entry => entry.issue?.code === 'quantity_role_unresolved')) return stated;
  // A `declared` amount is asked about only when the question's own two answers differ. The question offers
  // the plan's target amount or the remaining total; when both readings schedule the same work, asking
  // changes nothing, so that work stands. Any other disagreement (another quantity, a total, progress) still asks.
  const asTarget = computeUnits(graph, workRelations, 'target');
  const asRemaining = computeUnits(graph, workRelations, 'remaining');
  const same = (a: VNextWorkUnitsByOwner, b: VNextWorkUnitsByOwner | undefined) => b !== undefined && !a.issue && !b.issue
    && JSON.stringify(a.units.map(workUnitIdentity)) === JSON.stringify(b.units.map(workUnitIdentity));
  return stated.map(entry => {
    if (entry.issue?.code !== 'quantity_role_unresolved') return entry;
    const target = asTarget.find(item => item.ownerKey === entry.ownerKey)!;
    return same(target, asRemaining.find(item => item.ownerKey === entry.ownerKey)) ? target : entry;
  });
}

const workUnitIdentity = (unit: VNextWorkUnit) => [unit.workLineageId, unit.definingFactId, unit.basisKey, unit.derivedFromTotal, unit.amount];

function computeUnits(graph: WeeklyPlanningVNextGraph, workRelations: readonly VNextWorkRelation[], declaredAs: 'target' | 'remaining' | null): VNextWorkUnitsByOwner[] {
  const resolver = createVNextLineageResolver(graph);
  const lineageOf = (fact: { id: string }) => resolver.lineageOf(fact.id);
  const distinct = new Set(workRelations.filter(relation => relation.kind === 'distinct')
    .map(relation => JSON.stringify([...relation.lineageIds].sort())));
  const same = new Set(workRelations.filter(relation => relation.kind === 'same')
    .map(relation => JSON.stringify([...relation.lineageIds].sort())));
  const sourceWorkloads = filterActiveWeeklyPlanningFactsV5(graph, graph.workloads)
    .map(workload => declaredAs && workload.quantityRole === 'declared' ? { ...workload, quantityRole: declaredAs } : workload);
  const sourceById = new Map(sourceWorkloads.map(workload => [workload.id, workload]));
  // Compare time quantities in minutes; grouping below preserves independently stated work.
  // Restore defining facts and binding bases before returning work.
  const workloads = sourceWorkloads.map<WorkloadFactV5>(workload => workload.unitCode === 'hour'
    ? { ...workload, amount: workload.amount * 60, unitCode: 'minute', unitLabel: '分' }
    : workload);
  const owners = new Map<string, WorkloadFactV5[]>();
  for (const workload of workloads) {
    const key = resolver.ownerKeyOf(workload);
    owners.set(key, [...(owners.get(key) ?? []), workload]);
  }
  const result: VNextWorkUnitsByOwner[] = [];
  for (const [ownerKey, ownerWorkloads] of owners) {
    const taskId = resolver.leafOf(ownerWorkloads[0].taskId) ?? ownerWorkloads[0].taskId;
    const componentId = ownerWorkloads[0].componentId === null
      ? null
      : resolver.leafOf(ownerWorkloads[0].componentId) ?? ownerWorkloads[0].componentId;
    const done = (issue: VNextWorkUnitIssue | null, units: VNextWorkUnit[]) =>
      result.push({ ownerKey, taskId, componentId, units: issue ? [] : units, issue });
    const unresolved = ownerWorkloads.filter((workload) =>
      workload.quantityRole === 'declared' || workload.quantityRole === 'unknown');
    if (unresolved.length > 0) {
      done({ code: 'quantity_role_unresolved', ownerKey, lineageIds: unresolved.map(lineageOf) }, []);
      continue;
    }
    const invalid = ownerWorkloads.filter((workload) => !isValidVNextQuantityBasis(workload));
    if (invalid.length > 0) {
      done({ code: 'quantity_basis_invalid', ownerKey, lineageIds: invalid.map(lineageOf) }, []);
      continue;
    }
    const groups = new Map<string, WorkloadFactV5[]>();
    for (const workload of ownerWorkloads) {
      const key = vnextQuantityBasisKey(workload);
      groups.set(key, [...(groups.get(key) ?? []), workload]);
    }
    // Cross-unit progress can share a basis only when its roles identify one quantity.
    // Independent targets/remainders and explicit distinct pairs keep their source bases.
    for (const [basisKey, group] of [...groups]) {
      const sourceBases = new Set(group.map(workload => vnextQuantityBasisKey(sourceById.get(workload.id)!)));
      if (sourceBases.size === 1) continue;
      const uniqueProgress = group.some(workload => workload.quantityRole === 'scope_total')
        && group.every(workload => ['scope_total', 'completed', 'remaining'].includes(workload.quantityRole))
        && new Set(group.map(workload => workload.quantityRole)).size === group.length;
      const independentPair = group.some((a, index) => group.slice(index + 1).some(b =>
        distinct.has(JSON.stringify([lineageOf(a), lineageOf(b)].sort()))));
      if (uniqueProgress && !independentPair) continue;
      groups.delete(basisKey);
      for (const workload of group) {
        const sourceBasis = vnextQuantityBasisKey(sourceById.get(workload.id)!);
        groups.set(sourceBasis, [...(groups.get(sourceBasis) ?? []), workload]);
      }
    }
    const units: VNextWorkUnit[] = [];
    let issue: VNextWorkUnitIssue | null = null;
    for (const [basisKey, group] of groups) {
      // The user said these are the same work and the amount is the same: one quantity, not a duplicate.
      // Only an explicit same relation folds; equal amounts alone never do, and a different amount still asks.
      const foldExplicitSame = (facts: WorkloadFactV5[]) => facts.filter((fact, index) => !facts.slice(0, index).some(earlier =>
        earlier.amount === fact.amount && same.has(JSON.stringify([lineageOf(earlier), lineageOf(fact)].sort()))));
      const totals = foldExplicitSame(byRole(group, 'scope_total'));
      const completed = foldExplicitSame(byRole(group, 'completed'));
      const remaining = foldExplicitSame(byRole(group, 'remaining'));
      const statedTargets = byRole(group, 'target');
      const targets = foldExplicitSame(statedTargets);
      // Multiple stated targets are independent only when every pair is explicitly distinct.
      // This exception cannot pair totals/progress by guesswork. DistinctTargets tests compare
      // the ordinary and calibration paths with V5 and retain the unresolved/mixed-role controls.
      const distinctTargetsOnly = statedTargets.length > 1 && group.length === statedTargets.length
        && statedTargets.every((a, index) => statedTargets.slice(index + 1).every(b =>
          distinct.has(JSON.stringify([lineageOf(a), lineageOf(b)].sort()))));
      if (distinctTargetsOnly) {
        units.push(...statedTargets.filter(workload => workload.amount > 0).map(workload => ({ workLineageId: lineageOf(workload), definingFactId: workload.id,
          ownerKey, basisKey, role: 'target' as const, derivedFromTotal: false, amount: workload.amount, workload })));
        continue;
      }
      if ([totals, completed, remaining, targets].some((facts) => facts.length > 1)) {
        issue = { code: 'duplicate_quantity', ownerKey, basisKey, lineageIds: group.map(lineageOf) };
        break;
      }
      const [total, done_, stated, target] = [totals[0], completed[0], remaining[0], targets[0]];
      const unit = (workload: WorkloadFactV5, role: VNextWorkUnit['role'], amount: number, derivedFromTotal: boolean) => {
        if (amount > 0) {
          units.push({
            workLineageId: lineageOf(workload),
            definingFactId: workload.id,
            ownerKey,
            basisKey,
            role,
            derivedFromTotal,
            amount,
            workload,
          });
        }
      };
      if (target) {
        unit(target, 'target', target.amount, false);
        continue;
      }
      const totalAmount = total?.amount ?? (done_ && isVNextPercentUnit(done_) ? 100 : null);
      if (done_ && totalAmount !== null && done_.amount > totalAmount) {
        issue = {
          code: 'completed_exceeds_total',
          ownerKey,
          basisKey,
          lineageIds: [total, done_].filter(Boolean).map((fact) => lineageOf(fact!)),
        };
        break;
      }
      // No completed statement means nothing is done yet, as an implied percent total means 100.
      const derived = totalAmount !== null ? totalAmount - (done_?.amount ?? 0) : null;
      if (stated && derived !== null && done_ && totalAmount !== null && stated.amount !== derived) {
        issue = {
          code: 'remaining_inconsistent',
          ownerKey,
          basisKey,
          lineageIds: [...(total ? [lineageOf(total)] : []), lineageOf(done_), lineageOf(stated)],
          totalFactId: total?.id ?? null,
          completedFactId: done_.id,
          remainingFactId: stated.id,
          totalAmount,
          derivedAmount: derived,
          statedAmount: stated.amount,
        };
        break;
      }
      if (stated) {
        unit(stated, 'remaining', stated.amount, false);
      } else if (derived !== null) {
        // Percent progress without a stated total is named by the completed fact.
        unit(total ?? done_!, 'remaining', derived, true);
      }
    }
    done(issue, units);
  }
  return result.map(owner => ({ ...owner, units: owner.units.map(unit => {
    const source = sourceById.get(unit.definingFactId)!;
    return source === unit.workload ? unit : { ...unit,
      amount: unit.amount / (vnextMinutesPerQuantityUnit(source.unitCode) ?? 1),
      basisKey: vnextQuantityBasisKey(source), workload: source };
  }) }));
}

/**
 * Bind totals against one settled graph: reuse lineage and workload lookups for the
 * transaction's estimates, and compute projected work only if a future total needs it.
 * Workloads, lifecycles and relations must stay fixed while this resolver is used;
 * only the estimates' bindings change. Never retain it across turns or revisions.
 */
export function createVNextEffortBindingResolver(
  graph: WeeklyPlanningVNextGraph,
  workRelations: readonly VNextWorkRelation[] = [],
) {
  const resolver = createVNextLineageResolver(graph);
  const workloadsById = new Map(filterActiveWeeklyPlanningFactsV5(graph, graph.workloads)
    .map(workload => [workload.id, workload]));
  let unitsByLineage: Map<string, VNextWorkUnit> | undefined;
  return (about: { workloadFactId: string } | { workLineageId: string }): VNextEffortWorkBinding | null => {
    if ('workloadFactId' in about) {
      const workload = workloadsById.get(resolver.leafOf(about.workloadFactId) ?? '');
      if (!workload) return null;
      if (workload.quantityRole === 'completed') {
        return {
          kind: 'observed_pace',
          workLineageId: resolver.lineageOf(workload.id),
          boundAmount: workload.amount,
          boundBasisKey: vnextQuantityBasisKey(workload),
        };
      }
    }
    const lineageId = 'workLineageId' in about ? about.workLineageId : resolver.lineageOf(about.workloadFactId);
    unitsByLineage ??= new Map(computeVNextWorkUnits(graph, workRelations).flatMap(owner => owner.units)
      .map(unit => [unit.workLineageId, unit]));
    const unit = unitsByLineage.get(lineageId);
    return unit
      ? { kind: 'future_work', workLineageId: unit.workLineageId, boundAmount: unit.amount, boundBasisKey: unit.basisKey }
      : null;
  };
}
