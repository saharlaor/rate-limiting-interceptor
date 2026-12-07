import { RateLimitExempt } from '../rate-limit/rate-limit-exempt.decorator.js';
import { Public } from '@nestjs/authentication';
import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import { IdentityReadinessService } from './identity-readiness.service.js';

@RateLimitExempt()
@Controller('ready')
export class ReadinessController {
  constructor(private readonly readiness: IdentityReadinessService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'no-store')
  async getReadiness() {
    if (!(await this.readiness.isReady())) {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }
}
