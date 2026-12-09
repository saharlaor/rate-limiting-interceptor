import type { ContextType } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import { firstValueFrom, of, throwError } from 'rxjs';
import { RateLimitExempt } from './rate-limit-exempt.decorator.js';
import { RateLimitInterceptor } from './rate-limit.interceptor.js';
import type { QuotaDecision } from './quota-store.js';

@RateLimitExempt()
class ExemptController {}

class UserController {
  @RateLimitExempt()
  exempt(this: void) {}
}

describe('RateLimitInterceptor', () => {
  const admit = vi.fn<(id: string) => Promise<QuotaDecision>>();
  const admitWithActivity =
    vi.fn<(id: string) => Promise<QuotaDecision & { decidedAt: number }>>();
  const record = vi.fn();
  const header = vi.fn();
  const next = { handle: vi.fn(() => of('response')) };
  const interceptor = new RateLimitInterceptor(
    new Reflector(),
    { admit },
    { record },
  );

  function context(
    id: string | null = 'first',
    controller:
      typeof UserController | typeof ExemptController = UserController,
    handler = () => {},
    type: ContextType = 'http',
  ) {
    const execution = new ExecutionContextHost(
      [
        {
          user: id ? { id } : null,
          method: 'GET',
          route: { path: '/limited' },
        },
        { statusCode: 200, setHeader: header },
      ],
      controller,
      handler,
    );
    execution.setType(type);
    return execution;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    next.handle.mockReturnValue(of('response'));
  });

  it('charges each account before invoking the handler and reports the last slot as zero', async () => {
    const balances = new Map([
      ['first', 1],
      ['second', 100],
    ]);
    admit.mockImplementation(async (id) => {
      expect(next.handle).toHaveBeenCalledTimes(id === 'first' ? 0 : 1);
      const remaining = balances.get(id)! - 1;
      balances.set(id, remaining);
      return { admitted: true, remaining };
    });
    for (const id of balances.keys()) {
      expect(
        await firstValueFrom(await interceptor.intercept(context(id), next)),
      ).toBe('response');
    }
    expect(header.mock.calls).toEqual([
      ['x-count', 0],
      ['x-count', 99],
    ]);
  });

  it('marks a successful bypass at exhausted quota', async () => {
    admit.mockResolvedValue({ admitted: true, bypassed: true, remaining: 0 });
    await firstValueFrom(await interceptor.intercept(context(), next));
    expect(header.mock.calls).toEqual([
      ['x-count', 0],
      ['x-rate-limit-status', 'paused'],
    ]);
  });

  it('keeps the charge when downstream fails and omits the success header', async () => {
    const decidedAt = Date.UTC(2026, 0, 1);
    const decision = { admitted: true, remaining: 99, decidedAt } as const;
    admitWithActivity.mockResolvedValue(decision);
    const tracked = new RateLimitInterceptor(
      new Reflector(),
      { admit, admitWithActivity },
      { record },
    );
    next.handle.mockImplementation(() => {
      expect(record).toHaveBeenCalledExactlyOnceWith(
        'first',
        'GET',
        decision,
        decidedAt,
        '/limited',
      );
      return throwError(() => new Error('downstream'));
    });
    await expect(
      firstValueFrom(await tracked.intercept(context(), next)),
    ).rejects.toThrow('downstream');
    expect(admitWithActivity).toHaveBeenCalledExactlyOnceWith('first');
    expect(admit).not.toHaveBeenCalled();
    expect(header).not.toHaveBeenCalled();
  });

  it('returns 429 with UTC retry timing and skips the handler', async () => {
    admit.mockResolvedValue({
      admitted: false,
      retryAt: Date.UTC(2026, 0, 1, 1),
      retryAfter: 2,
    });
    const result = interceptor.intercept(context(), next);
    await expect(result).rejects.toMatchObject({
      status: 429,
      response: {
        statusCode: 429,
        message: expect.stringContaining('quota'),
        retryAt: '2026-01-01T01:00:00.000Z',
      },
    });
    expect(header).toHaveBeenCalledExactlyOnceWith('Retry-After', 2);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('returns 503 without retrying when the store cannot confirm admission', async () => {
    admit.mockRejectedValue(new Error('uncertain outcome'));
    await expect(interceptor.intercept(context(), next)).rejects.toMatchObject({
      status: 503,
    });
    expect(admit).toHaveBeenCalledTimes(1);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('rejects anonymous covered HTTP and skips quota on exemptions and non-HTTP', async () => {
    await expect(
      interceptor.intercept(context(null), next),
    ).rejects.toMatchObject({ status: 401 });
    await interceptor.intercept(context(null, ExemptController), next);
    await interceptor.intercept(
      context('first', UserController, UserController.prototype.exempt),
      next,
    );
    await interceptor.intercept(
      context('first', UserController, undefined, 'ws'),
      next,
    );
    expect(admit).not.toHaveBeenCalled();
    expect(next.handle).toHaveBeenCalledTimes(3);
  });
});
