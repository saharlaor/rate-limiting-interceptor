import { AuthenticationStorage } from '@nestjs/authentication';
import { LessThan, type Repository } from 'typeorm';
import { PostgresSessionStore } from './postgres-session.store.js';
import type { Session } from './session.entity.js';

describe('PostgresSessionStore', () => {
  it('advances activity with a conditional update and reports whether revocation deleted a row', async () => {
    const update = vi.fn();
    const deleteSession = vi
      .fn()
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });
    const repository = {
      update,
      delete: deleteSession,
    } as unknown as Repository<Session>;
    const storage = new AuthenticationStorage();
    const store = new PostgresSessionStore(repository, storage);
    const lastActiveAt = new Date('2026-12-06T10:00:00Z');

    await store.touchSession('session-id', lastActiveAt);
    expect(update).toHaveBeenCalledWith(
      { id: 'session-id', lastActiveAt: LessThan(lastActiveAt) },
      { lastActiveAt },
    );
    await expect(store.deleteSession('session-id')).resolves.toBe(true);
    await expect(store.deleteSession('session-id')).resolves.toBe(false);
    expect(deleteSession).toHaveBeenNthCalledWith(1, { id: 'session-id' });
    expect(storage.sessions).toBe(store);
  });
});
