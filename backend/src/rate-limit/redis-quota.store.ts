import {
  MAX_BASE_LIMIT,
  policyKey,
  WRITE_POLICY_SCRIPT,
} from './quota-policy.script.js';
import { isFinitePauseDeadline } from './quota-policy.js';
import type { PolicyWrite } from './quota-policy.js';
import type { OnModuleDestroy } from '@nestjs/common';
import type { RedisClientType } from '@redis/client';
import {
  ADMIT_QUOTA_SCRIPT,
  MAX_WINDOW_BONUS,
  bonusKey,
  SNAPSHOT_QUOTA_SCRIPT,
  quotaKey,
} from './admit-quota.script.js';
import { GRANT_QUOTA_SCRIPT, grantReceiptKey } from './grant-quota.script.js';
import type { QuotaDecision, QuotaStore } from './quota-store.js';
import {
  CURRENT_QUOTA_WINDOW_SCRIPT,
  RESET_QUOTA_SCRIPT,
  resetReceiptKey,
} from './reset-quota.script.js';

const DEADLINE_MS = 500;
const RECONNECT_COOLDOWN_MS = 1000;

interface GrantIdentity {
  actorId: string;
  targetId: string;
  operationId: string;
  amount: number;
}

interface Connection {
  ready: Promise<RedisClientType>;
  client?: RedisClientType;
}

class QuotaRedisConnection {
  private connection?: Connection;
  private retryAfter = 0;
  private closed = false;

  async evaluate(
    script: string,
    keys: string[],
    args: string[],
    onDispatch?: () => void,
  ): Promise<unknown> {
    if (this.closed || performance.now() < this.retryAfter) {
      throw new Error('Quota Redis is unavailable');
    }

    const connection = this.connection ?? this.startConnection();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        connection.ready.then((client) => {
          if (connection !== this.connection)
            throw new Error('Quota Redis connection closed');
          onDispatch?.();
          return client.eval(script, { keys, arguments: args });
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.disconnect(connection);
            reject(new Error('Quota Redis deadline exceeded'));
          }, DEADLINE_MS);
        }),
      ]);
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

  close(): void {
    this.closed = true;
    this.disconnect(this.connection);
  }
}

export class RedisQuotaStore implements QuotaStore, OnModuleDestroy {
  private readonly quota = new QuotaRedisConnection();
  private readonly snapshots = new QuotaRedisConnection();

  async admit(accountId: string): Promise<QuotaDecision> {
    return this.parseDecision(await this.evaluateAdmission(accountId, []));
  }

  private evaluateAdmission(accountId: string, args: string[]) {
    return this.quota.evaluate(
      ADMIT_QUOTA_SCRIPT,
      [quotaKey(accountId), bonusKey(accountId), policyKey(accountId)],
      args,
    );
  }

  async admitWithActivity(accountId: string) {
    const reply = await this.evaluateAdmission(accountId, ['record']);
    if (!Array.isArray(reply) || reply.length !== 5)
      throw new Error('Invalid quota Redis activity reply');
    const [, , end, , decidedAt]: unknown[] = reply;
    const windowEnd = this.parseWindowEnd(end);
    if (
      typeof decidedAt !== 'number' ||
      !Number.isSafeInteger(decidedAt) ||
      decidedAt < windowEnd - 3_600_000 ||
      decidedAt >= windowEnd
    ) {
      throw new Error('Invalid quota decision time');
    }
    return { ...this.parseDecision(reply.slice(0, 4)), decidedAt };
  }

  async snapshot(accountIds: readonly string[]) {
    const reply = await this.snapshots.evaluate(
      SNAPSHOT_QUOTA_SCRIPT,
      accountIds.flatMap((id) => [quotaKey(id), bonusKey(id), policyKey(id)]),
      [],
    );
    if (!Array.isArray(reply) || reply.length !== accountIds.length * 6 + 2) {
      throw new Error('Invalid quota Redis snapshot');
    }
    const [end, sampledAt, ...counters]: unknown[] = reply;
    const windowEnd = this.parseWindowEnd(end);
    if (
      typeof sampledAt !== 'number' ||
      !Number.isSafeInteger(sampledAt) ||
      sampledAt < windowEnd - 3_600_000 ||
      sampledAt >= windowEnd
    ) {
      throw new Error('Invalid quota Redis snapshot time');
    }
    const used: number[] = [];
    const bonus: number[] = [];
    const base: number[] = [];
    const pause: number[] = [];
    const baseVersions: string[] = [];
    const pauseVersions: string[] = [];
    for (let index = 0; index < counters.length; index += 6) {
      const [count, extra, limit, bypass, baseVersion, pauseVersion] =
        counters.slice(index, index + 6);
      if (
        typeof count !== 'number' ||
        !Number.isSafeInteger(count) ||
        count < 0
      ) {
        throw new Error('Invalid quota Redis usage');
      }
      if (
        typeof extra !== 'number' ||
        !Number.isInteger(extra) ||
        extra < 0 ||
        extra > MAX_WINDOW_BONUS
      ) {
        throw new Error('Invalid quota Redis bonus');
      }
      if (
        typeof limit !== 'number' ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > MAX_BASE_LIMIT ||
        typeof bypass !== 'number' ||
        !Number.isSafeInteger(bypass) ||
        (bypass !== 0 &&
          bypass !== 1 &&
          (bypass <= sampledAt || bypass > 8.64e15))
      )
        throw new Error('Invalid quota Redis policy');
      if (
        typeof baseVersion !== 'string' ||
        !/^[0-9]{19}$/.test(baseVersion) ||
        typeof pauseVersion !== 'string' ||
        !/^[0-9]{19}$/.test(pauseVersion)
      )
        throw new Error('Invalid quota Redis policy version');
      baseVersions.push(baseVersion);
      pauseVersions.push(pauseVersion);
      base.push(limit);
      pause.push(bypass);
      used.push(count);
      bonus.push(extra);
    }
    return {
      windowEnd,
      sampledAt,
      used,
      bonus,
      base,
      pause,
      baseVersions,
      pauseVersions,
    };
  }

  async currentWindowEnd(): Promise<number> {
    return this.parseWindowEnd(
      await this.quota.evaluate(CURRENT_QUOTA_WINDOW_SCRIPT, [], []),
    );
  }

  private parseWindowEnd(reply: unknown): number {
    if (
      typeof reply !== 'number' ||
      !Number.isSafeInteger(reply) ||
      reply <= 0 ||
      reply > 8.64e15 ||
      reply % 3_600_000 !== 0
    ) {
      throw new Error('Invalid quota Redis window');
    }
    return reply;
  }

  async resetUsage(accountId: string, operationId: string, windowEnd: number) {
    let dispatched = false;
    try {
      const reply = await this.evaluateReset(
        accountId,
        operationId,
        windowEnd,
        'apply',
        () => {
          dispatched = true;
        },
      );
      if (reply === 'applied' || reply === 'expired') return reply;
      throw new Error('Invalid quota reset reply');
    } catch (error) {
      // Only a failure before hand-off to node-redis proves non-application.
      if (!dispatched) return 'not_applied' as const;
      throw error;
    }
  }

  async resetReceipt(
    accountId: string,
    operationId: string,
    windowEnd: number,
  ) {
    const reply = await this.evaluateReset(
      accountId,
      operationId,
      windowEnd,
      'inspect',
    );
    if (reply === 'applied' || reply === 'expired' || reply === null)
      return reply;
    throw new Error('Invalid quota reset receipt reply');
  }

  private evaluateReset(
    accountId: string,
    operationId: string,
    windowEnd: number,
    mode: 'apply' | 'inspect',
    onDispatch?: () => void,
  ) {
    return this.quota.evaluate(
      RESET_QUOTA_SCRIPT,
      [quotaKey(accountId), resetReceiptKey(operationId)],
      [accountId, String(windowEnd), mode],
      onDispatch,
    );
  }

  async addExtraRequests(intent: GrantIdentity, windowEnd: number) {
    let dispatched = false;
    try {
      const result = await this.evaluateGrant(
        intent,
        windowEnd,
        'apply',
        () => {
          dispatched = true;
        },
      );
      if (result !== null) return result;
      throw new Error('Missing quota grant outcome');
    } catch (error) {
      if (!dispatched) return 'not_applied' as const;
      throw error;
    }
  }

  extraRequestsReceipt(intent: GrantIdentity, windowEnd: number) {
    return this.evaluateGrant(intent, windowEnd, 'inspect');
  }

  private async evaluateGrant(
    intent: GrantIdentity,
    windowEnd: number,
    mode: 'apply' | 'inspect',
    onDispatch?: () => void,
  ) {
    const { targetId, actorId, operationId, amount } = intent;
    const reply = await this.quota.evaluate(
      GRANT_QUOTA_SCRIPT,
      [bonusKey(targetId), grantReceiptKey(operationId)],
      [actorId, targetId, String(windowEnd), String(amount), mode],
      onDispatch,
    );
    if (
      reply === 'applied' ||
      reply === 'expired' ||
      reply === 'cap_exceeded' ||
      reply === 'not_applied' ||
      reply === null
    ) {
      return reply;
    }
    throw new Error('Invalid quota grant reply');
  }

  async decisionTime(): Promise<number> {
    const reply = await this.quota.evaluate(
      "local t = redis.call('TIME'); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)",
      [],
      [],
    );
    if (typeof reply !== 'number' || !Number.isSafeInteger(reply) || reply <= 0)
      throw new Error('Invalid Redis decision time');
    return reply;
  }

  async policyOperation(
    intent: PolicyWrite,
    mode: 'apply' | 'inspect' | 'restore',
  ) {
    const field = intent.action === 'set_base_limit' ? 'base' : 'pause';
    const pause = intent.pause;
    const payload =
      intent.action === 'set_base_limit'
        ? intent.baseLimit
        : intent.action === 'resume_throttling'
          ? 0
          : pause?.mode === 'indefinite'
            ? 1
            : (intent.pausedUntil?.getTime() ?? NaN);
    if (
      !/^[0-9]{19}$/.test(intent.policyVersion) ||
      !Number.isSafeInteger(payload) ||
      (intent.action === 'pause_throttling' &&
        (intent.pause.mode === 'indefinite'
          ? intent.pausedUntil !== null
          : !isFinitePauseDeadline(payload)))
    )
      throw new Error('Invalid quota policy operation');
    const identity = JSON.stringify([
      intent.operationId,
      intent.actorId,
      intent.targetId,
      intent.action,
      intent.policyVersion,
      intent.expectedVersion,
      payload,
      pause?.mode,
      pause?.mode === 'duration' ? pause.sampledAt : null,
      pause?.mode === 'duration'
        ? pause.minutes
        : pause?.mode === 'until'
          ? pause.until
          : null,
    ]);
    let dispatched = false;
    try {
      const reply = await this.quota.evaluate(
        WRITE_POLICY_SCRIPT,
        [policyKey(intent.targetId)],
        [
          field,
          intent.policyVersion,
          String(payload),
          'receipt:' + intent.operationId,
          identity,
          mode,
          intent.expectedVersion,
          String(pause?.mode === 'duration' ? pause.sampledAt : 0),
        ],
        () => {
          dispatched = true;
        },
      );
      if (
        reply === 'applied' ||
        reply === 'superseded' ||
        reply === 'not_applied' ||
        reply === 'expired' ||
        (mode === 'inspect' && reply === null)
      )
        return reply;
      throw new Error('Invalid policy operation reply');
    } catch (error) {
      if (mode === 'apply' && !dispatched) return 'not_applied' as const;
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.quota.close();
    this.snapshots.close();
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
        (admitted === 1 || admitted === 2) &&
        typeof remaining === 'number' &&
        Number.isInteger(remaining) &&
        remaining >= 0 &&
        remaining <=
          MAX_BASE_LIMIT + MAX_WINDOW_BONUS - (admitted === 1 ? 1 : 0) &&
        retryAfter === 0
      ) {
        return admitted === 2
          ? { admitted: true, bypassed: true, remaining }
          : { admitted: true, remaining };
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
