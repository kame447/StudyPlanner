import { describe, expect, it } from 'vitest';
import { summarizeSemanticRequests } from './summarize-vnext-semantic-request.mjs';

function fixture(repair = false) {
  const messages = [
    { role: 'system', content: 'Interpret typed meaning' },
    { role: 'user', content: JSON.stringify({ userText: '数学を「5問」\n', activeFacts: [], 'private-key-name': 'private content' }) },
    ...(repair ? [{ role: 'assistant', content: '{}' }, { role: 'user', content: '{"errors":[]}' }] : []),
  ];
  const responseFormat = { type: 'json_schema', json_schema: { name: 'weekly_planning_vnext_native_v1', schema: {} } };
  const purpose = 'weekly_planning_semantic_normalizer';
  const request = { messages, responseFormat, purpose, maxCompletionTokens: 4096 };
  const model = 'gpt-6-luna';
  const requestBytes = Buffer.byteLength(JSON.stringify({ model, messages, response_format: responseFormat, max_completion_tokens: 4096 }));
  return {
    complete: true, productionChanged: false, requestCount: 1,
    rows: [{ conversation: { turns: [{ rawProviderCalls: [{ request }] }] }, metrics: [{
      purpose, model, transport: 'direct', status: 'success', requestKind: 'native',
      requestBytes, promptTokens: 123, completionTokens: 45, cachedTokens: null,
      cacheWriteTokens: 0, durationMs: 42,
    }] }],
  };
}

describe('offline VNext request composition', () => {
  it('reconciles UTF-8 wire bytes and inner JSON without retaining content', () => {
    const input = fixture();
    const result = summarizeSemanticRequests(input);
    const { native } = result;
    expect(native.calls).toBe(1);
    expect(Object.values(native.wireComponents).reduce((a, b) => a + b, 0)).toBe(native.wireBytes.total);
    const content = input.rows[0].conversation.turns[0].rawProviderCalls[0].request.messages[1].content;
    expect(Object.values(native.initialContextBytes).reduce((a, b) => a + b, 0)).toBe(Buffer.byteLength(content));
    expect(native.cachedTokens).toEqual({ samples: 0, total: null });
    expect(native.cacheWriteTokens).toEqual({ samples: 1, total: 0 });
    expect(JSON.stringify(result)).not.toMatch(/数学|private-key-name|private content/);
  });

  it('identifies repair from actual message shape even when metric phase is initial', () => {
    const input = fixture(true);
    input.rows[0].metrics[0].phase = 'initial';
    const result = summarizeSemanticRequests(input);
    expect(result.initial.calls).toBe(0);
    expect(result.repair.calls).toBe(1);
    expect(result.repair.wireComponents.repairMessages).toBeGreaterThan(0);
  });

  it('rejects incomplete or inconsistent evidence rather than guessing attribution', () => {
    const input = fixture();
    expect(() => summarizeSemanticRequests({ ...input, complete: false })).toThrow('completed');
    input.rows[0].metrics[0].requestBytes++;
    expect(() => summarizeSemanticRequests(input)).toThrow('measured request bytes');
    input.rows[0].metrics = [];
    expect(() => summarizeSemanticRequests(input)).toThrow('count mismatch');
  });
});
