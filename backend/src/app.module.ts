import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminOperationsModule } from './admin/admin-operations.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { databaseOptions } from './database/database.options.js';
import { IdentityReadinessService } from './database/identity-readiness.service.js';
import { ReadinessController } from './database/readiness.controller.js';
import { IdentityModule } from './identity/identity.module.js';
import { AdminLiveModule } from './live/admin-live.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        ...databaseOptions(),
        connectTimeoutMS: 2_000,
        extra: { statement_timeout: 2_000 },
      }),
    }),
    IdentityModule,
    RateLimitModule,
    AdminOperationsModule,
    AdminLiveModule,
  ],
  controllers: [AppController, ReadinessController],
  providers: [AppService, IdentityReadinessService],
})
export class AppModule {}
