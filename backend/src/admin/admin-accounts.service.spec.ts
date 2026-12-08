import { ServiceUnavailableException } from '@nestjs/common';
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
          remaining: 30,
          effectiveQuota: 125,
        },
      ],
      nextCursor: 'a',
      windowEnd: '2026-12-08T12:00:00.000Z',
      sampledAt: 1,
    });
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(['a']);
  });

  it('returns 503 when Redis cannot provide a snapshot', async () => {
    const find = vi.fn().mockResolvedValue(rows);
    const snapshot = vi.fn().mockRejectedValue(new Error('unavailable'));
    await expect(
      new AdminAccountsService({ find }, { snapshot }).page(20),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
