import { AdminOperationStore } from '../src/admin/admin-operation.store.js';
import { RedisQuotaStore } from '../src/rate-limit/redis-quota.store.js';
import { resetReceiptKey } from '../src/rate-limit/reset-quota.script.js';
import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createClient, type RedisClientType } from '@redis/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { databaseOptions } from '../src/database/database.options.js';
import { Account } from '../src/identity/account.entity.js';
import { IdentityController } from '../src/identity/identity.controller.js';
import { quotaKey } from '../src/rate-limit/admit-quota.script.js';
import { QUOTA_STORE, type QuotaStore } from '../src/rate-limit/quota-store.js';
import { quotaTestRedisUrl } from './fixtures/quota-test-redis.js';

describe('Shared account quota over HTTP', () => {
  const password = 'quota fixture password';
  const accounts = (['user', 'user', 'admin', 'user'] as const).map((role) => {
    const id = randomUUID();
    return { id, email: `${id}@example.test`, role };
  });
  const resetIds = [randomUUID(), randomUUID(), randomUUID()];
  const apps: INestApplication<App>[] = [];
  let database: DataSource;
  let redis: RedisClientType;

  beforeAll(async () => {
    const port = process.env.TEST_POSTGRES_PORT;
    if (
      !port ||
      !/^\d+$/.test(port) ||
      Number(port) <= 1024 ||
      Number(port) > 65535 ||
      Number(port) === 5432
    ) {
      throw new Error(
        'Set TEST_POSTGRES_PORT to the published loopback port of the isolated test database.',
      );
    }
    const url = quotaTestRedisUrl();
    vi.stubEnv('POSTGRES_HOST', '127.0.0.1');
    vi.stubEnv('POSTGRES_PORT', port);
    vi.stubEnv('POSTGRES_DB', 'identity_test');
    vi.stubEnv('POSTGRES_USER', 'identity_test');
    vi.stubEnv('POSTGRES_PASSWORD', 'identity-test-only');
    vi.stubEnv('SESSION_ALLOW_HTTP', undefined);
    vi.stubEnv('SESSION_ORIGIN', 'https://quota.example.test');
    vi.stubEnv('REDIS_URL', url);

    redis = createClient({
      url,
      socket: { connectTimeout: 500, reconnectStrategy: false },
    });
    redis.on('error', () => {});
    await redis.connect();
    database = await new DataSource(databaseOptions()).initialize();
    await database.runMigrations();
    const passwordHash = await new PasswordHasher().hash(password);
    await database
      .getRepository(Account)
      .insert(accounts.map((account) => ({ ...account, passwordHash })));
  });

  afterAll(async () => {
    try {
      await Promise.all(apps.map((app) => app.close()));
      if (database?.isInitialized) {
        try {
          await database.query(
            'DELETE FROM admin_operations WHERE operation_id = ANY($1::uuid[])',
            [resetIds],
          );
          await database
            .getRepository(Account)
            .delete(accounts.map(({ id }) => id));
        } finally {
          await database.destroy();
        }
      }
      if (redis?.isReady)
        await redis.del([
          ...accounts.map(({ id }) => quotaKey(id)),
          ...resetIds.map(resetReceiptKey),
        ]);
    } finally {
      if (redis?.isOpen) redis.destroy();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  async function createApp() {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication<INestApplication<App>>();
    apps.push(app);
    await app.listen(0, '127.0.0.1');
    return request(app.getHttpServer());
  }

  it('admits exactly 100 of 150 requests across two instances and isolates a second account', async () => {
    const prototype = IdentityController.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'limited')
      ?.value as IdentityController['limited'];
    const handler = vi.spyOn(prototype, 'limited');
    // Nest discovers the handler on the prototype and reads route/auth metadata from the function.
    for (const key of Reflect.getOwnMetadataKeys(original)) {
      Reflect.defineMetadata(
        key,
        Reflect.getOwnMetadata(key, original),
        handler,
      );
    }

    const servers = [await createApp(), await createApp()];
    const stores = apps.map((app) => app.get<QuotaStore>(QUOTA_STORE));
    expect(new Set(stores).size).toBe(2);
    const signIn = async (email: string) => {
      const response = await servers[0]
        .post('/auth/sign-in')
        .send({ email, password })
        .expect(200);
      const cookie = response.get('Set-Cookie')?.[0]?.split(';')[0];
      expect(cookie).toMatch(/^__Host-sid=/);
      return cookie!;
    };
    const [first, second] = accounts;
    const cookie = await signIn(first.email);
    const secondCookie = await signIn(second.email);

    const [seconds] = await redis.sendCommand<string[]>(['TIME']);
    const secondsLeft = 3600 - (Number(seconds) % 3600);
    expect(
      secondsLeft,
      'Run the concurrency batch with at least 30 seconds left in the Redis UTC hour',
    ).toBeGreaterThan(30);

    const responses = await Promise.all(
      Array.from({ length: 150 }, (_, index) =>
        servers[index % 2].get('/limited').set('Cookie', cookie),
      ),
    );
    const successes = responses.filter(({ status }) => status === 200);
    const denials = responses.filter(({ status }) => status === 429);
    expect(successes).toHaveLength(100);
    expect(denials).toHaveLength(50);
    expect(handler).toHaveBeenCalledTimes(100);
    expect(new Set(handler.mock.contexts).size).toBe(2);
    expect(
      successes
        .map((response) => Number(response.get('x-count') ?? NaN))
        .sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 100 }, (_, remaining) => remaining));
    for (const response of denials) {
      expect(response.get('Retry-After')).toMatch(/^\d+$/);
      expect(response.body.retryAt).toBe(
        new Date((Number(seconds) + secondsLeft) * 1000).toISOString(),
      );
    }
    await servers[1].get('/auth/me').set('Cookie', cookie).expect(200);
    await servers[1].get('/admin/check').set('Cookie', cookie).expect(403);
    await servers[1]
      .get('/limited')
      .set('Cookie', secondCookie)
      .expect(200, { userId: second.id })
      .expect('x-count', '99');
    expect(handler).toHaveBeenCalledTimes(101);
  });
  it('reconciles an unrecorded live reset across apps without clearing later charges', async () => {
    const [target, , admin, freshTarget] = accounts;
    const [operationId, lostReceiptOperationId, concurrentOperationId] =
      resetIds;
    const [first, second] = [await createApp(), await createApp()];
    const signIn = async (email: string) => {
      const response = await first
        .post('/auth/sign-in')
        .send({ email, password })
        .expect(200);
      return response.get('Set-Cookie')![0].split(';')[0];
    };
    const adminCookie = await signIn(admin.email);
    const userCookie = await signIn(target.email);
    const [firstApp] = apps.slice(-2);
    const audit = firstApp.get(AdminOperationStore);
    const redisStore = firstApp.get<RedisQuotaStore>(QUOTA_STORE);
    const [seconds] = await redis.sendCommand<string[]>(['TIME']);
    expect(3600 - (Number(seconds) % 3600)).toBeGreaterThan(30);
    const windowEnd = await redisStore.currentWindowEnd();
    const windowIntent = new Date(windowEnd).toISOString();
    await first
      .get('/admin/quota-window')
      .set('Cookie', adminCookie)
      .expect(200, { windowEnd: windowIntent });
    await redis.set(quotaKey(target.id), `${windowEnd}:34`, {
      PXAT: windowEnd,
    });
    const reset = (
      server: typeof first,
      id = operationId,
      account = target.id,
    ) =>
      server
        .post(`/admin/accounts/${account}/reset-usage`)
        .set('X-Expected-Admin-Id', admin.id)
        .set('Cookie', adminCookie)
        .send({ operationId: id, windowEnd: windowIntent });

    const record = vi
      .spyOn(audit, 'resolve')
      .mockRejectedValue(new Error('simulated SQL error'));
    try {
      await reset(first).expect(202);
      expect(record).toHaveBeenCalledTimes(3);
      await first
        .get(`/admin/operations/${operationId}`)
        .set('X-Expected-Admin-Id', admin.id)
        .set('Cookie', adminCookie)
        .expect(200)
        .expect(({ body }) => expect(body.outcome).toBe('pending'));
    } finally {
      record.mockRestore();
    }
    await second
      .get('/limited')
      .set('Cookie', userCookie)
      .expect(200)
      .expect('x-count', '99');
    for (const server of [second, first]) {
      await reset(server)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            operationId,
            actorId: admin.id,
            targetId: target.id,
            outcome: 'applied',
            windowEnd: new Date(windowEnd).toISOString(),
          });
        });
    }
    await reset(second, operationId, freshTarget.id).expect(409);
    expect(await redis.get(quotaKey(target.id))).toBe(`${windowEnd}:1`);
    expect(await redis.pExpireTime(quotaKey(target.id))).toBe(windowEnd);

    const failRecord = vi
      .spyOn(audit, 'resolve')
      .mockRejectedValue(new Error('simulated SQL error'));
    try {
      await reset(first, lostReceiptOperationId).expect(202);
    } finally {
      failRecord.mockRestore();
    }
    await redis.del(resetReceiptKey(lostReceiptOperationId));
    await second
      .get('/limited')
      .set('Cookie', userCookie)
      .expect(200)
      .expect('x-count', '99');
    await reset(second, lostReceiptOperationId).expect(202);
    expect(await redis.get(quotaKey(target.id))).toBe(`${windowEnd}:1`);

    const freshQuotaKey = quotaKey(freshTarget.id);
    expect(await redis.exists(freshQuotaKey)).toBe(0);
    const [concurrentFirst, concurrentSecond] = await Promise.all([
      reset(first, concurrentOperationId, freshTarget.id),
      reset(second, concurrentOperationId, freshTarget.id),
    ]);
    const results = [concurrentFirst, concurrentSecond];
    expect(results.some(({ status }) => status === 200)).toBe(true);
    for (const result of results) {
      expect([200, 202]).toContain(result.status);
      expect(result.body).toMatchObject({
        operationId: concurrentOperationId,
        actorId: admin.id,
        targetId: freshTarget.id,
        windowEnd: new Date(windowEnd).toISOString(),
      });
    }
    await reset(second, concurrentOperationId, freshTarget.id).expect(200);
    expect(await redis.exists(freshQuotaKey)).toBe(0);
  });
});
