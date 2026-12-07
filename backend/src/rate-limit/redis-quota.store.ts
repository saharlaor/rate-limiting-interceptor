import type { OnModuleDestroy } from '@nestjs/common';
import type { RedisClientType } from '@redis/client';
import {
  ADMIT_QUOTA_SCRIPT,
  DEFAULT_HOURLY_QUOTA,
  quotaKey,
} from './admit-quota.script.js';
import type { QuotaDecision, QuotaStore } from './quota-store.js';

const DEADLINE_MS = 500;
const RECONNECT_COOLDOWN_MS = 1000;

interface Connection {
  ready: Promise<RedisClientType>;
  client?: RedisClientType;
}

export class RedisQuotaStore implements QuotaStore, OnModuleDestroy {
  private connection?: Connection;
  private retryAfter = 0;
  private closed = false;

  async admit(accountId: string): Promise<QuotaDecision> {
    if (this.closed || performance.now() < this.retryAfter) {
      throw new Error('Quota Redis is unavailable');
    }

    const connection = this.connection ?? this.startConnection();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        connection.ready.then((client) => {
          if (connection !== this.connection)
            throw new Error('Quota Redis connection closed');
          return client.eval(ADMIT_QUOTA_SCRIPT, {
            keys: [quotaKey(accountId)],
            arguments: [String(DEFAULT_HOURLY_QUOTA)],
          });
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.disconnect(connection);
            reject(new Error('Quota Redis deadline exceeded'));
          }, DEADLINE_MS);
        }),
      ]);
      return this.parseDecision(result);
    } finally {
      clearTimeout(timer);
    }
  }

  private startConnection(): Connection {
    const connection: Connection = {
      ready: Promise.resolve()
        .then(() => this.connect(connection))
        .catch((error: unknown) => {
          this.disconnect(connection);
          throw error;
        }),
    };
    this.connection = connection;
    return connection;
  }

  private async connect(connection: Connection): Promise<RedisClientType> {
    // Loading and connecting on demand keeps application startup independent of quota Redis.
    const { createClient, SocketTimeoutError } = await import('@redis/client');
    if (connection !== this.connection)
      throw new Error('Quota Redis connection cancelled');
    const client = createClient({
      url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
      disableOfflineQueue: true,
      socket: {
        connectTimeout: DEADLINE_MS,
        socketTimeout: DEADLINE_MS,
        reconnectStrategy: false,
      },
    });
    client.on('error', (error: unknown) => {
      // The handshake timeout also closes established sockets when idle.
      const establishedTimeout =
        connection.client !== undefined && error instanceof SocketTimeoutError;
      this.disconnect(connection, !establishedTimeout);
    });
    // node-redis can mark the client closed before it attaches the socket.
    // Keep ownership here until connect settles so cancellation can close it.
    try {
      await client.connect();
    } finally {
      if (connection === this.connection) {
        connection.client = client;
      } else if (client.isOpen) {
        client.destroy();
      }
    }
    return client;
  }

  private disconnect(connection?: Connection, coolDown = true): void {
    if (!connection || connection !== this.connection) return;
    if (coolDown) this.retryAfter = performance.now() + RECONNECT_COOLDOWN_MS;
    this.connection = undefined;
    if (connection.client?.isOpen) connection.client.destroy();
  }

  onModuleDestroy(): void {
    this.closed = true;
    this.disconnect(this.connection);
  }

  private parseDecision(reply: unknown): QuotaDecision {
    if (!Array.isArray(reply) || reply.length !== 4) {
      throw new Error('Invalid quota Redis reply');
    }

    const [admitted, remaining, retryAt, retryAfter]: unknown[] = reply;
    if (
      typeof retryAt === 'number' &&
      Number.isSafeInteger(retryAt) &&
      retryAt > 0 &&
      retryAt <= 8.64e15 &&
      retryAt % 3_600_000 === 0
    ) {
      if (
        admitted === 1 &&
        typeof remaining === 'number' &&
        Number.isInteger(remaining) &&
        remaining >= 0 &&
        remaining < DEFAULT_HOURLY_QUOTA &&
        retryAfter === 0
      ) {
        return { admitted: true, remaining };
      }
      if (
        admitted === 0 &&
        remaining === 0 &&
        typeof retryAfter === 'number' &&
        Number.isInteger(retryAfter) &&
        retryAfter >= 1 &&
        retryAfter <= 3600
      ) {
        return { admitted: false, retryAt, retryAfter };
      }
    }
    throw new Error('Invalid quota Redis reply');
  }
}
