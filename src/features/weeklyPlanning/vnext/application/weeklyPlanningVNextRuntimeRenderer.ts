import { createWeeklyPlanningStableV5DialogueRendererCore } from '../weeklyPlanningVNextV5Boundary';
import type { WeeklyPlanningVNextExperimentalPorts } from './weeklyPlanningVNextExperimentalSession';

/** Browser and durable Worker select the same renderer output contract. */
export function createWeeklyPlanningVNextRuntimeRenderer(
  client: WeeklyPlanningVNextExperimentalPorts['client'],
  options: { canDispatchRecovery: () => boolean },
) {
  return createWeeklyPlanningStableV5DialogueRendererCore(client, { ...options, outputContract: 'text_only' });
}
