import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { AdminLiveGateway } from './admin-live.gateway.js';
import { QuotaNotificationsModule } from './quota-notifications.js';

@Module({
  imports: [IdentityModule, QuotaNotificationsModule],
  providers: [AdminLiveGateway],
})
export class AdminLiveModule {}
