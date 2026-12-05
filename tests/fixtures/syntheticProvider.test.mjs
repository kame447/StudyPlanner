import http from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { createSyntheticProviderServer } from '../e2e/emulator/syntheticProvider.mjs';

it('does not deliver a subsequent provider call to a disconnected long-poll', async () => {
  const server = createSyntheticProviderServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const next = `${origin}/__synthetic/next?route=chat`;
  try {
    const arrival = once(server, 'request');
    const abandoned = http.get(next);
    abandoned.on('error', () => {});
    const [request, response] = await arrival;
    if (!request.readableEnded) await once(request, 'end');
    const closed = once(response, 'close');
    abandoned.destroy();
    await closed;
    const consumer = fetch(next, { signal: AbortSignal.timeout(2000) }).then(r => r.json());
    const provider = fetch(`${origin}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'test' }), signal: AbortSignal.timeout(3000) });
    // Consume failures even when the assertion on the next call throws.
    provider.catch(() => {});
    const call = await consumer;
    expect(call.body).toEqual({ model: 'test' });
    const answer = await fetch(`${origin}/__synthetic/respond`, { method: 'POST', body: JSON.stringify({ id: call.id, body: { ok: true } }) });
    expect(answer.status).toBe(200);
    expect(await (await provider).json()).toEqual({ ok: true });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
