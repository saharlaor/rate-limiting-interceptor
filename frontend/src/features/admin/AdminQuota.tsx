import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Paper,
  SimpleGrid,
  NativeSelect,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  AdminSessionError,
  getAccounts,
  isCanonicalUuid,
  isBaseLimit,
  isPauseIntent,
  isPolicyVersion,
  MAX_BASE_LIMIT,
  MAX_PAUSE_MINUTES,
  isHourEnd,
  isGrantAmount,
  MAX_WINDOW_BONUS,
  resolveOperation,
  quotaStatuses,
} from './admin-api';
import type { AccountFilters, AdminIntent, PauseIntent } from './admin-api';
import {
  AccountDetails,
  QuotaAnalytics,
  activityRanges,
  activityTime,
  DashboardPagination,
  dashboardReads,
} from './AdminDashboardWidgets';

const resetMessages = {
  cap_exceeded: 'The window bonus cap was reached',
  applied: 'Usage reset applied',
  pending:
    'Reset is pending. Check status or retry the same reset to reconcile it',
  expired: 'Reset expired before it applied',
  not_applied: 'Reset was not applied',
  conflict: 'Reset was rejected because its window or intent did not match',
  unknown: 'Reset outcome is unknown. Check status or retry the same reset',
  missing:
    'No operation record is visible yet. Check again or retry the same reset',
  'target-missing': 'The target account no longer exists',
  superseded: 'A newer change already took precedence',
  closed: 'Quota policy change was closed before it was received',
};

const grantMessages: typeof resetMessages = {
  ...resetMessages,
  applied: 'Extra requests applied',
  pending:
    'Grant is pending. Check status or retry the same grant to reconcile it',
  expired: 'Grant expired before it applied',
  not_applied: 'Grant was not applied',
  cap_exceeded: 'Grant would exceed the window bonus cap',
  conflict: 'Grant was rejected because its window or intent did not match',
  unknown: 'Grant outcome is unknown. Check status or retry the same grant',
  missing:
    'No operation record is visible yet. Check again or retry the same grant',
  'target-missing': 'The target account no longer exists',
};

const policyMessages: typeof resetMessages = {
  ...resetMessages,
  applied: 'Quota policy change applied',
  pending: 'Pending confirmation. Check status for this change',
  unknown: 'Quota policy outcome is unknown. Check status for this change',
  missing:
    'No operation record is visible yet. Check status or close the change if it was not received',
  conflict: 'This operation ID was already bound to another change',
  not_applied: 'Quota policy change was not applied',
  expired: 'The pause expired before it could be applied',
};

const actionLabels = {
  reset_usage: 'Reset usage',
  add_extra_requests: 'Add extra requests',
  set_base_limit: 'Adjust limit',
  pause_throttling: 'Pause throttling',
  resume_throttling: 'Resume throttling',
};

function messagesFor(intent: AdminIntent) {
  if (intent.action === 'reset_usage') return resetMessages;
  if (intent.action === 'add_extra_requests') return grantMessages;
  return policyMessages;
}

function describeIntent(intent: AdminIntent) {
  if (intent.action === 'add_extra_requests')
    return `Grant ${intent.amount} extra requests`;
  if (intent.action === 'set_base_limit')
    return `Set base limit to ${intent.baseLimit}`;
  if (intent.action === 'pause_throttling') {
    if (intent.pause.mode === 'indefinite')
      return 'Pause throttling until resumed';
    if (intent.pause.mode === 'duration')
      return `Pause throttling for ${intent.pause.minutes} minutes`;
    return 'Pause throttling until ' + utc(intent.pause.until);
  }
  return intent.action === 'reset_usage'
    ? 'Reset'
    : actionLabels[intent.action];
}

const storagePrefix = 'quota-reset:';

function hasOtherRecovery(key: string) {
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const other = sessionStorage.key(index);
      if (other !== key && other?.startsWith(storagePrefix)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function utc(value: string, showSeconds = false) {
  return value.slice(0, showSeconds ? 19 : 16).replace('T', ' ') + ' UTC';
}

interface SavedOperation {
  raw: string;
  intent: AdminIntent;
}

function restoreIntent(key: string): SavedOperation | null | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || !value || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    const {
      operationId,
      targetId,
      email,
      windowEnd,
      action,
      amount,
      baseLimit,
      pause,
      expectedVersion,
    } = record;
    if (
      !isCanonicalUuid(operationId) ||
      !isCanonicalUuid(targetId) ||
      typeof email !== 'string' ||
      email.length > 254 ||
      email.trim() !== email ||
      !/^[^\s@]+@[^\s@]+$/.test(email)
    )
      return;

    const target = { operationId, targetId, email };
    const size = Object.keys(record).length;
    if (isPolicyVersion(expectedVersion)) {
      const policy = { ...target, expectedVersion };
      if (size === 5 && action === 'resume_throttling')
        return { raw, intent: { ...policy, action } };
      if (size === 6 && action === 'set_base_limit' && isBaseLimit(baseLimit))
        return { raw, intent: { ...policy, action, baseLimit } };
      if (size === 6 && action === 'pause_throttling' && isPauseIntent(pause))
        return { raw, intent: { ...policy, action, pause } };
    }
    if (!isHourEnd(windowEnd)) return;
    if (
      (size === 4 && !Object.hasOwn(record, 'action')) ||
      (size === 5 && action === 'reset_usage')
    ) {
      return { raw, intent: { ...target, windowEnd, action: 'reset_usage' } };
    }
    if (
      size === 6 &&
      action === 'add_extra_requests' &&
      !windowEnd.startsWith('0000-') &&
      isGrantAmount(amount)
    ) {
      return { raw, intent: { ...target, windowEnd, action, amount } };
    }
  } catch {
    // An unreadable recovery record must never be overwritten by a new operation.
  }
}

interface DashboardProps {
  actorId: string;
  onRefreshSession: () => void;
}

const rolloverDelays = [250, 500, 1000];

export function AdminQuota(props: DashboardProps) {
  // The auth shell mounts a separate dashboard for each signed-in admin session.
  const [client] = useState(() => new QueryClient());

  return (
    <QueryClientProvider client={client}>
      <QuotaDashboard {...props} />
    </QueryClientProvider>
  );
}

function QuotaDashboard({ actorId, onRefreshSession }: DashboardProps) {
  const storageKey = storagePrefix + actorId;
  const [savedOperation, setSavedOperation] = useState(() =>
    restoreIntent(storageKey),
  );
  const intent = savedOperation?.intent;
  const [confirmation, setConfirmation] = useState<{
    action: AdminIntent['action'];
    targetId: string;
    email: string;
    windowEnd?: string;
    expectedVersion?: string;
    sampledAt?: number;
  } | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const amount = /^[1-9][0-9]*$/.test(amountInput) ? Number(amountInput) : NaN;
  const [pauseMode, setPauseMode] = useState('15');
  const [untilInput, setUntilInput] = useState('');
  const until = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(untilInput)
    ? untilInput + ':00.000Z'
    : '';
  const pause: PauseIntent =
    pauseMode === 'indefinite'
      ? { mode: 'indefinite' }
      : pauseMode === 'until'
        ? { mode: 'until', until }
        : {
            mode: 'duration',
            sampledAt: confirmation?.sampledAt ?? 0,
            minutes: pauseMode === 'custom' ? amount : Number(pauseMode),
          };
  const invalidChange =
    (confirmation?.action === 'add_extra_requests' && !isGrantAmount(amount)) ||
    (confirmation?.action === 'set_base_limit' && !isBaseLimit(amount)) ||
    (confirmation?.action === 'pause_throttling' && !isPauseIntent(pause));
  const [feedback, setFeedback] = useState(
    intent ? messagesFor(intent).unknown : '',
  );
  const pendingRequest = useRef<AbortController | null>(null);
  const [operationBusy, setOperationBusy] = useState(false);
  const active = useRef(false);
  const authBlocked = useRef(false);
  const [sessionError, setSessionError] = useState<AdminSessionError>();
  const [expiredThrough, setExpiredThrough] = useState('');
  const [rolloverAttempt, setRolloverAttempt] = useState(0);
  const [, setBoundaryTick] = useState(0);

  const [connection, setConnection] = useState(() => ({
    online: navigator.onLine,
    generation: navigator.onLine ? 0 : 1,
  }));
  const currentConnection = useRef(connection);
  const [verifiedGeneration, setVerifiedGeneration] = useState(0);
  const verified =
    connection.online && connection.generation === verifiedGeneration;

  const [filters, setFilters] = useState<AccountFilters>({});
  const [search, setSearch] = useState('');
  const [searchError, setSearchError] = useState('');
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [detailId, setDetailId] = useState<string>();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1];
  const client = useQueryClient();
  const adminQueries = ['admin', actorId] as const;
  const accountPages = [...adminQueries, 'accounts'] as const;

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      pendingRequest.current?.abort();
    };
  }, []);

  function blockSession(error: AdminSessionError) {
    if (!active.current || authBlocked.current) return;
    authBlocked.current = true;
    pendingRequest.current?.abort();
    setSessionError(error);
    void client.cancelQueries({ queryKey: adminQueries });
  }

  useLayoutEffect(() => {
    function offline() {
      if (!currentConnection.current.online) return;
      const next = {
        online: false,
        generation: currentConnection.current.generation + 1,
      };
      currentConnection.current = next;
      setConnection(next);
      setConfirmation(null);
      setDetailId(undefined);
      setRolloverAttempt(0);
      pendingRequest.current?.abort();
      void client.cancelQueries({ queryKey: ['admin', actorId] });
    }
    function online() {
      if (currentConnection.current.online) return;
      const next = { ...currentConnection.current, online: true };
      currentConnection.current = next;
      setConnection(next);
    }
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [actorId, client]);

  const canReadDashboard = useCallback(
    () =>
      active.current &&
      !authBlocked.current &&
      currentConnection.current === connection &&
      connection.online,
    [connection],
  );

  const snapshot = useQuery({
    queryKey: [...accountPages, connection.generation, cursor, filters],
    queryFn: async ({ signal }) => {
      try {
        const quota = await getAccounts(actorId, cursor, signal, filters);
        if (
          !signal.aborted &&
          active.current &&
          currentConnection.current === connection
        ) {
          setVerifiedGeneration(connection.generation);
          if (quota.remainingMs() <= 0) {
            setExpiredThrough((previous) =>
              quota.windowEnd > previous ? quota.windowEnd : previous,
            );
          }
        }
        return quota;
      } catch (error) {
        if (
          error instanceof AdminSessionError &&
          !signal.aborted &&
          currentConnection.current === connection
        )
          blockSession(error);
        throw error;
      }
    },
    enabled: !sessionError && connection.online,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  const { isFetching: loading, refetch } = snapshot;
  const candidate = snapshot.data;
  const stale =
    candidate !== undefined &&
    (candidate.windowEnd <= expiredThrough ||
      candidate.remainingMs(candidate.nextBoundary) <= 0);
  const page = !verified || stale || snapshot.isError ? undefined : candidate;
  const confirmedWindow = confirmation?.windowEnd;
  const windowEnded =
    confirmedWindow !== undefined &&
    (confirmedWindow <= expiredThrough ||
      (candidate !== undefined &&
        (candidate.windowEnd !== confirmedWindow ||
          candidate.remainingMs() <= 0)));

  const adminOperation = useMutation({
    mutationFn: ({
      intent,
      signal,
    }: {
      intent: AdminIntent;
      signal: AbortSignal;
    }) => resolveOperation(actorId, intent, 'submit', signal),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });

  function refresh() {
    if (
      authBlocked.current ||
      !active.current ||
      !currentConnection.current.online
    )
      return;
    setRolloverAttempt(0);
    void refetch();
    void client.invalidateQueries({ queryKey: dashboardReads(actorId) });
  }

  useEffect(() => {
    if (!candidate || stale || sessionError) return;
    const timer = setTimeout(
      () => {
        if (candidate.nextBoundary === Date.parse(candidate.windowEnd)) {
          setExpiredThrough((previous) =>
            candidate.windowEnd > previous ? candidate.windowEnd : previous,
          );
        }
        setBoundaryTick((tick) => tick + 1);
        setRolloverAttempt(0);
      },
      Math.max(0, Math.ceil(candidate.remainingMs(candidate.nextBoundary))),
    );
    return () => clearTimeout(timer);
  }, [candidate, stale, sessionError]);

  useEffect(() => {
    if (!confirmedWindow || !candidate || sessionError) return;
    const timer = setTimeout(
      () => setConfirmation(null),
      windowEnded ? 0 : Math.max(0, Math.ceil(candidate.remainingMs())),
    );
    return () => clearTimeout(timer);
  }, [candidate, confirmedWindow, sessionError, windowEnded]);

  useEffect(() => {
    if (!connection.online || !candidate || !stale || sessionError) return;
    if (loading || rolloverAttempt >= rolloverDelays.length) return;
    const timer = setTimeout(() => {
      if (
        authBlocked.current ||
        !active.current ||
        !currentConnection.current.online
      )
        return;
      setRolloverAttempt((attempt) => attempt + 1);
      void refetch();
    }, rolloverDelays[rolloverAttempt]);
    return () => clearTimeout(timer);
  }, [
    candidate,
    connection.online,
    loading,
    refetch,
    rolloverAttempt,
    sessionError,
    stale,
  ]);

  async function runOperation(
    record: SavedOperation,
    mode: 'submit' | 'status' | 'close',
  ) {
    if (
      authBlocked.current ||
      !active.current ||
      !verified ||
      currentConnection.current !== connection ||
      pendingRequest.current
    )
      return;
    const current = restoreIntent(storageKey);
    if (current?.raw !== record.raw) {
      setSavedOperation(current);
      return;
    }
    const request = new AbortController();
    const operation = record.intent;
    const messages = messagesFor(operation);
    pendingRequest.current = request;
    setOperationBusy(true);
    try {
      const result =
        mode === 'submit'
          ? await adminOperation.mutateAsync({
              intent: operation,
              signal: request.signal,
            })
          : await resolveOperation(actorId, operation, mode, request.signal);
      if (!active.current || request.signal.aborted) return;
      const saved = restoreIntent(storageKey);
      if (saved?.raw !== record.raw) {
        setSavedOperation(saved);
        return;
      }
      setFeedback(messages[result] + ' for ' + operation.email + '.');
      const unresolved =
        result === 'pending' || result === 'unknown' || result === 'missing';
      if (!unresolved) {
        try {
          sessionStorage.removeItem(storageKey);
          setSavedOperation(null);
        } catch {
          setFeedback(
            messages[result] + '. The saved operation could not be cleared.',
          );
        }
      } else if ('windowEnd' in operation) {
        return;
      }

      // A read already in flight may have captured the quota before the operation.
      await client.cancelQueries({ queryKey: adminQueries });
      if (active.current && !request.signal.aborted) refresh();
    } catch (error) {
      if (!active.current || request.signal.aborted) return;
      if (error instanceof AdminSessionError) blockSession(error);
      else setFeedback(messages.unknown + ' for ' + operation.email + '.');
    } finally {
      pendingRequest.current = null;
      if (active.current) setOperationBusy(false);
    }
  }

  function confirmOperation() {
    if (
      !confirmation ||
      currentConnection.current !== connection ||
      !page ||
      loading ||
      windowEnded ||
      savedOperation !== null ||
      hasOtherRecovery(storageKey) ||
      invalidChange ||
      pendingRequest.current ||
      authBlocked.current
    )
      return;
    setConfirmation(null);
    if (
      confirmation.windowEnd &&
      (!page ||
        page.windowEnd !== confirmation.windowEnd ||
        page.remainingMs() <= 0)
    ) {
      setFeedback(
        'The selected quota window ended. Review the new quota before confirming this change.',
      );
      refresh();
      return;
    }
    const current = restoreIntent(storageKey);
    if (current !== null) {
      setSavedOperation(current);
      return;
    }
    try {
      const { action, email, targetId, windowEnd, expectedVersion } =
        confirmation;
      const target = { email, targetId, operationId: crypto.randomUUID() };
      let intent: AdminIntent;
      switch (action) {
        case 'reset_usage':
        case 'add_extra_requests':
          if (!windowEnd) return;
          intent =
            action === 'reset_usage'
              ? { ...target, action, windowEnd }
              : { ...target, action, windowEnd, amount };
          break;
        case 'set_base_limit':
          if (expectedVersion === undefined) return;
          intent = { ...target, expectedVersion, action, baseLimit: amount };
          break;
        case 'pause_throttling':
          if (expectedVersion === undefined) return;
          intent = { ...target, expectedVersion, action, pause };
          break;
        case 'resume_throttling':
          if (expectedVersion === undefined) return;
          intent = { ...target, expectedVersion, action };
          break;
      }
      const raw = JSON.stringify(intent);
      const record = { raw, intent };
      sessionStorage.setItem(storageKey, raw);
      setSavedOperation(record);
      void runOperation(record, 'submit');
    } catch {
      setFeedback(
        'Unable to save the change for safe recovery. No change was sent.',
      );
    }
  }

  if (sessionError) {
    return (
      <Stack>
        <Alert role="alert" color="red">
          The admin session changed or is no longer authorized. Refresh your
          session to continue.
        </Alert>
        <Button variant="default" onClick={onRefreshSession}>
          Refresh session
        </Button>
      </Stack>
    );
  }

  function applyFilters(next: AccountFilters) {
    setFilters(next);
    setCursors([null]);
    setDetailId(undefined);
    setRolloverAttempt(0);
  }

  const widgetScope = {
    actorId,
    generation: connection.generation,
    canRead: canReadDashboard,
    onDenied: (error: AdminSessionError) => {
      if (currentConnection.current === connection) blockSession(error);
    },
  };

  const otherRecovery = hasOtherRecovery(storageKey);
  const changesDisabled =
    savedOperation !== null ||
    otherRecovery ||
    !page ||
    loading ||
    operationBusy;
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2} size="h3">
          Account quotas
        </Title>
        <Button
          variant="default"
          onClick={refresh}
          disabled={loading || !connection.online}
        >
          Refresh quotas
        </Button>
      </Group>
      {verified && (
        <>
          <Group align="end">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const id = search.trim().toLowerCase();
                if (id && !isCanonicalUuid(id)) {
                  setSearchError('Enter a full account UUID.');
                  return;
                }
                setSearchError('');
                applyFilters({ ...filters, id: id || undefined });
              }}
            >
              <Group align="end">
                <TextInput
                  label="Account ID"
                  value={search}
                  maxLength={36}
                  error={searchError}
                  onChange={(event) => setSearch(event.currentTarget.value)}
                />
                <Button type="submit" variant="default">
                  Search
                </Button>
              </Group>
            </form>
            <NativeSelect
              label="Quota status"
              value={filters.status ?? ''}
              data={[{ value: '', label: 'All statuses' }, ...quotaStatuses]}
              onChange={(event) =>
                applyFilters({
                  ...filters,
                  status: (event.currentTarget.value ||
                    undefined) as AccountFilters['status'],
                })
              }
            />
            <NativeSelect
              label="Last active"
              value={filters.lastActive ?? ''}
              data={[{ value: '', label: 'Any activity' }, ...activityRanges]}
              onChange={(event) =>
                applyFilters({
                  ...filters,
                  lastActive: (event.currentTarget.value ||
                    undefined) as AccountFilters['lastActive'],
                })
              }
            />
          </Group>
          <Group>
            <Button
              variant="default"
              aria-expanded={showAnalytics}
              onClick={() => setShowAnalytics(!showAnalytics)}
            >
              {showAnalytics ? 'Hide analytics' : 'Show analytics'}
            </Button>
          </Group>
          {showAnalytics && <QuotaAnalytics {...widgetScope} />}
          {detailId && (
            <AccountDetails
              key={detailId}
              {...widgetScope}
              accountId={detailId}
              onClose={() => setDetailId(undefined)}
            />
          )}
        </>
      )}
      {!connection.online && (
        <Text component="output">Quota access is offline.</Text>
      )}
      {verified && (
        <DashboardPagination
          label="Account"
          previous={cursors.length > 1}
          next={page?.nextCursor}
          loading={loading}
          onPage={(after) => {
            setCursors((current) =>
              after ? [...current, after] : current.slice(0, -1),
            );
            setRolloverAttempt(0);
          }}
        />
      )}
      {loading && <Text component="output">Loading account quotas…</Text>}
      {!loading && stale && (
        <Text component="output">
          {candidate?.nextBoundary === Date.parse(candidate?.windowEnd ?? '')
            ? rolloverAttempt >= rolloverDelays.length
              ? 'The quota window ended. Refresh quotas to check for the new window.'
              : 'Waiting for the new quota window…'
            : rolloverAttempt >= rolloverDelays.length
              ? 'The quota snapshot expired. Refresh quotas to see current policy.'
              : 'Waiting for a current quota snapshot…'}
        </Text>
      )}
      {!loading && !stale && snapshot.isError && (
        <Alert role="alert" color="red">
          Unable to load current quota. Refresh quotas to try again.
        </Alert>
      )}
      {savedOperation === undefined && (
        <Alert role="alert" color="red">
          Operation recovery storage is unavailable in this tab.
        </Alert>
      )}
      {verified && otherRecovery && !savedOperation && (
        <Alert role="alert" color="yellow">
          Another admin has a saved operation in this tab. Sign in as that admin
          to resolve it before making a new change.
        </Alert>
      )}
      {verified && (feedback || operationBusy) && (
        <Text component="output" aria-atomic="true">
          {operationBusy ? 'Checking admin operation outcome…' : feedback}
        </Text>
      )}
      {verified && savedOperation && intent && (
        <Paper withBorder p="md">
          <Stack gap="xs">
            <Text>
              {describeIntent(intent)} for {intent.email}
              {'windowEnd' in intent && ' · ' + utc(intent.windowEnd)}
            </Text>
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              Operation ID {intent.operationId}
            </Text>
            <Group>
              <Button
                variant="default"
                disabled={operationBusy}
                onClick={() => void runOperation(savedOperation, 'status')}
              >
                Check status
              </Button>
              {'windowEnd' in intent ? (
                <Button
                  variant="default"
                  disabled={operationBusy}
                  onClick={() => void runOperation(savedOperation, 'submit')}
                >
                  {intent.action === 'reset_usage'
                    ? 'Retry same reset'
                    : 'Retry same grant'}
                </Button>
              ) : (
                <Button
                  variant="default"
                  disabled={operationBusy}
                  onClick={() => void runOperation(savedOperation, 'close')}
                >
                  Close if not received
                </Button>
              )}
            </Group>
          </Stack>
        </Paper>
      )}
      {page && (
        <>
          <Text>Quota window ends {utc(page.windowEnd)}</Text>
          {page.accounts.length === 0 && (
            <Text>
              {page.nextCursor
                ? 'No accounts match on this page. More accounts remain to check.'
                : 'No accounts on this page.'}
            </Text>
          )}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {page.accounts.map((account) => {
              const percentage = (account.used * 100) / account.effectiveQuota;
              const status = account.status;
              return (
                <Paper
                  component="article"
                  aria-label={account.email}
                  key={account.id}
                  withBorder
                  p="md"
                >
                  <Stack
                    gap="xs"
                    align="flex-start"
                    style={{ overflowWrap: 'anywhere' }}
                  >
                    <Title order={3} size="h5">
                      {account.email}
                    </Title>
                    <Text size="sm">
                      {account.role} · {account.id}
                    </Text>
                    <Group gap="xs">
                      <Badge
                        color={
                          status === 'Paused'
                            ? 'blue'
                            : status === 'Exceeded'
                              ? 'red'
                              : status === 'Warning'
                                ? 'yellow'
                                : 'green'
                        }
                        variant="outline"
                        style={{ color: 'var(--mantine-color-text)' }}
                      >
                        {status}
                      </Badge>
                      <Text>
                        {account.remaining} / {account.effectiveQuota} remaining
                      </Text>
                      <Text>{Number(percentage.toFixed(2))}% used</Text>
                    </Group>
                    <Group gap="xs">
                      <Text size="sm">Base limit {account.baseLimit}</Text>
                      <Text size="sm">{account.bonus} extra requests</Text>
                    </Group>
                    {account.paused && (
                      <Text size="sm">
                        {account.pausedUntil
                          ? 'Paused until ' + utc(account.pausedUntil, true)
                          : 'Paused until resumed'}
                      </Text>
                    )}
                    <Text size="sm">
                      Last quota-covered request{' '}
                      {account.lastRequestAt
                        ? activityTime(account.lastRequestAt)
                        : '— none recorded in the past 7 days'}
                    </Text>
                    <Group gap="xs">
                      <Button
                        variant="default"
                        aria-label={'View activity for ' + account.email}
                        onClick={() => setDetailId(account.id)}
                      >
                        View activity
                      </Button>
                      <Button
                        variant="default"
                        disabled={changesDisabled}
                        aria-label={'Reset usage for ' + account.email}
                        onClick={() =>
                          setConfirmation({
                            action: 'reset_usage',
                            targetId: account.id,
                            email: account.email,
                            windowEnd: page.windowEnd,
                          })
                        }
                      >
                        Reset usage
                      </Button>
                      <Button
                        variant="default"
                        disabled={changesDisabled}
                        aria-label={'Add extra requests for ' + account.email}
                        onClick={() => {
                          setAmountInput('');
                          setConfirmation({
                            action: 'add_extra_requests',
                            targetId: account.id,
                            email: account.email,
                            windowEnd: page.windowEnd,
                          });
                        }}
                      >
                        Add extra requests
                      </Button>
                      {(
                        [
                          'set_base_limit',
                          account.paused
                            ? 'resume_throttling'
                            : 'pause_throttling',
                        ] as const
                      ).map((action) => (
                        <Button
                          key={
                            action === 'set_base_limit' ? 'base' : 'throttling'
                          }
                          variant="default"
                          disabled={changesDisabled}
                          aria-label={
                            actionLabels[action] + ' for ' + account.email
                          }
                          onClick={() => {
                            setAmountInput(
                              action === 'set_base_limit'
                                ? String(account.baseLimit)
                                : '',
                            );
                            setPauseMode('15');
                            setUntilInput('');
                            setConfirmation({
                              action,
                              targetId: account.id,
                              email: account.email,
                              expectedVersion:
                                action === 'set_base_limit'
                                  ? account.baseVersion
                                  : account.pauseVersion,
                              sampledAt: page.sampledAt,
                            });
                          }}
                        >
                          {actionLabels[action]}
                        </Button>
                      ))}
                    </Group>
                  </Stack>
                </Paper>
              );
            })}
          </SimpleGrid>
        </>
      )}
      <Modal
        opened={verified && confirmation !== null && !windowEnded}
        onClose={() => setConfirmation(null)}
        closeButtonProps={{ 'aria-label': 'Close confirmation' }}
        title={verified && confirmation && actionLabels[confirmation.action]}
      >
        {verified && confirmation && (
          <Stack>
            {confirmation.action === 'reset_usage' && confirmation.windowEnd ? (
              <Text>
                Clear charged usage for {confirmation.email} in the window
                ending {utc(confirmation.windowEnd)}?
              </Text>
            ) : confirmation.action === 'add_extra_requests' &&
              confirmation.windowEnd ? (
              <>
                <Text>
                  Add requests for {confirmation.email} in the current window
                  from{' '}
                  {utc(
                    new Date(
                      Date.parse(confirmation.windowEnd) - 3_600_000,
                    ).toISOString(),
                  )}{' '}
                  to {utc(confirmation.windowEnd)}. The extras expire at{' '}
                  {utc(confirmation.windowEnd)}.
                </Text>
                <TextInput
                  label="Extra requests"
                  description={`Enter a whole number from 1 to ${MAX_WINDOW_BONUS.toLocaleString('en-US')}.`}
                  inputMode="numeric"
                  value={amountInput}
                  onChange={(event) =>
                    setAmountInput(event.currentTarget.value)
                  }
                  required
                />
              </>
            ) : confirmation.action === 'set_base_limit' ? (
              <>
                <Text>
                  Adjust the persistent hourly base limit for{' '}
                  {confirmation.email}. Charged usage and extra requests are
                  preserved.
                </Text>
                <TextInput
                  label="Base limit"
                  inputMode="numeric"
                  value={amountInput}
                  description={`Enter a whole number from 1 to ${MAX_BASE_LIMIT.toLocaleString('en-US')}.`}
                  onChange={(event) =>
                    setAmountInput(event.currentTarget.value)
                  }
                  required
                />
              </>
            ) : confirmation.action === 'pause_throttling' ? (
              <>
                <Text>
                  Pause quota enforcement for {confirmation.email}. Requests
                  during the pause do not use quota.
                </Text>
                <NativeSelect
                  label="Pause duration"
                  value={pauseMode}
                  data={[
                    { value: '5', label: '5 minutes' },
                    { value: '15', label: '15 minutes' },
                    { value: '60', label: '60 minutes' },
                    { value: 'custom', label: 'Custom minutes' },
                    { value: 'until', label: 'Date and time (UTC)' },
                    { value: 'indefinite', label: 'Until resumed' },
                  ]}
                  onChange={(event) => setPauseMode(event.currentTarget.value)}
                />
                {pauseMode === 'custom' && (
                  <TextInput
                    label="Custom minutes"
                    description={`Enter a whole number from 1 to ${MAX_PAUSE_MINUTES.toLocaleString('en-US')}.`}
                    inputMode="numeric"
                    value={amountInput}
                    onChange={(event) =>
                      setAmountInput(event.currentTarget.value)
                    }
                    required
                  />
                )}
                {pauseMode === 'until' && (
                  <TextInput
                    label="Pause until (UTC)"
                    type="datetime-local"
                    value={untilInput}
                    onChange={(event) =>
                      setUntilInput(event.currentTarget.value)
                    }
                    required
                  />
                )}
                {pauseMode === 'indefinite' && (
                  <Alert color="yellow">
                    Throttling stays paused until an admin resumes it.
                  </Alert>
                )}
              </>
            ) : (
              <Text>
                Resume quota enforcement for {confirmation.email} using their
                existing limit and charged usage?
              </Text>
            )}
            <Group>
              <Button
                variant="default"
                data-autofocus
                onClick={() => setConfirmation(null)}
              >
                Cancel
              </Button>
              <Button
                color={
                  confirmation.action === 'reset_usage' ? 'red.9' : undefined
                }
                disabled={invalidChange}
                aria-disabled={invalidChange || changesDisabled}
                data-disabled={changesDisabled || undefined}
                onClick={confirmOperation}
              >
                {confirmation.action === 'reset_usage'
                  ? 'Confirm reset'
                  : confirmation.action === 'add_extra_requests'
                    ? 'Confirm extra requests'
                    : 'Confirm ' +
                      actionLabels[confirmation.action].toLowerCase()}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
