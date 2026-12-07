import type { DataSource } from 'typeorm';
import { IdentityReadinessService } from './identity-readiness.service.js';

describe('IdentityReadinessService', () => {
  const query = vi.fn();
  let readiness: IdentityReadinessService;

  beforeEach(() => {
    query.mockReset();
    readiness = new IdentityReadinessService({
      query,
    } as unknown as DataSource);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports unavailable when the identity tables are not writable', async () => {
    query.mockResolvedValue([{ writable: false }]);
    await expect(readiness.isReady()).resolves.toBe(false);
  });

  it('bounds its wait, shares a stalled probe, and checks again after recovery', async () => {
    vi.useFakeTimers();
    let rejectStalled!: (reason: Error) => void;
    const stalled = new Promise<unknown>((_, reject) => {
      rejectStalled = reject;
    });
    query.mockReturnValueOnce(stalled);
    const first = readiness.isReady();
    const second = readiness.isReady();

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
    expect(query).toHaveBeenCalledTimes(1);

    rejectStalled(new Error('connection lost'));
    await vi.advanceTimersByTimeAsync(0);
    query.mockResolvedValueOnce([{ writable: true }]);
    await expect(readiness.isReady()).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
