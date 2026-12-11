import { Global, Injectable, Module } from '@nestjs/common';
import { Subject } from 'rxjs';
import type { QuotaDecision } from '../rate-limit/quota-store.js';

export type LiveDecision = {
  outcome: 'admitted' | 'bypassed' | 'rejected';
  occurredAt: string;
};

export function quotaOutcome(decision: QuotaDecision): LiveDecision['outcome'] {
  if (!decision.admitted) return 'rejected';
  return decision.bypassed ? 'bypassed' : 'admitted';
}

type DecisionNotice = { accountId: string; event: LiveDecision };

@Injectable()
export class QuotaNotifications {
  private readonly batches = new Subject<DecisionNotice[]>();
  readonly batches$ = this.batches.asObservable();
  private pending?: DecisionNotice[];

  publish(accountId?: string, event?: LiveDecision) {
    if (!this.pending) {
      const batch: DecisionNotice[] = [];
      this.pending = batch;
      setTimeout(() => {
        this.pending = undefined;
        this.batches.next(batch);
      }, 100).unref();
    }
    if (accountId && event && this.pending.length < 32) {
      this.pending.push({ accountId, event });
    }
  }
}

@Global()
@Module({ providers: [QuotaNotifications], exports: [QuotaNotifications] })
export class QuotaNotificationsModule {}
