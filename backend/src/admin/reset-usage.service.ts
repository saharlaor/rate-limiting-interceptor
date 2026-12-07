import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { QUOTA_STORE } from '../rate-limit/quota-store.js';
import type { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';
import {
  AdminOperationStore,
  type AdminIntent,
  type AdminOperation,
  type ResetOutcome,
} from './admin-operation.store.js';

const MAX_ATTEMPTS = 3;

@Injectable()
export class ResetUsageService {
  private readonly logger = new Logger(ResetUsageService.name);

  constructor(
    @Inject(AdminOperationStore)
    private readonly audit: Pick<
      AdminOperationStore,
      'find' | 'targetExists' | 'insert' | 'resolve'
    >,
    @Inject(QUOTA_STORE)
    private readonly redis: Pick<
      RedisQuotaStore,
      'currentWindowEnd' | 'resetUsage' | 'resetReceipt'
    >,
  ) {}

  async quotaWindow(): Promise<{ windowEnd: string }> {
    try {
      return {
        windowEnd: new Date(await this.redis.currentWindowEnd()).toISOString(),
      };
    } catch {
      throw new ServiceUnavailableException(
        'Unable to verify current quota window',
      );
    }
  }

  async status(operationId: string, actorId: string): Promise<AdminOperation> {
    const operation = await this.read(operationId, actorId);
    if (!operation || operation.actorId !== actorId)
      throw new NotFoundException('Admin operation not found');
    return operation;
  }

  async reset(intent: AdminIntent): Promise<AdminOperation> {
    const existing = await this.read(intent.operationId);
    if (existing) return this.reconcile(existing, intent);

    let currentWindowEnd: number;
    try {
      if (!(await this.audit.targetExists(intent.targetId))) {
        throw new NotFoundException('Target account not found');
      }
      currentWindowEnd = await this.redis.currentWindowEnd();
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.unavailable(intent.operationId, 'prepare');
    }

    if (Date.parse(intent.windowEnd) !== currentWindowEnd) {
      // Another POST may have reserved this ID while Redis crossed the boundary.
      const reserved = await this.read(intent.operationId);
      if (reserved) return this.reconcile(reserved, intent);
      throw new ConflictException(
        'Requested window is not the current Redis quota window',
      );
    }

    let operation: AdminOperation | null;
    try {
      operation = await this.audit.insert(intent);
    } catch {
      this.unavailable(intent.operationId, 'prepare');
    }

    if (!operation) {
      const reserved = await this.read(intent.operationId);
      if (!reserved) throw new NotFoundException('Admin operation not found');
      return this.reconcile(reserved, intent);
    }

    // Only the confirmed INSERT winner can dispatch. An ambiguous INSERT or a
    // crash before dispatch leaves a pending row without mutation authority.
    let outcome: ResetOutcome;
    try {
      outcome = await this.redis.resetUsage(
        operation.targetId,
        operation.operationId,
        operation.windowEnd.getTime(),
      );
    } catch {
      return this.reconcile(operation, intent);
    }
    return this.record(operation, outcome);
  }

  private async read(
    operationId: string,
    actorId?: string,
  ): Promise<AdminOperation | null> {
    try {
      return await this.audit.find(operationId, actorId);
    } catch {
      this.unavailable(operationId, 'read');
    }
  }

  private async reconcile(
    operation: AdminOperation,
    intent: AdminIntent,
  ): Promise<AdminOperation> {
    if (
      operation.action !== 'reset_usage' ||
      operation.actorId !== intent.actorId ||
      operation.targetId !== intent.targetId ||
      operation.windowEnd.toISOString() !== intent.windowEnd
    ) {
      throw new ConflictException(
        'Operation ID is already bound to another intent',
      );
    }
    if (operation.outcome !== 'pending') return operation;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let outcome: ResetOutcome | null;
      try {
        outcome = await this.redis.resetReceipt(
          operation.targetId,
          operation.operationId,
          operation.windowEnd.getTime(),
        );
      } catch {
        continue;
      }
      if (outcome) return this.record(operation, outcome);
      break;
    }
    return this.pending(operation, 'receipt');
  }

  private async record(
    operation: AdminOperation,
    outcome: ResetOutcome,
  ): Promise<AdminOperation> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        return await this.audit.resolve(operation.operationId, outcome);
      } catch {
        // Repeating the guarded update cannot send another Redis mutation.
      }
    }
    return this.pending(operation, 'record');
  }

  private async pending(
    operation: AdminOperation,
    phase: string,
  ): Promise<AdminOperation> {
    // TODO: Move exhausted reconciliation into a worker using the same pending rows and receipt checks.
    this.logger.warn({
      event: 'admin_operation_unconfirmed',
      operationId: operation.operationId,
      phase,
    });
    try {
      return (await this.audit.find(operation.operationId)) ?? operation;
    } catch {
      return operation;
    }
  }

  private unavailable(operationId: string, phase: string): never {
    this.logger.warn({
      event: 'admin_operation_unavailable',
      operationId,
      phase,
    });
    throw new ServiceUnavailableException('Unable to verify admin operation');
  }
}
