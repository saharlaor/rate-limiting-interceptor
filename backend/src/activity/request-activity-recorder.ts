import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { QuotaDecision } from '../rate-limit/quota-store.js';
import {
  quotaOutcome,
  QuotaNotifications,
} from '../live/quota-notifications.js';
import { RequestActivityStore } from './request-activity.store.js';

const METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);
const MAX_WRITES = 4;
const STATIC_OR_PARAMETER_SEGMENTS = /^\/[\w/:-]*$/;
const WARNINGS = {
  capacity: 'Quota activity dropped at write capacity',
  failure: 'Quota activity write failed',
};

@Injectable()
export class RequestActivityRecorder {
  private readonly logger = new Logger(RequestActivityRecorder.name);
  private inFlight = 0;
  private readonly lastWarning = { capacity: -Infinity, failure: -Infinity };

  constructor(
    @Inject(RequestActivityStore)
    private readonly activity: Pick<RequestActivityStore, 'insert'>,
    @Optional() private readonly notifications?: QuotaNotifications,
  ) {}

  record(
    accountId: string,
    method: string,
    decision: QuotaDecision,
    decidedAt: number,
    routeTemplate?: unknown,
  ) {
    if (this.inFlight >= MAX_WRITES) {
      this.warn('capacity');
      return;
    }

    const safeTemplate =
      typeof routeTemplate === 'string' &&
      routeTemplate.length <= 120 &&
      STATIC_OR_PARAMETER_SEGMENTS.test(routeTemplate)
        ? routeTemplate
        : null;
    this.inFlight++;
    setImmediate(() => {
      void this.persist(accountId, method, decision, decidedAt, safeTemplate);
    });
  }

  private async persist(
    accountId: string,
    method: string,
    decision: QuotaDecision,
    decidedAt: number,
    routeTemplate: string | null,
  ) {
    try {
      await this.activity.insert({
        accountId,
        occurredAt: new Date(decidedAt),
        outcome: quotaOutcome(decision),
        method: METHODS.has(method) ? method : 'OTHER',
        routeTemplate,
      });
      this.notifications?.publish();
    } catch {
      this.warn('failure');
    } finally {
      this.inFlight--;
    }
  }

  private warn(reason: keyof typeof WARNINGS) {
    const now = performance.now();
    if (now - this.lastWarning[reason] < 60_000) return;
    this.lastWarning[reason] = now;
    this.logger.warn(WARNINGS[reason]);
  }
}
