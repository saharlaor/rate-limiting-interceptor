import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, type Repository } from 'typeorm';
import { Account } from '../identity/account.entity.js';
import { QUOTA_STORE } from '../rate-limit/quota-store.js';
import type { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';

@Injectable()
export class AdminAccountsService {
  constructor(
    @InjectRepository(Account)
    private readonly accounts: Pick<Repository<Account>, 'find'>,
    @Inject(QUOTA_STORE)
    private readonly quota: Pick<RedisQuotaStore, 'snapshot'>,
  ) {}

  async page(limit: number, after?: string) {
    const rows = await this.accounts.find({
      select: { id: true, email: true, role: true },
      order: { id: 'ASC' },
      where: after ? { id: MoreThan(after) } : undefined,
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const {
      windowEnd,
      sampledAt,
      used,
      bonus,
      base,
      pause,
      baseVersions,
      pauseVersions,
    } = await this.quota.snapshot(page.map(({ id }) => id)).catch(() => {
      throw new ServiceUnavailableException('Unable to read current quota');
    });

    return {
      accounts: page.map(({ id, email, role }, index) => {
        const effectiveQuota = base[index] + bonus[index];
        return {
          id,
          email,
          role,
          used: used[index],
          bonus: bonus[index],
          baseLimit: base[index],
          baseVersion: baseVersions[index],
          pauseVersion: pauseVersions[index],
          paused: pause[index] !== 0,
          pausedUntil:
            pause[index] > 1 ? new Date(pause[index]).toISOString() : null,
          remaining: Math.max(0, effectiveQuota - used[index]),
          effectiveQuota,
        };
      }),
      windowEnd: new Date(windowEnd).toISOString(),
      sampledAt,
      nextCursor: rows.length > limit ? page[limit - 1].id : null,
    };
  }
}
