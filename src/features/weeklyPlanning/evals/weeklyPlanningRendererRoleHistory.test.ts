import { describe, expect, it, vi } from 'vitest';
import { createWeeklyPlanningStableV5DialoguePrompt, weeklyPlanningStableV5DialogueMessages } from '../dialogue/weeklyPlanningStableV5DialoguePrompt';
import { createRoleHistoryRendererMessages, createCurrentTurnHistoryRendererMessages } from './__tests__/weeklyPlanningRendererRoleHistory';
import { rendererRoleHistoryCases } from './__tests__/weeklyPlanningRendererRoleHistoryCases';
import { rendererOutputCases } from '../vnext/__tests__/weeklyPlanningRendererOutputCases';
import { createWeeklyPlanningVNextRuntimeRenderer } from '../vnext/application/weeklyPlanningVNextRuntimeRenderer';
import { createWeeklyPlanningStableV5DialogueRendererCore } from '../dialogue/weeklyPlanningStableV5AiDialogueRendererCore';
import { WEEKLY_PLANNING_DIALOGUE_TEXT_RESPONSE_FORMAT } from '../dialogue/weeklyPlanningStableV5DialogueContracts';
import type { OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';

describe('renderer role-history controlled comparison', () => {
  it('keeps ten ordinary synthetic cases with four prior messages and a separate current utterance', () => {
    expect(rendererRoleHistoryCases).toHaveLength(10);
    expect(new Set(rendererRoleHistoryCases.map(item => item.id)).size).toBe(10);
    for (const fixture of rendererRoleHistoryCases) {
      expect(fixture.provenance).toBe('synthetic-contract-fixture');
      expect(fixture.reviewObligations.length).toBeGreaterThan(0);
      expect(fixture.input.recentConversation.map(turn => turn.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(fixture.input.recentConversation.some(turn => turn.content === fixture.input.currentUserMessage)).toBe(false);
    }
  });

  it.each(rendererRoleHistoryCases)('$id changes only the representation of the same prior messages', fixture => {
    const before = structuredClone(fixture.input);
    const prompt = createWeeklyPlanningStableV5DialoguePrompt(fixture.input);
    const baseline = weeklyPlanningStableV5DialogueMessages(prompt);
    const candidate = createRoleHistoryRendererMessages(prompt, fixture.input);
    expect(candidate[0]).toEqual(baseline[0]);
    expect(candidate.slice(1, -1)).toEqual(before.recentConversation);
    expect(candidate[candidate.length - 1]?.role).toBe('user');
    const originalPayload = JSON.parse(baseline[1].content) as Record<string, unknown>;
    const candidatePayload = JSON.parse(candidate[candidate.length - 1]!.content) as Record<string, unknown>;
    const { recentConversation, ...expectedPayload } = originalPayload;
    expect(recentConversation).toEqual(before.recentConversation);
    expect(candidatePayload).toEqual(expectedPayload);
    expect(candidatePayload.currentUserMessage).toBe(before.currentUserMessage);
    expect(candidatePayload).not.toHaveProperty('recentConversation');
    expect(fixture.input).toEqual(before);
    expect(createWeeklyPlanningStableV5DialoguePrompt(fixture.input)).toEqual(prompt);
  });
});


describe('current-turn history with the production text_only contract', () => {
  it.each(rendererOutputCases)('$id preserves typed state and sends the unchanged public utterances through the actual renderer', async ({ input }) => {
    const original = structuredClone(input);
    const response = JSON.stringify({ actionId: input.actionId, actionKind: input.actionKind, questionCode: input.questionCode, text: '残りの勉強に必要な時間の目安を教えてください。' });
    const baselineCall = vi.fn<OpenAiCompatibleClient['createChatCompletion']>().mockResolvedValue(response);
    const candidateCall = vi.fn<OpenAiCompatibleClient['createChatCompletion']>().mockResolvedValue(response);
    const baseline = createWeeklyPlanningVNextRuntimeRenderer({ createChatCompletion: baselineCall }, { canDispatchRecovery: () => true });
    const candidate = createWeeklyPlanningStableV5DialogueRendererCore({ createChatCompletion: candidateCall }, {
      outputContract: 'text_only', createMessages: createCurrentTurnHistoryRendererMessages,
    });
    expect(await candidate.render(input)).toEqual(await baseline.render(input));
    expect(baselineCall).toHaveBeenCalledTimes(1);
    expect(candidateCall).toHaveBeenCalledTimes(1);
    const { messages: baselineMessages, ...baselineOptions } = baselineCall.mock.calls[0][0];
    const { messages: candidateMessages, ...candidateOptions } = candidateCall.mock.calls[0][0];
    expect(candidateOptions).toEqual(baselineOptions);
    expect(candidateOptions.responseFormat).toEqual(WEEKLY_PLANNING_DIALOGUE_TEXT_RESPONSE_FORMAT);
    expect(candidateMessages[0]).toEqual(baselineMessages[0]);
    const { currentUserMessage, recentConversation, ...control } = JSON.parse(baselineMessages[1].content);
    expect(candidateMessages[1]).toEqual({ role: 'user', content: JSON.stringify(control) });
    expect(recentConversation).toEqual(original.recentConversation);
    expect(currentUserMessage).toBe(original.currentUserMessage);
    expect(candidateMessages.slice(2)).toEqual([...original.recentConversation, { role: 'user', content: original.currentUserMessage }]);
    expect(input).toEqual(original);
  });
});
