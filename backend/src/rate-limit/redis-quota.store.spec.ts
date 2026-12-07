import { SocketTimeoutError } from '@redis/client';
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
