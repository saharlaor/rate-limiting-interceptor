import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import {
  pauseDeadline,
  samePause,
  type PolicyIntent,
} from '../rate-limit/quota-policy.js';
import { QUOTA_STORE } from '../rate-limit/quota-store.js';
import type { RedisQuotaStore } from '../rate-limit/redis-quota.store.js';
import {
  AdminOperationStore,
  type AdminIntent,
  type AdminOperation,
  type GrantIntent,
  type OperationOutcome,
  type WindowOperationIntent,
} from './admin-operation.store.js';

// The final receipt read can outlast the writer connection's reconnect cooldown.
const receiptDelays = [0, 250, 1000];
const recordDelays = [0, 100, 250];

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
      | 'currentWindowEnd'
      | 'policyOperation'
      | 'resetUsage'
      | 'resetReceipt'
      | 'addExtraRequests'
      | 'extraRequestsReceipt'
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
    if ('policyVersion' in operation && operation.outcome === 'pending')
      return this.confirmReceipt(operation);
    return operation;
  }

  changePolicy(intent: PolicyIntent): Promise<AdminOperation> {
    return this.execute(intent);
  }

  closePolicy(intent: PolicyIntent): Promise<AdminOperation> {
    return this.execute(intent, true);
  }

  reset(
    intent: Extract<WindowOperationIntent, { action?: 'reset_usage' }>,
  ): Promise<AdminOperation> {
    return this.execute(intent);
  }

  addExtraRequests(intent: GrantIntent): Promise<AdminOperation> {
    return this.execute({ ...intent, action: 'add_extra_requests' });
  }

  private async execute(
    intent: AdminIntent,
    close = false,
  ): Promise<AdminOperation> {
    const existing = await this.read(intent.operationId);
    if (existing) return this.reconcile(existing, intent);

    let reservation: Parameters<AdminOperationStore['insert']>[0];
    let currentWindowEnd: number | undefined;
    try {
      if (!(await this.audit.targetExists(intent.targetId))) {
        throw new NotFoundException('Target account not found');
      }
      // Preserve reset's preflight. A grant reserves before any Redis command.
      if ('windowEnd' in intent && intent.action !== 'add_extra_requests') {
        currentWindowEnd = await this.redis.currentWindowEnd();
      }
      reservation =
        'windowEnd' in intent
          ? intent
          : {
              ...intent,
              pausedUntil: pauseDeadline(intent),
              ...(close ? { close: true as const } : {}),
            };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.unavailable(intent.operationId, 'prepare');
    }

    if (
      currentWindowEnd !== undefined &&
      'windowEnd' in intent &&
      Date.parse(intent.windowEnd) !== currentWindowEnd
    ) {
      // Another POST may have reserved this ID while Redis crossed the boundary.
      const reserved = await this.read(intent.operationId);
      if (reserved) return this.reconcile(reserved, intent);
      throw new ConflictException(
        'Requested window is not the current Redis quota window',
      );
    }

    let operation: AdminOperation | null;
    try {
      operation = await this.audit.insert(reservation);
    } catch {
      this.unavailable(intent.operationId, 'prepare');
    }

    if (!operation) {
      const reserved = await this.read(intent.operationId);
      if (!reserved) throw new NotFoundException('Admin operation not found');
      return this.reconcile(reserved, intent);
    }

    if (close) return operation;

    // Only the confirmed INSERT winner can dispatch. An ambiguous INSERT or a
    // crash before dispatch leaves a pending row without mutation authority.
    let outcome: OperationOutcome;
    try {
      if ('policyVersion' in operation) {
        const result = await this.redis.policyOperation(operation, 'apply');
        if (result === null) throw new Error('Missing policy outcome');
        outcome = result;
      } else {
        const end = operation.windowEnd.getTime();
        outcome =
          operation.action === 'add_extra_requests'
            ? await this.redis.addExtraRequests(operation, end)
            : await this.redis.resetUsage(
                operation.targetId,
                operation.operationId,
                end,
              );
      }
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
      operation.operationId !== intent.operationId ||
      operation.action !== (intent.action ?? 'reset_usage') ||
      operation.actorId !== intent.actorId ||
      operation.targetId !== intent.targetId ||
      ('windowEnd' in operation
        ? !('windowEnd' in intent) ||
          operation.windowEnd.toISOString() !== intent.windowEnd ||
          (operation.amount ?? undefined) !== intent.amount
        : 'windowEnd' in intent ||
          operation.expectedVersion !== intent.expectedVersion ||
          operation.baseLimit !== intent.baseLimit ||
          !samePause(operation.pause, intent.pause))
    ) {
      throw new ConflictException(
        'Operation ID is already bound to another intent',
      );
    }
    if (operation.outcome !== 'pending') return operation;
    return this.confirmReceipt(operation);
  }

  private async confirmReceipt(
    operation: AdminOperation,
  ): Promise<AdminOperation> {
    for (const wait of receiptDelays) {
      if (wait) await delay(wait);
      let outcome: OperationOutcome | null;
      try {
        if ('policyVersion' in operation) {
          outcome = await this.redis.policyOperation(operation, 'inspect');
        } else {
          const end = operation.windowEnd.getTime();
          outcome =
            operation.action === 'add_extra_requests'
              ? await this.redis.extraRequestsReceipt(operation, end)
              : await this.redis.resetReceipt(
                  operation.targetId,
                  operation.operationId,
                  end,
                );
        }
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
    outcome: OperationOutcome,
  ): Promise<AdminOperation> {
    for (const wait of recordDelays) {
      if (wait) await delay(wait);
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
