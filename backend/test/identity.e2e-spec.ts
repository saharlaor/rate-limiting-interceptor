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
  const sessions = new InMemorySessionStore();

  beforeAll(async () => {
    vi.stubEnv('SESSION_ORIGIN', origin);
    vi.stubEnv('SESSION_ALLOW_HTTP', 'true');
    const passwordHash = await hasher.hash(password);
    const accounts = [user, admin];
    const module = await Test.createTestingModule({ imports: [IdentityModule] })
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
      .expect(200, { userId: user.id });
    await server.get('/admin/check').set('Cookie', cookie).expect(403);
    await server
      .post('/auth/sign-out')
      .set('Host', 'localhost:8080')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .expect(204)
      .expect('Set-Cookie', /Max-Age=0/);
    await server.get('/auth/me').set('Cookie', cookie).expect(401);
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
});
