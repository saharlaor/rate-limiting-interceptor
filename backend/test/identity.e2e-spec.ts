import { ResetUsageService } from '../src/admin/reset-usage.service.js';
import { AdminOperationsModule } from '../src/admin/admin-operations.module.js';
import { AdminOperationStore } from '../src/admin/admin-operation.store.js';
import {
  QUOTA_STORE,
  type QuotaDecision,
} from '../src/rate-limit/quota-store.js';
import { RateLimitModule } from '../src/rate-limit/rate-limit.module.js';
import {
  AuthenticationStorage,
  InMemorySessionStore,
  PasswordHasher,
} from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { Account } from '../src/identity/account.entity.js';
import { IdentityModule } from '../src/identity/identity.module.js';
import { PostgresSessionStore } from '../src/identity/postgres-session.store.js';
import { Session } from '../src/identity/session.entity.js';

describe('Identity HTTP', () => {
  const password = 'a test-only password';
  const hasher = new PasswordHasher({ logN: 10 });
  const origin = 'http://localhost:8080';
  const user = {
    id: '00000000-0000-4000-8000-000000000011',
    email: 'user@example.test',
    role: 'user',
  };
  const admin = {
    id: '00000000-0000-4000-8000-000000000010',
    email: 'admin@example.test',
    role: 'admin',
  };
  const otherAdmin = {
    ...admin,
    id: '00000000-0000-4000-8000-000000000012',
    email: 'other@example.test',
  };
  const expectedAdmin = 'X-Expected-Admin-Id';
  let app: INestApplication<App>;
  const admit = vi.fn<(id: string) => Promise<QuotaDecision>>();
  const sessions = new InMemorySessionStore();
  const audit = {
    find: vi.fn<AdminOperationStore['find']>(),
    targetExists: vi.fn<AdminOperationStore['targetExists']>(),
    insert: vi.fn<AdminOperationStore['insert']>(),
    resolve: vi.fn<AdminOperationStore['resolve']>(),
  };
  const findAccounts = vi.fn();
  const snapshot = vi.fn();
  const currentWindowEnd = vi.fn<() => Promise<number>>();

  beforeAll(async () => {
    vi.stubEnv('SESSION_ORIGIN', origin);
    vi.stubEnv('SESSION_ALLOW_HTTP', 'true');
    const passwordHash = await hasher.hash(password);
    const accounts = [user, admin, otherAdmin];
    const module = await Test.createTestingModule({
      imports: [IdentityModule, RateLimitModule, AdminOperationsModule],
    })
      .overrideProvider(QUOTA_STORE)
      .useValue({
        admit,
        currentWindowEnd,
        snapshot,
        resetReceipt: async () => {
          throw new Error('quota unavailable');
        },
      })
      .overrideProvider(AdminOperationStore)
      .useValue(audit)
      .overrideProvider(getRepositoryToken(Account))
      .useValue({
        find: findAccounts,
        findOneBy: ({ email }: { email: string }) => {
          const account = accounts.find((entry) => entry.email === email);
          return account ? { ...account, passwordHash } : null;
        },
        findOne: ({ where }: { where: { id: string } }) =>
          accounts.find((entry) => entry.id === where.id) ?? null,
      })
      .overrideProvider(getRepositoryToken(Session))
      .useValue({})
      .overrideProvider(PostgresSessionStore)
      .useFactory({
        inject: [],
        factory: () => sessions,
      })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();
    // The production store registers itself in its constructor.
    module
      .get(AuthenticationStorage)
      .registerSource({ sessions: module.get(PostgresSessionStore) });
    app = module.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    admit.mockReset();
    admit.mockResolvedValue({ admitted: true, remaining: 99 });
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  function signIn(email: string) {
    return request(app.getHttpServer())
      .post('/auth/sign-in')
      .set('Host', 'localhost:8080')
      .set('Origin', origin)
      .send({ email, password });
  }

  it('validates sign-in and rejects anonymous access', async () => {
    await request(app.getHttpServer()).get('/auth/me').expect(401);
    await request(app.getHttpServer()).get('/limited').expect(401);
    await request(app.getHttpServer()).get('/admin/check').expect(401);
    await request(app.getHttpServer())
      .post('/auth/sign-in')
      .send({})
      .expect(400);
    await signIn('missing@example.test').expect(401);
  });

  it('issues an HttpOnly cookie, returns account identity, and revokes on sign-out', async () => {
    const response = await signIn(user.email).expect(200, user);
    const [cookie] = response.get('Set-Cookie') ?? [];
    expect(cookie).toMatch(
      /^sid=.+; Max-Age=.+; Path=\/; HttpOnly; SameSite=Lax$/,
    );
    const server = request(app.getHttpServer());
    await server.get('/auth/me').set('Cookie', cookie).expect(200, user);
    await server
      .get('/limited')
      .set('Cookie', cookie)
      .expect(200, { userId: user.id })
      .expect('x-count', '99');
    await server.get('/admin/check').set('Cookie', cookie).expect(403);
    expect(admit).toHaveBeenCalledExactlyOnceWith(user.id);
    await server
      .post('/auth/sign-out')
      .set('Host', 'localhost:8080')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .expect(204)
      .expect('Set-Cookie', /Max-Age=0/);
    await server.get('/auth/me').set('Cookie', cookie).expect(401);
  });

  it('keeps authenticated exemptions available during a quota outage', async () => {
    admit.mockRejectedValue(new Error('quota store unavailable'));
    const response = await signIn(user.email).expect(200);
    const cookie = response.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
    const server = request(app.getHttpServer());
    await server.get('/limited').set('Cookie', cookie).expect(503);
    await server.get('/auth/me').set('Cookie', cookie).expect(200, user);
    await server.get('/admin/check').set('Cookie', cookie).expect(403);
    expect(admit).toHaveBeenCalledExactlyOnceWith(user.id);
  });

  it('preserves the cookie on failed revocation and allows a successful retry', async () => {
    const response = await signIn(user.email).expect(200);
    const cookie = response.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
    const server = request(app.getHttpServer());
    const signOut = () => server.post('/auth/sign-out').set('Cookie', cookie);
    vi.spyOn(sessions, 'deleteSession').mockRejectedValueOnce(
      new Error('simulated persistence failure'),
    );

    const failure = await signOut().expect(503);
    expect(failure.get('Set-Cookie')).toBeUndefined();
    await server.get('/auth/me').set('Cookie', cookie).expect(200, user);
    await signOut()
      .expect(204)
      .expect('Set-Cookie', /Max-Age=0/);
    await server.get('/auth/me').set('Cookie', cookie).expect(401);
  });

  it('returns 204 without setting a cookie when no session cookie is sent', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/sign-out')
      .expect(204);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('allows admins and denies cookie writes from another origin', async () => {
    await request(app.getHttpServer())
      .post('/auth/sign-in')
      .set('Origin', 'http://other.example.test')
      .send({ email: admin.email, password })
      .expect(403);
    const response = await signIn(admin.email).expect(200);
    const [cookie] = response.get('Set-Cookie') ?? [];
    const server = request(app.getHttpServer());
    await server
      .post('/auth/sign-out')
      .set('Origin', 'http://other.example.test')
      .set('Cookie', cookie)
      .expect(403);
    await server
      .get('/admin/check')
      .set('Cookie', cookie)
      .expect(200, { role: 'admin' });
  });
  it('pages admin quota snapshots without charging or exposing account secrets', async () => {
    const list = (query = '') =>
      request(app.getHttpServer()).get('/admin/accounts' + query);
    const userResponse = await signIn(user.email).expect(200);
    const adminResponse = await signIn(admin.email).expect(200);
    const userCookie = userResponse.get('Set-Cookie')?.[0] ?? '';
    const adminCookie = adminResponse.get('Set-Cookie')?.[0] ?? '';
    const first = { ...admin, id: '00000000-0000-4000-8000-000000000001' };
    const second = { ...user, id: '00000000-0000-4000-8000-000000000002' };
    const windowEnd = '2026-12-08T12:00:00.000Z';
    findAccounts.mockReset();
    snapshot.mockReset();

    await list().expect('Cache-Control', 'no-store').expect(401);
    await list()
      .set('Cookie', userCookie)
      .expect('Cache-Control', 'no-store')
      .expect(403);
    await list().set('Cookie', adminCookie).expect(400);
    await list()
      .set('Cookie', adminCookie)
      .set(expectedAdmin, 'invalid')
      .expect(400);
    await list()
      .set('Cookie', adminCookie)
      .set(expectedAdmin, otherAdmin.id)
      .expect(403, {
        statusCode: 403,
        code: 'ADMIN_ID_MISMATCH',
        message: 'Authenticated admin does not match expected admin',
      });
    for (const query of ['?limit=51', '?limit=0', '?limit=1.5', '?after=bad']) {
      await list(query)
        .set('Cookie', adminCookie)
        .set(expectedAdmin, admin.id)
        .expect('Cache-Control', 'no-store')
        .expect(400);
    }
    expect(findAccounts).not.toHaveBeenCalled();
    findAccounts.mockResolvedValueOnce([
      { ...first, passwordHash: 'fixture' },
      second,
    ]);
    snapshot.mockResolvedValueOnce({
      windowEnd: Date.parse(windowEnd),
      sampledAt: Date.parse(windowEnd) - 1000,
      used: [95],
      bonus: [25],
    });
    await list('?limit=1')
      .set('Cookie', adminCookie)
      .set(expectedAdmin, admin.id)
      .expect('Cache-Control', 'no-store')
      .expect(200, {
        accounts: [
          { ...first, used: 95, bonus: 25, remaining: 30, effectiveQuota: 125 },
        ],
        nextCursor: first.id,
        windowEnd,
        sampledAt: Date.parse(windowEnd) - 1000,
      });
    expect(findAccounts).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 2,
        order: { id: 'ASC' },
        select: { id: true, email: true, role: true },
      }),
    );
    expect(snapshot).toHaveBeenCalledExactlyOnceWith([first.id]);

    findAccounts.mockResolvedValueOnce([second]);
    snapshot.mockResolvedValueOnce({
      windowEnd: Date.parse(windowEnd),
      sampledAt: Date.parse(windowEnd) - 1000,
      used: [0],
      bonus: [0],
    });
    await list('?after=' + first.id)
      .set('Cookie', adminCookie)
      .set(expectedAdmin, admin.id)
      .expect(200, {
        accounts: [
          { ...second, used: 0, bonus: 0, remaining: 100, effectiveQuota: 100 },
        ],
        nextCursor: null,
        windowEnd,
        sampledAt: Date.parse(windowEnd) - 1000,
      });
    expect(findAccounts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        take: 21,
        where: {
          id: expect.objectContaining({ type: 'moreThan', value: first.id }),
        },
      }),
    );
    findAccounts.mockResolvedValueOnce([second]);
    snapshot.mockRejectedValueOnce(new Error('quota unavailable'));
    await list()
      .set('Cookie', adminCookie)
      .set(expectedAdmin, admin.id)
      .expect('Cache-Control', 'no-store')
      .expect(503);
    expect(admit).not.toHaveBeenCalled();
  });

  it('protects reset and status, validates IDs, and serves pending status during a quota outage', async () => {
    const targetId = 'c0d486fb-568f-4783-8448-34dd9cea0a23';
    const operationId = '62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2';
    const windowEnd = '2026-12-07T18:00:00.000Z';
    const userCookie = (await signIn(user.email)).get('Set-Cookie')?.[0] ?? '';
    const adminCookie =
      (await signIn(admin.email)).get('Set-Cookie')?.[0] ?? '';
    const server = request(app.getHttpServer());
    const reset = () =>
      server
        .post(`/admin/accounts/${targetId}/reset-usage`)
        .set(expectedAdmin, admin.id)
        .send({ operationId, windowEnd });
    const status = () =>
      server
        .get(`/admin/operations/${operationId}`)
        .set(expectedAdmin, admin.id);
    const quotaWindow = () => server.get('/admin/quota-window');
    await reset().expect('Cache-Control', 'no-store').expect(401);
    await status().expect('Cache-Control', 'no-store').expect(401);
    await quotaWindow().expect('Cache-Control', 'no-store').expect(401);
    await reset()
      .set('Cookie', userCookie)
      .expect('Cache-Control', 'no-store')
      .expect(403);
    await status()
      .set('Cookie', userCookie)
      .expect('Cache-Control', 'no-store')
      .expect(403);
    await quotaWindow()
      .set('Cookie', userCookie)
      .expect('Cache-Control', 'no-store')
      .expect(403);
    await reset()
      .set('Cookie', adminCookie)
      .set('Origin', 'http://other.example.test')
      .expect('Cache-Control', 'no-store')
      .expect(401);
    await reset()
      .set('Cookie', adminCookie)
      .set('Sec-Fetch-Site', 'cross-site')
      .expect('Cache-Control', 'no-store')
      .expect(401);
    await reset()
      .set('Cookie', adminCookie)
      .set('Origin', origin)
      .set('Sec-Fetch-Site', 'cross-site')
      .expect(403, {
        statusCode: 403,
        message: 'Cross-origin session write refused',
        error: 'Forbidden',
      });
    const otherCookie =
      (await signIn(otherAdmin.email)).get('Set-Cookie')?.[0] ?? '';
    const service = app.get(ResetUsageService);
    const resetCall = vi.spyOn(service, 'reset');
    const statusCall = vi.spyOn(service, 'status');
    try {
      for (const action of [reset, status]) {
        await action()
          .set('Cookie', otherCookie)
          .expect('Cache-Control', 'no-store')
          .expect(403, {
            statusCode: 403,
            code: 'ADMIN_ID_MISMATCH',
            message: 'Authenticated admin does not match expected admin',
          });
      }
      expect(resetCall).not.toHaveBeenCalled();
      expect(statusCall).not.toHaveBeenCalled();
    } finally {
      resetCall.mockRestore();
      statusCall.mockRestore();
    }
    expect(audit.find).not.toHaveBeenCalled();
    expect(audit.targetExists).not.toHaveBeenCalled();
    expect(audit.insert).not.toHaveBeenCalled();
    expect(audit.resolve).not.toHaveBeenCalled();
    expect(currentWindowEnd).not.toHaveBeenCalled();
    await server
      .post('/admin/accounts/invalid/reset-usage')
      .set(expectedAdmin, admin.id)
      .set('Cookie', adminCookie)
      .send({ operationId, windowEnd })
      .expect(400);
    await server
      .post(`/admin/accounts/${targetId}/reset-usage`)
      .set(expectedAdmin, admin.id)
      .set('Cookie', adminCookie)
      .send({ operationId: 'invalid', windowEnd })
      .expect(400);
    for (const invalidBody of [
      { operationId },
      { operationId, windowEnd: '2026-12-07T18:01:00.000Z' },
      { operationId, windowEnd: '2026-12-07T18:00:00Z' },
      { operationId, windowEnd: '2026-12-07T18:00:00.000+00:00' },
      { operationId, windowEnd: '2026-02-30T18:00:00.000Z' },
    ]) {
      await server
        .post(`/admin/accounts/${targetId}/reset-usage`)
        .set(expectedAdmin, admin.id)
        .set('Cookie', adminCookie)
        .send(invalidBody)
        .expect(400);
    }
    await status().set('Cookie', adminCookie).expect(404);
    expect(audit.find).toHaveBeenCalledTimes(1);

    audit.targetExists.mockResolvedValue(false);
    await reset().set('Cookie', adminCookie).set('Origin', origin).expect(404);
    expect(currentWindowEnd).not.toHaveBeenCalled();

    audit.targetExists.mockResolvedValue(true);
    admit.mockRejectedValue(new Error('quota unavailable'));
    currentWindowEnd.mockResolvedValue(Date.parse(windowEnd));
    await quotaWindow()
      .set('Cookie', adminCookie)
      .expect(200, { windowEnd })
      .expect('Cache-Control', 'no-store');
    expect(audit.find).toHaveBeenCalledTimes(2);
    expect(audit.targetExists).toHaveBeenCalledTimes(1);
    expect(audit.insert).not.toHaveBeenCalled();
    expect(audit.resolve).not.toHaveBeenCalled();

    currentWindowEnd.mockResolvedValue(Date.parse(windowEnd) + 3_600_000);
    await reset().set('Cookie', adminCookie).expect(409, {
      statusCode: 409,
      message: 'Requested window is not the current Redis quota window',
      error: 'Conflict',
    });
    expect(audit.insert).not.toHaveBeenCalled();

    currentWindowEnd.mockRejectedValue(new Error('quota unavailable'));
    await quotaWindow().set('Cookie', adminCookie).expect(503);
    await reset().set('Cookie', adminCookie).expect(503);

    audit.find.mockResolvedValue({
      operationId,
      targetId,
      actorId: admin.id,
      action: 'reset_usage',
      outcome: 'pending',
      createdAt: new Date(0),
      resolvedAt: null,
      windowEnd: new Date(windowEnd),
    });
    await status()
      .set('Cookie', adminCookie)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    await status()
      .set('Cookie', otherCookie)
      .set(expectedAdmin, otherAdmin.id)
      .expect(404);
    expect(audit.find).toHaveBeenLastCalledWith(operationId, otherAdmin.id);
    const pending = await reset().set('Cookie', adminCookie).expect(202);
    expect(pending.body).toMatchObject({ operationId, outcome: 'pending' });
    await server
      .post(`/admin/accounts/${targetId}/reset-usage`)
      .set(expectedAdmin, admin.id)
      .set('Cookie', adminCookie)
      .send({ operationId, windowEnd: '2026-12-07T19:00:00.000Z' })
      .expect(409, {
        statusCode: 409,
        message: 'Operation ID is already bound to another intent',
        error: 'Conflict',
      });
    expect(admit).not.toHaveBeenCalled();
  });
  it('protects the grant POST, validates the exact body, and returns owner-scoped typed status', async () => {
    vi.resetAllMocks();
    const server = request(app.getHttpServer());
    const adminCookie =
      (await signIn(admin.email)).get('Set-Cookie')?.[0] ?? '';
    const userCookie = (await signIn(user.email)).get('Set-Cookie')?.[0] ?? '';
    const otherCookie =
      (await signIn(otherAdmin.email)).get('Set-Cookie')?.[0] ?? '';
    const body = {
      operationId: '62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2',
      windowEnd: '2026-12-07T18:00:00.000Z',
      amount: 25,
    };
    const grant = (payload: object = body) =>
      server
        .post('/admin/accounts/' + user.id + '/add-extra-requests')
        .set(expectedAdmin, admin.id)
        .send(payload)
        .expect('Cache-Control', 'no-store');

    await grant().expect(401);
    await grant().set('Cookie', userCookie).expect(403);
    await grant()
      .set('Cookie', otherCookie)
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('ADMIN_ID_MISMATCH'));
    await grant()
      .set('Cookie', adminCookie)
      .set('Origin', origin)
      .set('Sec-Fetch-Site', 'cross-site')
      .expect(403);
    for (const patch of [
      { amount: 0 },
      { amount: -1 },
      { amount: 1.5 },
      { amount: '1' },
      { amount: 1_000_001 },
      { amount: undefined },
      { operationId: body.operationId.toUpperCase() },
      { operationId: 'bad' },
      { windowEnd: '2026-12-07T18:01:00.000Z' },
      { windowEnd: '2026-02-30T18:00:00.000Z' },
      { action: 'reset_usage' },
    ]) {
      await grant({ ...body, ...patch })
        .set('Cookie', adminCookie)
        .expect(400);
    }
    expect(audit.find).not.toHaveBeenCalled();

    const record = {
      ...body,
      windowEnd: new Date(body.windowEnd),
      actorId: admin.id,
      targetId: user.id,
      action: 'add_extra_requests' as const,
      outcome: 'cap_exceeded' as const,
      createdAt: new Date(0),
      resolvedAt: new Date(1),
    };
    audit.find.mockResolvedValueOnce(record);
    await grant()
      .set('Cookie', adminCookie)
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          action: record.action,
          amount: 25,
          outcome: 'cap_exceeded',
        }),
      );
    audit.find.mockResolvedValueOnce(record).mockResolvedValueOnce(null);
    const status = () =>
      server
        .get('/admin/operations/' + record.operationId)
        .expect('Cache-Control', 'no-store');
    await status()
      .set('Cookie', adminCookie)
      .set(expectedAdmin, admin.id)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          action: record.action,
          amount: 25,
          outcome: 'cap_exceeded',
        }),
      );
    await status()
      .set('Cookie', otherCookie)
      .set(expectedAdmin, otherAdmin.id)
      .expect(404);
    expect(audit.find).toHaveBeenLastCalledWith(
      record.operationId,
      otherAdmin.id,
    );
    expect(admit).not.toHaveBeenCalled();
  });
});
