import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AdminOperationStore } from '../admin/admin-operation.store.js';
import { overrideDecisionBody } from '../admin/policy.schemas.js';
import {
  overrideUnresolvedPolicy,
  restoreQuotaPolicy,
} from '../admin/restore-quota-policy.js';
import { Account } from '../identity/account.entity.js';
import { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';
import { databaseOptions } from './database.options.js';

const [maintenance, command, ...args] = process.argv.slice(2);
if (
  maintenance !== '--all-api-replicas-stopped' ||
  (command !== undefined &&
    (command !== '--override-unresolved' || args.length !== 4)) ||
  !process.env.REDIS_URL
) {
  console.error(
    'Stop and drain all API replicas and set REDIS_URL explicitly. Use --all-api-replicas-stopped, optionally followed by --override-unresolved OLD_ID ACTOR_ID TARGET_ID NEW_DECISION_JSON.',
  );
  process.exitCode = 1;
} else {
  const database = new DataSource({
    ...databaseOptions(),
    connectTimeoutMS: 5_000,
    extra: { statement_timeout: 15_000 },
  });
  const quota = new RedisQuotaStore();
  try {
    await database.initialize();
    const audit = new AdminOperationStore(database);
    if (command) {
      const ids = z
        .tuple([z.uuid(), z.uuid(), z.uuid()])
        .safeParse(args.slice(0, 3));
      const decision = overrideDecisionBody.safeParse(JSON.parse(args[3]));
      if (!ids.success || !decision.success)
        throw new Error('Invalid override IDs or decision');
      const [unresolvedId, actorId, targetId] = ids.data.map((id) =>
        id.toLowerCase(),
      );
      if (
        !(await database
          .getRepository(Account)
          .existsBy({ id: actorId, role: 'admin' }))
      )
        throw new Error('Override actor must be an existing admin');
      const operation = await overrideUnresolvedPolicy(
        audit,
        quota,
        unresolvedId,
        {
          ...decision.data,
          actorId,
          targetId,
        },
      );
      console.log(
        `Applied new policy operation ${operation.operationId}. Run full restore before reopening traffic.`,
      );
    } else {
      const restored = await restoreQuotaPolicy(audit, quota);
      console.log(`Verified or restored ${restored} quota policy fields.`);
    }
  } catch (error) {
    // Driver errors can contain connection details.
    const message = error instanceof Error ? error.message : '';
    console.error(
      /^(Unresolved policy operation|Live policy differs from operation|Override not confirmed for operation) [0-9a-f-]{36}$/.test(
        message,
      ) ||
        [
          'Override requires the latest pending policy for this field',
          'Policy receipt exists. Run restore to reconcile it',
          'Override requires a fresh operation ID',
          'Invalid override IDs or decision',
          'Override actor must be an existing admin',
        ].includes(message)
        ? message
        : 'Policy maintenance failed. Check command inputs, store connectivity and schema.',
    );
    process.exitCode = 1;
  } finally {
    quota.onModuleDestroy();
    if (database.isInitialized) await database.destroy();
  }
}
