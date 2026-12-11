import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { SessionRecord } from '@nestjs/authentication';
import { Subject } from 'rxjs';
import type { Server, Socket } from 'socket.io';
import { AdminLiveGateway } from './admin-live.gateway.js';
import { QuotaNotifications } from './quota-notifications.js';

const actorId = '00000000-0000-0000-0000-000000000001';
const token = 'a'.repeat(43);
const sessionId = createHash('sha256').update(token).digest('base64url');

function fixture() {
  const origin = 'http://admin.example.test';
  const engine = Object.assign(new EventEmitter(), { use: vi.fn() });
  const server = Object.assign(new EventEmitter(), { engine, use: vi.fn() });
  const validate = vi.fn<() => Promise<SessionRecord | null>>();
  const identity = vi.fn().mockResolvedValue({ id: actorId, role: 'admin' });
  const events$ = new Subject<{
    type: 'sign-out';
    userId: string;
    sessionId?: string;
    everywhere?: boolean;
  }>();
  type Dependencies = ConstructorParameters<typeof AdminLiveGateway>;
  const gateway = new AdminLiveGateway(
    { cookieName: 'session', origin } as Dependencies[0],
    { validate } as unknown as Dependencies[1],
    { validate: identity } as unknown as Dependencies[2],
    { events$ } as unknown as Dependencies[3],
    new QuotaNotifications(),
  );
  gateway.afterInit(server as unknown as Server);
  onTestFinished(() => gateway.onModuleDestroy());

  function attach() {
    const conn = Object.assign(new EventEmitter(), {
      readyState: 'open',
      close() {
        conn.readyState = 'closed';
        conn.emit('close');
      },
    });
    engine.emit('connection', conn);
    return conn;
  }

  function checkUpgrade() {
    const [middleware] = engine.use.mock.calls[0] as [
      (
        request: { headers: { origin: string } },
        response: object,
        callback: (error?: Error) => void,
      ) => void,
    ];
    const next = vi.fn();
    middleware({ headers: { origin } }, {}, next);
    return next;
  }

  function start() {
    const conn = attach();
    const socket = Object.assign(new EventEmitter(), {
      conn,
      connected: false,
      disconnect: vi.fn(() => conn.close()),
      handshake: { auth: { actorId } },
      request: { headers: { cookie: 'session=' + token } },
    });
    const next = vi.fn();
    const [middleware] = server.use.mock.calls[0] as [
      (socket: Socket, callback: (error?: Error) => void) => void,
    ];
    middleware(socket as unknown as Socket, next);
    return { next, socket };
  }

  function defer() {
    let finish!: (session: SessionRecord) => void;
    validate.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    return () =>
      finish({
        id: sessionId,
        userId: actorId,
        createdAt: new Date(),
        lastActiveAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
  }

  return {
    gateway,
    start,
    attach,
    checkUpgrade,
    defer,
    validate,
    identity,
    events$,
    server,
  };
}

it.each([
  { userId: 'other', everywhere: true, denied: false },
  { userId: actorId, sessionId: 'different', denied: false },
  { userId: actorId, sessionId, denied: true },
  { userId: actorId, everywhere: true, denied: true },
])(
  'fences only matching sign-out during a delayed session read (%j)',
  async ({ denied, ...event }) => {
    const { start, defer, events$ } = fixture();
    const finish = defer();
    const { next } = start();
    events$.next({ type: 'sign-out', ...event });
    finish();
    await vi.waitFor(() =>
      denied
        ? expect(next).toHaveBeenCalledWith(new Error('admin session denied'))
        : expect(next).toHaveBeenCalledWith(),
    );
  },
);

it('holds both DB permits after timeout until underlying work settles', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { start, defer, validate, identity } = fixture();
  const finishFirst = defer();
  const finishSecond = defer();
  const { next: first } = start();
  start();
  await vi.advanceTimersByTimeAsync(2000);
  expect(first).toHaveBeenCalledWith(
    new Error('live authorization unavailable'),
  );
  expect(start().next).toHaveBeenCalledWith(
    new Error('live authorization unavailable'),
  );
  expect(validate).toHaveBeenCalledTimes(2);
  finishFirst();
  finishSecond();
  await vi.advanceTimersByTimeAsync(0);
  expect(identity).not.toHaveBeenCalled();
  const finish = defer();
  const { next } = start();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(next).toHaveBeenCalledWith();
});

it('retries temporary renewal failures within the lease and closes the transport on expiry', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { start, defer, validate } = fixture();
  const finish = defer();
  const { socket } = start();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  socket.connected = true;
  validate.mockRejectedValue(new Error('DB unavailable'));
  await vi.advanceTimersByTimeAsync(3_400);
  expect(validate.mock.calls.length).toBeGreaterThan(2);
  expect(socket.conn.readyState).toBe('open');
  await vi.advanceTimersByTimeAsync(1_600);
  expect(socket.conn.readyState).toBe('closed');
  expect(socket.disconnect).not.toHaveBeenCalled();
});

it('bounds waiting transports separately and releases their entries on close or admission', async () => {
  const { gateway, start, attach, checkUpgrade, defer, validate, server } =
    fixture();
  const finish = defer();
  const { socket, next } = start();
  const waiting = Array.from({ length: 15 }, attach);
  expect(checkUpgrade()).toHaveBeenCalledWith(
    new Error('Live connection refused'),
  );
  expect(validate).toHaveBeenCalledTimes(1);
  finish();
  await vi.waitFor(() => expect(next).toHaveBeenCalledWith());
  server.emit('connection', socket);
  expect(checkUpgrade()).toHaveBeenCalledWith(undefined);
  attach();
  expect(checkUpgrade()).toHaveBeenCalledWith(
    new Error('Live connection refused'),
  );
  waiting[0].close();
  expect(checkUpgrade()).toHaveBeenCalledWith(undefined);
  socket.connected = true;
  gateway.onModuleDestroy();
  expect(socket.conn.readyState).toBe('closed');
  expect(socket.disconnect).not.toHaveBeenCalled();
});
