import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { databaseOptions } from './database/database.options.js';
import { IdentityReadinessService } from './database/identity-readiness.service.js';
import { ReadinessController } from './database/readiness.controller.js';
import { IdentityModule } from './identity/identity.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({ useFactory: databaseOptions }),
    IdentityModule,
    RateLimitModule,
  ],
  controllers: [AppController, ReadinessController],
  providers: [AppService, IdentityReadinessService],
})
export class AppModule {}
