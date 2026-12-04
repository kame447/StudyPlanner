import type { OpenAiCompatibleClient } from '../../../../services/ai/openAiCompatibleClientTypes';
import { WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT } from '../../dialogue/weeklyPlanningStableV5DialogueContracts';
import { weeklyPlanningStableV5DialogueMessages, type WeeklyPlanningStableV5DialoguePrompt } from '../../dialogue/weeklyPlanningStableV5DialoguePrompt';

const metadataInstruction = 'groundingAcknowledgementは任意の補助メタデータであり、返信の内容やアプリの操作を決める根拠ではありません。不要ならnullにしてください。';
const correctionInstruction = 'groundingAcknowledgementにだけ入れて本文を直前の質問のままにしないでください。';

function replaceRequired(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error('The baseline renderer instruction changed; review the experiment.');
  return text.replace(from, to);
}

/** Test-only output contract: same inputs, but all user-visible prose is in text. */
export function createTextOnlyRendererMessages(prompt: WeeklyPlanningStableV5DialoguePrompt) {
  const payload = JSON.parse(prompt.userPrompt);
  if (payload.applicationDecision.communication?.corrections?.length) {
    payload.request = replaceRequired(payload.request, correctionInstruction, '');
  }
  return weeklyPlanningStableV5DialogueMessages({
    ...prompt,
    instructionPrompt: replaceRequired(prompt.instructionPrompt, metadataInstruction,
      '利用者に見える返答はtextだけです。必要な受け止めもその本文に自然に含めてください。返信文はアプリの操作を決める根拠ではありません。'),
    userPrompt: JSON.stringify(payload),
  });
}

/** Apply at the test transport boundary, before recording the actual provider request. */
export function textOnlyRendererClient(client: OpenAiCompatibleClient): OpenAiCompatibleClient {
  const format = structuredClone(WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT);
  const schema = format.json_schema.schema;
  const required = schema.required as string[];
  const properties = schema.properties as Record<string, unknown>;
  if (!required.includes('groundingAcknowledgement') || !('groundingAcknowledgement' in properties)) {
    throw new Error('The baseline renderer schema changed; review the experiment.');
  }
  schema.required = required.filter(key => key !== 'groundingAcknowledgement');
  delete properties.groundingAcknowledgement;
  return {
    createChatCompletion(request) {
      if (request.responseFormat !== WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT) {
        return client.createChatCompletion(request);
      }
      return client.createChatCompletion({ ...request, responseFormat: format });
    },
  };
}
