import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { tap } from 'rxjs';
import type { AccountIdentity } from '../identity/account.entity.js';
import { RequestActivityRecorder } from '../activity/request-activity-recorder.js';
import {
  QUOTA_STORE,
  type QuotaStore,
  type QuotaDecision,
} from './quota-store.js';
import {
  quotaOutcome,
  QuotaNotifications,
} from '../live/quota-notifications.js';
import { RateLimitExempt } from './rate-limit-exempt.decorator.js';

@Injectable()
export class RateLimitInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @Inject(QUOTA_STORE) private readonly store: QuotaStore,
    @Inject(RequestActivityRecorder)
    private readonly activity: Pick<RequestActivityRecorder, 'record'>,
    @Optional() private readonly notifications?: QuotaNotifications,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (
      context.getType() !== 'http' ||
      this.reflector.getAllAndOverride(RateLimitExempt, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return next.handle();
    }

    const http = context.switchToHttp();
    // The Nest authentication guard mirrors the verified principal here before interceptors run.
    const { user, method, route } = http.getRequest<
      Request & { user?: AccountIdentity }
    >();
    if (!user?.id) throw new UnauthorizedException();

    let decision: QuotaDecision & { decidedAt?: number };
    try {
      decision = await (this.store.admitWithActivity?.(user.id) ??
        this.store.admit(user.id));
    } catch {
      throw new ServiceUnavailableException(
        'Request quota is temporarily unavailable',
      );
    }

    if (decision.decidedAt !== undefined) {
      // Express exposes the registered route pattern here. URL and params contain request input.
      const template = (route as { path?: unknown } | undefined)?.path;
      this.activity.record(
        user.id,
        method,
        decision,
        decision.decidedAt,
        template,
      );
    }

    this.notifications?.publish(user.id, {
      outcome: quotaOutcome(decision),
      occurredAt: new Date(decision.decidedAt ?? Date.now()).toISOString(),
    });

    const response = http.getResponse<Response>();
    if (!decision.admitted) {
      response.setHeader('Retry-After', decision.retryAfter);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Hourly request quota exhausted',
          retryAt: new Date(decision.retryAt).toISOString(),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return next.handle().pipe(
      tap(() => {
        if (
          !response.headersSent &&
          response.statusCode >= 200 &&
          response.statusCode < 300
        ) {
          response.setHeader('x-count', decision.remaining);
          if (decision.bypassed)
            response.setHeader('x-rate-limit-status', 'paused');
        }
      }),
    );
  }
}
