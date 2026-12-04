import { describe, expect, it, vi } from 'vitest';
import { AiProviderError } from '../../../../shared/aiProviderFailure';
import type { ChatMessage, OpenAiCompatibleClient } from '../../../services/ai/openAiCompatibleClientTypes';
import {
  createWeeklyPlanningStableV5DialogueRendererCore,
  WEEKLY_PLANNING_RENDERER_MAX_COMPLETION_TOKENS,
} from './weeklyPlanningStableV5AiDialogueRendererCore';
import type { WeeklyPlanningStableV5DialogueRenderInput } from './weeklyPlanningStableV5DialogueContracts';
import {
  createWeeklyPlanningStableV5DialoguePrompt,
  weeklyPlanningStableV5DialogueMessages,
} from './weeklyPlanningStableV5DialoguePrompt';

const previousQuestion = '英単語は1回にどれくらい時間がかかりますか？';
const renderInput: WeeklyPlanningStableV5DialogueRenderInput = {
  actionId: 'message-composition:effort',
  currentUserMessage: 'まだわからない',
  recentConversation: [
    { role: 'user', content: '英単語を勉強したい' },
    { role: 'assistant', content: previousQuestion },
  ],
  planningInformation: { tasks: [{ title: '英単語' }] },
  actionKind: 'question', questionCode: 'missing_effort_estimate',
  requiredLabels: ['英単語'], fallbackText: previousQuestion, previewCount: 0,
};
const reply = (text: string) => JSON.stringify({
  actionId: renderInput.actionId, actionKind: renderInput.actionKind,
  questionCode: renderInput.questionCode, groundingAcknowledgement: null, text,
});
const validReply = reply('英単語は、まず1回にどのくらい時間を取れそうですか？');
const prompt = createWeeklyPlanningStableV5DialoguePrompt(renderInput);
const defaultMessages = weeklyPlanningStableV5DialogueMessages(prompt);
const injectedMessages: ChatMessage[] = [
  defaultMessages[0], ...renderInput.recentConversation,
  { role: 'user', content: prompt.userPrompt },
];
const bytes = (messages: ChatMessage[]) => new TextEncoder().encode(JSON.stringify(messages)).byteLength;

function clientMock() {
  return vi.fn<OpenAiCompatibleClient['createChatCompletion']>();
}

describe('renderer message composition dependency', () => {
  it('keeps the existing production request when no composition is injected', async () => {
    const call = clientMock().mockResolvedValue(validReply);
    expect(await createWeeklyPlanningStableV5DialogueRendererCore({ createChatCompletion: call })
      .render(renderInput)).toMatchObject({ status: 'rendered' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][0].messages).toEqual(defaultMessages);
  });

  it('builds injected messages once, traces them and reuses them for a bounded budget retry', async () => {
    const call = clientMock().mockRejectedValueOnce(new AiProviderError('exhausted', {
      kind: 'empty_response', completion: {
        finishReason: 'length', refusalPresent: false, requestedMaxCompletionTokens: null,
        effectiveMaxCompletionTokens: WEEKLY_PLANNING_RENDERER_MAX_COMPLETION_TOKENS,
        reasoningTokens: 1600, textTokens: 0,
      },
    })).mockResolvedValue(validReply);
    const createMessages = vi.fn(() => injectedMessages);
    const rememberPrompt = vi.fn();
    const renderer = createWeeklyPlanningStableV5DialogueRendererCore({ createChatCompletion: call }, {
      createMessages, rememberPrompt,
    });
    expect(await renderer.render(renderInput)).toMatchObject({ status: 'rendered' });
    expect(createMessages).toHaveBeenCalledExactlyOnceWith(prompt, renderInput);
    expect(call).toHaveBeenCalledTimes(2);
    for (const [request] of call.mock.calls) expect(request.messages).toEqual(injectedMessages);
    const context = rememberPrompt.mock.calls[0][1];
    expect(context.messages).toEqual([
      { role: 'system', content: prompt.systemPrompt }, ...injectedMessages.slice(1),
    ]);
    expect(context.requestBytes).toBe(bytes(injectedMessages));
    expect(context.fixedInstructions).toMatchObject({ hash: expect.any(String) });
  });

  it('records the exact appended repair without duplicating the original role history', async () => {
    const call = clientMock().mockResolvedValueOnce(reply(previousQuestion)).mockResolvedValue(validReply);
    const createMessages = vi.fn(() => injectedMessages);
    const rememberPrompt = vi.fn();
    const renderer = createWeeklyPlanningStableV5DialogueRendererCore({ createChatCompletion: call }, {
      createMessages, rememberPrompt,
    });
    expect(await renderer.render(renderInput)).toMatchObject({ status: 'rendered' });
    expect(createMessages).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledTimes(2);
    const context = rememberPrompt.mock.calls[0][1];
    const repaired = call.mock.calls[1][0].messages;
    expect(context.repair).toMatchObject({
      reason: 'repeated_question_text',
      appendedMessages: repaired.slice(injectedMessages.length),
      requestBytes: bytes(repaired),
    });
    expect([...injectedMessages, ...context.repair.appendedMessages]).toEqual(repaired);
    expect(context.repair.appendedMessages).toHaveLength(1);
    expect(context.requestBytes).toBe(bytes(call.mock.calls[0][0].messages));
  });

  it('preserves a custom system message instead of claiming fixed instructions were omitted', async () => {
    const call = clientMock().mockResolvedValue(validReply);
    const rememberPrompt = vi.fn();
    const messages: ChatMessage[] = [{ role: 'system', content: 'custom test instructions' }, defaultMessages[1]];
    await createWeeklyPlanningStableV5DialogueRendererCore({ createChatCompletion: call }, {
      createMessages: () => messages, rememberPrompt,
    }).render(renderInput);
    expect(rememberPrompt.mock.calls[0][1]).toMatchObject({ messages, requestBytes: bytes(messages) });
    expect(rememberPrompt.mock.calls[0][1]).not.toHaveProperty('fixedInstructions');
  });
});
