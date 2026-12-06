import type { Actual, Plan } from '../../../../types/domain';
import { deriveWeeklyPlanningMemoryPaceEstimateV5 } from '../../personalization/weeklyPlanningMemoryPaceObservationsV5';
import type { WeeklyPlanningVNextObservedMemoryPace } from '../projection/weeklyPlanningVNextProjection';
import { vnextUnitIdentity } from '../weeklyPlanningVNextWorkIdentity';

type Unit = { unitCode: string; unitLabel: string | null };

/** One reader per turn's read-only calendar snapshot, not a cache across turns or owners. */
export function createVNextObservedMemoryPaceReader(calendar: { plans: readonly Plan[]; actuals: readonly Actual[] }) {
  let index: { plansByUnit: Map<string, Plan[]>; actualsByPlan: Map<string, Actual[]> } | undefined;
  const minutesByUnit = new Map<string, number | null>();

  function getIndex() {
    if (index) return index;
    const plansByUnit = new Map<string, Plan[]>();
    const planIds = new Set<string>();
    for (const plan of calendar.plans) {
      const source = plan.weeklyPlanningObservationSource;
      if (!source) continue;
      const identity = vnextUnitIdentity(source);
      const group = plansByUnit.get(identity);
      if (group) group.push(plan);
      else plansByUnit.set(identity, [plan]);
      planIds.add(plan.id);
    }
    const actualsByPlan = new Map<string, Actual[]>();
    if (planIds.size) {
      for (const actual of calendar.actuals) {
        if (!actual.planId || !planIds.has(actual.planId)) continue;
        const group = actualsByPlan.get(actual.planId);
        if (group) group.push(actual);
        else actualsByPlan.set(actual.planId, [actual]);
      }
    }
    index = { plansByUnit, actualsByPlan };
    return index;
  }

  return (workloads: readonly Unit[]): WeeklyPlanningVNextObservedMemoryPace => {
    const pace: Record<string, number> = {};
    const units = new Map(workloads.map(workload => [vnextUnitIdentity(workload), workload.unitCode]));
    for (const [identity, unitCode] of units) {
      let minutes = minutesByUnit.get(identity);
      if (minutes === undefined) {
        const { plansByUnit, actualsByPlan } = getIndex();
        const plans = plansByUnit.get(identity) ?? [];
        // A plan can have several actuals. Keep each actual once even if a plan ID is repeated.
        const actuals = [...new Set(plans.map(plan => plan.id))].flatMap(id => actualsByPlan.get(id) ?? []);
        const observed = deriveWeeklyPlanningMemoryPaceEstimateV5({ plans, actuals, unitCode });
        minutes = observed.observationCount > 0 ? observed.medianMinutesPerUnit : null;
        minutesByUnit.set(identity, minutes);
      }
      if (minutes !== null) pace[identity] = minutes;
    }
    return pace;
  };
}
