import type { Account } from '../auth/auth-api';

interface AccountQuota extends Account {
  used: number;
  bonus: number;
  remaining: number;
  effectiveQuota: number;
}

interface QuotaPage {
  accounts: AccountQuota[];
  windowEnd: string;
  sampledAt: number;
  nextCursor: string | null;
}

interface OperationTarget {
  operationId: string;
  targetId: string;
  email: string;
  windowEnd: string;
}

export type AdminIntent = OperationTarget &
  (
    { action: 'reset_usage' } | { action: 'add_extra_requests'; amount: number }
  );

export const MAX_WINDOW_BONUS = 1_000_000;

export function isGrantAmount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_WINDOW_BONUS
  );
}

const ADMIN_REQUEST_TIMEOUT_MS = 5000;

export function isCanonicalUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    (value === '00000000-0000-0000-0000-000000000000' ||
      value === 'ffffffff-ffff-ffff-ffff-ffffffffffff' ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value,
      ))
  );
}

export function isHourEnd(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(value)
  )
    return false;
  const timestamp = Date.parse(value);
  return (
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value
  );
}

export class AdminSessionError extends Error {
  constructor() {
    super('Admin session rejected');
  }
}

async function request<T>(
  actorId: string,
  path: string,
  parent: AbortSignal,
  read: (response: Response) => Promise<T>,
  init?: RequestInit,
): Promise<T> {
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort(parent.reason);
  if (parent.aborted) cancel();
  else parent.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error('Admin request timed out')),
    ADMIN_REQUEST_TIMEOUT_MS,
  );
  try {
    signal.throwIfAborted();
    return await Promise.race([
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
      (async () => {
        const response = await fetch('/api/admin/' + path, {
          ...init,
          headers: { ...init?.headers, 'X-Expected-Admin-Id': actorId },
          signal,
          credentials: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
        });
        if (response.status === 401 || response.status === 403) {
          try {
            void response.body?.cancel().catch(() => {});
          } catch {
            // Cleanup is best effort. The response status already establishes denial.
          }
          throw new AdminSessionError();
        }
        signal.throwIfAborted();
        return read(response);
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', cancel);
  }
}

export async function getAccounts(
  actorId: string,
  after: string | null,
  signal: AbortSignal,
) {
  const query = after ? '?after=' + encodeURIComponent(after) : '';
  // Redis samples during the request. Subtracting the whole elapsed request
  // time may expire the view early and avoids extending it by network latency.
  const started = performance.now();
  const wallStarted = Date.now();
  return request(actorId, 'accounts' + query, signal, async (response) => {
    if (!response.ok) throw new Error('Unable to read account quotas');
    const page = (await response.json()) as QuotaPage;
    if (!isHourEnd(page.windowEnd)) throw new Error('Invalid quota window');
    const end = Date.parse(page.windowEnd);
    const remaining = end - page.sampledAt;
    if (
      !Number.isSafeInteger(page.sampledAt) ||
      remaining < 1 ||
      remaining > 3_600_000
    ) {
      throw new Error('Invalid quota snapshot time');
    }
    return {
      ...page,
      remainingMs: () =>
        remaining -
        Math.max(performance.now() - started, Date.now() - wallStarted),
    };
  });
}

export async function resolveOperation(
  actorId: string,
  intent: AdminIntent,
  mode: 'submit' | 'status',
  signal: AbortSignal,
) {
  const { targetId, operationId, windowEnd, action } = intent;
  const amount = action === 'add_extra_requests' ? intent.amount : undefined;
  const status = mode === 'status';
  const path = status
    ? 'operations/' + encodeURIComponent(operationId)
    : 'accounts/' +
      encodeURIComponent(targetId) +
      (action === 'reset_usage' ? '/reset-usage' : '/add-extra-requests');
  try {
    return await request(
      actorId,
      path,
      signal,
      async (response) => {
        if (status && response.status === 404) return 'missing';
        if (![200, 202, 404, 409].includes(response.status)) return 'unknown';
        const operation = await response.json();
        if (
          !status &&
          response.status === 404 &&
          operation?.message === 'Target account not found'
        ) {
          return 'target-missing';
        }
        if (
          !status &&
          response.status === 409 &&
          (operation?.message ===
            'Requested window is not the current Redis quota window' ||
            operation?.message ===
              'Operation ID is already bound to another intent')
        ) {
          return 'conflict';
        }
        if (
          operation?.operationId !== operationId ||
          operation.actorId !== actorId ||
          operation.targetId !== targetId ||
          operation.windowEnd !== windowEnd ||
          operation.action !== action ||
          operation.amount !== amount
        ) {
          return 'unknown';
        }
        switch (operation.outcome) {
          case 'applied':
            if (response.status === 200) return 'applied';
            break;
          case 'pending':
            if (response.status === (status ? 200 : 202)) return 'pending';
            break;
          case 'cap_exceeded':
            if (
              action === 'add_extra_requests' &&
              response.status === (status ? 200 : 409)
            )
              return 'cap_exceeded';
            break;
          case 'expired':
          case 'not_applied':
            if (response.status === (status ? 200 : 409)) {
              return operation.outcome === 'expired'
                ? 'expired'
                : 'not_applied';
            }
            break;
        }
        return 'unknown';
      },
      status
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operationId, windowEnd, amount }),
          },
    );
  } catch (error) {
    if (error instanceof AdminSessionError) throw error;
    // A transport or decoding failure cannot establish whether the operation ran.
    return 'unknown';
  }
}
