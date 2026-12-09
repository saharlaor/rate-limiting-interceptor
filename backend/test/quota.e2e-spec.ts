import {
  overrideUnresolvedPolicy,
  restoreQuotaPolicy,
} from '../src/admin/restore-quota-policy.js';
import {
  policyKey,
  ZERO_POLICY_VERSION,
} from '../src/rate-limit/quota-policy.script.js';
import { ResetUsageService } from '../src/admin/reset-usage.service.js';
import type { PolicyIntent } from '../src/rate-limit/quota-policy.js';
import { AdminOperationStore } from '../src/admin/admin-operation.store.js';
import { RedisQuotaStore } from '../src/rate-limit/redis-quota.store.js';
import { grantReceiptKey } from '../src/rate-limit/grant-quota.script.js';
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
import { bonusKey, quotaKey } from '../src/rate-limit/admit-quota.script.js';
import { QUOTA_STORE, type QuotaStore } from '../src/rate-limit/quota-store.js';
import { quotaTestRedisUrl } from './fixtures/quota-test-redis.js';

describe('Shared account quota over HTTP', () => {
  const password = 'quota fixture password';
  const accounts = (['user', 'user', 'admin', 'user', 'admin'] as const).map(
    (role) => {
      const id = randomUUID();
      return { id, email: `${id}@example.test`, role };
    },
  );
  const resetIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const policyIds = Array.from({ length: 8 }, () => randomUUID());
  const grantIds = [randomUUID(), randomUUID(), randomUUID()];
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
            [[...resetIds, ...grantIds, ...policyIds]],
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
          ...accounts.flatMap(({ id }) => [
            quotaKey(id),
            bonusKey(id),
            policyKey(id),
          ]),
          ...grantIds.map(grantReceiptKey),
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

  it('restores durable policy and fences after isolated Redis policy loss without changing usage', async () => {
    const audit = new AdminOperationStore(database);
    const quota = new RedisQuotaStore();
    const [, , actor, target, another] = accounts;
    const identity = (index: number, targetId = target.id) => ({
      operationId: policyIds[index],
      actorId: actor.id,
      targetId,
      expectedVersion: ZERO_POLICY_VERSION,
    });
    async function reserve(
      intent: PolicyIntent,
      pausedUntil: Date | null = null,
    ) {
      const row = await audit.insert({ ...intent, pausedUntil });
      if (!row || !('policyVersion' in row))
        throw new Error('Policy reservation missing');
      return row;
    }
    try {
      const base = await reserve({
        ...identity(0),
        action: 'set_base_limit',
        baseLimit: 23,
      });
      const pause = await reserve({
        ...identity(1),
        action: 'pause_throttling',
        pause: { mode: 'indefinite' },
      });
      const resume = await reserve({
        ...identity(2),
        expectedVersion: pause.policyVersion,
        action: 'resume_throttling',
      });
      const expiry = new Date((await quota.decisionTime()) - 1);
      const expiredPause = await reserve(
        {
          ...identity(3, another.id),
          action: 'pause_throttling',
          pause: { mode: 'until', until: expiry.toISOString() },
        },
        expiry,
      );
      // The finite pause was previously confirmed and has since expired.
      await audit.resolve(expiredPause.operationId, 'applied');
      for (const record of [base, pause, resume]) {
        expect(await quota.policyOperation(record, 'apply')).toBe('applied');
        await audit.resolve(record.operationId, 'applied');
      }
      const unresolved = await reserve({
        ...identity(4),
        action: 'pause_throttling',
        pause: { mode: 'indefinite' },
      });
      await quota.admit(target.id);
      const usageBefore = await redis.get(quotaKey(target.id));
      await redis.del([policyKey(target.id), policyKey(another.id)]);
      await expect(restoreQuotaPolicy(audit, quota)).rejects.toThrow(
        unresolved.operationId,
      );
      expect(await redis.get(quotaKey(target.id))).toBe(usageBefore);
      const override = await overrideUnresolvedPolicy(
        audit,
        quota,
        unresolved.operationId,
        {
          ...identity(5),
          action: 'resume_throttling',
        },
      );
      expect(override.outcome).toBe('applied');
      expect(await audit.find(unresolved.operationId)).toMatchObject({
        outcome: 'pending',
      });
      await expect(restoreQuotaPolicy(audit, quota)).resolves.toBe(3);
      await expect(restoreQuotaPolicy(audit, quota)).resolves.toBe(3);
      expect(await quota.snapshot([target.id, another.id])).toMatchObject({
        used: [1, 0],
        base: [23, 100],
        pause: [0, 0],
      });
      expect(await quota.policyOperation(pause, 'restore')).toBe('superseded');
      expect(await quota.policyOperation(pause, 'apply')).toBe('superseded');
      const service = new ResetUsageService(audit, quota);
      const delayed = {
        ...identity(6),
        action: 'set_base_limit' as const,
        baseLimit: 99,
      };
      // This ID never reserved before the newer base change went live.
      expect(await service.changePolicy(delayed)).toMatchObject({
        outcome: 'superseded',
      });
      expect(await service.closePolicy(delayed)).toMatchObject({
        outcome: 'superseded',
      });
      const closed = {
        ...identity(7),
        action: 'pause_throttling' as const,
        pause: { mode: 'indefinite' as const },
      };
      expect(await service.closePolicy(closed)).toMatchObject({
        outcome: 'closed',
      });
      expect(await service.changePolicy(closed)).toMatchObject({
        outcome: 'closed',
      });
      expect(await redis.get(quotaKey(target.id))).toBe(usageBefore);
    } finally {
      quota.onModuleDestroy();
      await redis.del([
        quotaKey(target.id),
        policyKey(target.id),
        policyKey(another.id),
      ]);
    }
  });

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
  it('recovers a live grant across apps and shares the extra capacity without changing usage', async () => {
    const [, other, admin, target, otherAdmin] = accounts;
    const [operationId, capId, expiredId] = grantIds;
    const [first, second] = [await createApp(), await createApp()];
    async function signIn(email: string) {
      const response = await first
        .post('/auth/sign-in')
        .send({ email, password })
        .expect(200);
      return response.get('Set-Cookie')![0].split(';')[0];
    }
    const [adminCookie, otherAdminCookie, targetCookie, otherCookie] =
      await Promise.all(
        [admin, otherAdmin, target, other].map(({ email }) => signIn(email)),
      );
    const firstApp = apps[apps.length - 2];
    const audit = firstApp.get(AdminOperationStore);
    const quota = firstApp.get<RedisQuotaStore>(QUOTA_STORE);
    const [seconds] = await redis.sendCommand<string[]>(['TIME']);
    expect(3600 - (Number(seconds) % 3600)).toBeGreaterThan(30);
    const end = await quota.currentWindowEnd();
    const windowEnd = new Date(end).toISOString();
    await redis.set(quotaKey(target.id), end + ':100', { PXAT: end });
    await redis.del(quotaKey(other.id));
    const body = { operationId, windowEnd, amount: 2 };
    const grant = (server: typeof first, input = body) =>
      server
        .post('/admin/accounts/' + target.id + '/add-extra-requests')
        .set('X-Expected-Admin-Id', admin.id)
        .set('Cookie', adminCookie)
        .send(input)
        .expect('Cache-Control', 'no-store');
    const resolve = vi
      .spyOn(audit, 'resolve')
      .mockRejectedValue(new Error('simulated SQL error'));
    try {
      await grant(first).expect(202);
    } finally {
      resolve.mockRestore();
    }
    expect(await redis.get(quotaKey(target.id))).toBe(end + ':100');
    expect(await redis.get(bonusKey(target.id))).toBe(end + ':2');
    await second
      .get('/admin/operations/' + operationId)
      .set('X-Expected-Admin-Id', otherAdmin.id)
      .set('Cookie', otherAdminCookie)
      .expect(404);
    await grant(second, { ...body, amount: 3 }).expect(409);
    await grant(second)
      .expect(200)
      .expect(({ body: payload }) =>
        expect(payload).toMatchObject({
          ...body,
          action: 'add_extra_requests',
          outcome: 'applied',
        }),
      );
    const reset = (id: string) =>
      second
        .post('/admin/accounts/' + target.id + '/reset-usage')
        .set('X-Expected-Admin-Id', admin.id)
        .set('Cookie', adminCookie)
        .send({ operationId: id, windowEnd });
    await reset(operationId).expect(409);
    const cap = { ...body, operationId: capId, amount: 1_000_000 };
    for (const server of [first, second]) {
      await grant(server, cap)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            outcome: 'cap_exceeded',
            amount: cap.amount,
          }),
        );
    }
    await grant(second, {
      ...body,
      operationId: expiredId,
      windowEnd: new Date(end - 3_600_000).toISOString(),
    })
      .expect(409)
      .expect(({ body }) => expect(body.outcome).toBe('expired'));

    const admitted = await Promise.all(
      [first, second].map((server) =>
        server.get('/limited').set('Cookie', targetCookie).expect(200),
      ),
    );
    expect(
      admitted
        .map((response) => Number(response.get('x-count')))
        .sort((a, b) => a - b),
    ).toEqual([0, 1]);
    await first
      .get('/limited')
      .set('Cookie', targetCookie)
      .expect(429)
      .expect('Retry-After', /^\d+$/);
    await second
      .get('/limited')
      .set('Cookie', otherCookie)
      .expect(200)
      .expect('x-count', '99');
    await reset(resetIds[3]).expect(200);
    await grant(first, { ...body, operationId: resetIds[3] }).expect(409);
    await second
      .get('/admin/accounts')
      .set('X-Expected-Admin-Id', admin.id)
      .set('Cookie', adminCookie)
      .expect(200)
      .expect(({ body }) =>
        expect(body.accounts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: target.id,
              used: 0,
              bonus: 2,
              effectiveQuota: 102,
              remaining: 102,
            }),
            expect.objectContaining({
              id: other.id,
              used: 1,
              bonus: 0,
              effectiveQuota: 100,
              remaining: 99,
            }),
          ]),
        ),
      );
  });
});
