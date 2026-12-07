import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { AdminOperationStore } from './admin-operation.store.js';
import { AdminOperationsController } from './admin-operations.controller.js';
import { ResetUsageService } from './reset-usage.service.js';

@Module({
  imports: [IdentityModule, RateLimitModule],
  controllers: [AdminOperationsController],
  providers: [AdminOperationStore, ResetUsageService],
})
export class AdminOperationsModule {}
