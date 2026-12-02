import type { ChatMessage } from '../../../../services/ai/openAiCompatibleClientTypes';
import type { WeeklyPlanningStableV5DialogueRenderInput } from '../../dialogue/weeklyPlanningStableV5DialogueContracts';
import {
  weeklyPlanningStableV5DialogueMessages,
  type WeeklyPlanningStableV5DialoguePrompt,
} from '../../dialogue/weeklyPlanningStableV5DialoguePrompt';

/** Evaluation candidate only: change the history representation, not its content or authority. */
export function createRoleHistoryRendererMessages(
  prompt: WeeklyPlanningStableV5DialoguePrompt,
  input: WeeklyPlanningStableV5DialogueRenderInput,
): ChatMessage[] {
  const [system] = weeklyPlanningStableV5DialogueMessages(prompt);
  const payload = JSON.parse(prompt.userPrompt) as Record<string, unknown>;
  delete payload.recentConversation;
  return [
    system,
    ...input.recentConversation.map(({ role, content }) => ({ role, content })),
    { role: 'user', content: JSON.stringify(payload) },
  ];
}
