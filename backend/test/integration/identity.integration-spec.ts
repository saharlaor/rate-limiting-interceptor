import {
  ACTIVITY_RANGES,
  RequestActivityStore,
} from '../../src/activity/request-activity.store.js';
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

  async function createApp(decidedAt?: number) {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(QUOTA_STORE)
      .useValue({
        admit: async () => ({ admitted: true, remaining: 99, decidedAt }),
      })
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

  it('persists and pages quota activity, aggregates UTC windows and prunes strictly before the cutoff', async () => {
    const accounts = await database
      .getRepository(Account)
      .find({ order: { id: 'ASC' } });
    const [first, second] = accounts;
    const store = new RequestActivityStore(database);
    const resetId = randomUUID();
    const sampledAt = Date.UTC(2032, 0, 2, 1, 30);
    const hourStart = Date.UTC(2032, 0, 2, 1);
    const cutoff = sampledAt - ACTIVITY_RANGES.week;
    const event = (
      accountId: string,
      time: number,
      outcome: 'admitted' | 'bypassed' | 'rejected',
    ) =>
      store.insert({
        accountId,
        occurredAt: new Date(time),
        outcome,
        method: 'GET',
        routeTemplate: '/limited',
      });
    try {
      await event(first.id, cutoff - 1, 'admitted');
      await event(first.id, cutoff, 'admitted');
      await event(first.id, Date.UTC(2032, 0, 2) - 1, 'rejected');
      await event(second.id, Date.UTC(2032, 0, 2), 'rejected');
      await event(first.id, hourStart, 'admitted');
      await event(first.id, hourStart, 'rejected');
      await event(second.id, hourStart, 'bypassed');
      await event(first.id, sampledAt + 1, 'rejected');

      const audit = new AdminOperationStore(database);
      const resetWindowEnd = new Date(hourStart + ACTIVITY_RANGES.hour);
      await audit.insert({
        operationId: resetId,
        actorId: second.id,
        targetId: first.id,
        windowEnd: resetWindowEnd.toISOString(),
      });
      expect(await store.lastReset(first.id)).toBeNull();
      const applied = await audit.resolve(resetId, 'applied');
      expect(await store.lastReset(first.id)).toEqual({
        confirmedAt: applied.resolvedAt,
        windowEnd: resetWindowEnd,
      });

      expect(await store.latest([first.id], sampledAt)).toEqual(
        new Map([[first.id, new Date(hourStart)]]),
      );
      const firstPage = await store.history(first.id, sampledAt, 'hour', 1);
      expect(firstPage.events).toMatchObject([
        { method: 'GET', routeTemplate: '/limited' },
      ]);
      expect(firstPage.nextCursor).not.toBeNull();
      const secondPage = await store.history(
        first.id,
        sampledAt,
        'hour',
        1,
        firstPage.nextCursor ?? undefined,
      );
      expect(secondPage.events).toHaveLength(1);
      expect(secondPage.events[0].id).not.toBe(firstPage.events[0].id);
      expect(secondPage.nextCursor).toBeNull();

      expect(
        await store.analytics(sampledAt, resetWindowEnd.getTime()),
      ).toEqual({
        totalRegistered: accounts.length,
        rejected: 2,
        hourEvents: 3,
        activeIds: [first.id, second.id],
        topUsers: [
          { id: first.id, requests: 1 },
          { id: second.id, requests: 1 },
        ],
      });
      expect(await store.prune(new Date(cutoff))).toBe(1);
      const remaining = await store.history(first.id, sampledAt, 'week', 10);
      expect(remaining.events.at(-1)?.occurredAt).toEqual(new Date(cutoff));
    } finally {
      await database.query(
        'DELETE FROM quota_request_activity WHERE occurred_at BETWEEN $1 AND $2',
        [new Date(cutoff - 1), new Date(sampledAt + 1)],
      );
      await database.query(
        'DELETE FROM admin_operations WHERE operation_id = $1',
        [resetId],
      );
    }
  });

  it('times out blocked activity writes and reuses recorder slots without blocking admission', async () => {
    const decidedAt = Date.UTC(2032, 0, 3);
    const server = await createApp(decidedAt);
    const app = apps.at(-1)!;
    const signIn = await server
      .post('/auth/sign-in')
      .send({ email: 'user1@example.test', password })
      .expect(200);
    const cookie = signIn.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
    const limited = () =>
      server.get('/limited').set('Cookie', cookie).expect(200);
    const insert = vi.spyOn(app.get(RequestActivityStore), 'insert');
    const lock = database.createQueryRunner();
    const waiters = async () => {
      const [result] = await lock.query(
        "SELECT count(*)::int AS waiting FROM pg_locks WHERE relation = 'quota_request_activity'::regclass AND NOT granted",
      );
      return result.waiting;
    };
    try {
      await lock.startTransaction();
      await lock.query('LOCK TABLE quota_request_activity IN SHARE MODE');
      await Promise.all(Array.from({ length: 4 }, limited));
      await vi.waitFor(async () => expect(await waiters()).toBe(4));
      // All recorder slots are still occupied when this authenticated request succeeds.
      await limited();
      expect(await waiters()).toBe(4);
      expect(insert).toHaveBeenCalledTimes(4);
      const blocked = await Promise.allSettled(
        insert.mock.results.map(({ value }) => value),
      );
      expect(blocked).toEqual(
        Array.from({ length: 4 }, () =>
          expect.objectContaining({
            status: 'rejected',
            reason: expect.objectContaining({ code: '57014' }),
          }),
        ),
      );

      await lock.rollbackTransaction();
      await Promise.all(Array.from({ length: 4 }, limited));
      await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(8));
      await Promise.all(insert.mock.results.slice(4).map(({ value }) => value));
      const [result] = await database.query(
        'SELECT count(*)::int AS written FROM quota_request_activity WHERE occurred_at = $1',
        [new Date(decidedAt)],
      );
      expect(result.written).toBe(4);
    } finally {
      if (lock.isTransactionActive) await lock.rollbackTransaction();
      await lock.release();
      await Promise.allSettled(insert.mock.results.map(({ value }) => value));
      insert.mockRestore();
      await database.query(
        'DELETE FROM quota_request_activity WHERE occurred_at = $1',
        [new Date(decidedAt)],
      );
      await server.post('/auth/sign-out').set('Cookie', cookie).expect(204);
    }
  }, 10_000);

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
