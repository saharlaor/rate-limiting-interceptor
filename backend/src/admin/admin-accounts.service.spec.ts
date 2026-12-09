import { ACTIVE_ACCOUNT_CAP } from '../activity/request-activity.store.js';
import type { Account } from '../identity/account.entity.js';
import { AdminAccountsService } from './admin-accounts.service.js';

const rows = [
  { id: 'a', email: 'a@example.test', role: 'user', passwordHash: 'fixture' },
  { id: 'b', email: 'b@example.test', role: 'admin', passwordHash: 'fixture' },
] satisfies Account[];

const activity = {
  latest: vi.fn(),
  analytics: vi.fn(),
  history: vi.fn(),
  lastReset: vi.fn(),
};
const windowEnd = Date.parse('2026-12-08T12:00:00.000Z');
const sampledAt = windowEnd - 1000;

describe('AdminAccountsService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    activity.latest.mockResolvedValue(new Map());
  });
  it('projects only page accounts and current quota', async () => {
    const find = vi.fn().mockResolvedValue(rows);
    const snapshot = vi.fn().mockResolvedValue({
      windowEnd,
      sampledAt: 1,
      used: [95],
      bonus: [25],
      base: [70],
      pause: [1],
      baseVersions: ['0000000000000000001'],
      pauseVersions: ['0000000000000000002'],
    });
    const service = new AdminAccountsService({ find }, { snapshot }, activity);

    await expect(service.page(1)).resolves.toEqual({
      accounts: [
        {
          id: 'a',
          email: 'a@example.test',
          role: 'user',
          used: 95,
          bonus: 25,
          baseLimit: 70,
          baseVersion: '0000000000000000001',
          pauseVersion: '0000000000000000002',
          paused: true,
          pausedUntil: null,
          remaining: 0,
          effectiveQuota: 95,
          status: 'Paused',
          lastRequestAt: null,
        },
      ],
      nextCursor: 'a',
      nextBoundary: windowEnd,
      windowEnd: '2026-12-08T12:00:00.000Z',
      sampledAt: 1,
    });
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(['a']);
  });

  it('advances past the bounded scan even when no account matches', async () => {
    const candidates = Array.from({ length: 101 }, (_, index) => ({
      ...rows[0],
      id: String(index),
    }));
    const find = vi.fn().mockResolvedValue(candidates);
    const snapshot = vi.fn().mockResolvedValue({
      windowEnd,
      sampledAt,
      used: Array(100).fill(89),
      base: Array(100).fill(100),
      pause: Array(100).fill(0),
      bonus: Array(100).fill(0),
      baseVersions: [],
      pauseVersions: [],
    });
    const service = new AdminAccountsService({ find }, { snapshot }, activity);
    const page = await service.page(20, undefined, { status: 'Warning' });
    expect(page.accounts).toEqual([]);
    expect(page.nextCursor).toBe(candidates[99].id);
    expect(find).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ take: 101 }),
    );
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(
      candidates.slice(0, 100).map(({ id }) => id),
    );
  });

  it('reports the pause expiry for an exact account hidden by a status filter', async () => {
    const expiry = sampledAt + 500;
    const find = vi.fn().mockResolvedValue([rows[0]]);
    const sample = {
      windowEnd,
      sampledAt,
      used: [0],
      base: [100],
      pause: [expiry],
      bonus: [0],
      baseVersions: [],
      pauseVersions: [],
    };
    const snapshot = vi.fn().mockResolvedValue(sample);
    const service = new AdminAccountsService({ find }, { snapshot }, activity);
    const filters = { id: rows[0].id, status: 'OK' } as const;

    expect(await service.page(20, undefined, filters)).toMatchObject({
      accounts: [],
      nextCursor: null,
      nextBoundary: expiry,
    });
    snapshot.mockResolvedValue({ ...sample, sampledAt: expiry, pause: [0] });
    expect(await service.page(20, undefined, filters)).toMatchObject({
      accounts: [{ id: rows[0].id, status: 'OK' }],
      nextCursor: null,
      nextBoundary: windowEnd,
    });
  });

  it('uses the full observed unpaused set for the warning band and reports overflow explicitly', async () => {
    const snapshot = vi.fn(async (ids: string[]) => ({
      windowEnd,
      sampledAt,
      used: ids.length ? [90, 100, 99, 89] : [],
      base: ids.length ? [100, 100, 100, 100] : [],
      bonus: ids.length ? [0, 0, 0, 0] : [],
      pause: ids.length ? [0, 0, 1, 0] : [],
      baseVersions: [],
      pauseVersions: [],
    }));
    const service = new AdminAccountsService(
      { find: vi.fn() },
      { snapshot },
      activity,
    );
    const summary = {
      totalRegistered: 9,
      rejected: 3,
      hourEvents: 4,
      topUsers: [],
    };
    activity.analytics.mockResolvedValueOnce({
      ...summary,
      activeIds: ['a', 'b', 'c', 'd'],
    });
    await expect(service.analytics()).resolves.toMatchObject({
      nearLimit: { warning: 1, unpaused: 3, percent: 100 / 3 },
      totalRegistered: 9,
    });
    activity.analytics.mockResolvedValueOnce({
      ...summary,
      activeIds: Array(ACTIVE_ACCOUNT_CAP + 1).fill('a'),
    });
    await expect(service.analytics()).resolves.toMatchObject({
      nearLimit: null,
      rejectedTodayUtc: 3,
    });
    expect(snapshot.mock.calls).toEqual([[[]], [['a', 'b', 'c', 'd']], [[]]]);
  });
});
