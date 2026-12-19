import { describe, expect, it, vi } from 'vitest';
import { DURABLE_TURN_LIMITS, DurableTurnJob, type DurableTurnRecord } from './durableTurnJob';
import { encodeDurableTurnRecord, MAX_DURABLE_TURN_VALUE_BYTES, createDurableTurnStorage } from './durableTurnStorage';

const base: DurableTurnRecord = {
  identity: { ownerId: 'owner', conversationId: 'chat', requestId: 'request', baseRevision: 0, startedAt: 1 },
  fingerprint: 'fingerprint', acceptedAt: 1, expiresAt: 2, status: 'running',
};
describe('SQLite Durable Object turn field storage', () => {
  it('stores bounded fields below the per-value limit even when the whole job exceeds it', () => {
    const value = encodeDurableTurnRecord({ ...base, payload: 'a'.repeat(DURABLE_TURN_LIMITS.inputBytes),
      journal: Array.from({ length: 6 }, (_, i) => ({ fingerprint: String(i), status: 'completed', response: 'b'.repeat(DURABLE_TURN_LIMITS.responseBytes) })),
    });
    expect(Object.values(value).reduce((sum, text) => sum + new TextEncoder().encode(text).length, 0)).toBeGreaterThan(2 * 1024 * 1024);
    for (const [key, text] of Object.entries(value)) expect(new TextEncoder().encode(key + text).length).toBeLessThan(MAX_DURABLE_TURN_VALUE_BYTES);
    const final = encodeDurableTurnRecord({ ...base, status: 'completed', result: 'x'.repeat(DURABLE_TURN_LIMITS.outputBytes) });
    expect(Object.values(final).every((text) => text.length < MAX_DURABLE_TURN_VALUE_BYTES)).toBe(true);
  });
  it('counts Unicode bytes and rejects oversize field values', () => {
    expect(() => encodeDurableTurnRecord({ ...base, result: 'あ'.repeat(MAX_DURABLE_TURN_VALUE_BYTES / 2) })).toThrow('storage limit');
  });
  it('commits content, cleanup and alarm atomically and round-trips the current record', async () => {
    let data = new Map<string, string>(); let alarm: number | undefined; let fail = false;
    const storage = {
      get: async (keys: string[]) => new Map(keys.filter((key) => data.has(key)).map((key) => [key, data.get(key)!])),
      transaction: async (work: (tx: unknown) => Promise<void>) => {
        const pending = new Map(data); let nextAlarm = alarm;
        await work({ delete: async (keys: string[]) => keys.forEach((key) => pending.delete(key)),
          put: async (values: Record<string, string>) => Object.entries(values).forEach(([key, value]) => pending.set(key, value)),
          setAlarm: async (timestamp: number) => { nextAlarm = timestamp; },
        });
        if (fail) throw new Error('transaction rollback'); data = pending; alarm = nextAlarm;
      },
      setAlarm: async (time: number) => { alarm = time; },
    } as unknown as DurableObjectStorage;
    const adapter = createDurableTurnStorage(storage);
    const running = { ...base, payload: 'secret input', journal: [{ fingerprint: 'f', status: 'completed' as const, response: 'secret response' }] };
    await adapter.write(running, 5); expect(await adapter.read()).toEqual(running); expect(alarm).toBe(5);
    fail = true; await expect(adapter.write({ ...base, status: 'completed', result: 'reply' }, 10)).rejects.toThrow();
    expect(await adapter.read()).toEqual(running); expect(alarm).toBe(5);
    fail = false; const final = { ...base, status: 'completed' as const, result: 'reply' };
    await adapter.write(final, 10); expect(await adapter.read()).toEqual(final);
    expect([...data.keys()].sort()).toEqual(['turn:meta', 'turn:output']); expect(alarm).toBe(10);
    await adapter.write({ ...base, status: 'expired' }); expect([...data.keys()]).toEqual(['turn:meta']);
  });
  it('polls the committed status and result without fetching the original input or provider journal', async () => {
    let data = new Map<string, string>(Object.entries(encodeDurableTurnRecord({ ...base, expiresAt: 100,
      payload: 'synthetic input', journal: [{ fingerprint: 'f', status: 'completed', response: 'synthetic intermediate output' }],
    })));
    const get = vi.fn(async (keys: string[]) => new Map(keys.filter((key) => data.has(key)).map((key) => [key, data.get(key)!])));
    const job = new DurableTurnJob(createDurableTurnStorage({ get } as unknown as DurableObjectStorage), () => 10);

    expect(await job.status(base.identity)).toStrictEqual({ identity: base.identity, expiresAt: 100, status: 'running' });
    expect(get.mock.calls).toEqual([[['turn:meta', 'turn:output']]]);

    get.mockClear();
    data = new Map(Object.entries(encodeDurableTurnRecord({ ...base, expiresAt: 100, status: 'completed', result: '完成した返信' })));
    expect(await job.status(base.identity)).toStrictEqual({ identity: base.identity, expiresAt: 100, status: 'completed', result: '完成した返信' });
    expect(get.mock.calls).toEqual([[['turn:meta', 'turn:output']]]);
  });
  it('expires a stored reply when the status read itself crosses the retention boundary', async () => {
    const completed: DurableTurnRecord = { ...base, status: 'completed', result: 'synthetic final reply' };
    let data = new Map(Object.entries(encodeDurableTurnRecord(completed)));
    data.set('other', 'keep');
    let alarm: number | undefined;
    const get = vi.fn(async (keys: string[]) => new Map(keys.filter(key => data.has(key)).map(key => [key, data.get(key)!])));
    const transaction = vi.fn(async (work: (tx: unknown) => Promise<void>) => {
      const pending = new Map(data);
      let nextAlarm = alarm;
      await work({
        delete: async (keys: string[]) => keys.forEach(key => pending.delete(key)),
        put: async (values: Record<string, string>) => Object.entries(values).forEach(([key, value]) => pending.set(key, value)),
        setAlarm: async (timestamp: number) => { nextAlarm = timestamp; },
      });
      data = pending;
      alarm = nextAlarm;
    });
    const job = new DurableTurnJob(createDurableTurnStorage({ get, transaction } as unknown as DurableObjectStorage), () => completed.expiresAt);

    const expired = { identity: completed.identity, expiresAt: completed.expiresAt, status: 'expired' };
    expect(await job.status(completed.identity)).toStrictEqual(expired);
    expect([...data.keys()].sort()).toEqual(['other', 'turn:meta']);
    expect(data.get('other')).toBe('keep');
    expect(alarm).toBe(completed.expiresAt + DURABLE_TURN_LIMITS.expiredRecordRetentionMs);
    const statusReads = get.mock.calls.map(([keys]) => keys);
    expect(statusReads[0]).toEqual(['turn:meta', 'turn:output']);
    expect(statusReads.at(-1)).toEqual(['turn:meta', 'turn:output']);

    expect(await job.status(completed.identity)).toStrictEqual(expired);
    expect(transaction).toHaveBeenCalledOnce();
  });
  it('removes only its own turn keys', async () => {
    const data = new Map<string, string>([['turn:meta', '{}'], ['turn:input', 'x'], ['turn:dispatch:0', '{}'], ['other', 'keep']]);
    const storage = { delete: async (keys: string[]) => keys.forEach((key) => data.delete(key)) } as unknown as DurableObjectStorage;
    await createDurableTurnStorage(storage).remove();
    expect([...data.keys()]).toEqual(['other']);
  });
});
