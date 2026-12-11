import type { useQuotaLive } from './useQuotaLive';
import {
  Alert,
  Button,
  Group,
  List,
  Modal,
  NativeSelect,
  Paper,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  AdminSessionError,
  DashboardUnavailableError,
  getAccountActivity,
  getAnalytics,
  type ActivityRange,
} from './admin-api';
import styles from './AdminDashboardWidgets.module.scss';

export const activityRanges = [
  { value: 'hour', label: 'Past hour' },
  { value: 'day', label: 'Past day' },
  { value: 'week', label: 'Past 7 days' },
];

export function activityTime(value: string) {
  return value.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

interface DashboardScope {
  actorId: string;
  generation: number;
  canRead: () => boolean;
  onDenied: (error: AdminSessionError) => void;
}

export function dashboardReads(actorId: string) {
  return ['admin', actorId, 'dashboard'] as const;
}

const boundaryDelays = [250, 500, 1000];

function useDashboardRead<T extends { remainingMs: () => number }>(
  scope: DashboardScope,
  key: readonly unknown[],
  read: (signal: AbortSignal) => Promise<T>,
) {
  const { canRead } = scope;
  const queryKey = [...dashboardReads(scope.actorId), scope.generation, ...key];
  const identity = JSON.stringify(queryKey);
  const [retry, setRetry] = useState({ identity, attempt: 0 });
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        const data = await read(signal);
        if (!signal.aborted && data.remainingMs() > 0) {
          setRetry((current) =>
            current.identity === identity && current.attempt > 0
              ? { identity, attempt: 0 }
              : current,
          );
        }
        return data;
      } catch (error) {
        if (error instanceof AdminSessionError && !signal.aborted)
          scope.onDenied(error);
        throw error;
      }
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  const { data, refetch, isError, isFetching, error } = query;
  const [expired, setExpired] = useState<T>();
  const attempt = retry.identity === identity ? retry.attempt : 0;
  const stale =
    data !== undefined && (data === expired || data.remainingMs() <= 0);
  const rechecking =
    (isError ? error instanceof DashboardUnavailableError : stale) &&
    attempt < boundaryDelays.length;

  useLayoutEffect(() => {
    if (!data || stale || isError) return;
    const timer = setTimeout(
      () => {
        setExpired(data);
        setRetry({ identity, attempt: 0 });
      },
      Math.max(0, Math.ceil(data.remainingMs())),
    );
    return () => clearTimeout(timer);
  }, [data, identity, isError, stale]);

  useLayoutEffect(() => {
    if (!rechecking || isFetching) return;
    const timer = setTimeout(() => {
      if (!canRead()) return;
      setRetry({ identity, attempt: attempt + 1 });
      void refetch();
    }, boundaryDelays[attempt]);
    return () => clearTimeout(timer);
  }, [attempt, canRead, identity, isFetching, rechecking, refetch]);

  return {
    data: stale || isError ? undefined : data,
    loading: isFetching || rechecking,
    retry: () => {
      if (!canRead()) return;
      setRetry({ identity, attempt: 0 });
      void refetch();
    },
  };
}

export function DashboardPagination({
  label,
  previous,
  next,
  loading,
  onPage,
}: {
  label: 'Account' | 'Activity';
  previous: boolean;
  next: string | null | undefined;
  loading: boolean;
  onPage: (cursor: string | null) => void;
}) {
  const target = useRef<HTMLFieldSetElement>(null);
  const pageLabel = label === 'Activity' ? 'activity page' : 'page';
  const canGoBack = previous && !loading;
  const canGoNext = Boolean(next) && !loading;

  function go(cursor: string | null) {
    target.current?.focus();
    onPage(cursor);
  }

  return (
    <fieldset
      ref={target}
      className={styles.pagination}
      aria-label={label + ' pagination'}
      tabIndex={-1}
    >
      <Group>
        <Button
          variant="default"
          aria-disabled={!canGoBack}
          data-disabled={!canGoBack || undefined}
          tabIndex={canGoBack ? 0 : -1}
          onClick={() => {
            if (canGoBack) go(null);
          }}
        >
          Previous {pageLabel}
        </Button>
        <Button
          variant="default"
          aria-disabled={!canGoNext}
          data-disabled={!canGoNext || undefined}
          tabIndex={canGoNext ? 0 : -1}
          onClick={() => {
            if (canGoNext && next) go(next);
          }}
        >
          Next {pageLabel}
        </Button>
      </Group>
    </fieldset>
  );
}

function ReadStatus({
  loading,
  label,
  retry,
}: {
  loading: boolean;
  label: string;
  retry: () => void;
}) {
  return loading ? (
    <Text component="output">Loading {label}…</Text>
  ) : (
    <Alert color="red" role="alert">
      <Group>
        <Text>{label} is unavailable.</Text>
        <Button variant="default" onClick={retry}>
          Try again
        </Button>
      </Group>
    </Alert>
  );
}

export function QuotaAnalytics(scope: DashboardScope) {
  const query = useDashboardRead(scope, ['analytics'], (signal) =>
    getAnalytics(scope.actorId, signal),
  );
  const { data } = query;
  if (!data)
    return (
      <ReadStatus
        label="Analytics"
        loading={query.loading}
        retry={query.retry}
      />
    );

  return (
    <Stack aria-label="Quota analytics">
      <Text size="sm">
        Activity metrics are best effort and may have gaps. Live quota is
        sampled separately.
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Paper withBorder p="md">
          <Title order={3} size="h5">
            Total registered
          </Title>
          <Text>{data.totalRegistered}</Text>
        </Paper>
        <Paper withBorder p="md">
          <Title order={3} size="h5">
            Near limit this window
          </Title>
          <Text>
            {data.nearLimit
              ? Number(data.nearLimit.percent.toFixed(2)) + '%'
              : 'Unavailable at activity cap'}
          </Text>
          {data.nearLimit && (
            <Text size="sm">
              {data.nearLimit.warning} of {data.nearLimit.unpaused} active,
              unpaused accounts
            </Text>
          )}
        </Paper>
        <Paper withBorder p="md">
          <Title order={3} size="h5">
            429s today (UTC)
          </Title>
          <Text>{data.rejectedTodayUtc ?? 'Unavailable at activity cap'}</Text>
        </Paper>
      </SimpleGrid>
      <Title order={3} size="h5">
        Top users this window
      </Title>
      {data.topUsers === null ? (
        <Text>Unavailable at activity cap.</Text>
      ) : data.topUsers.length === 0 ? (
        <Text>No admitted or bypassed activity recorded.</Text>
      ) : (
        <List type="ordered" className={styles.breakIds}>
          {data.topUsers.map(({ id, requests }) => (
            <List.Item key={id}>
              {id} · {requests} requests
            </List.Item>
          ))}
        </List>
      )}
    </Stack>
  );
}

interface DetailsProps extends DashboardScope {
  accountId: string;
  live: ReturnType<typeof useQuotaLive>;
  onClose: () => void;
}

export function AccountDetails({
  accountId,
  onClose,
  live,
  ...scope
}: DetailsProps) {
  const [range, setRange] = useState<ActivityRange>('hour');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1];
  const query = useDashboardRead(
    scope,
    ['detail', accountId, range, cursor],
    (signal) =>
      getAccountActivity(scope.actorId, accountId, range, cursor, signal),
  );
  const { data } = query;
  const next = data?.nextCursor;
  return (
    <Modal
      opened
      onClose={onClose}
      title="Account details"
      size="lg"
      closeButtonProps={{ 'aria-label': 'Close account details' }}
    >
      <Stack>
        {data && (
          <Stack gap="xs">
            <Title order={3} size="h5" className={styles.breakIds}>
              {data.account.email}
            </Title>
            <Text>
              {data.account.status} · {data.account.used} /{' '}
              {data.account.effectiveQuota} used · {data.account.remaining}{' '}
              remaining
            </Text>
            <Text>
              Base limit {data.account.baseLimit} · {data.account.bonus} extra
              requests
            </Text>
            <Text>Quota window ends {activityTime(data.windowEnd)}</Text>
            <Text>
              Latest confirmed manual reset{' '}
              {data.lastReset
                ? activityTime(data.lastReset.confirmedAt)
                : '— none recorded'}
            </Text>
            {data.lastReset && (
              <Text>
                Reset window end {activityTime(data.lastReset.windowEnd)}
              </Text>
            )}
          </Stack>
        )}
        <Stack gap="xs">
          <Title order={3} size="h5">
            Live quota decisions
          </Title>
          <Text size="sm" component="output">
            {live.status}
          </Text>
          {live.gap && (
            <Text size="sm">
              There may be a gap in live events after a disconnect.
            </Text>
          )}
          {live.events.length === 0 ? (
            <Text size="sm">No live decisions received.</Text>
          ) : (
            <List size="sm">
              {live.events.map(({ sequence, outcome, occurredAt }) => (
                <List.Item key={sequence}>
                  {activityTime(occurredAt)} ·{' '}
                  {outcome === 'rejected'
                    ? 'Limiter 429'
                    : outcome === 'admitted'
                      ? 'Admitted'
                      : 'Bypassed'}
                </List.Item>
              ))}
            </List>
          )}
        </Stack>
        <Title order={3} size="h5">
          Recorded activity
        </Title>
        <NativeSelect
          label="Activity range"
          data={activityRanges}
          value={range}
          onChange={(event) => {
            setRange(event.currentTarget.value as ActivityRange);
            setCursors([null]);
          }}
        />
        <Text size="sm">
          Activity is best effort and may have gaps. All times are UTC.
        </Text>
        <DashboardPagination
          label="Activity"
          previous={cursors.length > 1}
          next={next}
          loading={query.loading}
          onPage={(after) =>
            setCursors((current) =>
              after ? [...current, after] : current.slice(0, -1),
            )
          }
        />
        {!data ? (
          <ReadStatus
            label="Account activity"
            loading={query.loading}
            retry={query.retry}
          />
        ) : data.events.length === 0 ? (
          <Text>No activity recorded on this page.</Text>
        ) : (
          <Table.ScrollContainer minWidth={360}>
            <Table>
              <Table.Caption>Quota decisions</Table.Caption>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">Time</Table.Th>
                  <Table.Th scope="col">Request</Table.Th>
                  <Table.Th scope="col">Outcome</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.events.map((event) => (
                  <Table.Tr key={event.id}>
                    <Table.Td>{activityTime(event.occurredAt)}</Table.Td>
                    <Table.Td className={styles.breakIds}>
                      {event.method}
                      {event.routeTemplate && ' ' + event.routeTemplate}
                    </Table.Td>
                    <Table.Td>
                      {event.outcome === 'rejected'
                        ? 'Limiter 429'
                        : event.outcome === 'admitted'
                          ? 'Admitted'
                          : 'Bypassed'}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>
    </Modal>
  );
}
