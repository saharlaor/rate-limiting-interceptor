import { setImmediate } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { RequestActivityRecorder } from './request-activity-recorder.js';

it('sheds overflow and resumes delivery after a failed background write', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  let fail: (reason: Error) => void = () => {};
  const pending = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const insert = vi.fn().mockReturnValue(pending);
  const recorder = new RequestActivityRecorder({ insert });
  const decidedAt = Date.UTC(2026, 11, 9, 12);
  for (let index = 0; index < 5; index++) {
    recorder.record(
      'account',
      'untrusted-method',
      { admitted: true, bypassed: true, remaining: 0 },
      decidedAt,
      '/limited?input=value',
    );
  }
  expect(insert).not.toHaveBeenCalled();
  await setImmediate();
  expect(insert).toHaveBeenCalledTimes(4);
  expect(insert).toHaveBeenCalledWith({
    accountId: 'account',
    method: 'OTHER',
    routeTemplate: null,
    outcome: 'bypassed',
    occurredAt: new Date(decidedAt),
  });
  fail(new Error('private database error'));
  await setImmediate();
  expect(warn.mock.calls).toEqual([
    ['Quota activity dropped at write capacity'],
    ['Quota activity write failed'],
  ]);
  insert.mockResolvedValue(undefined);
  recorder.record(
    'account',
    'GET',
    { admitted: false, retryAt: decidedAt + 3_600_000, retryAfter: 3600 },
    decidedAt,
    '/limited',
  );
  await setImmediate();
  expect(insert).toHaveBeenLastCalledWith(
    expect.objectContaining({
      method: 'GET',
      outcome: 'rejected',
      routeTemplate: '/limited',
    }),
  );
});
