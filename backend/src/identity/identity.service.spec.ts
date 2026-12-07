import { PasswordHasher } from '@nestjs/authentication';
import type { Repository } from 'typeorm';
import { Account } from './account.entity.js';
import { IdentityService } from './identity.service.js';

describe('IdentityService', () => {
  const findOneBy = vi.fn();
  const hasher = new PasswordHasher({ logN: 10 });
  const service = new IdentityService(
    { findOneBy } as unknown as Repository<Account>,
    hasher,
  );

  it('normalizes email and exposes only account identity after verifying the password', async () => {
    findOneBy.mockResolvedValue({
      id: 'user-id',
      email: 'user@example.test',
      role: 'user',
      passwordHash: await hasher.hash('test password'),
    });
    await expect(
      service.verifyPassword(' USER@example.test ', 'test password'),
    ).resolves.toEqual({
      id: 'user-id',
      email: 'user@example.test',
      role: 'user',
    });
    expect(findOneBy).toHaveBeenLastCalledWith({ email: 'user@example.test' });
    await expect(
      service.verifyPassword('user@example.test', 'wrong password'),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('runs the hasher for unknown accounts and returns the same denial', async () => {
    findOneBy.mockResolvedValue(null);
    const verify = vi.spyOn(hasher, 'verify');
    try {
      await expect(
        service.verifyPassword('missing@example.test', 'test password'),
      ).rejects.toMatchObject({ status: 401 });
      expect(verify).toHaveBeenCalledWith('test password', undefined);
    } finally {
      verify.mockRestore();
    }
  });
});
