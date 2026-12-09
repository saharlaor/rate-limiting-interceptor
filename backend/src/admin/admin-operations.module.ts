import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RequestActivityModule } from '../activity/request-activity.module.js';
import { Account } from '../identity/account.entity.js';
import { IdentityModule } from '../identity/identity.module.js';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminOperationStore } from './admin-operation.store.js';
import { AdminOperationsController } from './admin-operations.controller.js';
import { ResetUsageService } from './reset-usage.service.js';

@Module({
  imports: [
    IdentityModule,
    RequestActivityModule,
    RateLimitModule,
    TypeOrmModule.forFeature([Account]),
  ],
  controllers: [AdminOperationsController],
  providers: [AdminOperationStore, ResetUsageService, AdminAccountsService],
})
export class AdminOperationsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
      })
      .forRoutes(AdminOperationsController);
  }
}
