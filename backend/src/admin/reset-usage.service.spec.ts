import { ZERO_POLICY_VERSION } from '../rate-limit/quota-policy.script.js';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { AdminOperationStore } from './admin-operation.store.js';
import { ResetUsageService } from './reset-usage.service.js';

const intent = {
  operationId: 'operation',
  actorId: 'admin',
  targetId: 'user',
  windowEnd: '1970-01-01T01:00:00.000Z',
};
const pending = {
  ...intent,
  action: 'reset_usage' as const,
  windowEnd: new Date(3_600_000),
  outcome: 'pending' as const,
  createdAt: new Date(0),
  resolvedAt: null,
};
const applied = {
  ...pending,
  outcome: 'applied' as const,
  resolvedAt: new Date(1),
};

describe('ResetUsageService', () => {
  const audit = {
    find: vi.fn<AdminOperationStore['find']>(),
    targetExists: vi.fn<AdminOperationStore['targetExists']>(),
    insert: vi.fn<AdminOperationStore['insert']>(),
    resolve: vi.fn<AdminOperationStore['resolve']>(),
  };
  const redis = {
    policyOperation:
      vi.fn<
        import('../rate-limit/redis-quota.store.js').RedisQuotaStore['policyOperation']
      >(),
    currentWindowEnd: vi.fn<() => Promise<number>>(),
    resetUsage: vi.fn<() => Promise<'applied' | 'expired' | 'not_applied'>>(),
    addExtraRequests:
      vi.fn<
        () => Promise<'applied' | 'expired' | 'cap_exceeded' | 'not_applied'>
      >(),
    extraRequestsReceipt:
      vi.fn<() => Promise<'applied' | 'expired' | 'cap_exceeded' | null>>(),
    resetReceipt: vi.fn<() => Promise<'applied' | 'expired' | null>>(),
  };
  const service = new ResetUsageService(audit, redis);

  beforeEach(() => {
    vi.resetAllMocks();
    audit.find.mockResolvedValue(null);
    audit.targetExists.mockResolvedValue(true);
    audit.insert.mockResolvedValue(pending);
    audit.resolve.mockResolvedValue(applied);
    redis.currentWindowEnd.mockResolvedValue(pending.windowEnd.getTime());
    redis.resetUsage.mockResolvedValue('applied');
    redis.resetReceipt.mockResolvedValue(null);
  });

  it('preserves the reserved timed intent after an ambiguous Redis response', async () => {
    const finite = {
      actorId: intent.actorId,
      targetId: intent.targetId,
      operationId: intent.operationId,
      action: 'pause_throttling' as const,
      pause: { mode: 'duration' as const, minutes: 15, sampledAt: 100_000 },
      expectedVersion: ZERO_POLICY_VERSION,
    };
    const pausedUntil = new Date(1_000_000);
    const reserved = {
      ...finite,
      pausedUntil,
      policyVersion: '0000000000000000001',
      createdAt: new Date(0),
      resolvedAt: null,
      outcome: 'pending' as const,
    };
    audit.insert.mockResolvedValue(reserved);
    redis.policyOperation
      .mockRejectedValueOnce(new Error('lost reply'))
      .mockResolvedValueOnce(null);
    await expect(service.changePolicy(finite)).resolves.toEqual(reserved);
    expect(audit.insert).toHaveBeenCalledExactlyOnceWith({
      ...finite,
      pausedUntil,
    });
    audit.find.mockResolvedValue(reserved);
    const confirmed = {
      ...reserved,
      resolvedAt: new Date(1),
      outcome: 'applied' as const,
    };
    audit.resolve.mockResolvedValue(confirmed);
    redis.policyOperation.mockResolvedValue('applied');
    await expect(
      service.changePolicy({
        ...finite,
        pause: { mode: 'until', until: pausedUntil.toISOString() },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.status(finite.operationId, finite.actorId),
    ).resolves.toEqual(confirmed);
    expect(redis.policyOperation.mock.calls).toEqual([
      [reserved, 'apply'],
      [reserved, 'inspect'],
      [reserved, 'inspect'],
    ]);
  });

  it.each([true, false])(
    'reconciles policy close races (close wins: %s)',
    async (closeWins) => {
      const policy = {
        operationId: intent.operationId,
        targetId: intent.targetId,
        actorId: intent.actorId,
        expectedVersion: ZERO_POLICY_VERSION,
        action: 'resume_throttling' as const,
      };
      const winner = {
        ...policy,
        policyVersion: '0000000000000000001',
        pausedUntil: null,
        createdAt: new Date(0),
        resolvedAt: closeWins ? new Date(0) : null,
        outcome: closeWins ? ('closed' as const) : ('pending' as const),
      };
      redis.policyOperation.mockResolvedValue(null);
      // The winner becomes visible after the loser's initial lookup.
      audit.find.mockResolvedValueOnce(null).mockResolvedValue(winner);
      if (closeWins) {
        audit.insert.mockRejectedValueOnce(new Error('lost close response'));
        await expect(service.closePolicy(policy)).rejects.toMatchObject({
          status: 503,
        });
        await expect(service.changePolicy(policy)).resolves.toEqual(winner);
        await expect(
          service.status(policy.operationId, policy.actorId),
        ).resolves.toEqual(winner);
        await expect(service.closePolicy(policy)).resolves.toEqual(winner);
        expect(redis.policyOperation).not.toHaveBeenCalled();
      } else {
        audit.insert.mockResolvedValueOnce(null);
        await expect(service.closePolicy(policy)).resolves.toEqual(winner);
        expect(redis.policyOperation).toHaveBeenCalledExactlyOnceWith(
          winner,
          'inspect',
        );
      }
      expect(audit.insert).toHaveBeenCalledExactlyOnceWith({
        ...policy,
        close: true,
        pausedUntil: null,
      });
      await expect(
        service.closePolicy({ ...policy, actorId: 'other' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(audit.resolve).not.toHaveBeenCalled();
    },
  );

  it('keeps the original duration deadline when a failed reservation is retried', async () => {
    const policy = {
      operationId: intent.operationId,
      actorId: intent.actorId,
      targetId: intent.targetId,
      action: 'pause_throttling' as const,
      pause: { mode: 'duration' as const, sampledAt: 100_000, minutes: 1 },
      expectedVersion: ZERO_POLICY_VERSION,
    };
    const reservation = { ...policy, pausedUntil: new Date(160_000) };
    const row = {
      ...reservation,
      policyVersion: '0000000000000000001',
      outcome: 'pending' as const,
      createdAt: new Date(0),
      resolvedAt: null,
    };
    const expired = {
      ...row,
      outcome: 'expired' as const,
      resolvedAt: new Date(160_001),
    };
    audit.insert
      .mockRejectedValueOnce(new Error('rolled back'))
      .mockResolvedValueOnce(row);
    await expect(service.changePolicy(policy)).rejects.toMatchObject({
      status: 503,
    });
    redis.policyOperation.mockResolvedValueOnce('expired');
    audit.resolve.mockResolvedValueOnce(expired);
    await expect(service.changePolicy(policy)).resolves.toEqual(expired);
    expect(audit.insert.mock.calls).toEqual([[reservation], [reservation]]);
    expect(redis.policyOperation).toHaveBeenCalledExactlyOnceWith(row, 'apply');
  });

  it('reconciles a capped grant and rejects changed amounts and cross-action reuse', async () => {
    const grant = { ...intent, amount: 25 };
    const pendingGrant = {
      ...pending,
      action: 'add_extra_requests' as const,
      amount: 25,
      outcome: 'pending' as const,
    };
    const capped = {
      ...pendingGrant,
      outcome: 'cap_exceeded' as const,
      resolvedAt: new Date(1),
    };
    audit.insert.mockResolvedValue(pendingGrant);
    audit.resolve.mockResolvedValue(capped);
    redis.addExtraRequests.mockRejectedValue(new Error('lost Redis response'));
    redis.extraRequestsReceipt.mockResolvedValue('cap_exceeded');
    await expect(service.addExtraRequests(grant)).resolves.toEqual(capped);
    expect(audit.insert).toHaveBeenCalledExactlyOnceWith({
      ...grant,
      action: 'add_extra_requests',
    });
    expect(audit.insert).toHaveBeenCalledBefore(redis.addExtraRequests);
    expect(redis.currentWindowEnd).not.toHaveBeenCalled();

    audit.find.mockResolvedValue(capped);
    await expect(service.addExtraRequests(grant)).resolves.toEqual(capped);
    await expect(
      service.addExtraRequests({ ...grant, amount: 26 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.reset(intent)).rejects.toBeInstanceOf(
      ConflictException,
    );
    audit.find.mockResolvedValue(pending);
    await expect(service.addExtraRequests(grant)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(redis.addExtraRequests).toHaveBeenCalledTimes(1);
    expect(redis.extraRequestsReceipt).toHaveBeenCalledTimes(1);
    expect(redis.resetUsage).not.toHaveBeenCalled();
    expect(redis.resetReceipt).not.toHaveBeenCalled();
  });

  it('never sends a mutation when the pending insert is unconfirmed', async () => {
    audit.insert.mockRejectedValue(new Error('lost SQL response'));
    await expect(service.reset(intent)).rejects.toMatchObject({ status: 503 });
    expect(redis.resetUsage).not.toHaveBeenCalled();
  });

  it('cannot apply the same intent in hour B after the insert did not commit in hour A', async () => {
    audit.insert.mockRejectedValueOnce(new Error('transaction rolled back'));
    await expect(service.reset(intent)).rejects.toMatchObject({ status: 503 });
    expect(audit.insert).toHaveBeenCalledWith(intent);

    redis.currentWindowEnd.mockResolvedValue(7_200_000);
    await expect(service.reset(intent)).rejects.toThrow(
      'Requested window is not the current Redis quota window',
    );
    expect(audit.insert).toHaveBeenCalledTimes(1);
    expect(redis.resetUsage).not.toHaveBeenCalled();
    expect(redis.resetReceipt).not.toHaveBeenCalled();
  });

  it('rejects a future window before inserting or dispatching', async () => {
    await expect(
      service.reset({ ...intent, windowEnd: '1970-01-01T02:00:00.000Z' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.insert).not.toHaveBeenCalled();
    expect(redis.resetUsage).not.toHaveBeenCalled();
  });

  it('reconciles a matching reservation that commits during the window check', async () => {
    audit.find.mockResolvedValueOnce(null).mockResolvedValueOnce(pending);
    redis.currentWindowEnd.mockResolvedValue(7_200_000);
    redis.resetReceipt.mockResolvedValue('applied');

    await expect(service.reset(intent)).resolves.toEqual(applied);
    expect(redis.resetReceipt).toHaveBeenCalledWith(
      intent.targetId,
      intent.operationId,
      pending.windowEnd.getTime(),
    );
    expect(audit.insert).not.toHaveBeenCalled();
    expect(redis.resetUsage).not.toHaveBeenCalled();
  });

  it('does not dispatch on retry if an unconfirmed insert did commit', async () => {
    audit.insert.mockRejectedValue(new Error('lost SQL response'));
    await expect(service.reset(intent)).rejects.toMatchObject({ status: 503 });
    audit.find.mockResolvedValue(pending);
    await expect(service.reset(intent)).resolves.toEqual(pending);
    expect(redis.resetReceipt).toHaveBeenCalledExactlyOnceWith(
      intent.targetId,
      intent.operationId,
      pending.windowEnd.getTime(),
    );
    expect(redis.resetUsage).not.toHaveBeenCalled();
    expect(audit.resolve).not.toHaveBeenCalled();
  });

  it('does not access Redis for a missing target', async () => {
    audit.targetExists.mockResolvedValue(false);
    await expect(service.reset(intent)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(redis.currentWindowEnd).not.toHaveBeenCalled();
  });

  it.each([
    { actorId: 'another-admin' },
    { targetId: 'another-user' },
    { windowEnd: '1970-01-01T02:00:00.000Z' },
  ])('rejects a conflicting operation ID for %j', async (mismatch) => {
    audit.find.mockResolvedValue(pending);
    await expect(
      service.reset({ ...intent, ...mismatch }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(redis.resetUsage).not.toHaveBeenCalled();
    expect(redis.resetReceipt).not.toHaveBeenCalled();
    expect(redis.currentWindowEnd).not.toHaveBeenCalled();
  });

  it('returns a confirmed duplicate from SQL alone', async () => {
    audit.find.mockResolvedValue(applied);
    await expect(service.reset(intent)).resolves.toEqual(applied);
    expect(redis.resetUsage).not.toHaveBeenCalled();
    expect(redis.resetReceipt).not.toHaveBeenCalled();
  });

  it('uses the receipt to confirm an ambiguous write without dispatching again', async () => {
    redis.resetUsage.mockRejectedValue(new Error('lost Redis response'));
    await expect(service.reset(intent)).resolves.toEqual(pending);
    audit.find.mockResolvedValue(pending);
    redis.currentWindowEnd.mockResolvedValue(7_200_000);
    redis.resetReceipt.mockResolvedValue('applied');
    await expect(service.reset(intent)).resolves.toEqual(applied);
    expect(redis.resetUsage).toHaveBeenCalledTimes(1);
    expect(redis.currentWindowEnd).toHaveBeenCalledTimes(1);
    expect(redis.resetUsage).toHaveBeenCalledWith(
      intent.targetId,
      intent.operationId,
      pending.windowEnd.getTime(),
    );
  });

  it('preserves pending if outcome recording fails and permits later confirmation', async () => {
    audit.resolve.mockRejectedValue(new Error('result write unavailable'));
    await expect(service.reset(intent)).resolves.toEqual(pending);
    expect(audit.resolve).toHaveBeenCalledTimes(3);
    audit.find.mockResolvedValue(pending);
    audit.resolve.mockResolvedValue(applied);
    redis.resetReceipt.mockResolvedValue('applied');
    await expect(service.reset(intent)).resolves.toEqual(applied);
    expect(redis.resetUsage).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch when another request won the insert', async () => {
    audit.insert.mockResolvedValue(null);
    audit.find.mockResolvedValueOnce(null).mockResolvedValueOnce(pending);
    await expect(service.reset(intent)).resolves.toEqual(pending);
    expect(redis.resetUsage).not.toHaveBeenCalled();
  });

  it('records proven non-dispatch as a terminal outcome', async () => {
    const notApplied = { ...applied, outcome: 'not_applied' as const };
    redis.resetUsage.mockResolvedValue('not_applied');
    audit.resolve.mockResolvedValue(notApplied);
    await expect(service.reset(intent)).resolves.toEqual(notApplied);
    expect(redis.resetReceipt).not.toHaveBeenCalled();
  });

  it('records expiry only with affirmative evidence', async () => {
    const expired = { ...applied, outcome: 'expired' as const };
    redis.resetUsage.mockResolvedValue('expired');
    audit.resolve.mockResolvedValue(expired);
    await expect(service.reset(intent)).resolves.toEqual(expired);
    expect(audit.resolve).toHaveBeenCalledWith(intent.operationId, 'expired');
  });
});
