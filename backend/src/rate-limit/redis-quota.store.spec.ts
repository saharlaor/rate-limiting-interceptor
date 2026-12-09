import { ZERO_POLICY_VERSION as version } from './quota-policy.script.js';
import { SocketTimeoutError } from '@redis/client';
import type { PolicyWrite } from './quota-policy.js';
import { RedisQuotaStore } from './redis-quota.store.js';

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('@redis/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@redis/client')>()),
  createClient,
}));

describe('RedisQuotaStore', () => {
  let store: RedisQuotaStore;
  const client = {
    connect: vi.fn<() => Promise<void>>(),
    eval: vi.fn<() => Promise<unknown>>(),
    on: vi.fn<(event: string, listener: (error: Error) => void) => void>(),
    destroy: vi.fn(),
    isOpen: true,
  };

  beforeEach(() => {
    vi.resetAllMocks();
    createClient.mockReturnValue(client);
    client.connect.mockResolvedValue(undefined);
    store = new RedisQuotaStore();
  });

  afterEach(() => {
    store.onModuleDestroy();
    vi.useRealTimers();
  });

  it('rejects invalid finite pause encodings before dispatch', async () => {
    const intent: PolicyWrite = {
      action: 'pause_throttling',
      pause: { mode: 'until', until: '1970-01-01T00:00:00.002Z' },
      actorId: 'actor',
      targetId: 'target',
      operationId: 'operation',
      expectedVersion: version,
      policyVersion: '0000000000000000001',
      pausedUntil: null,
    };
    for (const pausedUntil of [
      null,
      new Date(NaN),
      new Date(-1),
      new Date(0),
      new Date(1),
    ]) {
      await expect(
        store.policyOperation({ ...intent, pausedUntil }, 'apply'),
      ).rejects.toThrow('Invalid quota policy operation');
    }
    expect(client.eval).not.toHaveBeenCalled();
  });

  it('reads the entire page using one Redis evaluation and retains zero usage', async () => {
    client.eval.mockResolvedValue([
      3_600_000,
      1,
      0,
      5,
      100,
      0,
      version,
      version,
      91,
      0,
      90,
      1,
      version,
      version,
      0,
      50,
      100,
      10,
      version,
      version,
    ]);
    await expect(store.snapshot(['a', 'b', 'c'])).resolves.toEqual({
      windowEnd: 3_600_000,
      sampledAt: 1,
      used: [0, 91, 0],
      bonus: [5, 0, 50],
      base: [100, 90, 100],
      pause: [0, 1, 10],
      baseVersions: [version, version, version],
      pauseVersions: [version, version, version],
    });
    expect(client.eval).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("redis.call('TIME')"),
      {
        keys: ['a', 'b', 'c'].flatMap((id) => [
          'rate-limiting-interceptor:quota:v1:' + id,
          'rate-limiting-interceptor:quota-bonus:v1:' + id,
          'rate-limiting-interceptor:quota-policy:v1:' + id,
        ]),
        arguments: [],
      },
    );
  });

  it.each([
    [[3_600_000, 1, 2], 'snapshot'],
    [[3_600_000, 1, -1, 0, 100, 0, version, version], 'usage'],
    [[3_600_000, 1, 2, 1_000_001, 100, 0, version, version], 'bonus'],
  ])(
    'rejects a quota snapshot reply %j with invalid %s',
    async (reply, field) => {
      client.eval.mockResolvedValue(reply);
      await expect(store.snapshot(['a'])).rejects.toThrow(
        'Invalid quota Redis ' + field,
      );
    },
  );

  it('accepts remaining capacity above the base limit', async () => {
    client.eval.mockResolvedValue([1, 124, 3_600_000, 0]);
    await expect(store.admit('account')).resolves.toEqual({
      admitted: true,
      remaining: 124,
    });
  });

  it('fails closed on an invalid reply', async () => {
    client.eval.mockResolvedValue([1, 0, 'not a timestamp', 0]);
    await expect(store.admit('account')).rejects.toThrow(
      'Invalid quota Redis reply',
    );
    expect(client.eval).toHaveBeenCalledTimes(1);
  });

  it('can connect again immediately after an established socket times out', async () => {
    const replacement = { ...client, destroy: vi.fn() };
    createClient.mockReturnValueOnce(client).mockReturnValueOnce(replacement);
    client.eval.mockResolvedValue([1, 99, 3_600_000, 0]);

    await store.admit('account');
    client.on.mock.calls[0][1](new SocketTimeoutError(500));

    expect(client.destroy).toHaveBeenCalledTimes(1);
    await expect(store.admit('account')).resolves.toMatchObject({
      admitted: true,
    });
    expect(createClient).toHaveBeenCalledTimes(2);
  });

  it.each(['deadline', 'shutdown'] as const)(
    'cleans up a connection that settles after %s cancellation',
    async (cancel) => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'performance'],
      });
      let finishConnect!: () => void;
      const delayedClient = {
        ...client,
        eval: vi.fn(),
        connect: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finishConnect = resolve;
            }),
        ),
        isOpen: true,
        destroy: vi.fn(() => {
          if (!delayedClient.isOpen) throw new Error('Client is closed');
          delayedClient.isOpen = false;
        }),
      };
      createClient.mockReturnValueOnce(delayedClient);

      const admission = store.admit('account');
      const result = expect(admission).rejects.toThrow(
        cancel === 'deadline' ? 'deadline exceeded' : 'connection closed',
      );
      await vi.dynamicImportSettled();
      expect(delayedClient.connect).toHaveBeenCalledTimes(1);

      if (cancel === 'deadline') {
        await vi.advanceTimersByTimeAsync(500);
        await result;
        await vi.advanceTimersByTimeAsync(1000);
        client.eval.mockResolvedValue([1, 99, 3_600_000, 0]);
        await expect(store.admit('account')).resolves.toEqual({
          admitted: true,
          remaining: 99,
        });
      } else {
        store.onModuleDestroy();
        await expect(store.admit('account')).rejects.toThrow('unavailable');
      }
      expect(delayedClient.destroy).not.toHaveBeenCalled();

      finishConnect();
      await vi.advanceTimersByTimeAsync(0);
      await result;
      expect(delayedClient.destroy).toHaveBeenCalledTimes(1);
      expect(delayedClient.eval).not.toHaveBeenCalled();
      if (cancel === 'deadline') {
        expect(client.destroy).not.toHaveBeenCalled();
        await expect(store.admit('account')).resolves.toMatchObject({
          admitted: true,
        });
        expect(createClient).toHaveBeenCalledTimes(2);
      }
    },
  );

  it('isolates a stalled snapshot and its cooldown from quota writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const reader = { ...client, eval: vi.fn(), destroy: vi.fn() };
    createClient.mockReturnValueOnce(client).mockReturnValueOnce(reader);
    client.eval.mockResolvedValue([1, 99, 3_600_000, 0]);
    await store.admit('account');
    reader.eval.mockImplementation(() => new Promise(() => {}));

    const stalled = store.snapshot(['account']);
    const timedOut = expect(stalled).rejects.toThrow('deadline exceeded');
    await vi.dynamicImportSettled();
    expect(reader.eval).toHaveBeenCalledTimes(1);
    await expect(store.admit('account')).resolves.toMatchObject({
      admitted: true,
    });
    await vi.advanceTimersByTimeAsync(500);
    await timedOut;
    expect(reader.destroy).toHaveBeenCalledTimes(1);
    expect(client.destroy).not.toHaveBeenCalled();
    await expect(store.snapshot(['account'])).rejects.toThrow('unavailable');
    client.eval.mockResolvedValueOnce('applied');
    await expect(
      store.resetUsage('account', 'operation', 3_600_000),
    ).resolves.toBe('applied');
    await expect(store.admit('account')).resolves.toMatchObject({
      admitted: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const replacement = {
      ...reader,
      eval: vi
        .fn()
        .mockResolvedValue([3_600_000, 1, 1, 0, 100, 0, version, version]),
      destroy: vi.fn(),
    };
    createClient.mockReturnValueOnce(replacement);
    await expect(store.snapshot(['account'])).resolves.toEqual({
      windowEnd: 3_600_000,
      sampledAt: 1,
      used: [1],
      bonus: [0],
      base: [100],
      pause: [0],
      baseVersions: [version],
      pauseVersions: [version],
    });
    store.onModuleDestroy();
    expect(replacement.destroy).toHaveBeenCalledTimes(1);
    expect(client.destroy).toHaveBeenCalledTimes(1);
  });

  it('bounds a stalled command and does not replay the ambiguous charge', async () => {
    vi.useFakeTimers();
    const started = new Promise<void>((resolve) => {
      client.eval.mockImplementation(() => {
        resolve();
        return new Promise(() => {});
      });
    });

    const admission = store.admit('account');
    const result = expect(admission).rejects.toThrow('deadline exceeded');
    await started;
    await vi.advanceTimersByTimeAsync(500);
    await result;
    await expect(store.admit('account')).rejects.toThrow('unavailable');
    expect(client.eval).toHaveBeenCalledTimes(1);
    expect(client.destroy).toHaveBeenCalledTimes(1);
  });
  it('distinguishes a reset that could not be dispatched from an ambiguous command failure', async () => {
    client.connect.mockRejectedValueOnce(new Error('connection refused'));
    await expect(
      store.resetUsage('account', 'operation', 3_600_000),
    ).resolves.toBe('not_applied');
    expect(client.eval).not.toHaveBeenCalled();

    const availableStore = new RedisQuotaStore();
    try {
      client.eval.mockRejectedValueOnce(new Error('connection lost'));
      await expect(
        availableStore.resetUsage('account', 'operation', 3_600_000),
      ).rejects.toThrow('connection lost');
    } finally {
      availableStore.onModuleDestroy();
    }
  });
});
