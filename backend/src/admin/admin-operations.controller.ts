import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccountIdentity } from '../identity/account.entity.js';
import { AdminPolicy } from '../identity/identity.controller.js';
import { SameOriginGuard } from '../identity/session-http.config.js';
import { RateLimitExempt } from '../rate-limit/rate-limit-exempt.decorator.js';
import { ResetUsageService } from './reset-usage.service.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const resetBody = z.strictObject({
  operationId: uuid,
  windowEnd: z.iso.datetime({ precision: 3 }).regex(/T\d{2}:00:00\.000Z$/),
});

@Controller('admin')
export class AdminOperationsController {
  constructor(private readonly operations: ResetUsageService) {}

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('quota-window')
  @Header('Cache-Control', 'no-store')
  quotaWindow() {
    return this.operations.quotaWindow();
  }

  @Can(AdminPolicy, 'access')
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('accounts/:targetId/reset-usage')
  @Header('Cache-Control', 'no-store')
  async reset(
    @CurrentUser() actor: AccountIdentity,
    @Param('targetId', { schema: uuid }) targetId: string,
    @Body({ schema: resetBody }) body: z.infer<typeof resetBody>,
    @Res({ passthrough: true }) response: Response,
  ) {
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
  @Header('Cache-Control', 'no-store')
  status(@Param('operationId', { schema: uuid }) operationId: string) {
    return this.operations.status(operationId);
  }
}
