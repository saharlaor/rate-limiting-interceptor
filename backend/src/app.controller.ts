import { RateLimitExempt } from './rate-limit/rate-limit-exempt.decorator.js';
import { Public } from '@nestjs/authentication';

import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';

@RateLimitExempt()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Public()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
