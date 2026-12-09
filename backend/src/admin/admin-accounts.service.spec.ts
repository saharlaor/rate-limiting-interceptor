import type { Account } from '../identity/account.entity.js';
import { AdminAccountsService } from './admin-accounts.service.js';

const rows: Account[] = [
  { id: 'a', email: 'a@example.test', role: 'user', passwordHash: 'fixture' },
  { id: 'b', email: 'b@example.test', role: 'admin', passwordHash: 'fixture' },
];

describe('AdminAccountsService', () => {
  it('projects only page accounts and current quota', async () => {
    const find = vi.fn().mockResolvedValue(rows);
    const snapshot = vi.fn().mockResolvedValue({
      windowEnd: Date.parse('2026-12-08T12:00:00.000Z'),
      sampledAt: 1,
      used: [95],
      bonus: [25],
      base: [70],
      pause: [1],
      baseVersions: ['0000000000000000001'],
      pauseVersions: ['0000000000000000002'],
    });
    const service = new AdminAccountsService({ find }, { snapshot });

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
        },
      ],
      nextCursor: 'a',
      windowEnd: '2026-12-08T12:00:00.000Z',
      sampledAt: 1,
    });
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(['a']);
  });
});
