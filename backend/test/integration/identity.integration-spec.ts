import { randomUUID } from 'node:crypto';
import { AdminOperationStore } from '../../src/admin/admin-operation.store.js';
import { ZERO_POLICY_VERSION } from '../../src/rate-limit/quota-policy.script.js';
import { QUOTA_STORE } from '../../src/rate-limit/quota-store.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module.js';
import { databaseOptions } from '../../src/database/database.options.js';
import { seedDemoAccounts } from '../../src/database/demo-accounts.js';
import { Account } from '../../src/identity/account.entity.js';
import { Session } from '../../src/identity/session.entity.js';

describe('PostgreSQL identity', () => {
  const password = 'integration fixture password';
  const environment = {
    DEMO_ADMIN_PASSWORD: 'integration admin fixture',
    DEMO_USER1_PASSWORD: password,
    DEMO_USER2_PASSWORD: 'integration second user fixture',
  };
  let database: DataSource;
  const apps: INestApplication<App>[] = [];

  async function createApp() {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(QUOTA_STORE)
      .useValue({ admit: async () => ({ admitted: true, remaining: 99 }) })
      .compile();
    const app = module.createNestApplication<INestApplication<App>>();
    apps.push(app);
    await app.init();
    return request(app.getHttpServer());
  }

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
        'Set TEST_POSTGRES_PORT to the published port of the isolated identity test database.',
      );
    }
    vi.stubEnv('POSTGRES_HOST', '127.0.0.1');
    vi.stubEnv('POSTGRES_PORT', port);
    vi.stubEnv('POSTGRES_DB', 'identity_test');
    vi.stubEnv('POSTGRES_USER', 'identity_test');
    vi.stubEnv('POSTGRES_PASSWORD', 'identity-test-only');
    vi.stubEnv('SESSION_ALLOW_HTTP', undefined);
    vi.stubEnv('SESSION_ORIGIN', 'https://identity.example.test');

    database = await new DataSource(databaseOptions()).initialize();
    await database.runMigrations();
    expect(await database.runMigrations()).toEqual([]);
    await seedDemoAccounts(database, environment);
  });

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    if (database?.isInitialized) await database.destroy();
    vi.unstubAllEnvs();
  });

  it('checks the actual identity schema and recovers once it is usable', async () => {
    const server = await createApp();
    await server.get('/ready').expect(200, { status: 'ok' });
    await database.query(
      'ALTER TABLE sessions RENAME COLUMN metadata TO hidden_metadata',
    );
    try {
      await server.get('/ready').expect(503, { status: 'unavailable' });
      await server.get('/').expect(200);
    } finally {
      await database.query(
        'ALTER TABLE sessions RENAME COLUMN hidden_metadata TO metadata',
      );
    }
    await server.get('/ready').expect(200, { status: 'ok' });
  });

  it('retains the three account IDs, roles and hashes on a second explicit seed', async () => {
    const accounts = database.getRepository(Account);
    const before = await accounts.find({ order: { email: 'ASC' } });
    expect(before.map(({ email, role }) => [email, role])).toEqual([
      ['admin@example.test', 'admin'],
      ['user1@example.test', 'user'],
      ['user2@example.test', 'user'],
    ]);
    expect(
      before.every(({ passwordHash }) => passwordHash.startsWith('$scrypt$')),
    ).toBe(true);
    await seedDemoAccounts(database, {
      ...environment,
      DEMO_USER1_PASSWORD: 'changed fixture password',
    });
    expect(await accounts.find({ order: { email: 'ASC' } })).toEqual(before);
  });

  it('shares sessions across API instances, checks fresh roles, and enforces revocation and expiry', async () => {
    const first = await createApp();
    const second = await createApp();
    expect(apps[0].get(getDataSourceToken())).not.toBe(
      apps[1].get(getDataSourceToken()),
    );
    const signIn = () =>
      first
        .post('/auth/sign-in')
        .send({ email: 'user1@example.test', password })
        .expect(200);
    const response = await signIn();
    const setCookie = response.get('Set-Cookie')?.[0] ?? '';
    expect(setCookie).toMatch(
      /^__Host-sid=.+; HttpOnly; Secure; SameSite=Lax$/,
    );
    const cookie = setCookie.split(';')[0];
    const account = await database
      .getRepository(Account)
      .findOneByOrFail({ email: 'user1@example.test' });
    const sessions = database.getRepository(Session);
    const stored = await sessions.findOneByOrFail({ userId: account.id });
    const token = cookie.slice('__Host-sid='.length);
    expect(stored.id).toBe(
      createHash('sha256').update(token).digest('base64url'),
    );

    await second
      .get('/limited')
      .set('Cookie', cookie)
      .expect(200, { userId: account.id });
    await second.get('/admin/check').set('Cookie', cookie).expect(403);
    const accounts = database.getRepository(Account);
    await accounts.update(account.id, { role: 'admin' });
    try {
      await second.get('/admin/check').set('Cookie', cookie).expect(200);
    } finally {
      await accounts.update(account.id, { role: 'user' });
    }
    await second.post('/auth/sign-out').set('Cookie', cookie).expect(204);
    await first.get('/auth/me').set('Cookie', cookie).expect(401);
    expect(await sessions.findOneBy({ id: stored.id })).toBeNull();

    const expiredCookie =
      (await signIn()).get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
    await sessions.update({ userId: account.id }, { expiresAt: new Date(0) });
    await second.get('/auth/me').set('Cookie', expiredCookie).expect(401);
  });
  it('keeps one immutable intent and records an outcome once under concurrent writes', async () => {
    const accounts = database.getRepository(Account);
    const actor = await accounts.findOneByOrFail({ role: 'admin' });
    const target = await accounts.findOneByOrFail({
      email: 'user1@example.test',
    });
    const windowEnd = new Date('2026-12-07T01:00:00.000Z');
    const intent = {
      actorId: actor.id,
      targetId: target.id,
      operationId: randomUUID(),
      windowEnd: windowEnd.toISOString(),
    };
    const audit = new AdminOperationStore(database);
    try {
      const winners = (
        await Promise.all(Array.from({ length: 8 }, () => audit.insert(intent)))
      ).filter(Boolean);
      expect(winners).toHaveLength(1);
      expect(winners[0]).toMatchObject({
        ...intent,
        outcome: 'pending',
        windowEnd,
      });
      expect(await audit.insert({ ...intent, targetId: actor.id })).toBeNull();
      await expect(
        audit.insert({
          ...intent,
          operationId: randomUUID(),
          windowEnd: '2026-12-07T01:01:00.000Z',
        }),
      ).rejects.toMatchObject({ constraint: 'admin_operations_window_hour' });
      const resolved = await Promise.all([
        audit.resolve(intent.operationId, 'applied'),
        audit.resolve(intent.operationId, 'applied'),
      ]);
      expect(resolved[0]).toEqual(resolved[1]);
      expect(resolved[0]).toMatchObject({
        ...intent,
        outcome: 'applied',
        windowEnd,
      });
      await expect(
        audit.resolve(intent.operationId, 'expired'),
      ).rejects.toThrow();
      expect(await audit.find(intent.operationId)).toEqual(resolved[0]);
    } finally {
      await database.query(
        'DELETE FROM admin_operations WHERE operation_id = $1',
        [intent.operationId],
      );
    }
  });
  it('rejects malformed grant, reset and pause audit rows at the database boundary', async () => {
    const accounts = database.getRepository(Account);
    const actor = await accounts.findOneByOrFail({ role: 'admin' });
    const operationId = randomUUID();
    const insert = (
      action: string,
      amount: number | null,
      outcome = 'pending',
    ) =>
      database.query(
        `INSERT INTO admin_operations
         (operation_id, actor_id, target_id, action, window_end, amount, outcome, resolved_at)
       VALUES ($1, $2, $2, $3, '2026-12-07T01:00:00.000Z', $4, $5,
         CASE WHEN $5 = 'pending' THEN NULL ELSE now() END)`,
        [operationId, actor.id, action, amount, outcome],
      );
    try {
      for (const amount of [null, 0, -1, 1_000_001]) {
        await expect(
          insert('add_extra_requests', amount),
        ).rejects.toMatchObject({
          constraint: 'admin_operations_payload_check',
        });
      }
      await expect(insert('reset_usage', 1)).rejects.toMatchObject({
        constraint: 'admin_operations_payload_check',
      });
      await expect(
        insert('reset_usage', null, 'cap_exceeded'),
      ).rejects.toMatchObject({
        constraint: 'admin_operations_payload_check',
      });
      const audit = new AdminOperationStore(database);
      for (const milliseconds of [-1, 0, 1]) {
        const pausedUntil = new Date(milliseconds);
        await expect(
          audit.insert({
            operationId,
            actorId: actor.id,
            targetId: actor.id,
            action: 'pause_throttling',
            expectedVersion: ZERO_POLICY_VERSION,
            pause: { mode: 'until', until: pausedUntil.toISOString() },
            pausedUntil,
          }),
        ).rejects.toMatchObject({
          constraint: 'admin_operations_payload_check',
        });
      }
      expect(await audit.find(operationId)).toBeNull();
      await insert('add_extra_requests', 1_000_000, 'cap_exceeded');
      await expect(
        new AdminOperationStore(database).find(operationId, actor.id),
      ).resolves.toMatchObject({
        action: 'add_extra_requests',
        amount: 1_000_000,
        outcome: 'cap_exceeded',
      });
    } finally {
      await database.query(
        'DELETE FROM admin_operations WHERE operation_id = $1',
        [operationId],
      );
    }
  });
});
