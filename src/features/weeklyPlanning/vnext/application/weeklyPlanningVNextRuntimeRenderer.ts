import { createWeeklyPlanningStableV5DialogueRendererCore, type WeeklyPlanningDialogueOutputContract } from '../weeklyPlanningVNextV5Boundary';
import type { WeeklyPlanningVNextExperimentalPorts } from './weeklyPlanningVNextExperimentalSession';

/** Browser and durable Worker select the same renderer output contract. */
export function createWeeklyPlanningVNextRuntimeRenderer(
  client: WeeklyPlanningVNextExperimentalPorts['client'],
  options: { canDispatchRecovery: () => boolean },
  outputContract: WeeklyPlanningDialogueOutputContract = 'text_only',
) {
  return { ...createWeeklyPlanningStableV5DialogueRendererCore(client, { ...options, outputContract }), outputContract };
}
