import { createClient, type RedisClientType } from '@redis/client';
import { randomUUID } from 'node:crypto';
import {
  ADMIT_QUOTA_SCRIPT,
  quotaKey,
} from '../../src/rate-limit/admit-quota.script.js';
import { RedisQuotaStore } from '../../src/rate-limit/redis-quota.store.js';
import {
  RESET_QUOTA_SCRIPT,
  resetReceiptKey,
} from '../../src/rate-limit/reset-quota.script.js';
import { quotaTestRedisUrl } from '../fixtures/quota-test-redis.js';

const hour = 3_600_000;

describe('Redis quota admission', () => {
  const stores = [new RedisQuotaStore(), new RedisQuotaStore()];
  const accounts = [randomUUID(), randomUUID(), randomUUID()];
  const resetAccounts = Array.from({ length: 3 }, () => randomUUID());
  const resetOperations = Array.from({ length: 4 }, () => randomUUID());
  const snapshotAccounts = Array.from({ length: 4 }, () => randomUUID());
  const snapshotOperation = randomUUID();
  let redis: RedisClientType;

  beforeAll(async () => {
    const url = quotaTestRedisUrl();
    vi.stubEnv('REDIS_URL', url);
    redis = createClient({
      url,
      socket: { connectTimeout: 500, reconnectStrategy: false },
    });
    redis.on('error', () => {});
    await redis.connect();
  });

  afterAll(async () => {
    for (const store of stores) store.onModuleDestroy();
    try {
      if (redis?.isReady)
        await redis.del([
          ...[...accounts, ...resetAccounts, ...snapshotAccounts].map(quotaKey),
          ...[...resetOperations, snapshotOperation].map(resetReceiptKey),
        ]);
    } finally {
      if (redis?.isOpen) redis.destroy();
      vi.unstubAllEnvs();
    }
  });

  it('reads an atomic, read-only snapshot of fresh, used, reset and stale counters', async () => {
    const [absent, used, reset, stale] = snapshotAccounts;
    for (let attempt = 0; ; attempt++) {
      const windowEnd = await stores[0].currentWindowEnd();
      try {
        await stores[0].admit(used);
        await stores[1].admit(reset);
        await redis.set(quotaKey(stale), windowEnd - hour + ':99');
        expect(await stores[1].snapshot(snapshotAccounts)).toEqual({
          windowEnd,
          sampledAt: expect.any(Number),
          used: [0, 1, 1, 0],
        });
        expect(
          await stores[0].resetUsage(reset, snapshotOperation, windowEnd),
        ).toBe('applied');
        expect(await stores[1].snapshot(snapshotAccounts)).toEqual({
          windowEnd,
          sampledAt: expect.any(Number),
          used: [0, 1, 0, 0],
        });
        expect(await redis.mGet(snapshotAccounts.map(quotaKey))).toEqual([
          null,
          windowEnd + ':1',
          windowEnd + ':0',
          windowEnd - hour + ':99',
        ]);
        expect(await redis.pExpireTime(quotaKey(used))).toBe(windowEnd);
        expect(await redis.pExpireTime(quotaKey(reset))).toBe(windowEnd);
        await redis.set(quotaKey(absent), 'invalid');
        await expect(stores[0].snapshot(snapshotAccounts)).rejects.toThrow(
          'Invalid quota state',
        );
        return;
      } catch (error) {
        if (attempt > 0 || (await stores[0].currentWindowEnd()) === windowEnd) {
          throw error;
        }
        await redis.del([
          ...snapshotAccounts.map(quotaKey),
          resetReceiptKey(snapshotOperation),
        ]);
      }
    }
  });

  it('uses Redis time, shares counters and expires them at the absolute hour boundary', async () => {
    const [account, other] = accounts;
    const time = await redis.sendCommand<string[]>(['TIME']);
    const now = Number(time[0]) * 1000;
    const boundary = (Math.floor(now / hour) + 1) * hour;
    expect(boundary - now).toBeGreaterThan(5000);

    const admissions = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        stores[index % 2].admit(account),
      ),
    );
    expect(admissions).toEqual(
      expect.arrayContaining([{ admitted: true, remaining: 0 }]),
    );
    expect(admissions.every((decision) => decision.admitted)).toBe(true);
    const original = await redis.get(quotaKey(account));
    expect(original).toBe(`${boundary}:100`);
    expect(await redis.pExpireTime(quotaKey(account))).toBe(boundary);
    expect(await stores[1].admit(account)).toEqual({
      admitted: false,
      retryAt: boundary,
      retryAfter: expect.any(Number),
    });
    expect(await redis.get(quotaKey(account))).toBe(original);
    expect(await redis.pExpireTime(quotaKey(account))).toBe(boundary);
    expect(await stores[1].admit(other)).toEqual({
      admitted: true,
      remaining: 99,
    });
  });

  it('rounds retry seconds up and admits at exactly the next UTC boundary', async () => {
    const key = quotaKey(accounts[2]);
    // Use a future boundary so Redis wall-clock expiration cannot race this fixture.
    const [seconds] = await redis.sendCommand<string[]>(['TIME']);
    const boundary = (Math.floor((Number(seconds) * 1000) / hour) + 2) * hour;
    const evalAt = (ms: number) =>
      redis.eval(
        ADMIT_QUOTA_SCRIPT.replace("redis.call('TIME')", '{ARGV[2], ARGV[3]}'),
        {
          keys: [key],
          arguments: [
            '1',
            String(Math.floor(ms / 1000)),
            String((ms % 1000) * 1000),
          ],
        },
      );

    expect(await evalAt(boundary - 1001)).toEqual([1, 0, boundary, 0]);
    expect(await evalAt(boundary - 1001)).toEqual([0, 0, boundary, 2]);
    expect(await evalAt(boundary - 1)).toEqual([0, 0, boundary, 1]);
    expect(await redis.pExpireTime(key)).toBe(boundary);
    expect(await evalAt(boundary)).toEqual([1, 0, boundary + hour, 0]);
    expect(await redis.pExpireTime(key)).toBe(boundary + hour);
  });
  it('resets charged usage only, preserves expiry, and deduplicates after later admission', async () => {
    const [account, unused] = resetAccounts;
    const [operation, noop] = resetOperations;
    const windowEnd = await stores[0].currentWindowEnd();
    await stores[0].admit(account);
    await stores[1].admit(account);
    expect(await redis.pExpireTime(quotaKey(account))).toBe(windowEnd);
    expect(await stores[0].resetUsage(account, operation, windowEnd)).toBe(
      'applied',
    );
    expect(await redis.get(quotaKey(account))).toBe(`${windowEnd}:0`);
    expect(await redis.pExpireTime(quotaKey(account))).toBe(windowEnd);
    expect(await stores[1].admit(account)).toEqual({
      admitted: true,
      remaining: 99,
    });
    expect(await stores[1].resetUsage(account, operation, windowEnd)).toBe(
      'applied',
    );
    expect(await redis.get(quotaKey(account))).toBe(`${windowEnd}:1`);

    expect(await stores[0].resetUsage(unused, noop, windowEnd)).toBe('applied');
    expect(await redis.exists(quotaKey(unused))).toBe(0);
    expect(await redis.pTTL(resetReceiptKey(noop))).toBeGreaterThan(hour);
  });

  it('checks original receipts across the boundary and records a proven late attempt', async () => {
    const account = resetAccounts[2];
    const [original, overdue] = resetOperations.slice(2);
    const boundary = (await stores[0].currentWindowEnd()) + hour;
    const key = quotaKey(account);
    const evalAt = (
      ms: number,
      operation: string,
      command: 'apply' | 'inspect',
    ) =>
      redis.eval(
        RESET_QUOTA_SCRIPT.replace("redis.call('TIME')", '{ARGV[4], ARGV[5]}'),
        {
          keys: [key, resetReceiptKey(operation)],
          arguments: [
            account,
            String(boundary),
            command,
            String(Math.floor(ms / 1000)),
            String((ms % 1000) * 1000),
          ],
        },
      );
    await redis.set(key, `${boundary}:34`, { PXAT: boundary });
    expect(await evalAt(boundary - 1, original, 'apply')).toBe('applied');
    await redis.set(key, `${boundary + hour}:12`, { PXAT: boundary + hour });
    expect(await evalAt(boundary, original, 'inspect')).toBe('applied');
    expect(await evalAt(boundary, original, 'apply')).toBe('applied');
    expect(await evalAt(boundary, overdue, 'inspect')).toBeNull();
    expect(await evalAt(boundary, overdue, 'apply')).toBe('expired');
    expect(await evalAt(boundary, overdue, 'inspect')).toBe('expired');
    expect(await redis.get(key)).toBe(`${boundary + hour}:12`);
  });
});
