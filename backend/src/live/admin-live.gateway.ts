import {
  AuthenticationEvents,
  SessionService,
  type SessionRecord,
} from '@nestjs/authentication';
import type { OnModuleDestroy } from '@nestjs/common';
import { WebSocketGateway, type OnGatewayInit } from '@nestjs/websockets';
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Server, Socket } from 'socket.io';
import { Subscription } from 'rxjs';
import { SessionAuth } from '../identity/session-auth.provider.js';
import { SessionHttpConfig } from '../identity/session-http.config.js';
import { QuotaNotifications } from './quota-notifications.js';

const capacity = 64;
const pendingCapacity = 16;
const lookupCapacity = 2;
const leaseMs = 5_000;
const lookupMs = 2_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

interface Lease {
  actorId: string;
  accountId?: string;
  sessionId: string;
  until: number;
  renewal?: NodeJS.Timeout;
  expiry?: NodeJS.Timeout;
}

@WebSocketGateway({
  transports: ['websocket'],
  serveClient: false,
  maxHttpBufferSize: 2048,
  connectTimeout: 3000,
  perMessageDeflate: false,
})
export class AdminLiveGateway implements OnGatewayInit, OnModuleDestroy {
  private readonly leases = new Map<Socket, Lease>();
  private readonly subscriptions = new Subscription();
  private readonly pending = new Map<Socket['conn'], boolean>();
  private readonly lookups = new Set<{
    actorId: string;
    sessionId: string;
    revoked: boolean;
  }>();
  private stopped = false;

  constructor(
    private readonly config: SessionHttpConfig,
    private readonly sessions: SessionService,
    private readonly auth: SessionAuth,
    private readonly authEvents: AuthenticationEvents,
    private readonly notifications: QuotaNotifications,
  ) {}

  afterInit(server: Server) {
    server.engine.use(
      (
        request: IncomingMessage,
        _response: ServerResponse,
        next: (error?: Error) => void,
      ) => {
        next(
          !this.stopped &&
            this.config.origin &&
            request.headers.origin === this.config.origin &&
            this.pending.size < pendingCapacity
            ? undefined
            : new Error('Live connection refused'),
        );
      },
    );
    // Engine.IO emits connection synchronously after accepting the upgrade.
    // Socket.IO closes transports that never send CONNECT after connectTimeout.
    server.engine.on('connection', (connection: Socket['conn']) => {
      this.pending.set(connection, false);
      connection.once('close', () => this.pending.delete(connection));
    });
    server.on('connection', (socket) => this.pending.delete(socket.conn));

    server.use((socket, next) => {
      if (this.pending.get(socket.conn) !== false) {
        next(new Error('live authorization unavailable'));
        return;
      }
      this.pending.set(socket.conn, true);
      const { actorId, accountId } = socket.handshake.auth;
      const token = this.readToken(socket.request.headers.cookie);
      if (
        !token ||
        typeof actorId !== 'string' ||
        !uuid.test(actorId) ||
        (accountId !== undefined &&
          (typeof accountId !== 'string' || !uuid.test(accountId)))
      ) {
        next(new Error('admin session denied'));
        return;
      }
      // SessionService.validate uses the SHA-256 base64url digest as the store ID.
      const sessionId = createHash('sha256').update(token).digest('base64url');
      void this.authorize(token, actorId, sessionId, (session) => {
        if (this.stopped || socket.conn.readyState !== 'open') return;
        if (session === null) {
          next(new Error('admin session denied'));
          return;
        }
        if (!session || this.leases.size >= capacity) {
          next(new Error('live authorization unavailable'));
          return;
        }
        socket.once('disconnect', () => this.remove(socket));
        socket.conn.once('close', () => this.remove(socket));
        const lease: Lease = { actorId, accountId, sessionId, until: 0 };
        this.leases.set(socket, lease);
        this.renew(socket, lease, token, session.expiresAt.getTime());
        next();
      });
    });

    this.subscriptions.add(
      this.authEvents.events$.subscribe((event) => {
        if (event.type !== 'sign-out') return;
        const matches = ({
          sessionId,
          actorId,
        }: {
          sessionId: string;
          actorId: string;
        }) =>
          event.sessionId === sessionId ||
          (event.everywhere && event.userId === actorId);
        for (const attempt of this.lookups) {
          if (matches(attempt)) attempt.revoked = true;
        }
        for (const [socket, lease] of this.leases) {
          if (matches(lease)) this.disconnect(socket);
        }
      }),
    );

    this.subscriptions.add(
      this.notifications.batches$.subscribe((decisions) => {
        for (const [socket, lease] of this.leases) {
          if (
            !socket.connected ||
            Date.now() >= lease.until ||
            !socket.conn.transport.writable
          )
            continue;
          socket.emit('rate:update');
          if (!lease.accountId) continue;
          for (const { accountId, event } of decisions) {
            if (accountId !== lease.accountId) continue;
            socket.emit(
              event.outcome === 'rejected'
                ? 'rate:limit_exceeded'
                : 'rate:update',
              event,
            );
          }
        }
      }),
    );
  }

  private readToken(cookie: string | undefined) {
    const values = cookie
      ?.split(';')
      .map((part) => part.trim())
      .filter((part) => part.split('=')[0].trim() === this.config.cookieName);
    return values?.length === 1
      ? values[0].slice(this.config.cookieName.length + 1)
      : undefined;
  }

  private async authorize(
    token: string,
    actorId: string,
    sessionId: string,
    complete: (session: SessionRecord | null | undefined) => void,
  ) {
    if (this.stopped || this.lookups.size >= lookupCapacity) {
      complete(undefined);
      return;
    }
    const attempt = { actorId, sessionId, revoked: false };
    this.lookups.add(attempt);
    let timer: NodeJS.Timeout | undefined;
    const lookup = (async () => {
      try {
        const session = await this.sessions.validate(token);
        if (
          attempt.revoked ||
          !session ||
          session.id !== sessionId ||
          session.mfa === 'pending' ||
          session.userId !== actorId
        )
          return null;
        // Avoid starting a second query for an attempt whose deadline passed.
        if (timer === undefined || this.stopped) return undefined;
        const identity = await this.auth.validate(session);
        return identity?.id === actorId &&
          identity.role === 'admin' &&
          session.expiresAt.getTime() > Date.now()
          ? session
          : null;
      } catch {
        return undefined;
      }
    })();
    // The deadline bounds the wait. The DB permit survives the deadline.
    try {
      const result = await Promise.race([
        lookup,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), lookupMs);
        }),
      ]);
      complete(attempt.revoked ? null : result);
    } finally {
      clearTimeout(timer);
      timer = undefined;
      void lookup.then(() => this.lookups.delete(attempt));
    }
  }

  private renew(
    socket: Socket,
    lease: Lease,
    token: string,
    expiresAt: number,
  ) {
    clearTimeout(lease.expiry);
    lease.until = Math.min(expiresAt, Date.now() + leaseMs);
    lease.expiry = setTimeout(
      () => {
        if (Date.now() >= expiresAt) this.disconnect(socket);
        else {
          this.remove(socket);
          socket.conn.close(true);
        }
      },
      Math.max(0, lease.until - Date.now()),
    );

    const schedule = (delay: number) => {
      lease.renewal = setTimeout(() => {
        if (Date.now() >= lease.until) return;
        void this.authorize(
          token,
          lease.actorId,
          lease.sessionId,
          (session) => {
            if (this.leases.get(socket) !== lease || Date.now() >= lease.until)
              return;
            if (session === null) this.disconnect(socket);
            else if (session)
              this.renew(socket, lease, token, session.expiresAt.getTime());
            else schedule(150 + Math.random() * 200);
          },
        );
      }, delay);
    };
    schedule(1_500 + Math.random() * 1_500);
  }

  private remove(socket: Socket) {
    const lease = this.leases.get(socket);
    clearTimeout(lease?.renewal);
    clearTimeout(lease?.expiry);
    this.leases.delete(socket);
  }

  private disconnect(socket: Socket) {
    this.remove(socket);
    if (socket.connected) socket.disconnect(true);
    else socket.conn.close(true);
  }

  onModuleDestroy() {
    this.stopped = true;
    this.subscriptions.unsubscribe();
    for (const socket of this.leases.keys()) {
      this.remove(socket);
      socket.conn.close(true);
    }
    for (const connection of this.pending.keys()) connection.close(true);
    this.pending.clear();
  }
}
