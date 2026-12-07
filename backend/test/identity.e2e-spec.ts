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
  const user = { id: 'user-id', email: 'user@example.test', role: 'user' };
  const admin = { id: 'admin-id', email: 'admin@example.test', role: 'admin' };
  let app: INestApplication<App>;
  const admit = vi.fn<(id: string) => Promise<QuotaDecision>>();
  const sessions = new InMemorySessionStore();
  const audit = {
    find: vi.fn<AdminOperationStore['find']>(),
    targetExists: vi.fn<AdminOperationStore['targetExists']>(),
    insert: vi.fn<AdminOperationStore['insert']>(),
    resolve: vi.fn<AdminOperationStore['resolve']>(),
  };
  const currentWindowEnd = vi.fn<() => Promise<number>>();

  beforeAll(async () => {
    vi.stubEnv('SESSION_ORIGIN', origin);
    vi.stubEnv('SESSION_ALLOW_HTTP', 'true');
    const passwordHash = await hasher.hash(password);
    const accounts = [user, admin];
    const module = await Test.createTestingModule({
      imports: [IdentityModule, RateLimitModule, AdminOperationsModule],
    })
      .overrideProvider(QUOTA_STORE)
      .useValue({
        admit,
        currentWindowEnd,
        resetReceipt: async () => {
          throw new Error('quota unavailable');
        },
      })
      .overrideProvider(AdminOperationStore)
      .useValue(audit)
      .overrideProvider(getRepositoryToken(Account))
      .useValue({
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
        .send({ operationId, windowEnd });
    const status = () => server.get(`/admin/operations/${operationId}`);
    const quotaWindow = () => server.get('/admin/quota-window');
    await reset().expect(401);
    await status().expect(401);
    await quotaWindow().expect(401);
    await reset().set('Cookie', userCookie).expect(403);
    await status().set('Cookie', userCookie).expect(403);
    await quotaWindow().set('Cookie', userCookie).expect(403);
    await reset()
      .set('Cookie', adminCookie)
      .set('Origin', 'http://other.example.test')
      .expect(401);
    await reset()
      .set('Cookie', adminCookie)
      .set('Sec-Fetch-Site', 'cross-site')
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
    expect(audit.find).not.toHaveBeenCalled();
    expect(audit.targetExists).not.toHaveBeenCalled();
    expect(audit.insert).not.toHaveBeenCalled();
    expect(audit.resolve).not.toHaveBeenCalled();
    expect(currentWindowEnd).not.toHaveBeenCalled();
    await server
      .post('/admin/accounts/invalid/reset-usage')
      .set('Cookie', adminCookie)
      .send({ operationId, windowEnd })
      .expect(400);
    await server
      .post(`/admin/accounts/${targetId}/reset-usage`)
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
    const pending = await reset().set('Cookie', adminCookie).expect(202);
    expect(pending.body).toMatchObject({ operationId, outcome: 'pending' });
    await server
      .post(`/admin/accounts/${targetId}/reset-usage`)
      .set('Cookie', adminCookie)
      .send({ operationId, windowEnd: '2026-12-07T19:00:00.000Z' })
      .expect(409, {
        statusCode: 409,
        message: 'Operation ID is already bound to another intent',
        error: 'Conflict',
      });
    expect(admit).not.toHaveBeenCalled();
  });
});
