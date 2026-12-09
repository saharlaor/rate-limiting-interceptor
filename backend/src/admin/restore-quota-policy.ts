import type { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';
import { ResetUsageService } from './reset-usage.service.js';
import type {
  PolicyIdentity,
  PolicyPayload,
} from '../rate-limit/quota-policy.js';
import type { AdminOperationStore } from './admin-operation.store.js';

const PAGE_SIZE = 50;

export async function restoreQuotaPolicy(
  audit: Pick<AdminOperationStore, 'policyRestorePage' | 'resolve'>,
  quota: Pick<RedisQuotaStore, 'policyOperation' | 'decisionTime'>,
) {
  await quota.decisionTime();
  let after: string | null = null;
  let restored = 0;
  for (;;) {
    const page = await audit.policyRestorePage(after, PAGE_SIZE);
    if (!page.length) return restored;
    let revisit = false;
    for (const operation of page) {
      if (operation.outcome !== 'pending') continue;
      const proof = await quota.policyOperation(operation, 'inspect');
      if (!proof) {
        throw new Error(`Unresolved policy operation ${operation.operationId}`);
      }
      await audit.resolve(operation.operationId, proof);
      revisit = true;
    }
    // Resolving a non-applied operation can expose an older confirmed policy.
    if (revisit) continue;
    for (const operation of page) {
      if ((await quota.policyOperation(operation, 'restore')) !== 'applied') {
        throw new Error(
          `Live policy differs from operation ${operation.operationId}`,
        );
      }
      restored++;
    }
    after = page[page.length - 1].targetId;
  }
}

export async function overrideUnresolvedPolicy(
  audit: AdminOperationStore,
  quota: RedisQuotaStore,
  unresolvedId: string,
  decision: PolicyIdentity & PolicyPayload,
) {
  const base = decision.action === 'set_base_limit';
  const old = await audit.latestRestorablePolicy(decision.targetId, base);
  if (old?.operationId !== unresolvedId || old.outcome !== 'pending')
    throw new Error(
      'Override requires the latest pending policy for this field',
    );
  if (await quota.policyOperation(old, 'inspect'))
    throw new Error('Policy receipt exists. Run restore to reconcile it');
  if (await audit.find(decision.operationId))
    throw new Error('Override requires a fresh operation ID');

  const snapshot = await quota.snapshot([decision.targetId]);
  const expectedVersion = (
    base ? snapshot.baseVersions : snapshot.pauseVersions
  )[0];
  const operation = await new ResetUsageService(audit, quota).changePolicy({
    ...decision,
    expectedVersion,
  });
  if (operation.outcome !== 'applied')
    throw new Error(
      `Override not confirmed for operation ${operation.operationId}`,
    );
  return operation;
}
