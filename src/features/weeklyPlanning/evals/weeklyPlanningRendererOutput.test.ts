import { describe, expect, it, vi } from 'vitest';
import { createWeeklyPlanningStableV5DialoguePrompt, weeklyPlanningStableV5DialogueMessages } from '../dialogue/weeklyPlanningStableV5DialoguePrompt';
import { WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT } from '../dialogue/weeklyPlanningStableV5DialogueContracts';
import { createWeeklyPlanningStableV5DialogueRendererCore } from '../dialogue/weeklyPlanningStableV5AiDialogueRendererCore';
import { createTextOnlyRendererMessages, textOnlyRendererClient } from './__tests__/weeklyPlanningRendererOutput';
import { rendererOutputCases } from '../vnext/__tests__/weeklyPlanningRendererOutputCases';
import { createWeeklyPlanningVNextRuntimeRenderer } from '../vnext/application/weeklyPlanningVNextRuntimeRenderer';
import type { OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';

describe('renderer output contract controlled comparison', () => {
  it('uses actual accepted facts and preserves the pending target on fact-noop', () => {
    const [answer, day, time, correction, noop] = rendererOutputCases.map(item => item.input);
    expect(answer.currentTurnGrounding?.acceptedFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'effort_estimate', data: expect.objectContaining({ minutes: 40 }) })]));
    for (const input of [day, time]) {
      expect(input.currentTurnGrounding?.mode).toBe('required_before_resume');
      expect(input.currentTurnGrounding?.acceptedFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'availability_declaration' })]));
      expect(input.questionIntent).toEqual(noop.questionIntent);
    }
    expect(correction.communication?.corrections).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'workload', after: expect.objectContaining({ amount: 5 }) })]));
    expect(noop.currentTurnGrounding).toEqual({ mode: 'none', acceptedFacts: [] });
    expect(noop.communication?.goal).toBe('ask_question');
    expect(answer.questionIntent).not.toEqual(noop.questionIntent);
  });

  it.each(rendererOutputCases)('$id keeps the input and live parser fixed while removing only auxiliary prose', async ({ input }) => {
    const original = structuredClone(input);
    const prompt = createWeeklyPlanningStableV5DialoguePrompt(input);
    const baseline = weeklyPlanningStableV5DialogueMessages(prompt);
    const candidate = createTextOnlyRendererMessages(prompt);
    const { request: oldRequest, ...oldPayload } = JSON.parse(baseline[1].content);
    const { request: newRequest, ...newPayload } = JSON.parse(candidate[1].content);
    expect(newPayload).toEqual(oldPayload);
    expect(newRequest).toBe(oldRequest.replace('groundingAcknowledgementにだけ入れて本文を直前の質問のままにしないでください。', ''));
    expect(candidate[0].content).not.toContain('groundingAcknowledgement');
    const response = JSON.stringify({ actionId: input.actionId, actionKind: input.actionKind, questionCode: input.questionCode, text: '残りの勉強に必要な時間の目安を教えてください。' });
    const createChatCompletion = vi.fn(async () => response);
    const rememberPrompt = vi.fn();
    const renderer = createWeeklyPlanningStableV5DialogueRendererCore(textOnlyRendererClient({ createChatCompletion }), {
      createMessages: createTextOnlyRendererMessages, rememberPrompt,
    });
    const result = await renderer.render(input);
    expect(result.status).toBe('rendered');
    expect(createChatCompletion).toHaveBeenCalledTimes(1);
    const sent = createChatCompletion.mock.calls as unknown as Array<[ { messages: typeof candidate; responseFormat: typeof WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT } ]>;
    expect(sent[0][0].messages).toEqual(candidate);
    const expected = structuredClone(WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT);
    const schema = expected.json_schema.schema;
    schema.required = (schema.required as string[]).filter(key => key !== 'groundingAcknowledgement');
    delete (schema.properties as Record<string, unknown>).groundingAcknowledgement;
    expect(sent[0][0].responseFormat).toEqual(expected);
    expect(WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT.json_schema.schema.required).toContain('groundingAcknowledgement');
    expect(rememberPrompt.mock.calls[0][1]).toMatchObject({ messages: candidate });
    expect(rememberPrompt.mock.calls[0][1]).not.toHaveProperty('fixedInstructions');
    const actualCall = vi.fn<OpenAiCompatibleClient['createChatCompletion']>().mockResolvedValue(response);
    const runtime = createWeeklyPlanningVNextRuntimeRenderer({ createChatCompletion: actualCall }, { canDispatchRecovery: () => true });
    expect(await runtime.render(input)).toEqual(result);
    expect(actualCall).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(actualCall.mock.calls[0][0])).toBe(JSON.stringify(sent[0][0]));
    expect(input).toEqual(original);
  });
});
