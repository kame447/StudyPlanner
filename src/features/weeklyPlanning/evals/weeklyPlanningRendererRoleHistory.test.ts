import { describe, expect, it } from 'vitest';
import { createWeeklyPlanningStableV5DialoguePrompt, weeklyPlanningStableV5DialogueMessages } from '../dialogue/weeklyPlanningStableV5DialoguePrompt';
import { createRoleHistoryRendererMessages } from './__tests__/weeklyPlanningRendererRoleHistory';
import { rendererRoleHistoryCases } from './__tests__/weeklyPlanningRendererRoleHistoryCases';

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
