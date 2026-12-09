import { restoreQuotaPolicy } from './restore-quota-policy.js';

it('requires the configured Redis connection even with an empty policy audit', async () => {
  const audit = {
    policyRestorePage: vi.fn().mockResolvedValue([]),
    resolve: vi.fn(),
  };
  const quota = {
    decisionTime: vi
      .fn()
      .mockRejectedValueOnce(new Error('Redis unavailable'))
      .mockResolvedValueOnce(1),
    policyOperation: vi.fn(),
  };
  await expect(restoreQuotaPolicy(audit, quota)).rejects.toThrow(
    'Redis unavailable',
  );
  expect(audit.policyRestorePage).not.toHaveBeenCalled();
  await expect(restoreQuotaPolicy(audit, quota)).resolves.toBe(0);
  expect(quota.policyOperation).not.toHaveBeenCalled();
});
