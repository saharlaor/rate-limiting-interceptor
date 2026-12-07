import {
  AuthenticationRegistry,
  SessionCookieProvider,
  type SessionRecord,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import type { AccountIdentity } from './account.entity.js';
import { IdentityService } from './identity.service.js';

@Injectable()
export class SessionAuth extends SessionCookieProvider<AccountIdentity> {
  constructor(
    private readonly identity: IdentityService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  validate(session: SessionRecord): Promise<AccountIdentity | null> {
    return this.identity.findIdentity(session.userId);
  }
}
