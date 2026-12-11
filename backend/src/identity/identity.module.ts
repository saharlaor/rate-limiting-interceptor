import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Account } from './account.entity.js';
import { AdminPolicy, IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';
import { PostgresSessionStore } from './postgres-session.store.js';
import { SessionAuth } from './session-auth.provider.js';
import { SessionHttpConfig, SameOriginGuard } from './session-http.config.js';
import { Session } from './session.entity.js';

@Module({
  providers: [SessionHttpConfig],
  exports: [SessionHttpConfig],
})
class SessionHttpModule {}

@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      imports: [SessionHttpModule],
      inject: [SessionHttpConfig],
      useFactory: (config: SessionHttpConfig) => ({
        session: {
          cookieName: config.cookieName,
          absoluteTtl: '1d',
          idleTtl: 0,
          trustedOrigins: config.origin ? [config.origin] : [],
          cookie: { secure: config.secure, sameSite: 'lax' },
        },
      }),
    }),
    AuthorizationModule.forRoot(),
    SessionHttpModule,
    TypeOrmModule.forFeature([Account, Session]),
  ],
  controllers: [IdentityController],
  exports: [SessionHttpModule, AdminPolicy, SessionAuth],
  providers: [
    IdentityService,
    SessionAuth,
    PostgresSessionStore,
    SameOriginGuard,
    AdminPolicy,
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
  ],
})
export class IdentityModule {}
