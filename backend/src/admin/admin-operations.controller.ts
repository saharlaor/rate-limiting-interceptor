import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ForbiddenException,
  Headers,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccountIdentity } from '../identity/account.entity.js';
import { AdminPolicy } from '../identity/identity.controller.js';
import { SameOriginGuard } from '../identity/session-http.config.js';
import { RateLimitExempt } from '../rate-limit/rate-limit-exempt.decorator.js';
import { MAX_WINDOW_BONUS } from '../rate-limit/admit-quota.script.js';
import {
  baseBody,
  pauseBody,
  policyBody,
  policyDecisionBody,
} from './policy.schemas.js';
import type { AdminOperation } from './admin-operation.store.js';
import {
  AdminAccountsService,
  QUOTA_STATUSES,
} from './admin-accounts.service.js';
import { ResetUsageService } from './reset-usage.service.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
function checkExpectedAdmin(actor: AccountIdentity, header: unknown) {
  const expected = uuid.safeParse(header);
  if (!expected.success) {
    throw new BadRequestException('A valid X-Expected-Admin-Id is required');
  }
  if (expected.data !== actor.id) {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'ADMIN_ID_MISMATCH',
      message: 'Authenticated admin does not match expected admin',
    });
  }
}

const resetBody = z.strictObject({
  operationId: uuid,
  windowEnd: z.iso.datetime({ precision: 3 }).regex(/T\d{2}:00:00\.000Z$/),
});

const grantBody = resetBody.extend({
  windowEnd: resetBody.shape.windowEnd.refine(
    (value) => !value.startsWith('0000-'),
  ),
  operationId: z.uuid().refine((value) => value === value.toLowerCase()),
  amount: z.number().int().min(1).max(MAX_WINDOW_BONUS),
});

function operationResponse(operation: AdminOperation, response?: Response) {
  response?.status(
    {
      applied: 200,
      pending: 202,
      expired: 409,
      not_applied: 409,
      cap_exceeded: 409,
      superseded: 409,
      closed: 409,
    }[operation.outcome],
  );
  if (operation.action !== 'reset_usage') return operation;
  const { amount: _amount, ...reset } = operation;
  return reset;
}

const activityRange = z.enum(['hour', 'day', 'week']);
const pageLimit = z
  .string()
  .regex(/^\d{1,2}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(50))
  .optional()
  .transform((limit) => limit ?? 20);

const accountsQuery = z.strictObject({
  after: uuid.optional(),
  limit: pageLimit,
  id: uuid.optional(),
  status: z.enum(QUOTA_STATUSES).optional(),
  lastActive: activityRange.optional(),
});

const historyQuery = z.strictObject({
  after: z
    .string()
    .length(61)
    .refine((value) => {
      const [time, id, extra] = value.split('/');
      return (
        extra === undefined &&
        !time.startsWith('0000-') &&
        z.iso.datetime({ precision: 3 }).safeParse(time).success &&
        uuid.safeParse(id).success
      );
    })
    .optional(),
  limit: pageLimit,
  range: activityRange.default('hour'),
});

@Controller('admin')
export class AdminOperationsController {
  constructor(
    private readonly operations: ResetUsageService,
    private readonly accountsService: AdminAccountsService,
  ) {}

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('accounts')
  accounts(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Query({ schema: accountsQuery }) query: z.infer<typeof accountsQuery>,
  ) {
    checkExpectedAdmin(actor, expected);
    const { limit, after, ...filters } = query;
    return this.accountsService.page(limit, after, filters);
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('accounts/:targetId')
  detail(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Query({ schema: historyQuery }) query: z.infer<typeof historyQuery>,
  ) {
    checkExpectedAdmin(actor, expected);
    return this.accountsService.detail(
      targetId,
      query.range,
      query.limit,
      query.after,
    );
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('analytics')
  analytics(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
  ) {
    checkExpectedAdmin(actor, expected);
    return this.accountsService.analytics();
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('quota-window')
  quotaWindow() {
    return this.operations.quotaWindow();
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/reset-usage')
  async reset(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: resetBody }) body: z.infer<typeof resetBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    const operation = await this.operations.reset({
      actorId: actor.id,
      targetId,
      operationId: body.operationId,
      windowEnd: body.windowEnd,
    });
    return operationResponse(operation, response);
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/add-extra-requests')
  async addExtraRequests(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: grantBody }) body: z.infer<typeof grantBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    const operation = await this.operations.addExtraRequests({
      actorId: actor.id,
      targetId,
      ...body,
    });
    return operationResponse(operation, response);
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/set-base-limit')
  async setPolicy(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: baseBody }) body: z.infer<typeof baseBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    return operationResponse(
      await this.operations.changePolicy({
        actorId: actor.id,
        targetId,
        action: 'set_base_limit',
        ...body,
      }),
      response,
    );
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/pause-throttling')
  async pausePolicy(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: pauseBody }) body: z.infer<typeof pauseBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    return operationResponse(
      await this.operations.changePolicy({
        actorId: actor.id,
        targetId,
        action: 'pause_throttling',
        ...body,
      }),
      response,
    );
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/resume-throttling')
  async resumePolicy(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: policyBody }) body: z.infer<typeof policyBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    return operationResponse(
      await this.operations.changePolicy({
        actorId: actor.id,
        targetId,
        action: 'resume_throttling',
        ...body,
      }),
      response,
    );
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/close-policy')
  async closePolicy(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: policyDecisionBody })
    body: z.infer<typeof policyDecisionBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
    checkExpectedAdmin(actor, expected);
    return operationResponse(
      await this.operations.closePolicy({
        ...body,
        actorId: actor.id,
        targetId,
      }),
      response,
    );
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('operations/:operationId')
  async status(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('operationId', { schema: uuid }) operationId: string,
  ) {
    checkExpectedAdmin(actor, expected);
    return operationResponse(
      await this.operations.status(operationId, actor.id),
    );
  }
}
