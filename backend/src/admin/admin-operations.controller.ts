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
import { AdminAccountsService } from './admin-accounts.service.js';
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

const accountsQuery = z.strictObject({
  after: uuid.optional(),
  limit: z
    .string()
    .regex(/^\d{1,2}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(50))
    .optional()
    .transform((limit) => limit ?? 20),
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
    return this.accountsService.page(query.limit, query.after);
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
    response.status(
      { applied: 200, pending: 202, expired: 409, not_applied: 409 }[
        operation.outcome
      ],
    );
    return operation;
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('operations/:operationId')
  status(
    @CurrentUser() actor: AccountIdentity,
    @Headers('x-expected-admin-id') expected: unknown,
    @Param('operationId', { schema: uuid }) operationId: string,
  ) {
    checkExpectedAdmin(actor, expected);
    return this.operations.status(operationId, actor.id);
  }
}
