import { RateLimitExempt } from '../rate-limit/rate-limit-exempt.decorator.js';
import { CurrentUser, Public, SignInService } from '@nestjs/authentication';
import { Can, Policy } from '@nestjs/authorization';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccountIdentity } from './account.entity.js';
import { IdentityService } from './identity.service.js';
import { SameOriginGuard } from './session-http.config.js';

const credentials = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(1).max(1024),
});

@Policy()
export class AdminPolicy {
  access(user: AccountIdentity | null): boolean {
    return user?.role === 'admin';
  }
}

@Controller()
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly signInService: SignInService,
  ) {}

  @Public()
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('auth/sign-in')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async signIn(
    @Body({ schema: credentials }) body: z.infer<typeof credentials>,
  ) {
    const account = await this.identity.verifyPassword(
      body.email,
      body.password,
    );
    await this.signInService.signIn(account.id, { method: 'password' });
    return account;
  }

  @Public()
  @UseGuards(SameOriginGuard)
  @RateLimitExempt()
  @Post('auth/sign-out')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async signOut(@Res({ passthrough: true }) response: Response): Promise<void> {
    const previousCookies = response.getHeader('Set-Cookie');
    try {
      await this.signInService.signOut();
    } catch {
      // SignInService writes the clearing header before awaiting the delete.
      // Restore the header before Nest sends the error so logout can be retried.
      if (previousCookies === undefined) {
        response.removeHeader('Set-Cookie');
      } else {
        response.setHeader('Set-Cookie', previousCookies);
      }
      throw new ServiceUnavailableException('Unable to confirm sign-out');
    }
  }

  @Can.Anyone()
  @RateLimitExempt()
  @Get('auth/me')
  @Header('Cache-Control', 'no-store')
  me(@CurrentUser() account: AccountIdentity) {
    return account;
  }

  @Can.Anyone()
  // Demo entry point for the shared account quota.
  @Get('limited')
  @Header('Cache-Control', 'no-store')
  limited(@CurrentUser() account: AccountIdentity) {
    return { userId: account.id };
  }

  @Can(AdminPolicy, 'access')
  @RateLimitExempt()
  @Get('admin/check')
  @Header('Cache-Control', 'no-store')
  adminCheck() {
    return { role: 'admin' };
  }
}
