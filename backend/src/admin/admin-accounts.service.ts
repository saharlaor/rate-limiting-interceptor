import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, Equal, MoreThan, type Repository } from 'typeorm';
import {
  ACTIVE_ACCOUNT_CAP,
  ACTIVITY_RANGES,
  EVENT_CAP,
  RequestActivityStore,
  type ActivityRange,
} from '../activity/request-activity.store.js';
import { Account, type AccountIdentity } from '../identity/account.entity.js';
import { QUOTA_STORE } from '../rate-limit/quota-store.js';
import type { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';

export const QUOTA_STATUSES = ['OK', 'Warning', 'Exceeded', 'Paused'] as const;
const SCAN_CAP = 100;

interface AccountFilters {
  id?: string;
  status?: (typeof QUOTA_STATUSES)[number];
  lastActive?: ActivityRange;
}

type Snapshot = Awaited<ReturnType<RedisQuotaStore['snapshot']>>;

function readSql<T>(read: Promise<T>) {
  return read.catch(() => {
    throw new ServiceUnavailableException('Unable to read dashboard data');
  });
}

function statusFor(used: number, quota: number, pause: number) {
  if (pause !== 0) return 'Paused';
  if (used >= quota) return 'Exceeded';
  return used * 10 >= quota * 9 ? 'Warning' : 'OK';
}

function quotaView(
  account: AccountIdentity,
  snapshot: Snapshot,
  index: number,
  lastRequestAt?: Date,
) {
  const { used, bonus, base, pause, baseVersions, pauseVersions } = snapshot;
  const effectiveQuota = base[index] + bonus[index];
  return {
    id: account.id,
    email: account.email,
    role: account.role,
    used: used[index],
    bonus: bonus[index],
    baseLimit: base[index],
    baseVersion: baseVersions[index],
    pauseVersion: pauseVersions[index],
    paused: pause[index] !== 0,
    pausedUntil: pause[index] > 1 ? new Date(pause[index]).toISOString() : null,
    remaining: Math.max(0, effectiveQuota - used[index]),
    effectiveQuota,
    status: statusFor(used[index], effectiveQuota, pause[index]),
    lastRequestAt: lastRequestAt ?? null,
  };
}

const identityColumns = { id: true, email: true, role: true } as const;

@Injectable()
export class AdminAccountsService {
  constructor(
    @InjectRepository(Account)
    private readonly accounts: Pick<Repository<Account>, 'find'>,
    @Inject(QUOTA_STORE)
    private readonly quota: Pick<RedisQuotaStore, 'snapshot'>,
    @Inject(RequestActivityStore)
    private readonly activity: Pick<
      RequestActivityStore,
      'latest' | 'analytics' | 'history' | 'lastReset'
    >,
  ) {}

  private snapshot(ids: string[]) {
    return this.quota.snapshot(ids).catch(() => {
      throw new ServiceUnavailableException('Unable to read current quota');
    });
  }

  async page(limit: number, after?: string, filters: AccountFilters = {}) {
    const scan = filters.status || filters.lastActive ? SCAN_CAP : limit;
    const afterId = after ? MoreThan(after) : undefined;
    const id = filters.id
      ? afterId
        ? And(Equal(filters.id), afterId)
        : Equal(filters.id)
      : afterId;
    const rows = await readSql(
      this.accounts.find({
        select: identityColumns,
        order: { id: 'ASC' },
        where: id ? { id } : undefined,
        take: scan + 1,
      }),
    );
    const scanned = rows.slice(0, scan);
    const ids = scanned.map((row) => row.id);
    const snapshot = await this.snapshot(ids);
    const { windowEnd, sampledAt } = snapshot;
    const latest = await readSql(this.activity.latest(ids, sampledAt));
    const accounts: ReturnType<typeof quotaView>[] = [];
    let evaluated = 0;
    let nextBoundary = windowEnd;
    for (const [index, row] of scanned.entries()) {
      evaluated = index + 1;
      const pause = snapshot.pause[index];
      if (pause > 1) nextBoundary = Math.min(nextBoundary, pause);
      const last = latest.get(row.id);
      const activeThrough =
        filters.lastActive && last
          ? last.getTime() + ACTIVITY_RANGES[filters.lastActive]
          : undefined;
      if (
        filters.lastActive &&
        (activeThrough === undefined || activeThrough < sampledAt)
      )
        continue;
      const view = quotaView(row, snapshot, index, last);
      if (filters.status && view.status !== filters.status) continue;
      if (activeThrough !== undefined)
        nextBoundary = Math.min(nextBoundary, activeThrough + 1);
      accounts.push(view);
      if (accounts.length === limit) break;
    }

    return {
      accounts,
      windowEnd: new Date(windowEnd).toISOString(),
      sampledAt,
      nextBoundary,
      nextCursor: rows.length > evaluated ? rows[evaluated - 1].id : null,
    };
  }

  async detail(
    id: string,
    range: ActivityRange,
    limit: number,
    after?: string,
  ) {
    const [account] = await readSql(
      this.accounts.find({ select: identityColumns, where: { id }, take: 1 }),
    );
    if (!account) throw new NotFoundException('Target account not found');
    const snapshot = await this.snapshot([id]);
    const { sampledAt, windowEnd } = snapshot;
    const [latest, lastReset, history] = await readSql(
      Promise.all([
        this.activity.latest([id], sampledAt),
        this.activity.lastReset(id),
        this.activity.history(id, sampledAt, range, limit, after),
      ]),
    );

    return {
      account: quotaView(account, snapshot, 0, latest.get(id)),
      sampledAt,
      windowEnd: new Date(windowEnd).toISOString(),
      lastReset,
      ...history,
    };
  }

  async analytics() {
    const clock = await this.snapshot([]);
    const data = await readSql(
      this.activity.analytics(clock.sampledAt, clock.windowEnd),
    );
    const hourAvailable = data.hourEvents <= EVENT_CAP;
    let warning = 0;
    let unpaused = 0;
    let nextBoundary = clock.windowEnd;
    let nearLimit = null;
    if (hourAvailable && data.activeIds.length <= ACTIVE_ACCOUNT_CAP) {
      if (data.activeIds.length > 0) {
        const live = await this.snapshot(data.activeIds);
        if (live.windowEnd !== clock.windowEnd)
          throw new ServiceUnavailableException(
            'Quota window changed during analytics; retry',
          );
        for (const [index, pause] of live.pause.entries()) {
          if (pause > 1) nextBoundary = Math.min(nextBoundary, pause);
          if (pause !== 0) continue;
          unpaused++;
          if (
            statusFor(
              live.used[index],
              live.base[index] + live.bonus[index],
              pause,
            ) === 'Warning'
          )
            warning++;
        }
      }
      nearLimit = {
        warning,
        unpaused,
        percent: unpaused === 0 ? 0 : (100 * warning) / unpaused,
      };
    }
    return {
      totalRegistered: data.totalRegistered,
      rejectedTodayUtc: data.rejected <= EVENT_CAP ? data.rejected : null,
      topUsers: hourAvailable ? data.topUsers : null,
      nearLimit,
      sampledAt: clock.sampledAt,
      windowEnd: new Date(clock.windowEnd).toISOString(),
      nextBoundary,
    };
  }
}
