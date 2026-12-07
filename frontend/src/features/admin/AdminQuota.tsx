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
  resolveReset,
} from './admin-api';
import type { ResetIntent } from './admin-api';

const messages = {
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

function utc(value: string) {
  return value.slice(0, 16).replace('T', ' ') + ' UTC';
}

interface SavedReset {
  raw: string;
  intent: ResetIntent;
}

function restoreIntent(key: string): SavedReset | null | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const intent = JSON.parse(raw) as Partial<ResetIntent> | null;
    if (
      intent &&
      Object.keys(intent).length === 4 &&
      isCanonicalUuid(intent.operationId) &&
      isCanonicalUuid(intent.targetId) &&
      typeof intent.email === 'string' &&
      intent.email.length <= 254 &&
      intent.email.trim() === intent.email &&
      /^[^\s@]+@[^\s@]+$/.test(intent.email) &&
      isHourEnd(intent.windowEnd)
    ) {
      return {
        raw,
        intent: {
          operationId: intent.operationId,
          targetId: intent.targetId,
          email: intent.email,
          windowEnd: intent.windowEnd,
        },
      };
    }
  } catch {
    // An unreadable recovery record must never be overwritten by a fresh reset.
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
  const storageKey = 'quota-reset:' + actorId;
  const [savedReset, setSavedReset] = useState(() => restoreIntent(storageKey));
  const intent = savedReset?.intent;
  const [confirmation, setConfirmation] = useState<Omit<
    ResetIntent,
    'operationId'
  > | null>(null);
  const [feedback, setFeedback] = useState(intent ? messages.unknown : '');
  const pendingRequest = useRef<AbortController | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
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

  const status = useQuery({
    queryKey: [...adminQueries, 'operation', intent?.operationId],
    queryFn: ({ signal }) => {
      if (!intent) throw new Error('No saved reset');
      return resolveReset(actorId, intent, 'status', signal);
    },
    enabled: false,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });
  const resetOperation = useMutation({
    mutationFn: ({
      reset,
      signal,
    }: {
      reset: ResetIntent;
      signal: AbortSignal;
    }) => resolveReset(actorId, reset, 'submit', signal),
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

  async function runReset(record: SavedReset, mode: 'submit' | 'status') {
    if (authBlocked.current || !active.current || pendingRequest.current)
      return;
    const current = restoreIntent(storageKey);
    if (current?.raw !== record.raw) {
      setSavedReset(current);
      return;
    }
    const request = new AbortController();
    const reset = record.intent;
    pendingRequest.current = request;
    setResetBusy(true);
    try {
      const result =
        mode === 'submit'
          ? await resetOperation.mutateAsync({ reset, signal: request.signal })
          : ((await status.refetch({ throwOnError: true })).data ?? 'unknown');
      if (!active.current || request.signal.aborted) return;
      const saved = restoreIntent(storageKey);
      if (saved?.raw !== record.raw) {
        setSavedReset(saved);
        return;
      }
      setFeedback(messages[result] + ' for ' + reset.email + '.');
      if (result === 'pending' || result === 'unknown' || result === 'missing')
        return;
      try {
        sessionStorage.removeItem(storageKey);
        setSavedReset(null);
      } catch {
        setFeedback(
          messages[result] + '. The saved reset could not be cleared.',
        );
      }

      // A read already in flight may have captured the quota before the reset.
      await client.cancelQueries({ queryKey: accountPages });
      if (active.current && !request.signal.aborted) refresh();
    } catch (error) {
      if (!active.current || request.signal.aborted) return;
      if (error instanceof AdminSessionError) blockSession(error);
      else setFeedback(messages.unknown + ' for ' + reset.email + '.');
    } finally {
      pendingRequest.current = null;
      if (active.current) setResetBusy(false);
    }
  }

  function confirmReset() {
    if (
      !confirmation ||
      savedReset !== null ||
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
        'The selected quota window ended. Review the new quota before resetting.',
      );
      refresh();
      return;
    }
    const current = restoreIntent(storageKey);
    if (current !== null) {
      setSavedReset(current);
      return;
    }
    try {
      const reset = { ...confirmation, operationId: crypto.randomUUID() };
      const raw = JSON.stringify(reset);
      const record = { raw, intent: reset };
      sessionStorage.setItem(storageKey, raw);
      setSavedReset(record);
      void runReset(record, 'submit');
    } catch {
      setFeedback(
        'Unable to save a reset for safe recovery. No reset was sent.',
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

  const resetDisabled = savedReset !== null || loading || resetBusy;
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
      {savedReset === undefined && (
        <Alert role="alert" color="red">
          Reset recovery storage is unavailable in this tab.
        </Alert>
      )}
      {(feedback || resetBusy) && (
        <Text component="output" aria-atomic="true">
          {resetBusy ? 'Checking reset outcome…' : feedback}
        </Text>
      )}
      {savedReset && intent && (
        <Paper withBorder p="md">
          <Stack gap="xs">
            <Text>
              Reset for {intent.email} · {utc(intent.windowEnd)}
            </Text>
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              Operation ID {intent.operationId}
            </Text>
            <Group>
              <Button
                variant="default"
                disabled={resetBusy}
                onClick={() => void runReset(savedReset, 'status')}
              >
                Check status
              </Button>
              <Button
                variant="default"
                disabled={resetBusy}
                onClick={() => void runReset(savedReset, 'submit')}
              >
                Retry same reset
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
                      <Text>{percentage}% used</Text>
                    </Group>
                    <Button
                      variant="default"
                      disabled={resetDisabled}
                      aria-label={'Reset usage for ' + account.email}
                      onClick={() =>
                        setConfirmation({
                          targetId: account.id,
                          email: account.email,
                          windowEnd: page.windowEnd,
                        })
                      }
                    >
                      Reset usage
                    </Button>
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
        title="Reset usage"
      >
        {confirmation && (
          <Stack>
            <Text>
              Clear charged usage for {confirmation.email} in the window ending{' '}
              {utc(confirmation.windowEnd)}?
            </Text>
            <Group>
              <Button
                variant="default"
                data-autofocus
                onClick={() => setConfirmation(null)}
              >
                Cancel
              </Button>
              <Button color="red.9" onClick={confirmReset}>
                Confirm reset
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
