import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { RequestActivityModule } from '../activity/request-activity.module.js';
import { QUOTA_STORE } from './quota-store.js';
import { RateLimitInterceptor } from './rate-limit.interceptor.js';
import { RedisQuotaStore } from './redis-quota.store.js';

@Module({
  imports: [RequestActivityModule],
  exports: [QUOTA_STORE],
  providers: [
    { provide: QUOTA_STORE, useClass: RedisQuotaStore },
    { provide: APP_INTERCEPTOR, useClass: RateLimitInterceptor },
  ],
})
export class RateLimitModule {}
