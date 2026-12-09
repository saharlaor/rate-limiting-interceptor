import { overrideDecisionBody, pauseBody } from './policy.schemas.js';

it('validates finite pause deadlines at the encoding boundaries for HTTP and offline decisions', () => {
  const operationId = '62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2';
  const expectedVersion = '0000000000000000000';
  for (const [until, valid] of [
    ['2026-12-09T25:00:00.000Z', false],
    ['1969-12-31T23:59:59.999Z', false],
    ['1970-01-01T00:00:00.000Z', false],
    ['1970-01-01T00:00:00.001Z', false],
    ['1970-01-01T00:00:00.002Z', true],
    ['9999-12-31T23:59:59.999Z', true],
  ] as const) {
    const pause = { mode: 'until', until };
    expect(
      pauseBody.safeParse({ operationId, expectedVersion, pause }).success,
      until,
    ).toBe(valid);
    expect(
      overrideDecisionBody.safeParse({
        operationId,
        action: 'pause_throttling',
        pause,
      }).success,
      until,
    ).toBe(valid);
  }
});
