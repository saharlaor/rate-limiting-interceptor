import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Paper,
  SimpleGrid,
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
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AdminSessionError,
  getAccounts,
  isCanonicalUuid,
  isHourEnd,
  isGrantAmount,
  MAX_WINDOW_BONUS,
  resolveOperation,
} from './admin-api';
import type { AdminIntent } from './admin-api';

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
};

const grantMessages: typeof resetMessages = {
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

function messagesFor(intent: AdminIntent) {
  return intent.action === 'reset_usage' ? resetMessages : grantMessages;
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

function utc(value: string) {
  return value.slice(0, 16).replace('T', ' ') + ' UTC';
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
    const { operationId, targetId, email, windowEnd, action, amount } = record;
    if (
      !isCanonicalUuid(operationId) ||
      !isCanonicalUuid(targetId) ||
      typeof email !== 'string' ||
      email.length > 254 ||
      email.trim() !== email ||
      !/^[^\s@]+@[^\s@]+$/.test(email) ||
      !isHourEnd(windowEnd)
    )
      return;

    const target = { operationId, targetId, email, windowEnd };
    const size = Object.keys(record).length;
    if (
      (size === 4 && !Object.hasOwn(record, 'action')) ||
      (size === 5 && action === 'reset_usage')
    ) {
      return { raw, intent: { ...target, action: 'reset_usage' } };
    }
    if (
      size === 6 &&
      action === 'add_extra_requests' &&
      !windowEnd.startsWith('0000-') &&
      isGrantAmount(amount)
    ) {
      return { raw, intent: { ...target, action, amount } };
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
  const [confirmation, setConfirmation] = useState<Omit<
    AdminIntent,
    'operationId'
  > | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const grantAmount = /^[1-9][0-9]*$/.test(amountInput)
    ? Number(amountInput)
    : NaN;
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

  const snapshot = useQuery({
    queryKey: [...accountPages, cursor],
    queryFn: async ({ signal }) => {
      try {
        const quota = await getAccounts(actorId, cursor, signal);
        if (!signal.aborted && active.current && quota.remainingMs() <= 0) {
          setExpiredThrough((previous) =>
            quota.windowEnd > previous ? quota.windowEnd : previous,
          );
        }
        return quota;
      } catch (error) {
        if (error instanceof AdminSessionError && !signal.aborted)
          blockSession(error);
        throw error;
      }
    },
    enabled: !sessionError,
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
    (candidate.windowEnd <= expiredThrough || candidate.remainingMs() <= 0);
  const page = stale || snapshot.isError ? undefined : candidate;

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
    if (authBlocked.current || !active.current) return;
    setRolloverAttempt(0);
    void refetch();
  }

  useEffect(() => {
    if (!candidate || stale || sessionError) return;
    const timer = setTimeout(
      () => {
        setExpiredThrough((previous) =>
          candidate.windowEnd > previous ? candidate.windowEnd : previous,
        );
        setRolloverAttempt(0);
      },
      Math.max(0, Math.ceil(candidate.remainingMs())),
    );
    return () => clearTimeout(timer);
  }, [candidate, stale, sessionError]);

  useEffect(() => {
    if (!candidate || !stale || sessionError) return;
    if (loading || rolloverAttempt >= rolloverDelays.length) return;
    const timer = setTimeout(() => {
      if (authBlocked.current || !active.current) return;
      setExpiredThrough((previous) =>
        candidate.windowEnd > previous ? candidate.windowEnd : previous,
      );
      setRolloverAttempt((attempt) => attempt + 1);
      void refetch();
    }, rolloverDelays[rolloverAttempt]);
    return () => clearTimeout(timer);
  }, [candidate, loading, refetch, rolloverAttempt, sessionError, stale]);

  async function runOperation(
    record: SavedOperation,
    mode: 'submit' | 'status',
  ) {
    if (authBlocked.current || !active.current || pendingRequest.current)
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
          : await resolveOperation(
              actorId,
              operation,
              'status',
              request.signal,
            );
      if (!active.current || request.signal.aborted) return;
      const saved = restoreIntent(storageKey);
      if (saved?.raw !== record.raw) {
        setSavedOperation(saved);
        return;
      }
      setFeedback(messages[result] + ' for ' + operation.email + '.');
      if (result === 'pending' || result === 'unknown' || result === 'missing')
        return;
      try {
        sessionStorage.removeItem(storageKey);
        setSavedOperation(null);
      } catch {
        setFeedback(
          messages[result] + '. The saved operation could not be cleared.',
        );
      }

      // A read already in flight may have captured the quota before the operation.
      await client.cancelQueries({ queryKey: accountPages });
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
      savedOperation !== null ||
      hasOtherRecovery(storageKey) ||
      (confirmation.action === 'add_extra_requests' &&
        !isGrantAmount(grantAmount)) ||
      pendingRequest.current ||
      authBlocked.current
    )
      return;
    setConfirmation(null);
    if (
      !page ||
      page.windowEnd !== confirmation.windowEnd ||
      page.remainingMs() <= 0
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
      const target = { ...confirmation, operationId: crypto.randomUUID() };
      const intent: AdminIntent =
        confirmation.action === 'add_extra_requests'
          ? { ...target, action: confirmation.action, amount: grantAmount }
          : { ...target, action: confirmation.action };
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

  const otherRecovery = hasOtherRecovery(storageKey);
  const changesDisabled =
    savedOperation !== null || otherRecovery || loading || operationBusy;
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2} size="h3">
          Account quotas
        </Title>
        <Button variant="default" onClick={refresh} disabled={loading}>
          Refresh quotas
        </Button>
      </Group>
      {loading && <Text component="output">Loading account quotas…</Text>}
      {!loading && stale && (
        <Text component="output">
          {rolloverAttempt >= rolloverDelays.length
            ? 'The quota window ended. Refresh quotas to check for the new window.'
            : 'Waiting for the new quota window…'}
        </Text>
      )}
      {!loading && !stale && snapshot.isError && (
        <Alert role="alert" color="red">
          Unable to load current quota. Refresh quotas to try again.
        </Alert>
      )}
      {savedOperation === undefined && (
        <Alert role="alert" color="red">
          Reset recovery storage is unavailable in this tab.
        </Alert>
      )}
      {otherRecovery && !savedOperation && (
        <Alert role="alert" color="yellow">
          Another admin has a saved operation in this tab. Sign in as that admin
          to resolve it before making a new change.
        </Alert>
      )}
      {(feedback || operationBusy) && (
        <Text component="output" aria-atomic="true">
          {operationBusy ? 'Checking admin operation outcome…' : feedback}
        </Text>
      )}
      {savedOperation && intent && (
        <Paper withBorder p="md">
          <Stack gap="xs">
            <Text>
              {intent.action === 'reset_usage'
                ? 'Reset'
                : `Grant ${intent.amount} extra requests`}{' '}
              for {intent.email} · {utc(intent.windowEnd)}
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
              <Button
                variant="default"
                disabled={operationBusy}
                onClick={() => void runOperation(savedOperation, 'submit')}
              >
                {intent.action === 'reset_usage'
                  ? 'Retry same reset'
                  : 'Retry same grant'}
              </Button>
            </Group>
          </Stack>
        </Paper>
      )}
      {page && (
        <>
          <Text>Quota window ends {utc(page.windowEnd)}</Text>
          {page.accounts.length === 0 && <Text>No accounts on this page.</Text>}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {page.accounts.map((account) => {
              const percentage = (account.used * 100) / account.effectiveQuota;
              const status =
                percentage >= 100
                  ? 'Exceeded'
                  : percentage >= 90
                    ? 'Warning'
                    : 'OK';
              return (
                <Paper key={account.id} withBorder p="md">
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
                          status === 'Exceeded'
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
                    <Text size="sm">{account.bonus} extra requests</Text>
                    <Group gap="xs">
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
                    </Group>
                  </Stack>
                </Paper>
              );
            })}
          </SimpleGrid>
        </>
      )}
      {(cursors.length > 1 || page?.nextCursor) && (
        <Group>
          {cursors.length > 1 && (
            <Button
              variant="default"
              disabled={loading}
              onClick={() => setCursors(cursors.slice(0, -1))}
            >
              Previous page
            </Button>
          )}
          {page?.nextCursor && (
            <Button
              variant="default"
              disabled={loading}
              onClick={() => setCursors([...cursors, page.nextCursor])}
            >
              Next page
            </Button>
          )}
        </Group>
      )}
      <Modal
        opened={
          confirmation !== null && page?.windowEnd === confirmation.windowEnd
        }
        onClose={() => setConfirmation(null)}
        closeButtonProps={{ 'aria-label': 'Close confirmation' }}
        title={
          confirmation?.action === 'add_extra_requests'
            ? 'Add extra requests'
            : 'Reset usage'
        }
      >
        {confirmation && (
          <Stack>
            {confirmation.action === 'reset_usage' ? (
              <Text>
                Clear charged usage for {confirmation.email} in the window
                ending {utc(confirmation.windowEnd)}?
              </Text>
            ) : (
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
                disabled={
                  confirmation.action === 'add_extra_requests' &&
                  !isGrantAmount(grantAmount)
                }
                onClick={confirmOperation}
              >
                {confirmation.action === 'reset_usage'
                  ? 'Confirm reset'
                  : 'Confirm extra requests'}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
