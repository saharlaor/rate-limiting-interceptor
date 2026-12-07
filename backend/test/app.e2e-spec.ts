import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { Account } from '../src/identity/account.entity.js';
import { Session } from '../src/identity/session.entity.js';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  const query = vi.fn();

  beforeEach(async () => {
    query.mockReset();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getDataSourceToken())
      .useValue({ isInitialized: false, query })
      .overrideProvider(getRepositoryToken(Account))
      .useValue({})
      .overrideProvider(getRepositoryToken(Session))
      .useValue({})
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('reports readiness publicly when the identity schema is usable', async () => {
    query.mockResolvedValue([{ writable: true }]);
    await request(app.getHttpServer())
      .get('/ready')
      .expect(200, { status: 'ok' });
  });

  it('keeps liveness independent of a failed database probe', async () => {
    query.mockRejectedValue(new Error('database connection lost'));
    await request(app.getHttpServer())
      .get('/ready')
      .expect(503, { status: 'unavailable' });
    await request(app.getHttpServer()).get('/').expect(200, 'Hello World!');
  });

  it('returns a bounded 503 when the database probe stalls', async () => {
    query.mockReturnValue(new Promise(() => {}));
    await request(app.getHttpServer())
      .get('/ready')
      .expect(503, { status: 'unavailable' });
  });

  afterEach(async () => {
    await app.close();
  });
});
