import { createClient, type RedisClientType } from '@redis/client';
import { randomUUID } from 'node:crypto';
import {
  ADMIT_QUOTA_SCRIPT,
  quotaKey,
} from '../../src/rate-limit/admit-quota.script.js';
import { RedisQuotaStore } from '../../src/rate-limit/redis-quota.store.js';
import { quotaTestRedisUrl } from '../fixtures/quota-test-redis.js';

const hour = 3_600_000;

describe('Redis quota admission', () => {
  const stores = [new RedisQuotaStore(), new RedisQuotaStore()];
  const accounts = [randomUUID(), randomUUID(), randomUUID()];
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
      if (redis?.isReady) await redis.del(accounts.map(quotaKey));
    } finally {
      if (redis?.isOpen) redis.destroy();
      vi.unstubAllEnvs();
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
});
