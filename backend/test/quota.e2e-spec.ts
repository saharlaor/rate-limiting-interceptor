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
  const accounts = Array.from({ length: 2 }, () => {
    const id = randomUUID();
    return { id, email: `${id}@example.test`, role: 'user' as const };
  });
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
          await database
            .getRepository(Account)
            .delete(accounts.map(({ id }) => id));
        } finally {
          await database.destroy();
        }
      }
      if (redis?.isReady)
        await redis.del(accounts.map(({ id }) => quotaKey(id)));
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
});
