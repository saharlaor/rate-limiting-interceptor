import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';

@Injectable()
export class SessionHttpConfig {
  readonly origin: string | undefined;
  readonly secure: boolean;
  readonly cookieName: string;

  constructor() {
    const origin = process.env.SESSION_ORIGIN;
    const allowHttp = process.env.SESSION_ALLOW_HTTP === 'true';
    this.secure = !allowHttp;
    this.cookieName = this.secure ? '__Host-sid' : 'sid';
    if (origin !== undefined) {
      const url = URL.parse(origin);
      if (
        !url ||
        url.origin !== origin ||
        url.protocol !== (allowHttp ? 'http:' : 'https:')
      ) {
        throw new Error(
          'SESSION_ORIGIN must be a canonical origin matching the configured HTTP or HTTPS mode',
        );
      }
    } else if (allowHttp) {
      throw new Error('SESSION_ORIGIN is required in local HTTP mode');
    }
    this.origin = origin;
  }
}

@Injectable()
export class SameOriginGuard implements CanActivate {
  constructor(private readonly config: SessionHttpConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const { headers } = context.switchToHttp().getRequest<Request>();
    const origin = headers.origin;
    const site = headers['sec-fetch-site'];
    if (
      (site !== undefined && site !== 'same-origin' && site !== 'none') ||
      (origin !== undefined && origin !== this.config.origin)
    ) {
      throw new ForbiddenException('Cross-origin session write refused');
    }
    return true;
  }
}
