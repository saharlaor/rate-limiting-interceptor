import type { Account } from '../auth/auth-api';

export const quotaStatuses = ['OK', 'Warning', 'Exceeded', 'Paused'] as const;
export type ActivityRange = 'hour' | 'day' | 'week';

export interface AccountFilters {
  id?: string;
  status?: (typeof quotaStatuses)[number];
  lastActive?: ActivityRange;
}

interface AccountQuota extends Account {
  used: number;
  bonus: number;
  baseLimit: number;
  baseVersion: string;
  pauseVersion: string;
  paused: boolean;
  pausedUntil: string | null;
  remaining: number;
  effectiveQuota: number;
  status: (typeof quotaStatuses)[number];
  lastRequestAt: string | null;
}

interface QuotaPage {
  accounts: AccountQuota[];
  windowEnd: string;
  sampledAt: number;
  nextBoundary: number;
  nextCursor: string | null;
}

interface OperationTarget {
  operationId: string;
  targetId: string;
  email: string;
}

export type PauseIntent =
  | { mode: 'duration'; minutes: number; sampledAt: number }
  | { mode: 'until'; until: string }
  | { mode: 'indefinite' };

export type AdminIntent = OperationTarget &
  (
    | { action: 'reset_usage'; windowEnd: string }
    | { action: 'add_extra_requests'; windowEnd: string; amount: number }
    | { action: 'set_base_limit'; baseLimit: number; expectedVersion: string }
    | {
        action: 'pause_throttling';
        pause: PauseIntent;
        expectedVersion: string;
      }
    | { action: 'resume_throttling'; expectedVersion: string }
  );

export const MAX_WINDOW_BONUS = 1_000_000;
export const MAX_BASE_LIMIT = 1_000_000;
export const MAX_PAUSE_MINUTES = 7 * 24 * 60;

export function isBaseLimit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_BASE_LIMIT
  );
}

export function isPolicyVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9]{19}$/.test(value) &&
    value <= '9223372036854775807'
  );
}

export function isPauseIntent(value: unknown): value is PauseIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const size = Object.keys(record).length;
  if (record.mode === 'indefinite') return size === 1;
  if (record.mode === 'duration')
    return (
      size === 3 &&
      typeof record.sampledAt === 'number' &&
      Number.isSafeInteger(record.sampledAt) &&
      record.sampledAt >= 1 &&
      record.sampledAt <= 253_402_300_799_999 - MAX_PAUSE_MINUTES * 60_000 &&
      typeof record.minutes === 'number' &&
      Number.isSafeInteger(record.minutes) &&
      record.minutes >= 1 &&
      record.minutes <= MAX_PAUSE_MINUTES
    );
  return size === 2 && record.mode === 'until' && isUtcTimestamp(record.until);
}

function isUtcTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    !value.startsWith('0000-') &&
    Date.parse(value) >= 2 &&
    new Date(value).toISOString() === value
  );
}

function matchesPause(
  intent: PauseIntent,
  operation: { pause?: unknown; pausedUntil?: unknown },
) {
  const { pause, pausedUntil } = operation;
  if (!isPauseIntent(pause) || pause.mode !== intent.mode) return false;
  if (intent.mode === 'indefinite') return pausedUntil === null;
  if (!isUtcTimestamp(pausedUntil)) return false;
  return intent.mode === 'duration'
    ? pause.mode === 'duration' &&
        pause.minutes === intent.minutes &&
        pause.sampledAt === intent.sampledAt &&
        Date.parse(pausedUntil) === intent.sampledAt + intent.minutes * 60_000
    : pause.mode === 'until' &&
        pause.until === intent.until &&
        pausedUntil === intent.until;
}

const operationRoutes = {
  reset_usage: 'reset-usage',
  add_extra_requests: 'add-extra-requests',
  set_base_limit: 'set-base-limit',
  pause_throttling: 'pause-throttling',
  resume_throttling: 'resume-throttling',
};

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
  filters: AccountFilters = {},
) {
  const params = new URLSearchParams();
  if (after) params.set('after', after);
  if (filters.id) params.set('id', filters.id);
  if (filters.status) params.set('status', filters.status);
  if (filters.lastActive) params.set('lastActive', filters.lastActive);
  const query = params.size ? '?' + params.toString() : '';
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
    if (
      !Number.isSafeInteger(page.nextBoundary) ||
      page.nextBoundary <= page.sampledAt ||
      page.nextBoundary > end
    ) {
      throw new Error('Invalid quota snapshot boundary');
    }
    for (const account of page.accounts) {
      if (
        !isPolicyVersion(account.baseVersion) ||
        !isPolicyVersion(account.pauseVersion)
      )
        throw new Error('Invalid quota policy version');
      if (account.pausedUntil == null) continue;
      if (
        !account.paused ||
        !isUtcTimestamp(account.pausedUntil) ||
        Date.parse(account.pausedUntil) <= page.sampledAt ||
        Date.parse(account.pausedUntil) < page.nextBoundary
      )
        throw new Error('Invalid quota pause expiry');
    }
    return {
      ...page,
      remainingMs: (boundary = end) =>
        boundary -
        page.sampledAt -
        Math.max(performance.now() - started, Date.now() - wallStarted),
    };
  });
}

interface ActivityPage {
  account: AccountQuota;
  lastReset: { confirmedAt: string; windowEnd: string } | null;
  events: {
    id: string;
    occurredAt: string;
    outcome: 'admitted' | 'rejected' | 'bypassed';
    method: string;
    routeTemplate: string | null;
  }[];
  nextCursor: string | null;
}

interface Analytics {
  totalRegistered: number;
  rejectedTodayUtc: number | null;
  nearLimit: { warning: number; unpaused: number; percent: number } | null;
  topUsers: { id: string; requests: number }[] | null;
  nextBoundary: number;
}

export class DashboardUnavailableError extends Error {}

async function getDashboardData<T>(
  actorId: string,
  path: string,
  signal: AbortSignal,
  boundary: (data: T, end: number) => number,
) {
  const started = performance.now();
  const wallStarted = Date.now();
  return request(actorId, path, signal, async (response) => {
    if (response.status === 503)
      throw new DashboardUnavailableError('Unable to read dashboard data');
    if (!response.ok) throw new Error('Unable to read dashboard data');
    const data = (await response.json()) as T & {
      windowEnd: string;
      sampledAt: number;
    };
    if (!isHourEnd(data.windowEnd)) throw new Error('Invalid quota window');
    const end = Date.parse(data.windowEnd);
    const next = boundary(data, end);
    if (
      !Number.isSafeInteger(data.sampledAt) ||
      end - data.sampledAt > 3_600_000 ||
      !Number.isSafeInteger(next) ||
      next > end ||
      next <= data.sampledAt
    ) {
      throw new Error('Invalid dashboard snapshot time');
    }
    return {
      ...data,
      remainingMs: () =>
        next -
        data.sampledAt -
        Math.max(performance.now() - started, Date.now() - wallStarted),
    };
  });
}

export function getAccountActivity(
  actorId: string,
  accountId: string,
  range: ActivityRange,
  after: string | null,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ range });
  if (after) params.set('after', after);
  return getDashboardData<ActivityPage>(
    actorId,
    'accounts/' + encodeURIComponent(accountId) + '?' + params.toString(),
    signal,
    ({ account }, end) =>
      account.pausedUntil
        ? Math.min(end, Date.parse(account.pausedUntil))
        : end,
  );
}

export function getAnalytics(actorId: string, signal: AbortSignal) {
  return getDashboardData<Analytics>(
    actorId,
    'analytics',
    signal,
    (data) => data.nextBoundary,
  );
}

export async function resolveOperation(
  actorId: string,
  intent: AdminIntent,
  mode: 'submit' | 'status' | 'close',
  signal: AbortSignal,
) {
  const { targetId, operationId, action } = intent;
  const windowEnd = 'windowEnd' in intent ? intent.windowEnd : undefined;
  const baseLimit = action === 'set_base_limit' ? intent.baseLimit : undefined;
  const pause = action === 'pause_throttling' ? intent.pause : undefined;
  const amount = action === 'add_extra_requests' ? intent.amount : undefined;
  const expectedVersion =
    'expectedVersion' in intent ? intent.expectedVersion : undefined;
  const status = mode === 'status';
  const path = status
    ? 'operations/' + encodeURIComponent(operationId)
    : 'accounts/' +
      encodeURIComponent(targetId) +
      '/' +
      (mode === 'close' ? 'close-policy' : operationRoutes[action]);
  try {
    return await request(
      actorId,
      path,
      signal,
      async (response) => {
        if (status && response.status === 404) return 'missing';
        if (![200, 202, 400, 404, 409].includes(response.status))
          return 'unknown';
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
          operation.amount !== amount ||
          operation.expectedVersion !== expectedVersion ||
          operation.baseLimit !== baseLimit ||
          (pause
            ? !matchesPause(pause, operation)
            : operation.pause !== undefined)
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
          case 'closed':
            if (!windowEnd && response.status === (status ? 200 : 409))
              return 'closed';
            break;
          case 'superseded':
            if (!windowEnd && response.status === (status ? 200 : 409))
              return 'superseded';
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
            body: JSON.stringify({
              operationId,
              action: mode === 'close' ? action : undefined,
              expectedVersion,
              windowEnd,
              amount,
              baseLimit,
              pause,
            }),
          },
    );
  } catch (error) {
    if (error instanceof AdminSessionError) throw error;
    // A transport or decoding failure cannot establish whether the operation ran.
    return 'unknown';
  }
}
